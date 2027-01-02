import { memoryDenylist } from "./helpers/sessionDenylist.ts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { handleFetch } from "../worker/app.ts";
import { D1ScopeLockRepo } from "../worker/db.ts";
import { resetRateLimitsForTest } from "../worker/shield.ts";
import type { WorkerEnv } from "../worker/routes.ts";
import { computeLockedTotal } from "../shared/driftDetector.ts";

/**
 * These tests run against a real local D1 database (Miniflare/workerd SQLite),
 * with the production migration applied, so the conditional SQL guards are exercised.
 */
const migrationSql = readFileSync(new URL("../migrations/0001_init.sql", import.meta.url), "utf8");

function splitStatements(sql: string): string[] {
  return sql
    .split(/;\s*\n/)
    .map((part) => part.replace(/--.*$/gm, "").trim())
    .filter(Boolean);
}

let mf: Miniflare | null = null;

async function openLocalD1() {
  mf = new Miniflare(
    convertV4MiniflareOptions({
      modules: true,
      script: "export default { fetch() { return new Response('ok'); } }",
      d1Databases: ["DB"],
      compatibilityDate: "2025-04-01",
    })
  );
  const db = await mf.getD1Database("DB");
  for (const statement of splitStatements(migrationSql)) {
    await db.prepare(statement).run();
  }
  return db;
}

afterEach(async () => {
  if (mf) {
    await mf.dispose();
    mf = null;
  }
});

async function setup(totalAmount = 1000) {
  const db = await openLocalD1();
  const repo = new D1ScopeLockRepo(db);
  const env: WorkerEnv = { SESSION_DENYLIST: memoryDenylist(), ALLOW_LOCAL_SANDBOX_AUTH: "true" };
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

  const addQuote = async (contractorName: string, amount: number) => {
    const res = await call("/api/jobs/" + job.id + "/quotes", {
      method: "POST",
      headers,
      body: JSON.stringify({ contractorName, rawText: "Total " + amount, totalAmount: amount }),
    });
    expect(res.status).toBe(201);
    return ((await res.json()) as { quote: { id: string } }).quote.id;
  };
  const quoteId = await addQuote("Ace", totalAmount);
  const patch = (body: Record<string, unknown>) =>
    call("/api/jobs/" + job.id, { method: "PATCH", headers, body: JSON.stringify(body) });
  expect((await patch({ winningQuoteId: quoteId, status: "locked" })).status).toBe(200);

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
  const delQuote = (quoteIdToDelete: string) =>
    call("/api/jobs/" + job.id + "/quotes/" + quoteIdToDelete, { method: "DELETE", headers });

  const projectTotal = async () => {
    const orders = await repo.listChangeOrders(job.id);
    const quotes = await repo.listQuotes(job.id);
    const current = await repo.getJob(job.id);
    const winning = current?.winningQuoteId ? quotes.find((q) => q.id === current.winningQuoteId) : undefined;
    return computeLockedTotal(winning, orders).lockedTotal;
  };

  return { db, repo, call, headers, jobId: job.id, quoteId, addQuote, patch, mkCo, decide, delQuote, projectTotal };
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

describe("Switching the winning quote through PATCH /api/jobs/:id (local D1)", () => {
  beforeEach(() => resetRateLimitsForTest());

  it("blocks switching to a cheaper quote when approved credits would make the total negative", async () => {
    const ctx = await setup(1000);
    const cheaper = await ctx.addQuote("Budget", 200);
    const credit = await ctx.mkCo(-400, "Approved credit");
    expect((await ctx.decide(credit, "approved")).status).toBe(200);

    const res = await ctx.patch({ winningQuoteId: cheaper });
    expect(res.status).toBe(409);
    expect(((await res.json()) as { code?: string }).code).toBe("winning_quote_change_negative_total");
    expect((await ctx.repo.getJob(ctx.jobId))?.winningQuoteId).toBe(ctx.quoteId);
    expect(await ctx.projectTotal()).toBe(600);
  });

  it("blocks clearing the winning quote when approved credits would make the total negative", async () => {
    const ctx = await setup(1000);
    const credit = await ctx.mkCo(-400, "Approved credit");
    expect((await ctx.decide(credit, "approved")).status).toBe(200);

    const res = await ctx.patch({ winningQuoteId: null });
    expect(res.status).toBe(409);
    expect((await ctx.repo.getJob(ctx.jobId))?.winningQuoteId).toBe(ctx.quoteId);
    expect(await ctx.projectTotal()).toBe(600);
  });

  it("allows switching to a cheaper quote when the total stays at or above zero", async () => {
    const ctx = await setup(1000);
    const cheaper = await ctx.addQuote("Budget", 500);
    const credit = await ctx.mkCo(-400, "Approved credit");
    expect((await ctx.decide(credit, "approved")).status).toBe(200);

    const res = await ctx.patch({ winningQuoteId: cheaper });
    expect(res.status).toBe(200);
    expect(((await res.json()) as { job: { winningQuoteId: string } }).job.winningQuoteId).toBe(cheaper);
    expect(await ctx.projectTotal()).toBe(100);
  });

  it("allows a switch that lands exactly on zero", async () => {
    const ctx = await setup(1000);
    const cheaper = await ctx.addQuote("Budget", 400);
    const credit = await ctx.mkCo(-400, "Approved credit");
    expect((await ctx.decide(credit, "approved")).status).toBe(200);
    expect((await ctx.patch({ winningQuoteId: cheaper })).status).toBe(200);
    expect(await ctx.projectTotal()).toBe(0);
  });

  it("rejects a winning quote that belongs to another job", async () => {
    const ctx = await setup(1000);
    const otherRes = await ctx.call("/api/jobs", {
      method: "POST",
      headers: ctx.headers,
      body: JSON.stringify({ title: "Other", domain: "home", category: "plumbing", propertyOrVehicle: "2 Main" }),
    });
    const otherJob = ((await otherRes.json()) as { job: { id: string } }).job.id;
    const q = await ctx.call("/api/jobs/" + otherJob + "/quotes", {
      method: "POST",
      headers: ctx.headers,
      body: JSON.stringify({ contractorName: "Elsewhere", rawText: "Total 900", totalAmount: 900 }),
    });
    const foreignId = ((await q.json()) as { quote: { id: string } }).quote.id;
    const res = await ctx.patch({ winningQuoteId: foreignId });
    expect(res.status).toBe(404);
    expect((await ctx.repo.getJob(ctx.jobId))?.winningQuoteId).toBe(ctx.quoteId);
  });

  it("still updates title and status without touching the winning quote", async () => {
    const ctx = await setup(1000);
    const res = await ctx.patch({ title: "Renamed job", status: "in_progress" });
    expect(res.status).toBe(200);
    const job = await ctx.repo.getJob(ctx.jobId);
    expect(job?.title).toBe("Renamed job");
    expect(job?.status).toBe("in_progress");
    expect(job?.winningQuoteId).toBe(ctx.quoteId);
  });

  it("does not let a winner switch and a credit approval race the total below zero", async () => {
    const ctx = await setup(1000);
    const cheaper = await ctx.addQuote("Budget", 300);
    const credit = await ctx.mkCo(-500, "Large credit");
    const [switched, approved] = await Promise.all([
      ctx.patch({ winningQuoteId: cheaper }),
      ctx.decide(credit, "approved"),
    ]);
    // Either order is fine, but both cannot succeed: 300 - 500 is negative.
    expect([switched.status, approved.status].filter((s) => s === 200).length).toBeLessThanOrEqual(1);
    expect(await ctx.projectTotal()).toBeGreaterThanOrEqual(0);
  });
});

describe("Decision status update keeps a newer winning quote (local D1)", () => {
  beforeEach(() => resetRateLimitsForTest());

  it("moves a locked job to in_progress without restoring the winner read before the decision", async () => {
    const ctx = await setup(1000);
    const replacement = await ctx.addQuote("Replacement", 1200);
    const co = await ctx.mkCo(150, "Extra valve");

    // Simulate a winner change that lands after the decision route loaded the job
    // but before it updates the status: wrap the repo so the switch happens
    // right before the status update.
    const repo = ctx.repo as D1ScopeLockRepo & {
      markLockedJobInProgress: (jobId: string, updatedAt: string) => Promise<void>;
      updateJob: (job: unknown) => Promise<void>;
    };
    const originalMark = repo.markLockedJobInProgress.bind(repo);
    const originalUpdate = repo.updateJob.bind(repo);
    let switched = false;
    const switchWinner = async () => {
      if (switched) return;
      switched = true;
      await ctx.db.prepare("UPDATE jobs SET winning_quote_id = ? WHERE id = ?").bind(replacement, ctx.jobId).run();
    };
    repo.markLockedJobInProgress = async (jobId, updatedAt) => {
      await switchWinner();
      return originalMark(jobId, updatedAt);
    };
    repo.updateJob = async (job) => {
      await switchWinner();
      return originalUpdate(job);
    };

    const res = await ctx.decide(co, "approved", "ok");
    expect(res.status).toBe(200);
    expect(switched).toBe(true);
    const job = await ctx.repo.getJob(ctx.jobId);
    expect(job?.winningQuoteId).toBe(replacement);
    expect(job?.status).toBe("in_progress");
  });
});
