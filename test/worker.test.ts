import { memoryDenylist } from "./helpers/sessionDenylist.ts";
import { beforeEach, describe, expect, it } from "vitest";
import { handleFetch, PINET_CSP } from "../worker/app.ts";
import { MemoryScopeLockRepo } from "../worker/db.ts";
import { resetRateLimitsForTest } from "../worker/shield.ts";
import { resetPegPayRateCacheForTest } from "../worker/pegpayRate.ts";
import type { WorkerEnv } from "../worker/routes.ts";

describe("Worker CSP Security Headers & PiNet Framing", () => {
  it("sets strict PiNet frame-ancestors CSP, omits X-Frame-Options, and forbids unsafe-inline in script-src", async () => {
    const repo = new MemoryScopeLockRepo();
    const env: WorkerEnv = { SESSION_DENYLIST: memoryDenylist(), ALLOW_LOCAL_SANDBOX_AUTH: "true" };

    const res = await handleFetch(new Request("https://scopelock.test/api/health"), env, { repo });
    expect(res.status).toBe(200);

    const csp = res.headers.get("Content-Security-Policy") || "";
    expect(csp).toContain("frame-ancestors 'self' https://*.pinet.com https://*.minepi.com");
    expect(res.headers.get("X-Frame-Options")).toBeNull();

    const scriptSrcMatch = csp.match(/script-src[^;]+/);
    expect(scriptSrcMatch).not.toBeNull();
    expect(scriptSrcMatch![0]).not.toContain("unsafe-inline");
    expect(PINET_CSP).toContain("object-src 'none'");
  });
});

describe("Pi Auth /v2/me Verification & Production Guardrails", () => {
  beforeEach(() => resetRateLimitsForTest());

  it("verifies Pi accessToken against /v2/me and blocks demo sign-in when disabled", async () => {
    const repo = new MemoryScopeLockRepo();
    const prodEnv: WorkerEnv = { SESSION_DENYLIST: memoryDenylist(), ALLOW_LOCAL_SANDBOX_AUTH: "false", SESSION_SECRET: "test-secret" };

    // Demo login must be 403 in production
    const demoRes = await handleFetch(
      new Request("https://scopelock.test/api/auth/demo", { method: "POST", body: JSON.stringify({}) }),
      prodEnv,
      { repo }
    );
    expect(demoRes.status).toBe(403);

    // Mock /v2/me success
    const mockFetcher: typeof fetch = async (input) => {
      expect(String(input)).toContain("/v2/me");
      return new Response(JSON.stringify({ uid: "pi_uid_42", username: "pioneer_real" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    };

    const piRes = await handleFetch(
      new Request("https://scopelock.test/api/auth/pi", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ accessToken: "valid_pi_token" }),
      }),
      prodEnv,
      { repo, fetcher: mockFetcher }
    );
    expect(piRes.status).toBe(200);
    const data = (await piRes.json()) as { user: { username: string }; sessionToken: string };
    expect(data.user.username).toBe("pioneer_real");
    expect(data.sessionToken).toBeTruthy();

    // Mock /v2/me rejection
    const badFetcher: typeof fetch = async () => new Response("Unauthorized", { status: 401 });
    const badRes = await handleFetch(
      new Request("https://scopelock.test/api/auth/pi", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ accessToken: "bad_token" }),
      }),
      prodEnv,
      { repo, fetcher: badFetcher }
    );
    expect(badRes.status).toBe(401);
  });
});

describe("End-to-End Scope Versioning, Zero-Login Contractor Change Orders & PegPay Unlocks", () => {
  beforeEach(() => resetRateLimitsForTest());

  it("handles scope hash version bump, zero-login contractor CO submission, owner approve/decline, and link revocation", async () => {
    const repo = new MemoryScopeLockRepo();
    const env: WorkerEnv = { SESSION_DENYLIST: memoryDenylist(), ALLOW_LOCAL_SANDBOX_AUTH: "true", SESSION_SECRET: "test-secret" };

    // 1. Sign in
    const loginRes = await handleFetch(
      new Request("https://scopelock.test/api/auth/demo", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username: "owner_test" }),
      }),
      env,
      { repo }
    );
    const { sessionToken } = (await loginRes.json()) as { sessionToken: string };
    const authHeaders = {
      "Content-Type": "application/json",
      Authorization: "Bearer " + sessionToken,
    };

    // 2. Create job
    const createRes = await handleFetch(
      new Request("https://scopelock.test/api/jobs", {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          title: "Water Heater Replacement",
          domain: "home",
          category: "plumbing",
          propertyOrVehicle: "101 Main St",
        }),
      }),
      env,
      { repo }
    );
    expect(createRes.status).toBe(201);
    const { job } = (await createRes.json()) as { job: { id: string; scopeVersion: number; scopeHash: string; scope: Record<string, unknown> } };
    expect(job.scopeVersion).toBe(1);
    expect(job.scopeHash.length).toBe(64);

    // 3. Owner signs v1, then edits scope -> must bump to v2, change hash, and clear signature!
    await handleFetch(
      new Request("https://scopelock.test/api/jobs/" + job.id + "/scope/sign", {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ role: "owner", signerName: "Owner Test", scopeVersion: job.scopeVersion, scopeHash: job.scopeHash }),
      }),
      env,
      { repo }
    );

    const editRes = await handleFetch(
      new Request("https://scopelock.test/api/jobs/" + job.id + "/scope", {
        method: "PUT",
        headers: authHeaders,
        body: JSON.stringify({
          expectedScopeVersion: job.scopeVersion,
          expectedScopeHash: job.scopeHash,
          scope: {
            ...job.scope,
            included: ["50-gal Rheem tank", "City permit & inspection"],
          },
        }),
      }),
      env,
      { repo }
    );
    const editData = (await editRes.json()) as { job: { scopeVersion: number; scopeHash: string; ownerSignedName: string | null } };
    expect(editData.job.scopeVersion).toBe(2);
    expect(editData.job.scopeHash).not.toBe(job.scopeHash);
    expect(editData.job.ownerSignedName).toBeNull();

    // 4. Create hashed contractor link
    const linkRes = await handleFetch(
      new Request("https://scopelock.test/api/jobs/" + job.id + "/contractor-link", {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ contractorLabel: "Harborline Mechanical" }),
      }),
      env,
      { repo }
    );
    expect(linkRes.status).toBe(201);
    const { link } = (await linkRes.json()) as { link: { id: string; shareToken: string } };
    expect(link.shareToken.length).toBeGreaterThanOrEqual(32);

    // 5. Contractor opens zero-login portal & submits Change Order (NO auth header!)
    const portalGet = await handleFetch(
      new Request("https://scopelock.test/api/contractor/" + link.shareToken),
      env,
      { repo }
    );
    expect(portalGet.status).toBe(200);

    const coSubmit = await handleFetch(
      new Request("https://scopelock.test/api/contractor/" + link.shareToken + "/change-orders", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          proposerName: "Harborline",
          description: "Replace corroded expansion tank",
          reason: "Leaking at seam",
          priceDelta: 175,
        }),
      }),
      env,
      { repo }
    );
    expect(coSubmit.status).toBe(201);
    const { changeOrder } = (await coSubmit.json()) as { changeOrder: { id: string; coNumber: string; status: string } };
    expect(changeOrder.coNumber).toBe("CO-01");
    expect(changeOrder.status).toBe("pending");

    // 6. Owner approves CO-01; second decision attempt returns 409
    const approveRes = await handleFetch(
      new Request("https://scopelock.test/api/jobs/" + job.id + "/change-orders/" + changeOrder.id + "/decide", {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ decision: "approved", note: "Proceed" }),
      }),
      env,
      { repo }
    );
    expect(approveRes.status).toBe(200);

    const doubleDecide = await handleFetch(
      new Request("https://scopelock.test/api/jobs/" + job.id + "/change-orders/" + changeOrder.id + "/decide", {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ decision: "declined" }),
      }),
      env,
      { repo }
    );
    expect(doubleDecide.status).toBe(409);

    // 7. Revoke contractor link -> zero-login portal returns 404
    const revRes = await handleFetch(
      new Request("https://scopelock.test/api/jobs/" + job.id + "/contractor-link/" + link.id + "/revoke", {
        method: "POST",
        headers: authHeaders,
      }),
      env,
      { repo }
    );
    expect(revRes.status).toBe(200);

    const afterRevoke = await handleFetch(
      new Request("https://scopelock.test/api/contractor/" + link.shareToken),
      env,
      { repo }
    );
    expect(afterRevoke.status).toBe(404);

    // 8. PegPay Project Shield unlock
    const unlockRes = await handleFetch(
      new Request("https://scopelock.test/api/pegpay/unlock", {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ offerId: "project_shield", jobId: job.id }),
      }),
      env,
      { repo }
    );
    expect(unlockRes.status).toBe(200);
    const unlockData = (await unlockRes.json()) as { ok: boolean; piAmount: number };
    expect(unlockData.ok).toBe(true);
    expect(unlockData.piAmount).toBeGreaterThan(0);
  });
});

async function loginDemo(repo: MemoryScopeLockRepo, env: WorkerEnv, username: string): Promise<string> {
  const loginRes = await handleFetch(
    new Request("https://scopelock.test/api/auth/demo", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username }),
    }),
    env,
    { repo }
  );
  expect(loginRes.status).toBe(200);
  const data = (await loginRes.json()) as { sessionToken: string };
  return data.sessionToken;
}

describe("PegPay unlock billing rail (Ship Gate)", () => {
  beforeEach(() => {
    resetRateLimitsForTest();
    resetPegPayRateCacheForTest();
  });

  it("fails closed with 503 BILLING_RAIL_UNAVAILABLE when sandbox auth is off and PI_API_KEY is unset", async () => {
    const repo = new MemoryScopeLockRepo();
    const sandboxEnv: WorkerEnv = { SESSION_DENYLIST: memoryDenylist(), ALLOW_LOCAL_SANDBOX_AUTH: "true", SESSION_SECRET: "test-secret" };
    const token = await loginDemo(repo, sandboxEnv, "billing_user");

    const prodEnv: WorkerEnv = { SESSION_DENYLIST: memoryDenylist(), ALLOW_LOCAL_SANDBOX_AUTH: "false", SESSION_SECRET: "test-secret" };
    const res = await handleFetch(
      new Request("https://scopelock.test/api/pegpay/unlock", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer " + token },
        body: JSON.stringify({ offerId: "project_shield" }),
      }),
      prodEnv,
      { repo }
    );
    expect(res.status).toBe(503);
    const body = (await res.json()) as { error: string };
    expect(body.error).toBe("BILLING_RAIL_UNAVAILABLE");
  });

  it("verifies payment server-side via /v2/payments/:id and rejects mismatched or incomplete payments", async () => {
    const repo = new MemoryScopeLockRepo();
    const user = await repo.upsertUser("pi_uid_pay", "payer");
    const { createSessionToken } = await import("../worker/auth.ts");
    const token = await createSessionToken(user, "test-secret");
    const prodEnv: WorkerEnv = {
      ALLOW_LOCAL_SANDBOX_AUTH: "false",
      SESSION_SECRET: "test-secret",
      SESSION_DENYLIST: memoryDenylist(),
      PI_API_KEY: "test-pi-api-key",
      PEGPAY_PI_USD_RATE: "0.05",
    };
    const authHeaders = { "Content-Type": "application/json", Authorization: "Bearer " + token };

    const missing = await handleFetch(
      new Request("https://scopelock.test/api/pegpay/unlock", {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ offerId: "project_shield" }),
      }),
      prodEnv,
      { repo, fetcher: async () => new Response("{}", { status: 500 }) }
    );
    expect(missing.status).toBe(400);

    const okFetcher: typeof fetch = async (input, init) => {
      const url = String(input);
      if (url.includes("/v1/dashboard/price")) {
        return new Response(JSON.stringify({ piUsdRate: 0.05 }), { status: 200 });
      }
      expect(url).toContain("/v2/payments/");
      const authz = new Headers(init?.headers).get("Authorization");
      expect(authz).toBe("Key test-pi-api-key");
      if (url.includes("good_pay")) {
        return new Response(
          JSON.stringify({
            user_uid: "pi_uid_pay",
            amount: 1000,
            status: { transaction_verified: true, developer_completed: true, cancelled: false },
          }),
          { status: 200 }
        );
      }
      if (url.includes("wrong_user")) {
        return new Response(
          JSON.stringify({
            user_uid: "someone_else",
            amount: 1000,
            status: { transaction_verified: true, developer_completed: true },
          }),
          { status: 200 }
        );
      }
      if (url.includes("incomplete")) {
        return new Response(
          JSON.stringify({
            user_uid: "pi_uid_pay",
            amount: 1000,
            status: { transaction_verified: false, developer_completed: false },
          }),
          { status: 200 }
        );
      }
      if (url.includes("underpaid")) {
        return new Response(
          JSON.stringify({
            user_uid: "pi_uid_pay",
            amount: 1,
            status: { transaction_verified: true },
          }),
          { status: 200 }
        );
      }
      return new Response("not found", { status: 404 });
    };

    const good = await handleFetch(
      new Request("https://scopelock.test/api/pegpay/unlock", {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ offerId: "project_shield", paymentId: "good_pay" }),
      }),
      prodEnv,
      { repo, fetcher: okFetcher }
    );
    expect(good.status).toBe(200);
    const goodBody = (await good.json()) as { ok: boolean; pegpayPaymentId: string };
    expect(goodBody.ok).toBe(true);
    expect(goodBody.pegpayPaymentId).toBe("good_pay");

    const mismatch = await handleFetch(
      new Request("https://scopelock.test/api/pegpay/unlock", {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ offerId: "project_shield", paymentId: "wrong_user" }),
      }),
      prodEnv,
      { repo, fetcher: okFetcher }
    );
    expect(mismatch.status).toBe(403);

    const incomplete = await handleFetch(
      new Request("https://scopelock.test/api/pegpay/unlock", {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ offerId: "project_shield", paymentId: "incomplete" }),
      }),
      prodEnv,
      { repo, fetcher: okFetcher }
    );
    expect(incomplete.status).toBe(402);

    const underpaid = await handleFetch(
      new Request("https://scopelock.test/api/pegpay/unlock", {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ offerId: "pro_contractor", paymentId: "underpaid" }),
      }),
      prodEnv,
      { repo, fetcher: okFetcher }
    );
    expect(underpaid.status).toBe(402);
  });
});

describe("Live PegPay rate via service binding and fallback", () => {
  beforeEach(() => resetPegPayRateCacheForTest());

  it("quotes piUsdRate from the PEGPAY service binding", async () => {
    const repo = new MemoryScopeLockRepo();
    let called = "";
    const env: WorkerEnv = {
      PEGPAY_PI_USD_RATE: "0.05711",
      PEGPAY: {
        fetch: async (input: RequestInfo | URL) => {
          called = String(input);
          return new Response(JSON.stringify({ piUsdRate: 0.08 }), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          });
        },
      } as unknown as WorkerEnv["PEGPAY"],
    };
    const res = await handleFetch(new Request("https://scopelock.test/api/pegpay/quote"), env, { repo });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { piUsdRate: number; rateSource: string };
    expect(called).toBe("https://pegpay.internal/v1/dashboard/price");
    expect(body.piUsdRate).toBe(0.08);
    expect(body.rateSource).toBe("live-service");
  });

  it("falls back to configured rate when the service binding fails", async () => {
    const repo = new MemoryScopeLockRepo();
    const env: WorkerEnv = {
      PEGPAY_PI_USD_RATE: "0.05711",
      PEGPAY: {
        fetch: async () => {
          throw new Error("binding down");
        },
      } as unknown as WorkerEnv["PEGPAY"],
    };
    const res = await handleFetch(new Request("https://scopelock.test/api/pegpay/quote"), env, { repo });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { piUsdRate: number; rateSource: string };
    expect(body.piUsdRate).toBe(0.05711);
    expect(body.rateSource).toBe("fallback");
  });

  it("reads priceUsd from the public PegPay HTTP API and falls back on timeout/error", async () => {
    const repo = new MemoryScopeLockRepo();
    const env: WorkerEnv = {
      PEGPAY_API_URL: "https://pi-gateway-app.pages.dev",
      PEGPAY_PI_USD_RATE: "0.05711",
    };
    const liveFetcher: typeof fetch = async (input) => {
      expect(String(input)).toBe("https://pi-gateway-app.pages.dev/v1/dashboard/price");
      return new Response(JSON.stringify({ priceUsd: 0.061 }), { status: 200 });
    };
    const live = await handleFetch(new Request("https://scopelock.test/api/pegpay/quote"), env, {
      repo,
      fetcher: liveFetcher,
    });
    const liveBody = (await live.json()) as { piUsdRate: number; rateSource: string };
    expect(liveBody.piUsdRate).toBe(0.061);
    expect(liveBody.rateSource).toBe("live-http");

    resetPegPayRateCacheForTest();
    const failFetcher: typeof fetch = async () => {
      throw new Error("network down");
    };
    const fb = await handleFetch(new Request("https://scopelock.test/api/pegpay/quote"), env, {
      repo,
      fetcher: failFetcher,
    });
    const fbBody = (await fb.json()) as { piUsdRate: number; rateSource: string };
    expect(fbBody.piUsdRate).toBe(0.05711);
    expect(fbBody.rateSource).toBe("fallback");
  });
});

describe("Change-order credit larger than the project total", () => {
  beforeEach(() => resetRateLimitsForTest());

  it("refuses to approve a credit that would make the project total negative, but allows declining it", async () => {
    const repo = new MemoryScopeLockRepo();
    const env: WorkerEnv = { SESSION_DENYLIST: memoryDenylist(), ALLOW_LOCAL_SANDBOX_AUTH: "true" };
    const call = (path: string, init: RequestInit = {}) =>
      handleFetch(new Request("https://scopelock.test" + path, init), env, { repo });

    const loginRes = await call("/api/auth/demo", { method: "POST", body: JSON.stringify({}) });
    const { sessionToken } = (await loginRes.json()) as { sessionToken: string };
    const headers = { "Content-Type": "application/json", Authorization: "Bearer " + sessionToken };

    const createRes = await call("/api/jobs", {
      method: "POST",
      headers,
      body: JSON.stringify({ title: "Credit Job", domain: "home", category: "plumbing", propertyOrVehicle: "1 Main" }),
    });
    const { job } = (await createRes.json()) as { job: { id: string } };

    const quoteRes = await call("/api/jobs/" + job.id + "/quotes", {
      method: "POST",
      headers,
      body: JSON.stringify({ contractorName: "Ace", rawText: "Total 1000", totalAmount: 1000 }),
    });
    expect(quoteRes.status).toBe(201);
    const quoteBody = (await quoteRes.json()) as { quote: { id: string; totalAmount: number } };
    expect(quoteBody.quote.totalAmount).toBe(1000);
    const patch = await call("/api/jobs/" + job.id, {
      method: "PATCH",
      headers,
      body: JSON.stringify({ winningQuoteId: quoteBody.quote.id, status: "locked" }),
    });
    expect(patch.status).toBe(200);

    const mkCo = async (priceDelta: number) => {
      const res = await call("/api/jobs/" + job.id + "/change-orders", {
        method: "POST",
        headers,
        body: JSON.stringify({ description: "Credit adjustment", priceDelta }),
      });
      expect(res.status).toBe(201);
      return ((await res.json()) as { changeOrder: { id: string } }).changeOrder.id;
    };
    const decide = (id: string, decision: string) =>
      call("/api/jobs/" + job.id + "/change-orders/" + id + "/decide", {
        method: "POST",
        headers,
        body: JSON.stringify({ decision }),
      });

    const bigCredit = await mkCo(-1500);
    const blocked = await decide(bigCredit, "approved");
    expect(blocked.status).toBe(409);
    expect(((await blocked.json()) as { error: string }).error).toContain("larger than the current project total");
    const stillPending = await repo.getChangeOrder(bigCredit);
    expect(stillPending?.status).toBe("pending");

    const declined = await decide(bigCredit, "declined");
    expect(declined.status).toBe(200);

    const okCredit = await mkCo(-400);
    expect((await decide(okCredit, "approved")).status).toBe(200);
    // Current total is now 600, so a -700 credit must be refused.
    const second = await mkCo(-700);
    expect((await decide(second, "approved")).status).toBe(409);
    expect((await repo.getChangeOrder(second))?.status).toBe("pending");
  });
});
