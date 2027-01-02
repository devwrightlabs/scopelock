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
 * Local D1 (Miniflare/workerd SQLite) tests that older whole-job saves no longer
 * overwrite a newer winning quote or status when requests overlap.
 * Each race is forced by changing the stored job right before the route writes.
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

async function setup(opts: { lock?: boolean; totalAmount?: number } = {}) {
  const lock = opts.lock ?? true;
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
    body: JSON.stringify({ title: "Column Job", domain: "home", category: "plumbing", propertyOrVehicle: "1 Main" }),
  });
  const { job } = (await createRes.json()) as { job: { id: string; scope: ScopeDefinition } };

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
  // Sign and edit as the app does: send the scope version and hash currently stored (what the page shows).
  const currentScope = async () =>
    (await db.prepare("SELECT scope_version, scope_hash FROM jobs WHERE id = ?").bind(job.id).first<{ scope_version: number; scope_hash: string }>())!;
  const sign = async (role: "owner" | "contractor", signerName: string) => {
    const cur = await currentScope();
    return call("/api/jobs/" + job.id + "/scope/sign", {
      method: "POST",
      headers,
      body: JSON.stringify({ role, signerName, scopeVersion: cur.scope_version, scopeHash: cur.scope_hash }),
    });
  };
  const editScope = async (scope: ScopeDefinition) => {
    const cur = await currentScope();
    return call("/api/jobs/" + job.id + "/scope", {
      method: "PUT",
      headers,
      body: JSON.stringify({ scope, expectedScopeVersion: cur.scope_version, expectedScopeHash: cur.scope_hash }),
    });
  };
  const mkCo = async (priceDelta: number, description = "Adjustment") => {
    const res = await call("/api/jobs/" + job.id + "/change-orders", {
      method: "POST",
      headers,
      body: JSON.stringify({ description, priceDelta }),
    });
    expect(res.status).toBe(201);
    return ((await res.json()) as { changeOrder: { id: string } }).changeOrder.id;
  };
  const decide = (id: string, decision: string) =>
    call("/api/jobs/" + job.id + "/change-orders/" + id + "/decide", {
      method: "POST",
      headers,
      body: JSON.stringify({ decision, note: "" }),
    });

  let quoteId = "";
  if (lock) {
    quoteId = await addQuote("Ace", opts.totalAmount ?? 1000);
    expect((await patch({ winningQuoteId: quoteId, status: "locked" })).status).toBe(200);
  }

  const stored = async () => {
    const row = await db
      .prepare("SELECT status, winning_quote_id, shield_unlocked, owner_signed_name, contractor_signed_name, scope_version FROM jobs WHERE id = ?")
      .bind(job.id)
      .first<Record<string, unknown>>();
    return row!;
  };

  return { db, repo, call, headers, jobId: job.id, scope: job.scope, currentScope, quoteId, addQuote, patch, delQuote, sign, editScope, mkCo, decide, stored };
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

describe("Quote deletion keeps a newer winner and status (local D1)", () => {
  beforeEach(() => resetRateLimitsForTest());

  it("clears the winner when the deleted quote is still the recorded winner", async () => {
    const ctx = await setup();
    expect((await ctx.delQuote(ctx.quoteId)).status).toBe(200);
    const row = await ctx.stored();
    expect(row.winning_quote_id).toBeNull();
    // Clearing the agreed winner clears signatures, so a locked job returns to quoting for fresh sign-off.
    expect(row.status).toBe("quoting");
  });

  it("does not restore the old status when the status changes while the winning quote is deleted", async () => {
    const ctx = await setup();
    const state = beforeWrite(ctx.repo, "changeWinningQuoteWithSnapshot", async () => {
      await ctx.db.prepare("UPDATE jobs SET status = 'in_progress' WHERE id = ?").bind(ctx.jobId).run();
    });
    // Also catch the old whole-job save if it were still used.
    beforeWrite(ctx.repo, "updateJob", async () => {
      await ctx.db.prepare("UPDATE jobs SET status = 'in_progress' WHERE id = ?").bind(ctx.jobId).run();
    });
    expect((await ctx.delQuote(ctx.quoteId)).status).toBe(200);
    const row = await ctx.stored();
    expect(row.status).toBe("in_progress");
    expect(row.winning_quote_id).toBeNull();
    expect(state.fired).toBe(true);
  });

  it("does not clear a newer winner chosen while a non-winning quote is deleted", async () => {
    const ctx = await setup();
    const other = await ctx.addQuote("Other", 900);
    const replacement = await ctx.addQuote("Replacement", 1100);
    // The delete route read the job while "other" was the winner; the winner then moved on.
    await ctx.db.prepare("UPDATE jobs SET winning_quote_id = ? WHERE id = ?").bind(other, ctx.jobId).run();
    const stale = beforeWrite(ctx.repo, "updateJob", async () => {});
    const change = beforeWrite(ctx.repo, "changeWinningQuoteWithSnapshot", async () => {
      await ctx.db.prepare("UPDATE jobs SET winning_quote_id = ? WHERE id = ?").bind(replacement, ctx.jobId).run();
    });
    expect((await ctx.delQuote(other)).status).toBe(200);
    expect(await ctx.repo.getQuote(other)).toBeNull();
    const row = await ctx.stored();
    expect(row.winning_quote_id).toBe(replacement);
    expect(change.fired || stale.fired).toBe(true);
  });

  it("still blocks deleting the winning quote when approved credits would leave a negative total", async () => {
    const ctx = await setup();
    const credit = await ctx.mkCo(-400, "Approved credit");
    expect((await ctx.decide(credit, "approved")).status).toBe(200);
    const res = await ctx.delQuote(ctx.quoteId);
    expect(res.status).toBe(409);
    expect(((await res.json()) as { code?: string }).code).toBe("winning_quote_delete_negative_total");
    expect((await ctx.stored()).winning_quote_id).toBe(ctx.quoteId);
  });
});

describe("First quote races (local D1)", () => {
  beforeEach(() => resetRateLimitsForTest());

  it("makes the first quote the winner and leaves the status alone", async () => {
    const ctx = await setup({ lock: false });
    const first = await ctx.addQuote("Ace", 1000);
    const row = await ctx.stored();
    expect(row.winning_quote_id).toBe(first);
    expect(row.status).toBe("quoting");
  });

  it("does not replace a winner recorded after the first-quote request read the job", async () => {
    const ctx = await setup({ lock: false });
    const chosen = await ctx.addQuote("Chosen", 800);
    expect((await ctx.patch({ winningQuoteId: null })).status).toBe(200);
    expect((await ctx.stored()).winning_quote_id).toBeNull();

    const inject = async () => {
      await ctx.db.prepare("UPDATE jobs SET winning_quote_id = ?, status = 'locked' WHERE id = ?").bind(chosen, ctx.jobId).run();
    };
    const a = beforeWrite(ctx.repo, "changeWinningQuoteWithSnapshot", inject);
    const b = beforeWrite(ctx.repo, "updateJob", inject);
    const late = await ctx.addQuote("Late", 700);
    expect(a.fired || b.fired).toBe(true);
    const row = await ctx.stored();
    expect(row.winning_quote_id).toBe(chosen);
    expect(row.winning_quote_id).not.toBe(late);
    expect(row.status).toBe("locked");
  });

  it("does not restore a stale status when the status changes before the first quote records the winner", async () => {
    const ctx = await setup({ lock: false });
    const inject = async () => {
      await ctx.db.prepare("UPDATE jobs SET status = 'in_progress' WHERE id = ?").bind(ctx.jobId).run();
    };
    const a = beforeWrite(ctx.repo, "changeWinningQuoteWithSnapshot", inject);
    const b = beforeWrite(ctx.repo, "updateJob", inject);
    const first = await ctx.addQuote("Ace", 1000);
    expect(a.fired || b.fired).toBe(true);
    const row = await ctx.stored();
    expect(row.status).toBe("in_progress");
    expect(row.winning_quote_id).toBe(first);
  });

  it("records exactly one winner when two first quotes arrive together", async () => {
    const ctx = await setup({ lock: false });
    const add = (name: string, amount: number) =>
      ctx.call("/api/jobs/" + ctx.jobId + "/quotes", {
        method: "POST",
        headers: ctx.headers,
        body: JSON.stringify({ contractorName: name, rawText: "Total " + amount, totalAmount: amount }),
      });
    const [a, b] = await Promise.all([add("Ace", 1000), add("Bolt", 950)]);
    expect(a.status).toBe(201);
    expect(b.status).toBe(201);
    const quotes = await ctx.repo.listQuotes(ctx.jobId);
    expect(quotes).toHaveLength(2);
    const row = await ctx.stored();
    expect(quotes.map((q) => q.id)).toContain(row.winning_quote_id);
  });
});

describe("Signing, scope edits, and shield unlock keep newer winners (local D1)", () => {
  beforeEach(() => resetRateLimitsForTest());

  it("owner signing keeps a winner and status saved after the sign request read the job", async () => {
    const ctx = await setup();
    const replacement = await ctx.addQuote("Replacement", 1200);
    const inject = async () => {
      await ctx.db.prepare("UPDATE jobs SET winning_quote_id = ? WHERE id = ?").bind(replacement, ctx.jobId).run();
    };
    const a = beforeWrite(ctx.repo, "recordScopeSignature", inject);
    const b = beforeWrite(ctx.repo, "updateJob", inject);
    const res = await ctx.sign("owner", "Owner");
    expect(res.status).toBe(200);
    expect(a.fired || b.fired).toBe(true);
    const row = await ctx.stored();
    expect(row.winning_quote_id).toBe(replacement);
    expect(row.owner_signed_name).toBe("Owner");
    expect(((await res.json()) as { job: { winningQuoteId: string } }).job.winningQuoteId).toBe(replacement);
  });

  it("keeps both signatures and locks when owner and contractor sign at the same time", async () => {
    const ctx = await setup({ lock: false });
    await ctx.addQuote("Ace", 1000);
    const [owner, contractor] = await Promise.all([ctx.sign("owner", "Owner"), ctx.sign("contractor", "Contractor")]);
    expect(owner.status).toBe(200);
    expect(contractor.status).toBe(200);
    const row = await ctx.stored();
    expect(row.owner_signed_name).toBe("Owner");
    expect(row.contractor_signed_name).toBe("Contractor");
    expect(row.status).toBe("locked");
    const version = await ctx.db
      .prepare("SELECT owner_signed_name, contractor_signed_name FROM scope_versions WHERE job_id = ? AND version = ?")
      .bind(ctx.jobId, row.scope_version)
      .first<Record<string, unknown>>();
    expect(version?.owner_signed_name).toBe("Owner");
    expect(version?.contractor_signed_name).toBe("Contractor");
  });

  it("contractor link signing keeps a newer winner and the owner signature", async () => {
    const ctx = await setup();
    expect((await ctx.sign("owner", "Owner")).status).toBe(200);
    const linkRes = await ctx.call("/api/jobs/" + ctx.jobId + "/contractor-link", {
      method: "POST",
      headers: ctx.headers,
      body: JSON.stringify({ contractorLabel: "Ace" }),
    });
    expect(linkRes.status).toBe(201);
    const { link } = (await linkRes.json()) as { link: { shareToken: string } };
    const shareToken = link.shareToken;
    const replacement = await ctx.addQuote("Replacement", 1200);
    const inject = async () => {
      await ctx.db.prepare("UPDATE jobs SET winning_quote_id = ? WHERE id = ?").bind(replacement, ctx.jobId).run();
    };
    const a = beforeWrite(ctx.repo, "recordScopeSignature", inject);
    const b = beforeWrite(ctx.repo, "updateJob", inject);
    const cur = (await ctx.db.prepare("SELECT scope_version, scope_hash FROM jobs WHERE id = ?").bind(ctx.jobId).first<{ scope_version: number; scope_hash: string }>())!;
    const res = await ctx.call("/api/contractor/" + shareToken + "/sign-scope", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ contractorName: "Ace Signer", scopeVersion: cur.scope_version, scopeHash: cur.scope_hash }),
    });
    expect(res.status).toBe(200);
    expect(a.fired || b.fired).toBe(true);
    const row = await ctx.stored();
    expect(row.winning_quote_id).toBe(replacement);
    expect(row.owner_signed_name).toBe("Owner");
    expect(row.contractor_signed_name).toBe("Ace Signer");
    expect(row.status).toBe("locked");
  });

  it("scope edits keep a newer winner and still clear signatures", async () => {
    const ctx = await setup();
    expect((await ctx.sign("owner", "Owner")).status).toBe(200);
    const replacement = await ctx.addQuote("Replacement", 1200);
    const inject = async () => {
      await ctx.db.prepare("UPDATE jobs SET winning_quote_id = ? WHERE id = ?").bind(replacement, ctx.jobId).run();
    };
    const a = beforeWrite(ctx.repo, "saveScopeRevision", inject);
    const b = beforeWrite(ctx.repo, "updateJob", inject);
    const res = await ctx.editScope({ ...ctx.scope, summary: "Revised scope" });
    expect(res.status).toBe(200);
    expect(a.fired || b.fired).toBe(true);
    const row = await ctx.stored();
    expect(row.winning_quote_id).toBe(replacement);
    expect(row.owner_signed_name).toBeNull();
    // v1 -> v2 when the first quote became the winner, v2 -> v3 for this scope edit.
    expect(row.scope_version).toBe(3);
    expect(row.status).toBe("quoting");
  });

  it("shield unlock keeps a newer winner and status", async () => {
    const ctx = await setup();
    const replacement = await ctx.addQuote("Replacement", 1200);
    const inject = async () => {
      await ctx.db
        .prepare("UPDATE jobs SET winning_quote_id = ?, status = 'in_progress' WHERE id = ?")
        .bind(replacement, ctx.jobId)
        .run();
    };
    const a = beforeWrite(ctx.repo, "markShieldUnlocked", inject);
    const b = beforeWrite(ctx.repo, "updateJob", inject);
    const res = await ctx.call("/api/pegpay/unlock", {
      method: "POST",
      headers: ctx.headers,
      body: JSON.stringify({ offerId: "project_shield", jobId: ctx.jobId }),
    });
    expect(res.status).toBe(200);
    expect(a.fired || b.fired).toBe(true);
    const row = await ctx.stored();
    expect(row.winning_quote_id).toBe(replacement);
    expect(row.status).toBe("in_progress");
    expect(row.shield_unlocked).toBe(1);
  });
});
