import type { D1Database } from "@cloudflare/workers-types";
import {
  isSessionRevoked,
  requireDenylist,
  revokeRequestSessions,
  sessionRevocationMode,
  SessionRevocationUnavailable,
  type RevocationEnv,
} from "./sessionRevocation.ts";
import type {
  ChangeOrder,
  Job,
  JobListItem,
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
import { calculateFinalPayment } from "../shared/finalPayment.ts";
import { DEFAULT_PI_USD_RATE, PEGPAY_OFFERS, usdToPi } from "../shared/pegpay.ts";
import {
  buildSessionCookie,
  clearLegacySessionCookie,
  clearSessionCookie,
  createSessionToken,
  extractTokenFromRequest,
  sanitizeUser,
  sessionSecret,
  verifyPiAccessToken,
  verifySessionToken,
} from "./auth.ts";
import type { ScopeLockRepo } from "./db.ts";
import { checkRateLimit, generateId, generateSecureToken, sha256Hex } from "./shield.ts";
import { resolveLivePiUsdRate, type PegPayRateEnv } from "./pegpayRate.ts";
import { recordPi, roundPi, validateEnteredPiText, validateExactPi, type QuotePiAmounts, type StoredPi } from "../shared/piStorage.ts";
import {
  CREDIT_EXCEEDS_TOTAL_MESSAGE,
  creditExceedsProjectTotal,
  currentProjectTotal,
} from "../shared/changeRequestComparison.ts";

export interface WorkerEnv extends RevocationEnv {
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

function sessionCookieResponse(data: unknown, requestUrl: string, cookie: string): Response {
  const response = json(data, 200);
  const legacy = clearLegacySessionCookie(requestUrl);
  // Legacy first: a browser that ignores Partitioned must end with the current cookie.
  if (legacy) response.headers.append("Set-Cookie", legacy);
  response.headers.append("Set-Cookie", cookie);
  return response;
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

async function agreementFor(repo: ScopeLockRepo, jobId: string, winningQuoteId: string | null | undefined) {
  if (!winningQuoteId) return { winningQuoteId: null, winningQuoteTotal: null };
  const quote = await repo.getQuote(winningQuoteId);
  return { winningQuoteId, winningQuoteTotal: quote && quote.jobId === jobId ? quote.totalAmount : null };
}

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
): Promise<"applied" | "unchanged" | "missing_quote" | "would_go_negative"> {
  for (let attempt = 0; attempt < 5; attempt++) {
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
  return "unchanged";
}

const RELOAD_TO_SIGN = "This page is out of date and did not say which scope version you saw. Please reload the page, review the latest scope and agreed price, and then sign.";
const RELOAD_TO_EDIT = "This page is out of date and did not say which scope version you loaded. Please reload the page and review the latest scope before saving.";

async function requireAuth(request: Request, env: WorkerEnv, repo: ScopeLockRepo): Promise<User | null> {
  const token = extractTokenFromRequest(request);
  if (!token) return null;
  const session = await verifySessionToken(token, sessionSecret(env));
  if (!session) return null;
  if (await isSessionRevoked(env, token, session.jti)) return null;
  return repo.getUserById(session.userId);
}

export async function handleApiRequest(
  request: Request,
  env: WorkerEnv,
  repo: ScopeLockRepo,
  fetcher: typeof fetch = fetch
): Promise<Response> {
  try {
    return await routeApiRequest(request, env, repo, fetcher);
  } catch (error) {
    if (error instanceof SessionRevocationUnavailable) {
      return json({ error: error.message, code: "session_verification_unavailable" }, 503);
    }
    throw error;
  }
}

async function routeApiRequest(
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
      revocation: sessionRevocationMode(env),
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
    requireDenylist(env);
    const body = await readJson<{ accessToken?: string }>(request);
    if (!body?.accessToken) {
      return json({ error: "Pi sign-in requires accessToken." }, 400);
    }
    try {
      const identity = await verifyPiAccessToken(body.accessToken, env, fetcher);
      const user = await repo.upsertUser(identity.piUid, identity.username);
      const token = await createSessionToken(user, sessionSecret(env));
      return sessionCookieResponse({ user: sanitizeUser(user), sessionToken: token }, request.url, buildSessionCookie(token, request.url));
    } catch (err) {
      return json({ error: (err as Error).message || "Pi authentication failed." }, 401);
    }
  }

  // Auth: Local/Sandbox Demo Sign-In (ONLY when explicitly enabled in env)
  if (path === "/api/auth/demo" && method === "POST") {
    if (env.ALLOW_LOCAL_SANDBOX_AUTH !== "true") {
      return json({ error: "Sandbox demo sign-in is disabled in production." }, 403);
    }
    requireDenylist(env);
    const body = await readJson<{ username?: string }>(request);
    const uname = (body?.username || "pioneer_homeowner").replace(/[^a-zA-Z0-9_]/g, "").slice(0, 24) || "pioneer_homeowner";
    const user = await repo.upsertUser("sandbox_uid_" + uname, uname);
    const token = await createSessionToken(user, sessionSecret(env));
    return sessionCookieResponse({ user: sanitizeUser(user), sessionToken: token }, request.url, buildSessionCookie(token, request.url));
  }

  if (path === "/api/auth/me" && method === "GET") {
    const user = await requireAuth(request, env, repo);
    if (!user) return json({ user: null }, 200);
    return json({ user: sanitizeUser(user) }, 200);
  }

  if (path === "/api/auth/logout" && method === "POST") {
    // If revocation fails, keep the cookies so the client can retry signing out.
    await revokeRequestSessions(request, env, sessionSecret(env));
    return sessionCookieResponse({ ok: true }, request.url, clearSessionCookie(request.url));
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
    const items: JobListItem[] = await Promise.all(
      jobs.map(async (job) => {
        const quotes = await repo.listQuotes(job.id);
        const priced = quotes.find((q) => q.id === job.winningQuoteId) ?? quotes[0];
        return { ...job, priceUsd: priced ? priced.totalAmount : null };
      })
    );
    return json({ jobs: items });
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
    const defaultScope = createDefaultScope(category, body.title.trim());
    const { piUsdRate: scopeRate } = await resolveLivePiUsdRate(env, fetcher);
    const scope: ScopeDefinition = {
      ...defaultScope,
      piAllowances: {
        cap: recordPi(defaultScope.allowanceCapUsd, scopeRate, now),
        used: recordPi(defaultScope.allowanceUsedUsd, scopeRate, now),
      },
    };
    const scopeHash = await computeScopeHash(jobId, 1, scope, { winningQuoteId: null, winningQuoteTotal: null });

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

    if (body && "winningQuoteId" in body) {
      const nextWinner = body.winningQuoteId ? body.winningQuoteId : null;
      // A real winner change also starts a new unsigned scope version whose hash covers the new winner and total.
      const changed = await changeWinnerAndRequireResign(repo, jobId, nextWinner, "set");
      if (changed === "missing_quote") {
        return json({ error: "Winning quote not found for this job." }, 404);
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

    // Write only the fields this request changes so a concurrent winner change is not overwritten.
    if (details.title !== undefined || details.propertyOrVehicle !== undefined || details.status !== undefined) {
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
      exactPi?: unknown;
      warrantyText?: string;
      timelineText?: string;
      verifiedPro?: boolean;
    }>(request);
    if (!body?.contractorName?.trim()) return json({ error: "Contractor name is required." }, 400);

    const invalidPi = (error: string) => json({ error, code: "invalid_exact_pi" }, 422);
    if (body.rawText !== undefined && typeof body.rawText !== "string") {
      return json({ error: "Quote text must be a string." }, 400);
    }
    const textError = validateEnteredPiText(body.rawText || "");
    if (textError) return invalidPi(textError);

    const { piUsdRate: quoteRate } = await resolveLivePiUsdRate(env, fetcher);
    const parsed = parseQuoteText(body.rawText || "", job.category, quoteRate);
    const partsTotal = typeof body.partsTotal === "number" && body.partsTotal >= 0 ? body.partsTotal : parsed.partsTotal;
    const laborTotal = typeof body.laborTotal === "number" && body.laborTotal >= 0 ? body.laborTotal : parsed.laborTotal;
    const otherTotal = typeof body.otherTotal === "number" && body.otherTotal >= 0 ? body.otherTotal : parsed.otherTotal;
    const totalAmount =
      typeof body.totalAmount === "number" && body.totalAmount > 0
        ? body.totalAmount
        : parsed.totalAmount || Math.round((partsTotal + laborTotal + otherTotal) * 100) / 100;
    if (body.exactPi !== undefined) {
      const error = validateExactPi(body.exactPi, totalAmount, quoteRate);
      if (error) return invalidPi(error);
    }
    for (const [index, item] of parsed.lineItems.entries()) {
      const entered = parsed.enteredPi?.lines[index];
      if (typeof entered === "number") {
        const error = validateExactPi(entered, item.amount, quoteRate);
        if (error) return invalidPi(error);
      }
    }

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

    const rateAt = new Date().toISOString();
    const storedLines = parsed.lineItems.map((item, index) => ({
      ...item,
      piAmount: recordPi(item.amount, quoteRate, rateAt, parsed.enteredPi?.lines[index]),
    }));
    const categoryPi = (category: "parts" | "labor" | "other", override: number | undefined, value: number): StoredPi => {
      if (typeof override === "number" && override >= 0) return recordPi(value, quoteRate, rateAt);
      if (storedLines.length === 0) return recordPi(value, quoteRate, rateAt);
      const sum = storedLines.reduce((acc, item) => {
        const itemCategory = item.category === "parts" || item.category === "labor" ? item.category : "other";
        return itemCategory === category ? acc + item.piAmount.pi : acc;
      }, 0);
      return { pi: roundPi(sum), rateAt, piUsdRate: quoteRate };
    };
    let totalPi: StoredPi;
    if (typeof body.exactPi === "number") {
      totalPi = recordPi(totalAmount, quoteRate, rateAt, body.exactPi);
    } else if (typeof body.totalAmount === "number" && body.totalAmount > 0) {
      totalPi = recordPi(totalAmount, quoteRate, rateAt);
    } else if (parsed.enteredPi?.hasExplicitTotal && parsed.enteredPi.explicitTotal !== null) {
      totalPi = recordPi(totalAmount, quoteRate, rateAt, parsed.enteredPi.explicitTotal);
    } else if (parsed.enteredPi && !parsed.enteredPi.hasExplicitTotal && storedLines.length > 0) {
      totalPi = { pi: roundPi(storedLines.reduce((sum, item) => sum + item.piAmount.pi, 0)), rateAt, piUsdRate: quoteRate };
    } else {
      totalPi = recordPi(totalAmount, quoteRate, rateAt);
    }
    const piAmounts: QuotePiAmounts = {
      parts: categoryPi("parts", body.partsTotal, partsTotal),
      labor: categoryPi("labor", body.laborTotal, laborTotal),
      other: categoryPi("other", body.otherTotal, otherTotal),
      total: totalPi,
    };
    if (storedLines.length === 0 && parsed.enteredPi?.explicitTotal != null && !(typeof body.otherTotal === "number" && body.otherTotal >= 0)) {
      piAmounts.other = recordPi(otherTotal, quoteRate, rateAt, parsed.enteredPi.explicitTotal);
    }

    const hasDirectPi = body.exactPi !== undefined || Boolean(parsed.enteredPi);
    if (hasDirectPi) {
      const error = validateExactPi(piAmounts.total.pi, totalAmount, quoteRate);
      if (error) return invalidPi(error);
    }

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
      lineItems: storedLines,
      piAmounts,
      flags,
      licenseNumber: "",
      licensePhotoUrl: null,
      insuranceExpiry: "",
      insurancePhotoUrl: null,
      verifiedPro: Boolean(body.verifiedPro),
      createdAt: new Date().toISOString(),
    };
    await repo.createQuote(quote);
    if (!job.winningQuoteId) {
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
      if (typeof body?.verifiedPro === "boolean") q.verifiedPro = body.verifiedPro;
      await repo.updateQuote(q);
      return json({ quote: q });
    }
    if (method === "DELETE") {
      const deleted = await repo.deleteQuoteUnlessNegativeCredit(q.id, jobId);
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
      // Clear the winner only if it still points at the deleted quote, touching only winning_quote_id,
      // so a newer winner or status saved meanwhile is kept.
      // If this clears the recorded winner, the agreed base changes, so start a new unsigned scope version.
      await changeWinnerAndRequireResign(repo, jobId, q.id, "clear");
      return json({ ok: true });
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
    const now = new Date().toISOString();
    const submittedScope = body.scope;
    const piAllowances: { cap?: StoredPi; used?: StoredPi } = {};
    let scopeRate: number | null = null;
    for (const [key, field] of [["cap", "allowanceCapUsd"], ["used", "allowanceUsedUsd"]] as const) {
      const previous = job.scope.piAllowances?.[key];
      if (submittedScope[field] === job.scope[field]) {
        // Preserve the originally recorded Pi. Older scopes continue to use the legacy conversion.
        if (previous) piAllowances[key] = previous;
      } else {
        if (scopeRate === null) scopeRate = (await resolveLivePiUsdRate(env, fetcher)).piUsdRate;
        piAllowances[key] = recordPi(Number(submittedScope[field]), scopeRate, now);
      }
    }
    const scopeWithoutPi = { ...submittedScope };
    delete scopeWithoutPi.piAllowances;
    const nextScope: ScopeDefinition = {
      ...scopeWithoutPi,
      ...(piAllowances.cap || piAllowances.used ? { piAllowances } : {}),
    };
    const nextHash = await computeScopeHash(job.id, nextVersion, nextScope, await agreementFor(repo, job.id, job.winningQuoteId));

    // Any edit invalidates prior signatures so both parties re-approve the exact hashed version.
    // Write only the scope, signature, and status columns; the winner and shield flag stay as stored.
    const ver: ScopeVersionRecord = {
      id: generateId("sv"),
      jobId: job.id,
      version: nextVersion,
      scope: nextScope,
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
      { scope: nextScope, scopeVersion: nextVersion, scopeHash: nextHash },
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

  // Final contractor payment: a non-custodial request derived from saved job data.
  if (subPath === "/final-payment" && method === "GET") {
    const quote = job.winningQuoteId ? await repo.getQuote(job.winningQuoteId) : null;
    if (!quote || quote.jobId !== jobId) {
      return json({ error: "Choose a winning quote before preparing the final payment." }, 409);
    }
    const [changeOrders, milestones] = await Promise.all([
      repo.listChangeOrders(jobId),
      repo.listMilestones(jobId),
    ]);
    if (changeOrders.some((co) => co.status === "pending")) {
      return json({ error: "Decide all pending change orders before preparing the final payment." }, 409);
    }
    let payment = calculateFinalPayment(job, quote, changeOrders, milestones, null);
    if (!payment) {
      const live = await resolveLivePiUsdRate(env, fetcher);
      payment = calculateFinalPayment(job, quote, changeOrders, milestones, live.piUsdRate);
    }
    if (!payment) return json({ error: "The current Pi rate is unavailable." }, 503);
    return json({ payment });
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
    ms.status = "confirmed_paid";
    ms.receiptTxid = (body?.receiptTxid || "direct-pi-confirmed").trim();
    ms.confirmedAt = new Date().toISOString();
    await repo.updateMilestone(ms);
    return json({ milestone: ms });
  }

  return json({ error: "Not found." }, 404);
}
