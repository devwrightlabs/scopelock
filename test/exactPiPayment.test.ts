import { memoryDenylist } from "./helpers/sessionDenylist.ts";
import { afterEach, beforeEach, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { handleFetch } from "../worker/app.ts";
import { D1ScopeLockRepo } from "../worker/db.ts";
import { resetRateLimitsForTest } from "../worker/shield.ts";
import { resetPegPayRateCacheForTest } from "../worker/pegpayRate.ts";
import type { WorkerEnv } from "../worker/routes.ts";
import type { Job, Quote } from "../shared/types.ts";
import { validateExactPi } from "../shared/piStorage.ts";
import { milestonePaymentPi, type FinalPayment } from "../shared/finalPayment.ts";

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

beforeEach(() => {
  resetRateLimitsForTest();
  resetPegPayRateCacheForTest();
});

async function fixture() {
  let rate = 0.05;
  const db = await openLocalD1();
  const repo = new D1ScopeLockRepo(db);
  const env: WorkerEnv = {
    SESSION_DENYLIST: memoryDenylist(),
    ALLOW_LOCAL_SANDBOX_AUTH: "true",
    PEGPAY: {
      fetch: async () => Response.json({ piUsdRate: rate }),
    },
  };
  const call = (path: string, init: RequestInit = {}) =>
    handleFetch(new Request("https://scopelock.test" + path, init), env, { repo });
  const login = await call("/api/auth/demo", { method: "POST", body: JSON.stringify({}) });
  const { sessionToken } = (await login.json()) as { sessionToken: string };
  const headers = { "Content-Type": "application/json", Authorization: "Bearer " + sessionToken };

  const created = await call("/api/jobs", {
    method: "POST",
    headers,
    body: JSON.stringify({ title: "Exact Pi job", domain: "home", category: "plumbing" }),
  });
  expect(created.status).toBe(201);
  const { job } = (await created.json()) as { job: Job };
  


  const post = (suffix: string, body: unknown) =>
    call("/api/jobs/" + job.id + suffix, { method: "POST", headers, body: JSON.stringify(body) });
  const quote = (body: Record<string, unknown>) => post("/quotes", { contractorName: "Pi Plumbing", contractorPiUsername: "pi_plumber", ...body });
  const payment = async () => {
    const res = await call("/api/jobs/" + job.id + "/final-payment", { headers });
    expect(res.status).toBe(200);
    return ((await res.json()) as { payment: FinalPayment }).payment;
  };
  const changeRate = (next: number) => {
    rate = next;
    resetPegPayRateCacheForTest();
  };
  return { db, repo, job, post, quote, payment, changeRate, call, headers };
}

it("accepts valid exact Pi and saves the submitted amount", async () => {
  const f = await fixture();
  const res = await f.quote({ totalAmount: 100, exactPi: 2000.01 });
  // 2000.01 Pi at 0.05 is just above the reference.
  expect(res.status).toBe(201);
  expect(((await res.json()) as { quote: Quote }).quote.piAmounts?.total.pi).toBe(2000.01);

  for (const exactPi of [1980, 2020]) {
    expect((await f.quote({ totalAmount: 100, exactPi })).status).toBe(201);
  }
  f.changeRate(0.05);
  expect((await f.quote({ totalAmount: 50000, exactPi: 1_000_000 })).status).toBe(201);
  expect((await f.quote({ rawText: "Installation parts: 0.01 Pi" })).status).toBe(201);
});

it("returns 422 and saves nothing for invalid exact Pi", async () => {
  const f = await fixture();
  for (const exactPi of [
    null, "2000", true, 0, -1, 2000.001, 1_000_001,
    1979.99, 2020.01,
  ]) {
    const res = await f.quote({ totalAmount: 100, exactPi });
    expect(res.status, String(exactPi)).toBe(422);
    expect(await res.json()).toMatchObject({ code: "invalid_exact_pi" });
  }
  const infinite = await f.call("/api/jobs/" + f.job.id + "/quotes", {
    method: "POST",
    headers: f.headers,
    body: '{"contractorName":"Pi Plumbing","totalAmount":100,"exactPi":1e999}',
  });
  expect(infinite.status).toBe(422);

  for (const rawText of [
    "Parts: 0 Pi",
    "Parts: -5 Pi",
    "Parts: 20.001 Pi",
    "Parts: 1000000.01 Pi",
    "Parts: Infinity Pi",
    "Parts: NaN Pi",
  ]) {
    expect((await f.quote({ rawText })).status, rawText).toBe(422);
  }
  expect((await f.quote({ exactPi: 20 })).status).toBe(422);

  // Validation uses the rate currently in use, not the previous cached rate.
  f.changeRate(0.1);
  expect((await f.quote({ totalAmount: 100, exactPi: 2000 })).status).toBe(422);
  expect((await f.quote({ totalAmount: 100, exactPi: 1000 })).status).toBe(201);

  const count = await f.db.prepare("SELECT COUNT(*) AS n FROM quotes WHERE job_id = ?").bind(f.job.id).first<{ n: number }>();
  expect(count?.n).toBe(1);
  for (const value of [NaN, Infinity, -Infinity]) {
    expect(validateExactPi(value, 100, 0.05)).not.toBeNull();
  }
});

it("charges the saved Pi after the live rate changes and labels change-order estimates", async () => {
  const f = await fixture();
  const saved = await f.quote({ totalAmount: 100, exactPi: 2000.25 });
  expect(saved.status).toBe(201);
  const { quote } = (await saved.json()) as { quote: Quote };

  f.changeRate(0.1);
  const first = await f.payment();
  expect(first.baseSource).toBe("stored");
  expect(first.piAmount).toBe(2000.25);
  expect(first.card?.piAmount).toBe(2000.25);
  expect(new URL(first.card!.piPayUri).searchParams.get("amount")).toBe("2000.25");
  expect(milestonePaymentPi(quote, [], { amountUsd: 100 }, 0.1).pi).toBe(2000.25);

  const coRes = await f.post("/change-orders", { description: "Extra valve", priceDelta: 10 });
  expect(coRes.status).toBe(201);
  const { changeOrder } = (await coRes.json()) as { changeOrder: { id: string } };
  const blocked = await f.call("/api/jobs/" + f.job.id + "/final-payment", { headers: f.headers });
  expect(blocked.status).toBe(409);
  expect((await f.post("/change-orders/" + changeOrder.id + "/decide", { decision: "approved" })).status).toBe(200);

  const withChange = await f.payment();
  expect(withChange.basePi).toBe(2000.25);
  expect(withChange.changeOrders).toEqual([
    expect.objectContaining({ label: "Change order " + withChange.changeOrders[0].coNumber + " (estimated at current rate)", pi: 100 }),
  ]);
  expect(withChange.piAmount).toBe(2100.25);
  expect(withChange.card?.piAmount).toBe(2100.25);

  const ms = await f.post("/milestones", { title: "Deposit", amountUsd: 25, contractorPiUsername: "pi_plumber" });
  expect(ms.status).toBe(201);
  const milestone = ((await ms.json()) as { milestone: { id: string } }).milestone;
  await f.db.prepare("UPDATE milestones SET status = 'confirmed_paid' WHERE id = ?").bind(milestone.id).run();
  const remaining = await f.payment();
  expect(remaining.paidPi).toBe(500.06);
  expect(remaining.piAmount).toBe(1600.19);
});

it("converts a legacy quote at the current rate only when no Pi was saved", async () => {
  const f = await fixture();
  const saved = await f.quote({ rawText: "Parts: $100" });
  const { quote } = (await saved.json()) as { quote: Quote };
  await f.db.prepare("UPDATE quotes SET line_items_json = ? WHERE id = ?")
    .bind(JSON.stringify(quote.lineItems), quote.id).run();
  f.changeRate(0.1);
  const payment = await f.payment();
  expect(payment.baseSource).toBe("current-rate");
  expect(payment.piAmount).toBe(1000);
});
