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
import { formatStoredPi } from "../shared/currencyDisplay.ts";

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

it("stores exact Pi in existing D1 JSON columns and converts only legacy rows", async () => {
  const db = await openLocalD1();
  const repo = new D1ScopeLockRepo(db);
  let rate = 0.05711;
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
  expect(job.scope.piAllowances?.cap).toEqual({
    pi: Math.round((job.scope.allowanceCapUsd / rate) * 100) / 100,
    rateAt: expect.any(String),
    piUsdRate: 0.05711,
  });

  const add = async (rawText: string) => {
    const res = await call("/api/jobs/" + job.id + "/quotes", {
      method: "POST",
      headers,
      body: JSON.stringify({ contractorName: "Pi Plumbing", rawText }),
    });
    expect(res.status).toBe(201);
    return ((await res.json()) as { quote: Quote }).quote;
  };

  const exact = await add("Water heater parts: 30.11 Pi\nInstallation labor: 22.25 Pi\nTotal: 52.36 Pi");
  const row = await db.prepare("SELECT line_items_json FROM quotes WHERE id = ?").bind(exact.id).first<{ line_items_json: string }>();
  const stored = JSON.parse(row!.line_items_json) as {
    items: unknown[];
    piAmounts: { total: { pi: number; rateAt: string; piUsdRate: number } };
  };
  expect(stored.items).toHaveLength(2);
  expect(stored.piAmounts.total.pi).toBe(52.36);
  expect(stored.piAmounts.total.piUsdRate).toBe(0.05711);
  expect(Number.isNaN(Date.parse(stored.piAmounts.total.rateAt))).toBe(false);

  const reference = await add("Water heater parts: $100\nInstallation labor: $50");
  const referenceStored = await repo.getQuote(reference.id);
  expect(referenceStored?.piAmounts?.parts.pi).toBe(1751.01);
  expect(referenceStored?.piAmounts?.labor.pi).toBe(875.5);
  expect(referenceStored?.piAmounts?.total.pi).toBe(2626.51);

  const legacy = await add("Water heater parts: $100");
  const legacyItems = [{ description: "Water heater parts", category: "parts", amount: 100 }];
  await db.prepare("UPDATE quotes SET line_items_json = ? WHERE id = ?").bind(JSON.stringify(legacyItems), legacy.id).run();

  rate = 0.1;
  resetPegPayRateCacheForTest();
  const reread = (await repo.getQuote(exact.id))!;
  expect(formatStoredPi(reread.piAmounts?.total, reread.totalAmount, rate)).toBe("52.36 Pi");
  expect(formatStoredPi(reread.piAmounts?.total, reread.totalAmount, null)).toBe("52.36 Pi");
  expect(reread.lineItems.map((item) => item.piAmount?.pi)).toEqual([30.11, 22.25]);

  const old = (await repo.getQuote(legacy.id))!;
  expect(old.piAmounts).toBeUndefined();
  expect(old.lineItems).toEqual(legacyItems);
  expect(formatStoredPi(old.piAmounts?.total, old.totalAmount, rate)).toBe("1000.00 Pi");

  const patched = await call("/api/jobs/" + job.id + "/quotes/" + exact.id, {
    method: "PATCH",
    headers,
    body: JSON.stringify({ licenseNumber: "PLB-1" }),
  });
  expect(patched.status).toBe(200);
  expect((await repo.getQuote(exact.id))?.piAmounts?.total.pi).toBe(52.36);

  let current = (await repo.getJob(job.id))!;
  const edited = await call("/api/jobs/" + job.id + "/scope", {
    method: "PUT",
    headers,
    body: JSON.stringify({
      expectedScopeVersion: current.scopeVersion,
      expectedScopeHash: current.scopeHash,
      scope: {
        ...current.scope,
        allowanceUsedUsd: current.scope.allowanceUsedUsd + 10,
        piAllowances: { cap: { pi: 999999, rateAt: "client", piUsdRate: 1 } },
      },
    }),
  });
  expect(edited.status).toBe(200);
  current = (await repo.getJob(job.id))!;
  expect(current.scope.piAllowances?.cap).toEqual(job.scope.piAllowances?.cap);
  expect(current.scope.piAllowances?.used?.pi).toBe(Math.round(current.scope.allowanceUsedUsd * 10 * 100) / 100);
  expect(current.scope.piAllowances?.used?.piUsdRate).toBe(0.1);
});
