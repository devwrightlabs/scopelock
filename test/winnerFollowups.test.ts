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

/**
 * Local D1 tests for the PR #9 follow-ups: the signed hash covers the winning contractor's name and
 * Pi username, deleting the winning quote and starting the new version is atomic, completed jobs keep
 * their winner, in-progress jobs need new signatures before payment, and a winner change that loses
 * every retry returns 409.
 */

type Ctx = Awaited<ReturnType<typeof setup>>;

const quotePatch = (ctx: Ctx, id: string, body: Record<string, unknown>) =>
  ctx.call("/api/jobs/" + ctx.job.id + "/quotes/" + id, { method: "PATCH", headers: ctx.headers, body: JSON.stringify(body) });
const setStatus = (ctx: Ctx, status: string) =>
  ctx.db.prepare("UPDATE jobs SET status = ? WHERE id = ?").bind(status, ctx.job.id).run();
const quoteRow = (ctx: Ctx, id: string) =>
  ctx.db.prepare("SELECT contractor_name, contractor_pi_username FROM quotes WHERE id = ?").bind(id).first<Record<string, unknown>>();
const addMilestone = async (ctx: Ctx) => {
  const res = await ctx.call("/api/jobs/" + ctx.job.id + "/milestones", {
    method: "POST",
    headers: ctx.headers,
    body: JSON.stringify({ title: "Final Payment", amountUsd: 500, contractorPiUsername: "ace_pi" }),
  });
  expect(res.status).toBe(201);
  return ((await res.json()) as { milestone: { id: string } }).milestone.id;
};
const confirmMilestone = (ctx: Ctx, id: string) =>
  ctx.call("/api/jobs/" + ctx.job.id + "/milestones/" + id + "/confirm", {
    method: "POST",
    headers: ctx.headers,
    body: JSON.stringify({ receiptTxid: "tx-1" }),
  });
const milestoneStatus = async (ctx: Ctx, id: string) =>
  (await ctx.db.prepare("SELECT status FROM milestones WHERE id = ?").bind(id).first<{ status: string }>())!.status;

async function expectedHash(ctx: Ctx, winner: { id: string; total: number; name: string; pi: string } | null) {
  const { sha256Hex } = await import("../worker/shield.ts");
  const row = (await ctx.db.prepare("SELECT scope_version, scope_json FROM jobs WHERE id = ?").bind(ctx.job.id).first<{ scope_version: number; scope_json: string }>())!;
  return sha256Hex(
    JSON.stringify({
      jobId: ctx.job.id,
      version: row.scope_version,
      scope: JSON.parse(row.scope_json),
      winningQuoteId: winner ? winner.id : null,
      winningQuoteTotal: winner ? winner.total : null,
      winningContractorName: winner ? winner.name : null,
      winningContractorPiUsername: winner ? winner.pi : null,
    })
  );
}

describe("Winning contractor identity is covered by the signature (local D1)", () => {
  beforeEach(() => resetRateLimitsForTest());

  it("changing the winning contractor's Pi username clears signatures and starts a new unsigned version", async () => {
    const ctx = await setup();
    const first = await ctx.addQuote("Ace", 1000);
    const signed = await ctx.signBoth();
    expect((await quotePatch(ctx, first, { contractorPiUsername: "@ace_new_wallet" })).status).toBe(200);
    const row = await ctx.jobRow();
    expect(row.owner_signed_name).toBeNull();
    expect(row.contractor_signed_name).toBeNull();
    expect(row.status).toBe("quoting");
    expect(row.scope_version).toBe(signed.scopeVersion + 1);
    expect(row.scope_hash).toBe(await expectedHash(ctx, { id: first, total: 1000, name: "Ace", pi: "ace_new_wallet" }));
    expect((await quoteRow(ctx, first))!.contractor_pi_username).toBe("ace_new_wallet");
    const vers = await ctx.versions();
    expect(vers.find((v) => v.version === signed.scopeVersion)!.owner_signed_name).toBe("Owner");
    expect((await ctx.appSign("owner", "Owner", signed)).status).toBe(409);
  });

  it("changing the winning contractor's name clears signatures", async () => {
    const ctx = await setup();
    const first = await ctx.addQuote("Ace", 1000);
    const signed = await ctx.signBoth();
    expect((await quotePatch(ctx, first, { contractorName: "Ace Plumbing LLC" })).status).toBe(200);
    const row = await ctx.jobRow();
    expect(row.owner_signed_name).toBeNull();
    expect(row.contractor_signed_name).toBeNull();
    expect(row.scope_version).toBe(signed.scopeVersion + 1);
    expect(row.scope_hash).toBe(await expectedHash(ctx, { id: first, total: 1000, name: "Ace Plumbing LLC", pi: "" }));
  });

  it("saving the same identity, license details, or a non-winning quote's identity keeps signatures", async () => {
    const ctx = await setup();
    const first = await ctx.addQuote("Ace", 1000);
    const other = await ctx.addQuote("Other", 900);
    const signed = await ctx.signBoth();
    expect((await quotePatch(ctx, first, { contractorName: "Ace", contractorPiUsername: "", licenseNumber: "L-1" })).status).toBe(200);
    expect((await quotePatch(ctx, other, { contractorPiUsername: "other_wallet", contractorName: "Other Co" })).status).toBe(200);
    const row = await ctx.jobRow();
    expect(row.owner_signed_name).toBe("Owner");
    expect(row.contractor_signed_name).toBe("Contractor");
    expect(row.status).toBe("locked");
    expect(row.scope_version).toBe(signed.scopeVersion);
    expect(row.scope_hash).toBe(signed.scopeHash);
  });

  it("two winning quotes that differ only by contractor identity get different hashes", async () => {
    const ctx = await setup();
    const first = await ctx.addQuote("Ace", 1000);
    await quotePatch(ctx, first, { contractorPiUsername: "wallet_a" });
    const a = (await ctx.current()).scopeHash;
    await quotePatch(ctx, first, { contractorPiUsername: "wallet_b" });
    const b = (await ctx.current()).scopeHash;
    expect(a).not.toBe(b);
  });

  it("signatures on a PR #9 hash stay valid: the hash is upgraded in place without clearing them", async () => {
    const ctx = await setup();
    const first = await ctx.addQuote("Ace", 1000);
    await ctx.signBoth();
    const { sha256Hex } = await import("../worker/shield.ts");
    const cur = (await ctx.db.prepare("SELECT scope_version, scope_json FROM jobs WHERE id = ?").bind(ctx.job.id).first<{ scope_version: number; scope_json: string }>())!;
    const pr9Hash = await sha256Hex(
      JSON.stringify({ jobId: ctx.job.id, version: cur.scope_version, scope: JSON.parse(cur.scope_json), winningQuoteId: first, winningQuoteTotal: 1000 })
    );
    await ctx.db.prepare("UPDATE jobs SET scope_hash = ? WHERE id = ?").bind(pr9Hash, ctx.job.id).run();
    await ctx.db.prepare("UPDATE scope_versions SET scope_hash = ? WHERE job_id = ? AND version = ?").bind(pr9Hash, ctx.job.id, cur.scope_version).run();

    // Re-selecting the same winner upgrades the stored hash but keeps the signatures.
    expect((await ctx.patch({ winningQuoteId: first })).status).toBe(200);
    const row = await ctx.jobRow();
    expect(row.scope_hash).toBe(await expectedHash(ctx, { id: first, total: 1000, name: "Ace", pi: "" }));
    expect(row.scope_hash).not.toBe(pr9Hash);
    expect(row.owner_signed_name).toBe("Owner");
    expect(row.contractor_signed_name).toBe("Contractor");
    expect(row.status).toBe("locked");
    expect(row.scope_version).toBe(cur.scope_version);
    const vers = await ctx.versions();
    expect(vers.find((v) => v.version === cur.scope_version)!.scope_hash).toBe(row.scope_hash);

    // After the upgrade, changing the Pi username still requires new signatures.
    expect((await quotePatch(ctx, first, { contractorPiUsername: "wallet_c" })).status).toBe(200);
    expect((await ctx.jobRow()).owner_signed_name).toBeNull();
  });

  it("refuses to change the winning contractor identity on a completed job", async () => {
    const ctx = await setup();
    const first = await ctx.addQuote("Ace", 1000);
    await ctx.signBoth();
    await setStatus(ctx, "completed");
    const res = await quotePatch(ctx, first, { contractorPiUsername: "someone_else" });
    expect(res.status).toBe(409);
    expect((await quoteRow(ctx, first))!.contractor_pi_username).toBe("");
    expect((await ctx.jobRow()).owner_signed_name).toBe("Owner");
  });
});

describe("Deleting the winning quote is atomic with the new version (local D1)", () => {
  beforeEach(() => resetRateLimitsForTest());

  it("deletes the winning quote, clears signatures, and records the new unsigned version", async () => {
    const ctx = await setup();
    const first = await ctx.addQuote("Ace", 1000);
    const signed = await ctx.signBoth();
    expect((await ctx.delQuote(first)).status).toBe(200);
    const row = await ctx.jobRow();
    expect(row.winning_quote_id).toBeNull();
    expect(row.owner_signed_name).toBeNull();
    expect(row.scope_version).toBe(signed.scopeVersion + 1);
    expect(row.scope_hash).toBe(await expectedHash(ctx, null));
    const vers = await ctx.versions();
    expect(vers.find((v) => v.version === row.scope_version)!.scope_hash).toBe(row.scope_hash);
    expect(vers.find((v) => v.version === signed.scopeVersion)!.owner_signed_name).toBe("Owner");
  });

  it("keeps the winning quote and its signatures when the new version cannot be written", async () => {
    const ctx = await setup();
    const first = await ctx.addQuote("Ace", 1000);
    const signed = await ctx.signBoth();
    await ctx.db.prepare("CREATE TRIGGER fail_version BEFORE INSERT ON scope_versions BEGIN SELECT RAISE(ABORT, 'forced failure'); END").run();
    const res = await ctx.delQuote(first);
    expect(res.status).toBe(500);
    expect(await ctx.repo.getQuote(first)).not.toBeNull();
    const row = await ctx.jobRow();
    expect(row.winning_quote_id).toBe(first);
    expect(row.owner_signed_name).toBe("Owner");
    expect(row.contractor_signed_name).toBe("Contractor");
    expect(row.scope_version).toBe(signed.scopeVersion);
    expect(row.status).toBe("locked");
  });

  it("refuses to delete the winning quote on a completed job", async () => {
    const ctx = await setup();
    const first = await ctx.addQuote("Ace", 1000);
    await ctx.signBoth();
    await setStatus(ctx, "completed");
    const res = await ctx.delQuote(first);
    expect(res.status).toBe(409);
    expect(await ctx.repo.getQuote(first)).not.toBeNull();
    expect((await ctx.jobRow()).winning_quote_id).toBe(first);
  });
});

describe("Winner changes on in-progress and completed jobs (local D1)", () => {
  beforeEach(() => resetRateLimitsForTest());

  it("blocks changing or clearing the winner on a completed job", async () => {
    const ctx = await setup();
    const first = await ctx.addQuote("Ace", 1000);
    const second = await ctx.addQuote("Best", 1400);
    await ctx.signBoth();
    await setStatus(ctx, "completed");
    for (const winningQuoteId of [second, null]) {
      const res = await ctx.patch({ winningQuoteId });
      expect(res.status).toBe(409);
      expect(((await res.json()) as { code: string }).code).toBe("completed_job_winner_locked");
    }
    const row = await ctx.jobRow();
    expect(row.winning_quote_id).toBe(first);
    expect(row.status).toBe("completed");
    expect(row.owner_signed_name).toBe("Owner");
  });

  it("in-progress job: winner change keeps in_progress, clears signatures, and blocks payment until both sign again", async () => {
    const ctx = await setup();
    await ctx.addQuote("Ace", 1000);
    const second = await ctx.addQuote("Best", 1400);
    await ctx.signBoth();
    await setStatus(ctx, "in_progress");
    const ms = await addMilestone(ctx);

    expect((await ctx.patch({ winningQuoteId: second })).status).toBe(200);
    let row = await ctx.jobRow();
    expect(row.status).toBe("in_progress");
    expect(row.winning_quote_id).toBe(second);
    expect(row.owner_signed_name).toBeNull();

    const blocked = await confirmMilestone(ctx, ms);
    expect(blocked.status).toBe(409);
    expect(((await blocked.json()) as { code: string }).code).toBe("signatures_required");
    expect(await milestoneStatus(ctx, ms)).toBe("requested");
    expect((await ctx.patch({ status: "completed" })).status).toBe(409);
    expect((await ctx.jobRow()).status).toBe("in_progress");

    // One signature is not enough.
    expect((await ctx.appSign("owner", "Owner", await ctx.current())).status).toBe(200);
    expect((await confirmMilestone(ctx, ms)).status).toBe(409);

    expect((await ctx.appSign("contractor", "Contractor", await ctx.current())).status).toBe(200);
    row = await ctx.jobRow();
    expect(row.owner_signed_name).toBe("Owner");
    expect(row.contractor_signed_name).toBe("Contractor");
    expect((await confirmMilestone(ctx, ms)).status).toBe(200);
    expect(await milestoneStatus(ctx, ms)).toBe("confirmed_paid");
    expect((await ctx.patch({ status: "completed" })).status).toBe(200);
    expect((await ctx.jobRow()).status).toBe("completed");
  });

  it("in-progress job: deleting the winning quote also blocks payment until both sign again", async () => {
    const ctx = await setup();
    const first = await ctx.addQuote("Ace", 1000);
    await ctx.signBoth();
    await setStatus(ctx, "in_progress");
    const ms = await addMilestone(ctx);
    expect((await ctx.delQuote(first)).status).toBe(200);
    expect((await ctx.jobRow()).status).toBe("in_progress");
    expect((await confirmMilestone(ctx, ms)).status).toBe(409);
  });
});

describe("Winner change that cannot be applied returns 409 (local D1)", () => {
  beforeEach(() => resetRateLimitsForTest());

  it("returns 409 instead of 200 when every retry loses a race", async () => {
    const ctx = await setup();
    await ctx.addQuote("Ace", 1000);
    const second = await ctx.addQuote("Best", 1400);
    const target = ctx.repo as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>;
    let calls = 0;
    target.changeWinningQuoteWithSnapshot = async () => {
      calls++;
      return "stale";
    };
    const res = await ctx.patch({ winningQuoteId: second });
    expect(calls).toBe(5);
    expect(res.status).toBe(409);
    expect(((await res.json()) as { code: string }).code).toBe("winning_quote_change_conflict");
  });
});
