import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { handleFetch } from "../worker/app.ts";
import { D1ScopeLockRepo } from "../worker/db.ts";
import { resetRateLimitsForTest } from "../worker/shield.ts";
import type { WorkerEnv } from "../worker/routes.ts";
import type { ScopeDefinition } from "../shared/types.ts";

/**
 * Local D1 tests: the signed snapshot covers the winning quote and its total, so changing the
 * winning quote requires a fresh signature, and old tabs that omit the version are told to reload.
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

type Db = Awaited<ReturnType<typeof openLocalD1>>;
type Seen = { scopeVersion: number; scopeHash: string };

async function setup() {
  const db: Db = await openLocalD1();
  const repo = new D1ScopeLockRepo(db);
  const env: WorkerEnv = { ALLOW_LOCAL_SANDBOX_AUTH: "true" };
  const call = (path: string, init: RequestInit = {}) =>
    handleFetch(new Request("https://scopelock.test" + path, init), env, { repo });
  const loginRes = await call("/api/auth/demo", { method: "POST", body: JSON.stringify({}) });
  const { sessionToken } = (await loginRes.json()) as { sessionToken: string };
  const headers = { "Content-Type": "application/json", Authorization: "Bearer " + sessionToken };
  const createRes = await call("/api/jobs", {
    method: "POST",
    headers,
    body: JSON.stringify({ title: "Signed Price", domain: "home", category: "plumbing", propertyOrVehicle: "1 Main" }),
  });
  const { job } = (await createRes.json()) as { job: { id: string; scope: ScopeDefinition } };
  const linkRes = await call("/api/jobs/" + job.id + "/contractor-link", {
    method: "POST",
    headers,
    body: JSON.stringify({ contractorLabel: "Ace" }),
  });
  expect(linkRes.status).toBe(201);
  const { link } = (await linkRes.json()) as { link: { shareToken: string } };

  const addQuote = async (contractorName: string, amount: number) => {
    const res = await call("/api/jobs/" + job.id + "/quotes", {
      method: "POST",
      headers,
      body: JSON.stringify({ contractorName, rawText: "Total " + amount, totalAmount: amount }),
    });
    expect(res.status).toBe(201);
    return ((await res.json()) as { quote: { id: string } }).quote.id;
  };
  const patch = (body: Record<string, unknown>) =>
    call("/api/jobs/" + job.id, { method: "PATCH", headers, body: JSON.stringify(body) });
  const delQuote = (id: string) => call("/api/jobs/" + job.id + "/quotes/" + id, { method: "DELETE", headers });
  const current = async (): Promise<Seen> => {
    const row = (await db
      .prepare("SELECT scope_version, scope_hash FROM jobs WHERE id = ?")
      .bind(job.id)
      .first<{ scope_version: number; scope_hash: string }>())!;
    return { scopeVersion: row.scope_version, scopeHash: row.scope_hash };
  };
  const jobRow = async () =>
    (await db
      .prepare(
        "SELECT scope_version, scope_hash, status, winning_quote_id, owner_signed_name, contractor_signed_name FROM jobs WHERE id = ?"
      )
      .bind(job.id)
      .first<Record<string, unknown>>())!;
  const versions = async () =>
    (
      await db
        .prepare(
          "SELECT version, scope_hash, owner_signed_name, contractor_signed_name FROM scope_versions WHERE job_id = ? ORDER BY version"
        )
        .bind(job.id)
        .all<Record<string, unknown>>()
    ).results;
  const appSign = (role: "owner" | "contractor", signerName: string, seen: Partial<Seen>) =>
    call("/api/jobs/" + job.id + "/scope/sign", {
      method: "POST",
      headers,
      body: JSON.stringify({ role, signerName, ...seen }),
    });
  const linkSign = (contractorName: string, seen: Partial<Seen>) =>
    call("/api/contractor/" + link.shareToken + "/sign-scope", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ contractorName, ...seen }),
    });
  const signBoth = async () => {
    const seen = await current();
    expect((await appSign("owner", "Owner", seen)).status).toBe(200);
    expect((await appSign("contractor", "Contractor", seen)).status).toBe(200);
    expect((await jobRow()).status).toBe("locked");
    return seen;
  };

  return { db, repo, call, headers, job, link, addQuote, patch, delQuote, current, jobRow, versions, appSign, linkSign, signBoth };
}

function beforeWrite<K extends keyof D1ScopeLockRepo>(repo: D1ScopeLockRepo, method: K, change: () => Promise<void>) {
  const target = repo as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>;
  const original = target[method as string].bind(repo);
  const state = { fired: false };
  target[method as string] = async (...args: unknown[]) => {
    if (!state.fired) {
      state.fired = true;
      await change();
    }
    return original(...args);
  };
  return state;
}

describe("Changed winning quote requires a new signature (local D1)", () => {
  beforeEach(() => resetRateLimitsForTest());

  it("changing the winner clears both signatures, unlocks the job, and keeps the old signed version in history", async () => {
    const ctx = await setup();
    const first = await ctx.addQuote("Ace", 1000);
    const second = await ctx.addQuote("Best", 1400);
    expect((await ctx.jobRow()).winning_quote_id).toBe(first);
    const signed = await ctx.signBoth();

    expect((await ctx.patch({ winningQuoteId: second })).status).toBe(200);
    const row = await ctx.jobRow();
    expect(row.winning_quote_id).toBe(second);
    expect(row.owner_signed_name).toBeNull();
    expect(row.contractor_signed_name).toBeNull();
    expect(row.status).toBe("quoting");
    expect(row.scope_version).toBe(signed.scopeVersion + 1);
    expect(row.scope_hash).not.toBe(signed.scopeHash);

    const vers = await ctx.versions();
    const old = vers.find((v) => v.version === signed.scopeVersion)!;
    expect(old.owner_signed_name).toBe("Owner");
    expect(old.contractor_signed_name).toBe("Contractor");
    const fresh = vers.find((v) => v.version === row.scope_version)!;
    expect(fresh.scope_hash).toBe(row.scope_hash);
    expect(fresh.owner_signed_name).toBeNull();
    expect(fresh.contractor_signed_name).toBeNull();
  });

  it("app route: a signature for the price seen before the winner changed is rejected", async () => {
    const ctx = await setup();
    await ctx.addQuote("Ace", 1000);
    const second = await ctx.addQuote("Best", 1400);
    expect((await ctx.appSign("owner", "Owner", await ctx.current())).status).toBe(200);
    const seen = await ctx.current();
    expect((await ctx.patch({ winningQuoteId: second })).status).toBe(200);

    const res = await ctx.appSign("contractor", "Contractor", seen);
    expect(res.status).toBe(409);
    expect(((await res.json()) as { code: string }).code).toBe("scope_version_mismatch");
    const row = await ctx.jobRow();
    expect(row.contractor_signed_name).toBeNull();
    expect(row.status).not.toBe("locked");

    // Signing the new snapshot works.
    const now = await ctx.current();
    expect((await ctx.appSign("owner", "Owner", now)).status).toBe(200);
    expect((await ctx.appSign("contractor", "Contractor", now)).status).toBe(200);
    expect((await ctx.jobRow()).status).toBe("locked");
  });

  it("contractor link: a signature for the price seen before the winner changed is rejected", async () => {
    const ctx = await setup();
    await ctx.addQuote("Ace", 1000);
    const second = await ctx.addQuote("Best", 1400);
    const seen = await ctx.signBoth();
    expect((await ctx.patch({ winningQuoteId: second })).status).toBe(200);
    const res = await ctx.linkSign("Ace Signer", seen);
    expect(res.status).toBe(409);
    expect((await ctx.jobRow()).contractor_signed_name).toBeNull();
  });

  it("contractor link: rejects a signature when the winner changes between reading the request and writing", async () => {
    const ctx = await setup();
    await ctx.addQuote("Ace", 1000);
    const second = await ctx.addQuote("Best", 1400);
    const seen = await ctx.current();
    const state = beforeWrite(ctx.repo, "recordScopeSignature", async () => {
      expect((await ctx.patch({ winningQuoteId: second })).status).toBe(200);
    });
    const res = await ctx.linkSign("Ace Signer", seen);
    expect(state.fired).toBe(true);
    expect(res.status).toBe(409);
    expect((await ctx.jobRow()).contractor_signed_name).toBeNull();
  });

  it("clearing the winner and deleting the winning quote both require a new signature", async () => {
    const ctx = await setup();
    const first = await ctx.addQuote("Ace", 1000);
    await ctx.signBoth();
    expect((await ctx.patch({ winningQuoteId: null })).status).toBe(200);
    let row = await ctx.jobRow();
    expect(row.winning_quote_id).toBeNull();
    expect(row.owner_signed_name).toBeNull();
    expect(row.contractor_signed_name).toBeNull();

    expect((await ctx.patch({ winningQuoteId: first })).status).toBe(200);
    await ctx.signBoth();
    const before = await ctx.current();
    expect((await ctx.delQuote(first)).status).toBe(200);
    row = await ctx.jobRow();
    expect(row.winning_quote_id).toBeNull();
    expect(row.owner_signed_name).toBeNull();
    expect(row.contractor_signed_name).toBeNull();
    expect(row.scope_version).toBe(before.scopeVersion + 1);
    expect((await ctx.linkSign("Ace Signer", before)).status).toBe(409);
  });

  it("setting the same winner again, or deleting a non-winning quote, keeps existing signatures", async () => {
    const ctx = await setup();
    const first = await ctx.addQuote("Ace", 1000);
    const other = await ctx.addQuote("Other", 900);
    const signed = await ctx.signBoth();
    expect((await ctx.patch({ winningQuoteId: first })).status).toBe(200);
    expect((await ctx.delQuote(other)).status).toBe(200);
    const row = await ctx.jobRow();
    expect(row.winning_quote_id).toBe(first);
    expect(row.owner_signed_name).toBe("Owner");
    expect(row.contractor_signed_name).toBe("Contractor");
    expect(row.status).toBe("locked");
    expect(row.scope_version).toBe(signed.scopeVersion);
    expect(row.scope_hash).toBe(signed.scopeHash);
  });

  it("existing signatures on a hash stored before this change stay valid until the winner changes", async () => {
    const ctx = await setup();
    const first = await ctx.addQuote("Ace", 1000);
    const second = await ctx.addQuote("Best", 1400);
    // Simulate a job signed by the previous live version: legacy hash, signatures recorded.
    const legacyHash = "a".repeat(64);
    await ctx.db
      .prepare(
        "UPDATE jobs SET scope_hash = ?, owner_signed_name = 'Owner', owner_signed_at = 'x', contractor_signed_name = 'Contractor', contractor_signed_at = 'x', status = 'locked' WHERE id = ?"
      )
      .bind(legacyHash, ctx.job.id)
      .run();
    await ctx.db
      .prepare("UPDATE scope_versions SET scope_hash = ?, owner_signed_name = 'Owner', contractor_signed_name = 'Contractor' WHERE job_id = ?")
      .bind(legacyHash, ctx.job.id)
      .run();
    let row = await ctx.jobRow();
    expect(row.owner_signed_name).toBe("Owner");
    expect(row.status).toBe("locked");
    // Re-selecting the same winner does not disturb the legacy signatures.
    expect((await ctx.patch({ winningQuoteId: first })).status).toBe(200);
    row = await ctx.jobRow();
    expect(row.scope_hash).toBe(legacyHash);
    expect(row.contractor_signed_name).toBe("Contractor");

    const seen = await ctx.current();
    expect((await ctx.patch({ winningQuoteId: second })).status).toBe(200);
    row = await ctx.jobRow();
    expect(row.owner_signed_name).toBeNull();
    expect(row.contractor_signed_name).toBeNull();
    expect(row.status).toBe("quoting");
    expect((await ctx.appSign("owner", "Owner", seen)).status).toBe(409);
    const vers = await ctx.versions();
    expect(vers[0].owner_signed_name).toBe("Owner");
  });

  it("the new hash covers the winning quote total", async () => {
    const ctx = await setup();
    await ctx.addQuote("Ace", 1000);
    const second = await ctx.addQuote("Best", 1400);
    expect((await ctx.patch({ winningQuoteId: second })).status).toBe(200);
    const row = await ctx.jobRow();
    const { sha256Hex } = await import("../worker/shield.ts");
    const expected = await sha256Hex(
      JSON.stringify({
        jobId: ctx.job.id,
        version: row.scope_version,
        scope: ctx.job.scope,
        winningQuoteId: second,
        winningQuoteTotal: 1400,
        winningContractorName: "Best",
        winningContractorPiUsername: "",
      })
    );
    // The stored scope may be normalized; compare against the stored scope JSON instead if needed.
    const storedScope = JSON.parse(
      ((await ctx.db.prepare("SELECT scope_json FROM jobs WHERE id = ?").bind(ctx.job.id).first<{ scope_json: string }>())!).scope_json
    ) as ScopeDefinition;
    const expectedStored = await sha256Hex(
      JSON.stringify({
        jobId: ctx.job.id,
        version: row.scope_version,
        scope: storedScope,
        winningQuoteId: second,
        winningQuoteTotal: 1400,
        winningContractorName: "Best",
        winningContractorPiUsername: "",
      })
    );
    expect([expected, expectedStored]).toContain(row.scope_hash);
  });
});

describe("Missing scope version tells old tabs to reload", () => {
  beforeEach(() => resetRateLimitsForTest());

  it("returns a reload message from the app sign, contractor link sign, and scope edit routes", async () => {
    const ctx = await setup();
    for (const res of [await ctx.appSign("owner", "Owner", {}), await ctx.linkSign("Ace", {})]) {
      expect(res.status).toBe(409);
      const body = (await res.json()) as { code: string; error: string };
      expect(body.code).toBe("scope_version_required");
      expect(body.error).toMatch(/reload/i);
    }
    const edit = await ctx.call("/api/jobs/" + ctx.job.id + "/scope", {
      method: "PUT",
      headers: ctx.headers,
      body: JSON.stringify({ scope: { ...ctx.job.scope, summary: "No version" } }),
    });
    expect(edit.status).toBe(409);
    const body = (await edit.json()) as { code: string; error: string };
    expect(body.code).toBe("scope_version_required");
    expect(body.error).toMatch(/reload/i);
    expect((await ctx.jobRow()).owner_signed_name).toBeNull();
  });
});
