import { beforeEach, describe, expect, it } from "vitest";
import { handleFetch } from "../worker/app.ts";
import { MemoryScopeLockRepo } from "../worker/db.ts";
import { resetRateLimitsForTest } from "../worker/shield.ts";
import type { WorkerEnv } from "../worker/routes.ts";
import { computeLockedTotal } from "../shared/driftDetector.ts";

async function setup(totalAmount = 1000) {
  const repo = new MemoryScopeLockRepo();
  const env: WorkerEnv = { ALLOW_LOCAL_SANDBOX_AUTH: "true" };
  const call = (path: string, init: RequestInit = {}) =>
    handleFetch(new Request("https://scopelock.test" + path, init), env, { repo });

  const loginRes = await call("/api/auth/demo", { method: "POST", body: JSON.stringify({}) });
  const { sessionToken } = (await loginRes.json()) as { sessionToken: string };
  const headers = { "Content-Type": "application/json", Authorization: "Bearer " + sessionToken };

  const createRes = await call("/api/jobs", {
    method: "POST",
    headers,
    body: JSON.stringify({ title: "Concurrent Job", domain: "home", category: "plumbing", propertyOrVehicle: "1 Main" }),
  });
  const { job } = (await createRes.json()) as { job: { id: string } };

  const quoteRes = await call("/api/jobs/" + job.id + "/quotes", {
    method: "POST",
    headers,
    body: JSON.stringify({ contractorName: "Ace", rawText: "Total " + totalAmount, totalAmount }),
  });
  expect(quoteRes.status).toBe(201);
  const quoteBody = (await quoteRes.json()) as { quote: { id: string } };
  const patch = await call("/api/jobs/" + job.id, {
    method: "PATCH",
    headers,
    body: JSON.stringify({ winningQuoteId: quoteBody.quote.id, status: "locked" }),
  });
  expect(patch.status).toBe(200);

  const mkCo = async (priceDelta: number, description = "Adjustment") => {
    const res = await call("/api/jobs/" + job.id + "/change-orders", {
      method: "POST",
      headers,
      body: JSON.stringify({ description, priceDelta }),
    });
    expect(res.status).toBe(201);
    return ((await res.json()) as { changeOrder: { id: string } }).changeOrder.id;
  };
  const decide = (id: string, decision: string, note = "") =>
    call("/api/jobs/" + job.id + "/change-orders/" + id + "/decide", {
      method: "POST",
      headers,
      body: JSON.stringify({ decision, note }),
    });
  const delQuote = (quoteId: string) =>
    call("/api/jobs/" + job.id + "/quotes/" + quoteId, { method: "DELETE", headers });

  return { repo, call, headers, jobId: job.id, quoteId: quoteBody.quote.id, mkCo, decide, delQuote };
}

describe("Concurrent change-order decisions", () => {
  beforeEach(() => resetRateLimitsForTest());

  it("lets only one simultaneous decision win on the same pending change order", async () => {
    const ctx = await setup(1000);
    const id = await ctx.mkCo(150, "Extra valve");
    const [approve, decline] = await Promise.all([
      ctx.decide(id, "approved", "approve note"),
      ctx.decide(id, "declined", "decline note"),
    ]);
    const statuses = [approve.status, decline.status].sort();
    expect(statuses).toEqual([200, 409]);
    const stored = await ctx.repo.getChangeOrder(id);
    expect(stored?.status === "approved" || stored?.status === "declined").toBe(true);
    if (approve.status === 200) {
      expect(stored?.status).toBe("approved");
      expect(stored?.decisionNote).toBe("approve note");
    } else {
      expect(stored?.status).toBe("declined");
      expect(stored?.decisionNote).toBe("decline note");
    }
  });

  it("does not let two simultaneous credits drive the project total negative", async () => {
    const ctx = await setup(1000);
    const first = await ctx.mkCo(-600, "Credit A");
    const second = await ctx.mkCo(-600, "Credit B");
    const [a, b] = await Promise.all([ctx.decide(first, "approved"), ctx.decide(second, "approved")]);
    const statuses = [a.status, b.status].sort();
    expect(statuses).toEqual([200, 409]);

    const orders = await ctx.repo.listChangeOrders(ctx.jobId);
    const approved = orders.filter((c) => c.status === "approved");
    expect(approved).toHaveLength(1);
    const pending = orders.filter((c) => c.status === "pending");
    expect(pending).toHaveLength(1);

    const quotes = await ctx.repo.listQuotes(ctx.jobId);
    const job = await ctx.repo.getJob(ctx.jobId);
    const winning = quotes.find((q) => q.id === job?.winningQuoteId);
    const total = computeLockedTotal(winning, orders).lockedTotal;
    expect(total).toBe(400);
    expect(total).toBeGreaterThanOrEqual(0);
  });
});

describe("Deleting the winning quote", () => {
  beforeEach(() => resetRateLimitsForTest());

  it("blocks deleting the winning quote when approved credits would leave a negative total", async () => {
    const ctx = await setup(1000);
    const credit = await ctx.mkCo(-400, "Approved credit");
    expect((await ctx.decide(credit, "approved")).status).toBe(200);

    const blocked = await ctx.delQuote(ctx.quoteId);
    expect(blocked.status).toBe(409);
    const body = (await blocked.json()) as { code?: string; error: string };
    expect(body.code).toBe("winning_quote_delete_negative_total");
    expect(await ctx.repo.getQuote(ctx.quoteId)).not.toBeNull();
    const job = await ctx.repo.getJob(ctx.jobId);
    expect(job?.winningQuoteId).toBe(ctx.quoteId);
  });

  it("allows deleting the winning quote when approved changes do not leave a negative total", async () => {
    const ctx = await setup(1000);
    const extra = await ctx.mkCo(200, "Approved extra");
    expect((await ctx.decide(extra, "approved")).status).toBe(200);
    const deleted = await ctx.delQuote(ctx.quoteId);
    expect(deleted.status).toBe(200);
    expect(await ctx.repo.getQuote(ctx.quoteId)).toBeNull();
    const job = await ctx.repo.getJob(ctx.jobId);
    expect(job?.winningQuoteId).toBeNull();
  });

  it("allows deleting a quote that is not the winning quote even when approved credits are negative", async () => {
    const ctx = await setup(1000);
    const otherRes = await ctx.call("/api/jobs/" + ctx.jobId + "/quotes", {
      method: "POST",
      headers: ctx.headers,
      body: JSON.stringify({ contractorName: "Other", rawText: "Total 800", totalAmount: 800 }),
    });
    expect(otherRes.status).toBe(201);
    const otherId = ((await otherRes.json()) as { quote: { id: string } }).quote.id;
    const credit = await ctx.mkCo(-400, "Approved credit");
    expect((await ctx.decide(credit, "approved")).status).toBe(200);

    const deleted = await ctx.delQuote(otherId);
    expect(deleted.status).toBe(200);
    expect(await ctx.repo.getQuote(otherId)).toBeNull();
    expect(await ctx.repo.getQuote(ctx.quoteId)).not.toBeNull();
  });
});
