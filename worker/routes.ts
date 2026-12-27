import type { D1Database } from "@cloudflare/workers-types";
import type {
  ChangeOrder,
  Job,
  JobCategory,
  JobDomain,
  Milestone,
  ProgressPhoto,
  PunchItem,
  Quote,
  ScopeDefinition,
  ScopeVersionRecord,
  User,
} from "../shared/types.ts";
import {
  CATEGORY_TEMPLATES,
  analyzeQuoteFlags,
  createDefaultScope,
  parseQuoteText,
} from "../shared/quoteParser.ts";
import { DEFAULT_PI_USD_RATE, PEGPAY_OFFERS, usdToPi } from "../shared/pegpay.ts";
import {
  buildSessionCookie,
  createSessionToken,
  extractTokenFromRequest,
  sanitizeUser,
  sessionSecret,
  verifyPiAccessToken,
  verifySessionToken,
  type AuthEnv,
} from "./auth.ts";
import type { ScopeLockRepo } from "./db.ts";
import { checkRateLimit, generateId, generateSecureToken, sha256Hex } from "./shield.ts";
import { resolveLivePiUsdRate, type PegPayRateEnv } from "./pegpayRate.ts";
import {
  CREDIT_EXCEEDS_TOTAL_MESSAGE,
  creditExceedsProjectTotal,
  currentProjectTotal,
} from "../shared/changeRequestComparison.ts";

export interface WorkerEnv extends AuthEnv {
  DB?: D1Database;
  ASSETS?: { fetch: (req: Request) => Promise<Response> };
  PI_MODE?: string;
  PEGPAY_PUBLISHABLE_KEY?: string;
  PEGPAY_PI_USD_RATE?: string;
  PEGPAY?: PegPayRateEnv["PEGPAY"];
  PEGPAY_API_URL?: string;
  PI_API_KEY?: string;
}


const PI_PAYMENTS_BASE = "https://api.minepi.com/v2/payments/";

async function verifyPiPayment(
  paymentId: string,
  apiKey: string,
  fetcher: typeof fetch
): Promise<
  | { ok: true; userUid: string; amount: number }
  | { ok: false; status: number; error: string }
> {
  let res: Response;
  try {
    res = await fetcher(PI_PAYMENTS_BASE + encodeURIComponent(paymentId), {
      method: "GET",
      headers: { Authorization: "Key " + apiKey, Accept: "application/json" },
    });
  } catch {
    return { ok: false, status: 502, error: "Pi payment verification service is unreachable." };
  }
  if (res.status !== 200) {
    return { ok: false, status: 402, error: "Pi payment could not be verified (" + res.status + ")." };
  }
  const data = (await res.json().catch(() => null)) as {
    user_uid?: unknown;
    amount?: unknown;
    status?: unknown;
  } | null;
  if (!data) return { ok: false, status: 402, error: "Pi payment verification returned an invalid response." };

  const status = data.status;
  let completed = false;
  if (typeof status === "string") {
    const s = status.toLowerCase();
    completed = s === "completed" || s === "verified";
  } else if (status && typeof status === "object") {
    const st = status as {
      transaction_verified?: unknown;
      developer_completed?: unknown;
      cancelled?: unknown;
      user_cancelled?: unknown;
    };
    const cancelled = st.cancelled === true || st.user_cancelled === true;
    completed = !cancelled && (st.transaction_verified === true || st.developer_completed === true);
  }
  if (!completed) {
    return { ok: false, status: 402, error: "Pi payment is not verified or completed." };
  }
  const userUid = typeof data.user_uid === "string" ? data.user_uid.trim() : "";
  const amount = Number(data.amount);
  if (!userUid || !Number.isFinite(amount)) {
    return { ok: false, status: 402, error: "Pi payment verification returned incomplete payment details." };
  }
  return { ok: true, userUid, amount };
}

function json(data: unknown, status = 200, extraHeaders?: Record<string, string>): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      ...(extraHeaders || {}),
    },
  });
}

async function readJson<T>(request: Request): Promise<T | null> {
  try {
    return (await request.json()) as T;
  } catch {
    return null;
  }
}

/** The scope version and hash the signer says they saw, or null when either is missing or invalid. */
function readSeenScope(body: { scopeVersion?: number; scopeHash?: string } | null): { scopeVersion: number; scopeHash: string } | null {
  const version = body?.scopeVersion;
  const hash = typeof body?.scopeHash === "string" ? body.scopeHash.trim() : "";
  if (typeof version !== "number" || !Number.isInteger(version) || version < 1 || !hash) return null;
  return { scopeVersion: version, scopeHash: hash };
}

/**
 * Hash of the signed snapshot: the scope version plus the agreed winning quote and its total,
 * so a signature covers the "Agreed Base" the signer saw. Hashes stored before this change keep
 * their old value until the scope is edited or the winning quote changes.
 */
async function computeScopeHash(
  jobId: string,
  version: number,
  scope: ScopeDefinition,
  agreement: Agreement
): Promise<string> {
  return sha256Hex(
    JSON.stringify({
      jobId,
      version,
      scope,
      winningQuoteId: agreement.winningQuoteId,
      winningQuoteTotal: agreement.winningQuoteTotal,
      winningContractorName: agreement.winningContractorName,
      winningContractorPiUsername: agreement.winningContractorPiUsername,
    })
  );
}

/**
 * The previous hash format (PR #9): scope version, winning quote, and its total, without the
 * winning contractor's name and Pi username. Used only to recognise hashes stored before the
 * contractor identity was added, so existing signatures stay valid without a migration.
 */
async function computeLegacyScopeHash(
  jobId: string,
  version: number,
  scope: ScopeDefinition,
  agreement: { winningQuoteId: string | null; winningQuoteTotal: number | null }
): Promise<string> {
  return sha256Hex(
    JSON.stringify({
      jobId,
      version,
      scope,
      winningQuoteId: agreement.winningQuoteId,
      winningQuoteTotal: agreement.winningQuoteTotal,
    })
  );
}

type Agreement = {
  winningQuoteId: string | null;
  winningQuoteTotal: number | null;
  winningContractorName: string | null;
  winningContractorPiUsername: string | null;
};

const NO_AGREEMENT: Agreement = {
  winningQuoteId: null,
  winningQuoteTotal: null,
  winningContractorName: null,
  winningContractorPiUsername: null,
};

async function agreementFor(repo: ScopeLockRepo, jobId: string, winningQuoteId: string | null | undefined): Promise<Agreement> {
  if (!winningQuoteId) return { ...NO_AGREEMENT };
  const quote = await repo.getQuote(winningQuoteId);
  if (!quote || quote.jobId !== jobId) return { ...NO_AGREEMENT, winningQuoteId };
  return {
    winningQuoteId,
    winningQuoteTotal: quote.totalAmount,
    winningContractorName: quote.contractorName,
    winningContractorPiUsername: quote.contractorPiUsername,
  };
}

/**
 * Bring a stored hash written in the PR #9 format up to the current format, which also covers the
 * winning contractor's name and Pi username. The stored hash is replaced only while it still equals
 * the PR #9 hash of the job's current scope, version, winner, and total, and only the hash columns
 * change, so signatures already given on that unchanged agreement are kept. Any other stored hash
 * (already current, or no longer matching the stored agreement) is left alone.
 */
async function upgradeLegacyScopeHash(repo: ScopeLockRepo, jobId: string): Promise<void> {
  const job = await repo.getJob(jobId);
  if (!job) return;
  const agreement = await agreementFor(repo, jobId, job.winningQuoteId);
  const legacy = await computeLegacyScopeHash(jobId, job.scopeVersion, job.scope, agreement);
  if (job.scopeHash !== legacy) return;
  const current = await computeScopeHash(jobId, job.scopeVersion, job.scope, agreement);
  if (current === legacy) return;
  await repo.upgradeScopeHashFormat(
    jobId,
    { scopeVersion: job.scopeVersion, scopeHash: legacy, winningQuoteId: job.winningQuoteId ?? null },
    current,
    agreement.winningQuoteId
      ? {
          quoteId: agreement.winningQuoteId,
          totalAmount: agreement.winningQuoteTotal ?? 0,
          contractorName: agreement.winningContractorName ?? "",
          contractorPiUsername: agreement.winningContractorPiUsername ?? "",
        }
      : null
  );
}

const COMPLETED_WINNER_LOCKED =
  "This job is completed, so its winning contractor can no longer be changed.";
const SIGNATURES_REQUIRED_FOR_PAYMENT =
  "Both parties must sign the current scope and agreed contractor before a payment can be confirmed or the job completed.";

/**
 * Apply a winning-quote change. When the recorded winner actually changes, the job moves to a new
 * unsigned scope version in the same atomic write, and the new hash covers the new winner and total.
 * The earlier version's history record keeps the signatures that were given on it.
 * Retries if the scope or winner changed between reading and writing.
 */
async function changeWinnerAndRequireResign(
  repo: ScopeLockRepo,
  jobId: string,
  winningQuoteId: string | null,
  mode: "set" | "first" | "clear"
): Promise<"applied" | "unchanged" | "missing_quote" | "would_go_negative" | "completed" | "conflict"> {
  for (let attempt = 0; attempt < 5; attempt++) {
    await upgradeLegacyScopeHash(repo, jobId);
    const job = await repo.getJob(jobId);
    if (!job) return "unchanged";
    const currentWinner = job.winningQuoteId ?? null;
    const target = mode === "clear" ? null : winningQuoteId;
    const nextVersion = job.scopeVersion + 1;
    // The hash depends only on the target winner, so compute it from the target quote directly.
    const agreement = await agreementFor(repo, jobId, target);
    const nextHash = await computeScopeHash(jobId, nextVersion, job.scope, agreement);
    const result = await repo.changeWinningQuoteWithSnapshot(
      jobId,
      winningQuoteId,
      mode,
      new Date().toISOString(),
      { scopeVersion: job.scopeVersion, scopeHash: job.scopeHash, winningQuoteId: currentWinner },
      { scopeVersion: nextVersion, scopeHash: nextHash, versionId: generateId("sv") }
    );
    if (result !== "stale") return result;
  }
  // Every attempt lost a race with another write, so the change was not applied.
  return "conflict";
}

const RELOAD_TO_SIGN = "This page is out of date and did not say which scope version you saw. Please reload the page, review the latest scope and agreed price, and then sign.";
const RELOAD_TO_EDIT = "This page is out of date and did not say which scope version you loaded. Please reload the page and review the latest scope before saving.";

async function requireAuth(request: Request, env: WorkerEnv, repo: ScopeLockRepo): Promise<User | null> {
  const token = extractTokenFromRequest(request);
  if (!token) return null;
  const session = await verifySessionToken(token, sessionSecret(env));
  if (!session) return null;
  return repo.getUserById(session.userId);
}

export async function handleApiRequest(
  request: Request,
  env: WorkerEnv,
  repo: ScopeLockRepo,
  fetcher: typeof fetch = fetch
): Promise<Response> {
  const url = new URL(request.url);
  const path = url.pathname;
  const method = request.method.toUpperCase();
  const clientIp = request.headers.get("CF-Connecting-IP") || request.headers.get("X-Forwarded-For") || "local";

  // Health
  if (path === "/api/health" && method === "GET") {
    return json({
      ok: true,
      app: "ScopeLock",
      mode: env.PI_MODE || "sandbox",
      localSandboxAuth: env.ALLOW_LOCAL_SANDBOX_AUTH === "true",
      timestamp: new Date().toISOString(),
    });
  }

  // PegPay Public Quote (live rate via Service Binding / public PegPay API, with fallback)
  if (path === "/api/pegpay/quote" && method === "GET") {
    const live = await resolveLivePiUsdRate(env, fetcher);
    const piUsdRate = live.piUsdRate;
    return json({
      publishableKey: env.PEGPAY_PUBLISHABLE_KEY || "pk_test_scopelock_public",
      piUsdRate,
      rateSource: live.source,
      offers: PEGPAY_OFFERS.map((o) => ({
        ...o,
        piAmount: usdToPi(o.usdPrice, piUsdRate),
      })),
    });
  }

  // Auth: Pi Sign-in (/v2/me server-side verification)
  if (path === "/api/auth/pi" && method === "POST") {
    const body = await readJson<{ accessToken?: string }>(request);
    if (!body?.accessToken) {
      return json({ error: "Pi sign-in requires accessToken." }, 400);
    }
    try {
      const identity = await verifyPiAccessToken(body.accessToken, env, fetcher);
      const user = await repo.upsertUser(identity.piUid, identity.username);
      const token = await createSessionToken(user, sessionSecret(env));
      return json(
        { user: sanitizeUser(user), sessionToken: token },
        200,
        { "Set-Cookie": buildSessionCookie(token, request.url) }
      );
    } catch (err) {
      return json({ error: (err as Error).message || "Pi authentication failed." }, 401);
    }
  }

  // Auth: Local/Sandbox Demo Sign-In (ONLY when explicitly enabled in env)
  if (path === "/api/auth/demo" && method === "POST") {
    if (env.ALLOW_LOCAL_SANDBOX_AUTH !== "true") {
      return json({ error: "Sandbox demo sign-in is disabled in production." }, 403);
    }
    const body = await readJson<{ username?: string }>(request);
    const uname = (body?.username || "pioneer_homeowner").replace(/[^a-zA-Z0-9_]/g, "").slice(0, 24) || "pioneer_homeowner";
    const user = await repo.upsertUser("sandbox_uid_" + uname, uname);
    const token = await createSessionToken(user, sessionSecret(env));
    return json(
      { user: sanitizeUser(user), sessionToken: token },
      200,
      { "Set-Cookie": buildSessionCookie(token, request.url) }
    );
  }

  if (path === "/api/auth/me" && method === "GET") {
    const user = await requireAuth(request, env, repo);
    if (!user) return json({ user: null }, 200);
    return json({ user: sanitizeUser(user) }, 200);
  }

  if (path === "/api/auth/logout" && method === "POST") {
    return json(
      { ok: true },
      200,
      { "Set-Cookie": "scopelock_session=; Path=/; HttpOnly; Max-Age=0" }
    );
  }

  // ZERO-LOGIN CONTRACTOR PORTAL ROUTES (/api/contractor/:token...)
  const contractorMatch = path.match(/^\/api\/contractor\/([a-f0-9]{16,96})(\/[a-z-]+)?$/i);
  if (contractorMatch) {
    const rawToken = contractorMatch[1];
    const subAction = contractorMatch[2] || "";
    const rl = checkRateLimit("contractor:" + clientIp + ":" + rawToken.slice(0, 8), 30, 60_000);
    if (!rl.allowed) {
      return json({ error: "Rate limit exceeded. Try again shortly." }, 429, {
        "Retry-After": String(rl.retryAfterSec),
      });
    }

    const tokenHash = await sha256Hex(rawToken);
    const link = await repo.findContractorLinkByHash(tokenHash);
    if (!link || link.revoked) {
      return json({ error: "This contractor link is invalid or has been revoked by the owner." }, 404);
    }
    const bundle = await repo.getJobBundle(link.jobId);
    if (!bundle) return json({ error: "Job not found." }, 404);

    if (method === "GET" && subAction === "") {
      await repo.incrementContractorLinkView(link.id);
      await upgradeLegacyScopeHash(repo, link.jobId);
      const winningQuote = bundle.quotes.find((q) => q.id === bundle.job.winningQuoteId) || bundle.quotes[0] || null;
      return json({
        contractorLabel: link.contractorLabel,
        job: bundle.job,
        winningQuote,
        changeOrders: bundle.changeOrders,
        milestones: bundle.milestones,
      });
    }

    if (method === "POST" && subAction === "/change-orders") {
      const body = await readJson<{
        proposerName?: string;
        description?: string;
        reason?: string;
        priceDelta?: number;
        timelineDelta?: string;
        photoDataUrl?: string;
      }>(request);
      if (!body?.description?.trim()) {
        return json({ error: "Change order description is required." }, 400);
      }
      const priceDelta = Number(body.priceDelta ?? 0);
      if (!Number.isFinite(priceDelta)) {
        return json({ error: "Valid price delta is required." }, 400);
      }
      const existing = await repo.listChangeOrders(link.jobId);
      const coNumber = "CO-" + String(existing.length + 1).padStart(2, "0");
      const photoHash = body.photoDataUrl ? await sha256Hex(body.photoDataUrl) : "";
      const co: ChangeOrder = {
        id: generateId("co"),
        jobId: link.jobId,
        coNumber,
        proposedBy: "contractor",
        proposerName: (body.proposerName || link.contractorLabel || "Contractor").trim(),
        description: body.description.trim(),
        reason: (body.reason || "").trim(),
        priceDelta: Math.round(priceDelta * 100) / 100,
        timelineDelta: (body.timelineDelta || "No delay").trim(),
        photoDataUrl: body.photoDataUrl || null,
        photoHash,
        scopeHashRef: bundle.job.scopeHash,
        status: "pending",
        decisionNote: "",
        decidedAt: null,
        createdAt: new Date().toISOString(),
      };
      await repo.createChangeOrder(co);
      return json({ changeOrder: co }, 201);
    }

    if (method === "POST" && subAction === "/sign-scope") {
      const body = await readJson<{ contractorName?: string; scopeVersion?: number; scopeHash?: string }>(request);
      const signer = (body?.contractorName || link.contractorLabel || "").trim();
      if (!signer) return json({ error: "Contractor name is required to sign." }, 400);
      const seen = readSeenScope(body);
      if (!seen) {
        return json({ error: RELOAD_TO_SIGN, code: "scope_version_required" }, 409);
      }
      const now = new Date().toISOString();
      // Write only the contractor signature and status, decided from the stored row,
      // so a concurrent winner, owner signature, or status change is not overwritten.
      // Record it only while the stored scope is still the version and hash the signer saw,
      // and update that same version's history record in the same D1 batch.
      const outcome = await repo.recordScopeSignature(bundle.job.id, "contractor", signer, now, "owner_signed", seen);
      if (outcome === "stale") {
        const current = (await repo.getJob(bundle.job.id)) ?? bundle.job;
        return json(
          { error: "The scope changed since you opened it. Please review the new scope before signing.", code: "scope_version_mismatch", scopeVersion: current.scopeVersion, scopeHash: current.scopeHash },
          409
        );
      }
      const signedJob = (await repo.getJob(bundle.job.id)) ?? bundle.job;
      return json({ job: signedJob });
    }

    return json({ error: "Not found" }, 404);
  }

  // AUTHENTICATED ROUTES BELOW
  const user = await requireAuth(request, env, repo);
  if (!user) {
    return json({ error: "Please sign in with Pi to continue." }, 401);
  }

  // PegPay Platform Unlock
  if (path === "/api/pegpay/unlock" && method === "POST") {
    const body = await readJson<{ offerId?: string; jobId?: string; pegpayPaymentId?: string; paymentId?: string }>(request);
    const offer = PEGPAY_OFFERS.find((o) => o.id === body?.offerId);
    if (!offer || offer.id === "free") {
      return json({ error: "Invalid PegPay offer." }, 400);
    }

    const sandboxUnlock = env.ALLOW_LOCAL_SANDBOX_AUTH === "true";
    const piApiKey = (env.PI_API_KEY || "").trim();
    if (!sandboxUnlock && !piApiKey) {
      return json(
        {
          error: "BILLING_RAIL_UNAVAILABLE",
          message: "Pi payment verification is not configured. Unlock was not granted.",
        },
        503
      );
    }

    const live = await resolveLivePiUsdRate(env, fetcher);
    const piUsdRate = live.piUsdRate;
    const piAmount = usdToPi(offer.usdPrice, piUsdRate);
    let paymentId = (body?.paymentId || body?.pegpayPaymentId || "").trim();

    if (!sandboxUnlock) {
      if (!paymentId) {
        return json({ error: "paymentId is required to unlock a paid offer." }, 400);
      }
      const verified = await verifyPiPayment(paymentId, piApiKey, fetcher);
      if (!verified.ok) {
        return json({ error: verified.error }, verified.status);
      }
      if (verified.userUid !== user.piUid) {
        return json({ error: "Payment does not belong to the signed-in account." }, 403);
      }
      if (verified.amount + 1e-9 < piAmount) {
        return json({ error: "Payment amount does not cover the required Pi amount for this offer." }, 402);
      }
    } else if (!paymentId) {
      paymentId = "sandbox_" + generateId("pay");
    }

    await repo.recordPegPayUnlock({
      userId: user.id,
      jobId: body?.jobId || null,
      offerId: offer.id,
      usdAmount: offer.usdPrice,
      piAmount,
      piUsdRate,
      pegpayPaymentId: paymentId,
    });

    if (offer.id === "pro_contractor") {
      await repo.updateUserTier(user.id, "pro_contractor");
    } else if (offer.id === "project_shield") {
      if (user.tier === "free") await repo.updateUserTier(user.id, "project_shield");
      if (body?.jobId) {
        const job = await repo.getJob(body.jobId);
        if (job && job.ownerId === user.id) {
          // Touch only shield_unlocked so a concurrent winner or status change is kept.
          await repo.markShieldUnlocked(job.id, new Date().toISOString());
        }
      }
    }

    const updatedUser = await repo.getUserById(user.id);
    return json({
      ok: true,
      offerId: offer.id,
      piAmount,
      pegpayPaymentId: paymentId,
      user: updatedUser ? sanitizeUser(updatedUser) : sanitizeUser(user),
    });
  }

  // Jobs list & create
  if (path === "/api/jobs" && method === "GET") {
    const jobs = await repo.listJobs(user.id);
    return json({ jobs });
  }

  if (path === "/api/jobs" && method === "POST") {
    const body = await readJson<{
      title?: string;
      domain?: JobDomain;
      category?: JobCategory;
      propertyOrVehicle?: string;
    }>(request);
    if (!body?.title?.trim()) return json({ error: "Job title is required." }, 400);
    const category: JobCategory = body.category && CATEGORY_TEMPLATES[body.category] ? body.category : "plumbing";
    const domain: JobDomain = CATEGORY_TEMPLATES[category].domain;
    const now = new Date().toISOString();
    const jobId = generateId("job");
    const scope = createDefaultScope(category, body.title.trim());
    const scopeHash = await computeScopeHash(jobId, 1, scope, NO_AGREEMENT);

    const job: Job = {
      id: jobId,
      ownerId: user.id,
      title: body.title.trim(),
      domain,
      category,
      propertyOrVehicle: (body.propertyOrVehicle || "").trim(),
      status: "quoting",
      winningQuoteId: null,
      scope,
      scopeVersion: 1,
      scopeHash,
      ownerSignedName: null,
      ownerSignedAt: null,
      contractorSignedName: null,
      contractorSignedAt: null,
      shieldUnlocked: user.tier === "pro_contractor",
      createdAt: now,
      updatedAt: now,
    };

    const initialVersion: ScopeVersionRecord = {
      id: generateId("sv"),
      jobId,
      version: 1,
      scope,
      scopeHash,
      ownerSignedName: null,
      ownerSignedAt: null,
      contractorSignedName: null,
      contractorSignedAt: null,
      createdAt: now,
    };

    const defaultPunch: PunchItem[] = CATEGORY_TEMPLATES[category].defaultPunchItems.map((title) => ({
      id: generateId("pn"),
      jobId,
      title,
      notes: "",
      status: "open",
      signoffPhotoUrl: null,
      signoffPhotoHash: "",
      signedOffAt: null,
      createdAt: now,
    }));

    await repo.createJob(job, initialVersion, defaultPunch);
    const bundle = await repo.getJobBundle(jobId);
    return json({ job, bundle }, 201);
  }

  // Job-scoped routes: /api/jobs/:jobId...
  const jobMatch = path.match(/^\/api\/jobs\/([a-zA-Z0-9_]+)(\/.*)?$/);
  if (!jobMatch) {
    return json({ error: "API route not found." }, 404);
  }

  const jobId = jobMatch[1];
  const subPath = jobMatch[2] || "";
  const job = await repo.getJob(jobId);
  if (!job || job.ownerId !== user.id) {
    return json({ error: "Job not found." }, 404);
  }

  if (subPath === "" && method === "GET") {
    // Show the current-format hash (which covers the winning contractor identity) so signers sign that hash.
    // Only the hash columns change, and only for a hash stored in the PR #9 format; signatures are kept.
    await upgradeLegacyScopeHash(repo, jobId);
    const bundle = await repo.getJobBundle(jobId);
    return json(bundle);
  }

  if (subPath === "" && method === "PATCH") {
    const body = await readJson<{
      title?: string;
      propertyOrVehicle?: string;
      status?: Job["status"];
      winningQuoteId?: string | null;
    }>(request);
    const now = new Date().toISOString();
    const details: { title?: string; propertyOrVehicle?: string; status?: Job["status"] } = {};
    if (body?.title) details.title = body.title.trim();
    if (typeof body?.propertyOrVehicle === "string") details.propertyOrVehicle = body.propertyOrVehicle.trim();
    if (body?.status) details.status = body.status;

    await upgradeLegacyScopeHash(repo, jobId);

    if (body && "winningQuoteId" in body) {
      const nextWinner = body.winningQuoteId ? body.winningQuoteId : null;
      // A real winner change also starts a new unsigned scope version whose hash covers the new winner and total.
      const changed = await changeWinnerAndRequireResign(repo, jobId, nextWinner, "set");
      if (changed === "missing_quote") {
        return json({ error: "Winning quote not found for this job." }, 404);
      }
      if (changed === "completed") {
        return json({ error: COMPLETED_WINNER_LOCKED, code: "completed_job_winner_locked" }, 409);
      }
      if (changed === "conflict") {
        return json(
          {
            error: "The winning quote could not be changed because the job kept changing. Please reload and try again.",
            code: "winning_quote_change_conflict",
          },
          409
        );
      }
      if (changed === "would_go_negative") {
        return json(
          {
            error:
              "This winning quote cannot be changed because approved credits would leave the project total below zero.",
            code: "winning_quote_change_negative_total",
          },
          409
        );
      }
    }

    // Completing a job is the final step, so it needs both signatures on the current agreement.
    if (details.status === "completed") {
      const beforeStatus = (await repo.getJob(jobId)) ?? job;
      if (!beforeStatus.ownerSignedName || !beforeStatus.contractorSignedName) {
        return json({ error: SIGNATURES_REQUIRED_FOR_PAYMENT, code: "signatures_required" }, 409);
      }
    }

    if (details.status === "completed") {
      // Set completed in one conditional write that requires both signatures on the stored row,
      // so a winner change landing meanwhile cannot leave a completed job unsigned.
      const done = await repo.updateJobDetailsForCompletion(
        jobId,
        { title: details.title, propertyOrVehicle: details.propertyOrVehicle },
        now
      );
      if (!done) return json({ error: SIGNATURES_REQUIRED_FOR_PAYMENT, code: "signatures_required" }, 409);
    } else if (details.title !== undefined || details.propertyOrVehicle !== undefined || details.status !== undefined) {
      // Write only the fields this request changes so a concurrent winner change is not overwritten.
      await repo.updateJobDetails(jobId, details, now);
    }
    const updated = await repo.getJob(jobId);
    return json({ job: updated ?? job });
  }

  // Quotes
  if (subPath === "/quotes" && method === "POST") {
    const body = await readJson<{
      contractorName?: string;
      contractorPhone?: string;
      contractorPiUsername?: string;
      rawText?: string;
      photoDataUrl?: string;
      partsTotal?: number;
      laborTotal?: number;
      otherTotal?: number;
      totalAmount?: number;
      warrantyText?: string;
      timelineText?: string;
      verifiedPro?: boolean;
    }>(request);
    if (!body?.contractorName?.trim()) return json({ error: "Contractor name is required." }, 400);

    const parsed = parseQuoteText(body.rawText || "", job.category);
    const partsTotal = typeof body.partsTotal === "number" && body.partsTotal >= 0 ? body.partsTotal : parsed.partsTotal;
    const laborTotal = typeof body.laborTotal === "number" && body.laborTotal >= 0 ? body.laborTotal : parsed.laborTotal;
    const otherTotal = typeof body.otherTotal === "number" && body.otherTotal >= 0 ? body.otherTotal : parsed.otherTotal;
    const totalAmount =
      typeof body.totalAmount === "number" && body.totalAmount > 0
        ? body.totalAmount
        : parsed.totalAmount || Math.round((partsTotal + laborTotal + otherTotal) * 100) / 100;
    const warrantyText = (body.warrantyText || parsed.warrantyText || "Not specified").trim();
    const timelineText = (body.timelineText || parsed.timelineText || "Not specified").trim();

    const flags = analyzeQuoteFlags(
      {
        rawText: body.rawText || "",
        lineItems: parsed.lineItems,
        warrantyText,
        timelineText,
        partsTotal,
        laborTotal,
        totalAmount,
      },
      job.category
    );

    const quote: Quote = {
      id: generateId("qt"),
      jobId,
      contractorName: body.contractorName.trim(),
      contractorPhone: (body.contractorPhone || "").trim(),
      contractorPiUsername: (body.contractorPiUsername || "").replace(/^@+/, "").trim(),
      rawText: (body.rawText || "").trim(),
      photoDataUrl: body.photoDataUrl || null,
      partsTotal,
      laborTotal,
      otherTotal,
      totalAmount,
      warrantyText,
      timelineText,
      lineItems: parsed.lineItems,
      flags,
      licenseNumber: "",
      licensePhotoUrl: null,
      insuranceExpiry: "",
      insurancePhotoUrl: null,
      verifiedPro: Boolean(body.verifiedPro),
      createdAt: new Date().toISOString(),
    };
    await repo.createQuote(quote);
    if (!job.winningQuoteId && job.status !== "completed") {
      // Set the winner only while none is recorded, and write only winning_quote_id.
      // Recording the first winner changes the agreed base, so it starts a new unsigned scope version.
      await changeWinnerAndRequireResign(repo, jobId, quote.id, "first");
    }
    return json({ quote }, 201);
  }

  const quoteItemMatch = subPath.match(/^\/quotes\/([a-zA-Z0-9_]+)$/);
  if (quoteItemMatch) {
    const q = await repo.getQuote(quoteItemMatch[1]);
    if (!q || q.jobId !== jobId) return json({ error: "Quote not found." }, 404);
    if (method === "PATCH") {
      const body = await readJson<Partial<Quote>>(request);
      if (typeof body?.licenseNumber === "string") q.licenseNumber = body.licenseNumber.trim();
      if (typeof body?.licensePhotoUrl === "string" || body?.licensePhotoUrl === null) q.licensePhotoUrl = body.licensePhotoUrl;
      if (typeof body?.insuranceExpiry === "string") q.insuranceExpiry = body.insuranceExpiry.trim();
      if (typeof body?.insurancePhotoUrl === "string" || body?.insurancePhotoUrl === null) q.insurancePhotoUrl = body.insurancePhotoUrl;
      if (typeof body?.contractorPiUsername === "string") q.contractorPiUsername = body.contractorPiUsername.replace(/^@+/, "").trim();
      if (typeof body?.contractorName === "string" && body.contractorName.trim()) q.contractorName = body.contractorName.trim();
      if (typeof body?.verifiedPro === "boolean") q.verifiedPro = body.verifiedPro;

      // If this edit changes the winning contractor's name or Pi username (who gets paid), the job moves
      // to a new unsigned scope version in the same atomic write. Otherwise only the quote is saved.
      for (let attempt = 0; attempt < 5; attempt++) {
        await upgradeLegacyScopeHash(repo, jobId);
        const stored = await repo.getQuote(q.id);
        if (!stored || stored.jobId !== jobId) return json({ error: "Quote not found." }, 404);
        const currentJob = await repo.getJob(jobId);
        if (!currentJob) return json({ error: "Job not found." }, 404);
        const isWinner = (currentJob.winningQuoteId ?? null) === q.id;
        const identityChanged =
          stored.contractorName !== q.contractorName || stored.contractorPiUsername !== q.contractorPiUsername;
        const resign = isWinner && identityChanged;
        if (resign && currentJob.status === "completed") {
          return json({ error: COMPLETED_WINNER_LOCKED, code: "completed_job_winner_locked" }, 409);
        }
        const nextVersion = currentJob.scopeVersion + 1;
        const nextHash = resign
          ? await computeScopeHash(jobId, nextVersion, currentJob.scope, {
              winningQuoteId: q.id,
              winningQuoteTotal: stored.totalAmount,
              winningContractorName: q.contractorName,
              winningContractorPiUsername: q.contractorPiUsername,
            })
          : "";
        const result = await repo.updateQuoteAndResignIfWinnerIdentityChanged(
          q,
          { contractorName: stored.contractorName, contractorPiUsername: stored.contractorPiUsername },
          new Date().toISOString(),
          {
            scopeVersion: currentJob.scopeVersion,
            scopeHash: currentJob.scopeHash,
            winningQuoteId: currentJob.winningQuoteId ?? null,
          },
          resign ? { scopeVersion: nextVersion, scopeHash: nextHash, versionId: generateId("sv") } : null
        );
        if (result === "missing") return json({ error: "Quote not found." }, 404);
        if (result === "completed") {
          return json({ error: COMPLETED_WINNER_LOCKED, code: "completed_job_winner_locked" }, 409);
        }
        if (result !== "stale") {
          const saved = (await repo.getQuote(q.id)) ?? q;
          return json({ quote: saved });
        }
      }
      return json(
        {
          error: "The quote could not be saved because the job kept changing. Please reload and try again.",
          code: "quote_update_conflict",
        },
        409
      );
    }
    if (method === "DELETE") {
      // Deleting the winning quote and starting the new unsigned scope version happen in one D1 batch,
      // so the quote is never removed while the old signatures stay in place.
      for (let attempt = 0; attempt < 5; attempt++) {
        await upgradeLegacyScopeHash(repo, jobId);
        const currentJob = await repo.getJob(jobId);
        if (!currentJob) return json({ error: "Job not found." }, 404);
        const nextVersion = currentJob.scopeVersion + 1;
        const nextHash = await computeScopeHash(jobId, nextVersion, currentJob.scope, NO_AGREEMENT);
        let deleted: "deleted" | "deleted_winner" | "blocked" | "missing" | "completed" | "stale";
        try {
          deleted = await repo.deleteQuoteAndResignIfWinner(
            q.id,
            jobId,
            new Date().toISOString(),
            {
              scopeVersion: currentJob.scopeVersion,
              scopeHash: currentJob.scopeHash,
              winningQuoteId: currentJob.winningQuoteId ?? null,
            },
            { scopeVersion: nextVersion, scopeHash: nextHash, versionId: generateId("sv") }
          );
        } catch {
          return json(
            { error: "The quote could not be deleted. Nothing was changed. Please try again.", code: "quote_delete_failed" },
            500
          );
        }
        if (deleted === "missing") return json({ error: "Quote not found." }, 404);
        if (deleted === "blocked") {
          return json(
            {
              error: "This winning quote cannot be deleted because approved credits would leave the project total below zero.",
              code: "winning_quote_delete_negative_total",
            },
            409
          );
        }
        if (deleted === "completed") {
          return json({ error: COMPLETED_WINNER_LOCKED, code: "completed_job_winner_locked" }, 409);
        }
        if (deleted !== "stale") return json({ ok: true });
      }
      return json(
        {
          error: "The quote could not be deleted because the job kept changing. Nothing was changed. Please reload and try again.",
          code: "quote_delete_conflict",
        },
        409
      );
    }
  }

  // Scope update (bumps version + recomputes SHA-256 hash + requires fresh dual sign-off!)
  if (subPath === "/scope" && method === "PUT") {
    const body = await readJson<{ scope?: ScopeDefinition; expectedScopeVersion?: number; expectedScopeHash?: string }>(request);
    if (!body?.scope) return json({ error: "Scope definition is required." }, 400);
    const staleEdit = "The scope changed since you opened it. Please reload and review the latest scope before saving.";
    const expectedVersion = body.expectedScopeVersion;
    const expectedHash = typeof body.expectedScopeHash === "string" ? body.expectedScopeHash.trim() : "";
    if (typeof expectedVersion !== "number" || !Number.isInteger(expectedVersion) || expectedVersion < 1 || !expectedHash) {
      return json({ error: RELOAD_TO_EDIT, code: "scope_version_required" }, 409);
    }
    const nextVersion = expectedVersion + 1;
    const nextHash = await computeScopeHash(job.id, nextVersion, body.scope, await agreementFor(repo, job.id, job.winningQuoteId));
    const now = new Date().toISOString();

    // Any edit invalidates prior signatures so both parties re-approve the exact hashed version.
    // Write only the scope, signature, and status columns; the winner and shield flag stay as stored.
    const ver: ScopeVersionRecord = {
      id: generateId("sv"),
      jobId: job.id,
      version: nextVersion,
      scope: body.scope,
      scopeHash: nextHash,
      ownerSignedName: null,
      ownerSignedAt: null,
      contractorSignedName: null,
      contractorSignedAt: null,
      createdAt: now,
    };
    // Save only while the stored scope is still the version and hash the editor loaded, and add the
    // history record in the same D1 batch, so two concurrent edits cannot create duplicate version numbers.
    const saved = await repo.saveScopeRevision(
      job.id,
      { scope: body.scope, scopeVersion: nextVersion, scopeHash: nextHash },
      now,
      { scopeVersion: expectedVersion, scopeHash: expectedHash },
      ver
    );
    if (saved === "stale") {
      const current = (await repo.getJob(job.id)) ?? job;
      return json(
        { error: staleEdit, code: "scope_version_mismatch", scopeVersion: current.scopeVersion, scopeHash: current.scopeHash },
        409
      );
    }
    const revised = (await repo.getJob(job.id)) ?? job;
    return json({ job: revised, scopeVersion: ver });
  }

  // Scope sign (owner or contractor)
  if (subPath === "/scope/sign" && method === "POST") {
    const body = await readJson<{ role?: "owner" | "contractor"; signerName?: string; scopeVersion?: number; scopeHash?: string }>(request);
    const signerName = (body?.signerName || "").trim();
    if (!signerName) return json({ error: "Signer name is required." }, 400);
    const role = body?.role === "contractor" ? "contractor" : "owner";
    const seen = readSeenScope(body);
    if (!seen) {
      return json({ error: RELOAD_TO_SIGN, code: "scope_version_required" }, 409);
    }
    const now = new Date().toISOString();

    // Write only this party's signature and the status, with locking decided from the stored row,
    // so a concurrent signature by the other party, a newer winner, or a status change is kept.
    // Record it only while the stored scope is still the version and hash the signer saw,
    // and update that same version's history record in the same D1 batch.
    const outcome = await repo.recordScopeSignature(job.id, role, signerName, now, "both_signed_while_quoting", seen);
    if (outcome === "stale") {
      const current = (await repo.getJob(job.id)) ?? job;
      return json(
        { error: "The scope changed since you opened it. Please review the new scope before signing.", code: "scope_version_mismatch", scopeVersion: current.scopeVersion, scopeHash: current.scopeHash },
        409
      );
    }
    const signed = (await repo.getJob(job.id)) ?? job;
    return json({ job: signed });
  }

  // Contractor guest link create & revoke
  if (subPath === "/contractor-link" && method === "POST") {
    const body = await readJson<{ contractorLabel?: string }>(request);
    const rawToken = generateSecureToken(24);
    const tokenHash = await sha256Hex(rawToken);
    const now = new Date().toISOString();
    const link = {
      id: generateId("lnk"),
      jobId: job.id,
      tokenHash,
      tokenPreview: rawToken.slice(0, 6) + "..." + rawToken.slice(-4),
      contractorLabel: (body?.contractorLabel || "Contractor").trim(),
      revoked: false,
      views: 0,
      lastViewedAt: null,
      createdAt: now,
    };
    await repo.createContractorLink(link);
    return json(
      {
        link: {
          id: link.id,
          jobId: link.jobId,
          tokenPreview: link.tokenPreview,
          contractorLabel: link.contractorLabel,
          revoked: false,
          views: 0,
          createdAt: now,
          shareToken: rawToken,
        },
        sharePath: "/c/" + rawToken,
      },
      201
    );
  }

  const revokeMatch = subPath.match(/^\/contractor-link\/([a-zA-Z0-9_]+)\/revoke$/);
  if (revokeMatch && method === "POST") {
    const ok = await repo.revokeContractorLink(revokeMatch[1], jobId);
    if (!ok) return json({ error: "Link not found." }, 404);
    return json({ ok: true });
  }

  // Change Orders (owner create & decide)
  if (subPath === "/change-orders" && method === "POST") {
    const body = await readJson<{
      proposerName?: string;
      description?: string;
      reason?: string;
      priceDelta?: number;
      timelineDelta?: string;
      photoDataUrl?: string;
    }>(request);
    if (!body?.description?.trim()) return json({ error: "Description is required." }, 400);
    const priceDelta = Number(body.priceDelta ?? 0);
    if (!Number.isFinite(priceDelta)) return json({ error: "Valid price delta required." }, 400);

    const existing = await repo.listChangeOrders(jobId);
    const coNumber = "CO-" + String(existing.length + 1).padStart(2, "0");
    const photoHash = body.photoDataUrl ? await sha256Hex(body.photoDataUrl) : "";
    const co: ChangeOrder = {
      id: generateId("co"),
      jobId,
      coNumber,
      proposedBy: "owner",
      proposerName: (body.proposerName || user.username).trim(),
      description: body.description.trim(),
      reason: (body.reason || "").trim(),
      priceDelta: Math.round(priceDelta * 100) / 100,
      timelineDelta: (body.timelineDelta || "No delay").trim(),
      photoDataUrl: body.photoDataUrl || null,
      photoHash,
      scopeHashRef: job.scopeHash,
      status: "pending",
      decisionNote: "",
      decidedAt: null,
      createdAt: new Date().toISOString(),
    };
    await repo.createChangeOrder(co);
    return json({ changeOrder: co }, 201);
  }

  const coDecideMatch = subPath.match(/^\/change-orders\/([a-zA-Z0-9_]+)\/decide$/);
  if (coDecideMatch && method === "POST") {
    const co = await repo.getChangeOrder(coDecideMatch[1]);
    if (!co || co.jobId !== jobId) return json({ error: "Change order not found." }, 404);
    if (co.status !== "pending") {
      return json({ error: "Change order has already been decided (" + co.status + ")." }, 409);
    }
    const body = await readJson<{ decision?: "approved" | "declined"; note?: string }>(request);
    if (body?.decision !== "approved" && body?.decision !== "declined") {
      return json({ error: "Decision must be 'approved' or 'declined'." }, 400);
    }
    if (body.decision === "approved") {
      const [quotes, orders] = await Promise.all([repo.listQuotes(jobId), repo.listChangeOrders(jobId)]);
      const currentTotal = currentProjectTotal(job, quotes, orders);
      if (creditExceedsProjectTotal(co.priceDelta, currentTotal)) {
        return json({ error: CREDIT_EXCEEDS_TOTAL_MESSAGE, code: "credit_exceeds_total" }, 409);
      }
    }
    co.status = body.decision;
    co.decisionNote = (body.note || "").trim();
    co.decidedAt = new Date().toISOString();
    const decided = await repo.decideChangeOrderIfPending(co);
    if (decided === "not_pending") {
      const latest = await repo.getChangeOrder(co.id);
      return json({ error: "Change order has already been decided (" + (latest?.status || "unknown") + ")." }, 409);
    }
    if (decided === "would_go_negative") {
      return json({ error: CREDIT_EXCEEDS_TOTAL_MESSAGE, code: "credit_exceeds_total" }, 409);
    }
    if (body.decision === "approved" && job.status === "locked") {
      // Update only the status. Saving the earlier job copy could restore an old winning quote.
      await repo.markLockedJobInProgress(jobId, co.decidedAt || new Date().toISOString());
    }
    return json({ changeOrder: co });
  }

  // Progress Photos
  if (subPath === "/photos" && method === "POST") {
    const body = await readJson<{
      stage?: "before" | "during" | "after";
      caption?: string;
      photoDataUrl?: string;
      takenAt?: string;
    }>(request);
    if (!body?.caption?.trim() || !body?.photoDataUrl) {
      return json({ error: "Photo and caption are required." }, 400);
    }
    const stage = body.stage === "before" || body.stage === "after" ? body.stage : "during";
    const sha256Hash = await sha256Hex(body.photoDataUrl);
    const now = new Date().toISOString();
    const photo: ProgressPhoto = {
      id: generateId("ph"),
      jobId,
      stage,
      caption: body.caption.trim(),
      photoDataUrl: body.photoDataUrl,
      sha256Hash,
      takenAt: body.takenAt || now,
      createdAt: now,
    };
    await repo.createPhoto(photo);
    return json({ photo }, 201);
  }

  // Punch List
  if (subPath === "/punch-list" && method === "POST") {
    const body = await readJson<{ title?: string; notes?: string }>(request);
    if (!body?.title?.trim()) return json({ error: "Punch-list item title is required." }, 400);
    const item: PunchItem = {
      id: generateId("pn"),
      jobId,
      title: body.title.trim(),
      notes: (body.notes || "").trim(),
      status: "open",
      signoffPhotoUrl: null,
      signoffPhotoHash: "",
      signedOffAt: null,
      createdAt: new Date().toISOString(),
    };
    await repo.createPunchItem(item);
    return json({ item }, 201);
  }

  const punchSignMatch = subPath.match(/^\/punch-list\/([a-zA-Z0-9_]+)\/signoff$/);
  if (punchSignMatch && method === "POST") {
    const item = await repo.getPunchItem(punchSignMatch[1]);
    if (!item || item.jobId !== jobId) return json({ error: "Punch-list item not found." }, 404);
    const body = await readJson<{ signoffPhotoUrl?: string; notes?: string }>(request);
    if (!body?.signoffPhotoUrl) {
      return json({ error: "Photo proof is required to sign off a punch-list snag." }, 400);
    }
    item.status = "signed_off";
    if (typeof body.notes === "string") item.notes = body.notes.trim();
    item.signoffPhotoUrl = body.signoffPhotoUrl;
    item.signoffPhotoHash = await sha256Hex(body.signoffPhotoUrl);
    item.signedOffAt = new Date().toISOString();
    await repo.updatePunchItem(item);
    return json({ item });
  }

  // Milestones (Zero-Custody Direct Payment-Request Cards & Receipt Log)
  if (subPath === "/milestones" && method === "POST") {
    const body = await readJson<{ title?: string; amountUsd?: number; contractorPiUsername?: string }>(request);
    if (!body?.title?.trim()) return json({ error: "Milestone title is required." }, 400);
    const amountUsd = Number(body.amountUsd ?? 0);
    if (!Number.isFinite(amountUsd) || amountUsd <= 0) return json({ error: "Valid milestone amount required." }, 400);
    const milestone: Milestone = {
      id: generateId("ms"),
      jobId,
      title: body.title.trim(),
      amountUsd: Math.round(amountUsd * 100) / 100,
      contractorPiUsername: (body.contractorPiUsername || "").replace(/^@+/, "").trim(),
      status: "requested",
      receiptTxid: "",
      confirmedAt: null,
      createdAt: new Date().toISOString(),
    };
    await repo.createMilestone(milestone);
    return json({ milestone }, 201);
  }

  const msConfirmMatch = subPath.match(/^\/milestones\/([a-zA-Z0-9_]+)\/confirm$/);
  if (msConfirmMatch && method === "POST") {
    const ms = await repo.getMilestone(msConfirmMatch[1]);
    if (!ms || ms.jobId !== jobId) return json({ error: "Milestone not found." }, 404);
    const body = await readJson<{ receiptTxid?: string }>(request);
    await upgradeLegacyScopeHash(repo, jobId);
    // A payment is confirmed only while both parties have signed the current scope version,
    // so an in-progress job whose winner changed needs new signatures before final payment.
    const confirmed = await repo.confirmMilestoneIfSigned(
      ms.id,
      jobId,
      (body?.receiptTxid || "direct-pi-confirmed").trim(),
      new Date().toISOString()
    );
    if (confirmed === "signatures_required") {
      return json({ error: SIGNATURES_REQUIRED_FOR_PAYMENT, code: "signatures_required" }, 409);
    }
    const savedMs = (await repo.getMilestone(ms.id)) ?? ms;
    return json({ milestone: savedMs });
  }

  return json({ error: "Not found." }, 404);
}
