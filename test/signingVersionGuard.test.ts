import { memoryDenylist } from "./helpers/sessionDenylist.ts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { handleFetch } from "../worker/app.ts";
import { D1ScopeLockRepo } from "../worker/db.ts";
import { resetRateLimitsForTest } from "../worker/shield.ts";
import type { WorkerEnv } from "../worker/routes.ts";
import type { ScopeDefinition } from "../shared/types.ts";

/**
 * Local D1 tests: a signature is recorded only for the scope version and hash the signer saw,
 * and scope edits only apply to the version the editor loaded (no duplicate version numbers).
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
  const env: WorkerEnv = { SESSION_DENYLIST: memoryDenylist(), ALLOW_LOCAL_SANDBOX_AUTH: "true" };
  const call = (path: string, init: RequestInit = {}) =>
    handleFetch(new Request("https://scopelock.test" + path, init), env, { repo });
  const loginRes = await call("/api/auth/demo", { method: "POST", body: JSON.stringify({}) });
  const { sessionToken } = (await loginRes.json()) as { sessionToken: string };
  const headers = { "Content-Type": "application/json", Authorization: "Bearer " + sessionToken };
  const createRes = await call("/api/jobs", {
    method: "POST",
    headers,
    body: JSON.stringify({ title: "Version Guard", domain: "home", category: "plumbing", propertyOrVehicle: "1 Main" }),
  });
  const { job } = (await createRes.json()) as { job: { id: string; scope: ScopeDefinition; scopeVersion: number; scopeHash: string } };
  const linkRes = await call("/api/jobs/" + job.id + "/contractor-link", {
    method: "POST",
    headers,
    body: JSON.stringify({ contractorLabel: "Ace" }),
  });
  expect(linkRes.status).toBe(201);
  const { link } = (await linkRes.json()) as { link: { shareToken: string } };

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
        "SELECT scope_version, scope_hash, status, owner_signed_name, contractor_signed_name FROM jobs WHERE id = ?"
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
  const edit = (summary: string, loaded: Partial<{ expectedScopeVersion: number; expectedScopeHash: string }>) =>
    call("/api/jobs/" + job.id + "/scope", {
      method: "PUT",
      headers,
      body: JSON.stringify({ scope: { ...job.scope, summary }, ...loaded }),
    });
  const editFrom = async (summary: string, loaded: Seen) =>
    edit(summary, { expectedScopeVersion: loaded.scopeVersion, expectedScopeHash: loaded.scopeHash });

  return { db, repo, call, headers, job, current, jobRow, versions, appSign, linkSign, edit, editFrom };
}

/** Run `change` once, right before the named repo method writes. */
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

describe("Signing after a scope edit (local D1)", () => {
  beforeEach(() => resetRateLimitsForTest());

  it("records an app signature and marks the matching version record when the seen version still matches", async () => {
    const ctx = await setup();
    const v1 = await ctx.current();
    expect((await ctx.appSign("owner", "Owner", v1)).status).toBe(200);
    expect((await ctx.appSign("contractor", "Contractor", v1)).status).toBe(200);
    const row = await ctx.jobRow();
    expect(row.owner_signed_name).toBe("Owner");
    expect(row.contractor_signed_name).toBe("Contractor");
    expect(row.status).toBe("locked");
    const vers = await ctx.versions();
    expect(vers).toHaveLength(1);
    expect(vers[0].owner_signed_name).toBe("Owner");
    expect(vers[0].contractor_signed_name).toBe("Contractor");
  });

  it("app route: rejects a signature for v1 after the scope was edited to v2, leaving v2 and both history records unsigned", async () => {
    const ctx = await setup();
    const seen = await ctx.current(); // signer opens the page on v1
    expect((await ctx.editFrom("Revised scope", seen)).status).toBe(200);
    const res = await ctx.appSign("owner", "Owner", seen);
    expect(res.status).toBe(409);
    const body = (await res.json()) as { code: string; error: string; scopeVersion: number };
    expect(body.code).toBe("scope_version_mismatch");
    expect(body.error).toMatch(/review the new scope/i);
    expect(body.scopeVersion).toBe(2);
    const row = await ctx.jobRow();
    expect(row.scope_version).toBe(2);
    expect(row.owner_signed_name).toBeNull();
    const vers = await ctx.versions();
    expect(vers.map((v) => v.version)).toEqual([1, 2]);
    expect(vers.every((v) => v.owner_signed_name === null && v.contractor_signed_name === null)).toBe(true);

    // After reviewing v2, signing v2 works and marks only the v2 record.
    const v2 = await ctx.current();
    expect((await ctx.appSign("owner", "Owner", v2)).status).toBe(200);
    const after = await ctx.versions();
    expect(after[0].owner_signed_name).toBeNull();
    expect(after[1].owner_signed_name).toBe("Owner");
  });

  it("app route: rejects a contractor-role signature for v1 after an edit", async () => {
    const ctx = await setup();
    const seen = await ctx.current();
    expect((await ctx.editFrom("Revised scope", seen)).status).toBe(200);
    expect((await ctx.appSign("contractor", "Contractor", seen)).status).toBe(409);
    expect((await ctx.jobRow()).contractor_signed_name).toBeNull();
    expect((await ctx.versions()).every((v) => v.contractor_signed_name === null)).toBe(true);
  });

  it("app route: rejects when the scope is edited between reading the request and writing the signature", async () => {
    const ctx = await setup();
    const seen = await ctx.current();
    const state = beforeWrite(ctx.repo, "recordScopeSignature", async () => {
      expect((await ctx.editFrom("Edited mid-sign", seen)).status).toBe(200);
    });
    const res = await ctx.appSign("contractor", "Contractor", seen);
    expect(state.fired).toBe(true);
    expect(res.status).toBe(409);
    expect((await ctx.jobRow()).contractor_signed_name).toBeNull();
    expect((await ctx.versions()).every((v) => v.contractor_signed_name === null)).toBe(true);
  });

  it("app route: rejects a signature that does not say which version was seen, or whose hash does not match", async () => {
    const ctx = await setup();
    const v1 = await ctx.current();
    expect((await ctx.appSign("owner", "Owner", {})).status).toBe(409);
    expect((await ctx.appSign("owner", "Owner", { scopeVersion: v1.scopeVersion, scopeHash: "0".repeat(64) })).status).toBe(409);
    expect((await ctx.jobRow()).owner_signed_name).toBeNull();
  });

  it("contractor link: rejects a signature for v1 after the scope was edited to v2", async () => {
    const ctx = await setup();
    const seen = await ctx.current();
    expect((await ctx.appSign("owner", "Owner", seen)).status).toBe(200);
    expect((await ctx.editFrom("Revised scope", seen)).status).toBe(200);
    const res = await ctx.linkSign("Ace Signer", seen);
    expect(res.status).toBe(409);
    const body = (await res.json()) as { code: string; error: string };
    expect(body.code).toBe("scope_version_mismatch");
    expect(body.error).toMatch(/review the new scope/i);
    const row = await ctx.jobRow();
    expect(row.scope_version).toBe(2);
    expect(row.contractor_signed_name).toBeNull();
    expect(row.status).not.toBe("locked");
    const vers = await ctx.versions();
    expect(vers.map((v) => v.version)).toEqual([1, 2]);
    expect(vers[0].contractor_signed_name).toBeNull();
    expect(vers[0].owner_signed_name).toBe("Owner"); // v1 history keeps the signature actually given on v1
    expect(vers[1].contractor_signed_name).toBeNull();
    expect(vers[1].owner_signed_name).toBeNull();
  });

  it("contractor link: rejects when the scope is edited between reading the request and writing the signature", async () => {
    const ctx = await setup();
    const seen = await ctx.current();
    const state = beforeWrite(ctx.repo, "recordScopeSignature", async () => {
      expect((await ctx.editFrom("Edited mid-sign", seen)).status).toBe(200);
    });
    const res = await ctx.linkSign("Ace Signer", seen);
    expect(state.fired).toBe(true);
    expect(res.status).toBe(409);
    expect((await ctx.jobRow()).contractor_signed_name).toBeNull();
    expect((await ctx.versions()).every((v) => v.contractor_signed_name === null)).toBe(true);
  });

  it("contractor link: records the signature on the matching version, and rejects a missing version", async () => {
    const ctx = await setup();
    const v1 = await ctx.current();
    expect((await ctx.linkSign("Ace Signer", {})).status).toBe(409);
    expect((await ctx.jobRow()).contractor_signed_name).toBeNull();
    expect((await ctx.linkSign("Ace Signer", v1)).status).toBe(200);
    expect((await ctx.jobRow()).contractor_signed_name).toBe("Ace Signer");
    expect((await ctx.versions())[0].contractor_signed_name).toBe("Ace Signer");
  });
});

describe("Concurrent scope edits (local D1)", () => {
  beforeEach(() => resetRateLimitsForTest());

  it("lets only one of two simultaneous edits from the same loaded version succeed", async () => {
    const ctx = await setup();
    const loaded = await ctx.current();
    const [a, b] = await Promise.all([ctx.editFrom("Edit A", loaded), ctx.editFrom("Edit B", loaded)]);
    const statuses = [a.status, b.status].sort();
    expect(statuses).toEqual([200, 409]);
    const loser = a.status === 409 ? a : b;
    expect(((await loser.json()) as { code: string }).code).toBe("scope_version_mismatch");
    expect((await ctx.jobRow()).scope_version).toBe(2);
    const vers = await ctx.versions();
    expect(vers.map((v) => v.version)).toEqual([1, 2]);
    const winner = a.status === 200 ? a : b;
    const saved = (await winner.json()) as { job: { scopeHash: string } };
    expect((await ctx.jobRow()).scope_hash).toBe(saved.job.scopeHash);
    expect(vers[1].scope_hash).toBe(saved.job.scopeHash);
  });

  it("rejects an edit saved from a version that another edit already replaced, then accepts it from the new version", async () => {
    const ctx = await setup();
    const loaded = await ctx.current();
    const state = beforeWrite(ctx.repo, "saveScopeRevision", async () => {
      expect((await ctx.editFrom("Other editor", loaded)).status).toBe(200);
    });
    const res = await ctx.editFrom("Stale editor", loaded);
    expect(state.fired).toBe(true);
    expect(res.status).toBe(409);
    expect((await ctx.versions()).map((v) => v.version)).toEqual([1, 2]);
    const v2 = await ctx.current();
    expect((await ctx.editFrom("Stale editor reloaded", v2)).status).toBe(200);
    expect((await ctx.versions()).map((v) => v.version)).toEqual([1, 2, 3]);
  });

  it("rejects an edit that does not say which version the editor loaded", async () => {
    const ctx = await setup();
    expect((await ctx.edit("No version", {})).status).toBe(409);
    expect((await ctx.jobRow()).scope_version).toBe(1);
    expect((await ctx.versions()).map((v) => v.version)).toEqual([1]);
  });
});
