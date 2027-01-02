import { localStore } from "./storage.ts";
import type { FinalPayment } from "../../shared/finalPayment.ts";
import { ApiError } from "./actions.ts";
import type {
  ChangeOrder,
  ContractorLink,
  Job,
  JobListItem,
  JobBundle,
  JobCategory,
  JobDomain,
  Milestone,
  ProgressPhoto,
  PunchItem,
  Quote,
  ScopeDefinition,
  User,
} from "../../shared/types.ts";

const SIGNED_OUT_KEY = "scopelock_signed_out";
const SIGNED_OUT_MAX_AGE_SECONDS = 60 * 60 * 24 * 7;

// Cookies survive reloads even when localStorage and sessionStorage are blocked,
// so the signed-out marker is mirrored into a first-party cookie.
function readSignedOutCookie(): boolean {
  if (typeof document === "undefined") return false;
  try {
    return document.cookie.split(/;\s*/).includes(SIGNED_OUT_KEY + "=1");
  } catch {
    return false;
  }
}

function writeSignedOutCookie(signedOut: boolean): void {
  if (typeof document === "undefined") return;
  try {
    const secure = typeof location !== "undefined" && location.protocol === "https:";
    const attributes = "; Path=/; SameSite=" + (secure ? "None; Secure; Partitioned" : "Lax");
    document.cookie = signedOut
      ? SIGNED_OUT_KEY + "=1; Max-Age=" + SIGNED_OUT_MAX_AGE_SECONDS + attributes
      : SIGNED_OUT_KEY + "=; Max-Age=0" + attributes;
  } catch {
    // Cookies unavailable; the storage marker and in-memory state still apply.
  }
}

function persistedSignedOut(): boolean {
  return readSignedOutCookie() || localStore.getItem(SIGNED_OUT_KEY) === "1";
}

let locallySignedOut = persistedSignedOut();
let sessionToken: string | null = locallySignedOut ? null : localStore.getItem("scopelock_token");

// Tokens here are held only in memory for the server sign-out request.
let logoutSession: { token: string | null } | null = null;
let retrySession: { token: string | null } | null = null;
let logoutRequest: Promise<void> | null = null;

export type SessionChange = "signed-out" | "signed-in";
type SessionListener = (change: SessionChange) => void;
const sessionListeners = new Set<SessionListener>();

export function onLocalSessionChange(listener: SessionListener): () => void {
  sessionListeners.add(listener);
  return () => sessionListeners.delete(listener);
}

function emitSessionChange(change: SessionChange): void {
  for (const listener of sessionListeners) listener(change);
}

function markSignedOut(): void {
  locallySignedOut = true;
  setSessionToken(null);
  localStore.setItem(SIGNED_OUT_KEY, "1");
  writeSignedOutCookie(true);
}

export function setSessionToken(token: string | null): void {
  sessionToken = token;
  if (token) {
    localStore.setItem("scopelock_token", token);
    locallySignedOut = false;
    retrySession = null;
    localStore.removeItem(SIGNED_OUT_KEY);
    writeSignedOutCookie(false);
  } else {
    localStore.removeItem("scopelock_token");
  }
}

export function clearLocalSession(): void {
  logoutSession = { token: sessionToken ?? (locallySignedOut ? null : localStore.getItem("scopelock_token")) };
  retrySession = null;
  markSignedOut();
  emitSessionChange("signed-out");
}

/** Applies a sign-out performed in another tab without sending another server request. */
export function applyRemoteSignOut(): void {
  logoutSession = null;
  retrySession = null;
  markSignedOut();
}

export function isLocallySignedOut(): boolean {
  return locallySignedOut;
}

/**
 * Re-reads the persisted signed-out markers, which another tab may have changed.
 * Returns true when this tab must show the signed-out screen.
 */
export function syncSignedOutFromOtherTabs(): boolean {
  if (locallySignedOut) adoptRemoteSignIn();
  else if (persistedSignedOut()) applyRemoteSignOut();
  return locallySignedOut;
}

/**
 * Adopts a sign-in performed in another tab. Pass force when the other tab
 * announced the sign-in, because a tab with blocked storage keeps its own
 * in-memory signed-out marker that the other tab cannot clear.
 */
export function adoptRemoteSignIn(force = false): void {
  if (locallySignedOut && (force || !persistedSignedOut())) {
    localStore.removeItem(SIGNED_OUT_KEY);
    writeSignedOutCookie(false);
    locallySignedOut = false;
    sessionToken = localStore.getItem("scopelock_token");
  }
}

/** Reads the session from the server, including a session another tab signed in to. */
export async function recheckSession(): Promise<User | null> {
  if (syncSignedOutFromOtherTabs()) return null;
  adoptRemoteSignIn();
  const me = await api.me();
  return me.user;
}

async function apiFetch<T>(path: string, init?: RequestInit): Promise<T> {
  const headers: Record<string, string> = {
    Accept: "application/json",
    ...(init?.body ? { "Content-Type": "application/json" } : {}),
    ...(sessionToken ? { Authorization: "Bearer " + sessionToken } : {}),
  };
  const res = await fetch(path, {
    ...init,
    headers: { ...headers, ...(init?.headers as Record<string, string> | undefined) },
    // The HttpOnly cookie may remain if the server sign-out failed.
    credentials: locallySignedOut ? "omit" : "include",
  });
  const data = (await res.json().catch(() => ({}))) as { error?: string } & T;
  if (!res.ok) {
    throw new ApiError(data.error || "Request failed (" + res.status + ")", res.status);
  }
  return data;
}

async function sendLogout(token: string | null): Promise<void> {
  const request = (async () => {
    const res = await fetch("/api/auth/logout", {
      method: "POST",
      headers: {
        Accept: "application/json",
        ...(token ? { Authorization: "Bearer " + token } : {}),
      },
      credentials: "include",
    });
    const data = (await res.json().catch(() => ({}))) as { error?: string };
    if (!res.ok) throw new ApiError(data.error || "Request failed (" + res.status + ")", res.status);
  })();
  const settled = request.then(() => undefined, () => undefined);
  logoutRequest = settled;
  try {
    await request;
  } finally {
    if (logoutRequest === settled) logoutRequest = null;
  }
}

export const api = {
  health: () =>
    apiFetch<{ ok: boolean; app: string; mode: string; localSandboxAuth: boolean }>("/api/health"),

  me: () => apiFetch<{ user: User | null }>("/api/auth/me"),

  signInWithPi: async (accessToken: string) => {
    if (logoutRequest) await logoutRequest;
    const res = await apiFetch<{ user: User; sessionToken: string }>("/api/auth/pi", {
      method: "POST",
      body: JSON.stringify({ accessToken }),
    });
    setSessionToken(res.sessionToken);
    emitSessionChange("signed-in");
    return res.user;
  },

  signInSandboxDemo: async (username = "pioneer_homeowner") => {
    if (logoutRequest) await logoutRequest;
    const res = await apiFetch<{ user: User; sessionToken: string }>("/api/auth/demo", {
      method: "POST",
      body: JSON.stringify({ username }),
    });
    setSessionToken(res.sessionToken);
    emitSessionChange("signed-in");
    return res.user;
  },

  logout: async () => {
    if (!logoutSession) clearLocalSession();
    const previous = logoutSession;
    logoutSession = null;
    const token = previous?.token ?? null;
    try {
      await sendLogout(token);
    } catch (error) {
      if (locallySignedOut) retrySession = { token };
      throw error;
    }
  },

  retryLogout: async () => {
    const previous = retrySession;
    if (!previous) return;
    // Keep the in-memory retry session until the server confirms the sign-out.
    await sendLogout(previous.token);
    if (retrySession === previous) retrySession = null;
  },

  listJobs: () => apiFetch<{ jobs: JobListItem[] }>("/api/jobs"),

  createJob: (payload: {
    title: string;
    domain: JobDomain;
    category: JobCategory;
    propertyOrVehicle: string;
  }) =>
    apiFetch<{ job: Job; bundle: JobBundle }>("/api/jobs", {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  getJobBundle: (jobId: string) => apiFetch<JobBundle>("/api/jobs/" + jobId),

  updateJob: (jobId: string, payload: Partial<Pick<Job, "title" | "propertyOrVehicle" | "status" | "winningQuoteId">>) =>
    apiFetch<{ job: Job }>("/api/jobs/" + jobId, {
      method: "PATCH",
      body: JSON.stringify(payload),
    }),

  addQuote: (
    jobId: string,
    payload: {
      contractorName: string;
      contractorPhone?: string;
      contractorPiUsername?: string;
      rawText: string;
      photoDataUrl?: string | null;
      partsTotal?: number;
      laborTotal?: number;
      totalAmount?: number;
      warrantyText?: string;
      timelineText?: string;
      verifiedPro?: boolean;
    }
  ) =>
    apiFetch<{ quote: Quote }>("/api/jobs/" + jobId + "/quotes", {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  updateQuote: (jobId: string, quoteId: string, payload: Partial<Quote>) =>
    apiFetch<{ quote: Quote }>("/api/jobs/" + jobId + "/quotes/" + quoteId, {
      method: "PATCH",
      body: JSON.stringify(payload),
    }),

  deleteQuote: (jobId: string, quoteId: string) =>
    apiFetch<{ ok: boolean }>("/api/jobs/" + jobId + "/quotes/" + quoteId, {
      method: "DELETE",
    }),

  updateScope: (jobId: string, scope: ScopeDefinition, loaded: { scopeVersion: number; scopeHash: string }) =>
    apiFetch<{ job: Job }>("/api/jobs/" + jobId + "/scope", {
      method: "PUT",
      body: JSON.stringify({ scope, expectedScopeVersion: loaded.scopeVersion, expectedScopeHash: loaded.scopeHash }),
    }),

  signScope: (
    jobId: string,
    role: "owner" | "contractor",
    signerName: string,
    seen: { scopeVersion: number; scopeHash: string }
  ) =>
    apiFetch<{ job: Job }>("/api/jobs/" + jobId + "/scope/sign", {
      method: "POST",
      body: JSON.stringify({ role, signerName, scopeVersion: seen.scopeVersion, scopeHash: seen.scopeHash }),
    }),

  createContractorLink: (jobId: string, contractorLabel: string) =>
    apiFetch<{ link: ContractorLink; sharePath: string }>("/api/jobs/" + jobId + "/contractor-link", {
      method: "POST",
      body: JSON.stringify({ contractorLabel }),
    }),

  revokeContractorLink: (jobId: string, linkId: string) =>
    apiFetch<{ ok: boolean }>("/api/jobs/" + jobId + "/contractor-link/" + linkId + "/revoke", {
      method: "POST",
    }),

  createChangeOrder: (
    jobId: string,
    payload: {
      description: string;
      reason: string;
      priceDelta: number;
      timelineDelta?: string;
      photoDataUrl?: string | null;
    }
  ) =>
    apiFetch<{ changeOrder: ChangeOrder }>("/api/jobs/" + jobId + "/change-orders", {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  decideChangeOrder: (jobId: string, coId: string, decision: "approved" | "declined", note = "") =>
    apiFetch<{ changeOrder: ChangeOrder }>("/api/jobs/" + jobId + "/change-orders/" + coId + "/decide", {
      method: "POST",
      body: JSON.stringify({ decision, note }),
    }),

  addPhoto: (
    jobId: string,
    payload: { stage: "before" | "during" | "after"; caption: string; photoDataUrl: string }
  ) =>
    apiFetch<{ photo: ProgressPhoto }>("/api/jobs/" + jobId + "/photos", {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  addPunchItem: (jobId: string, payload: { title: string; notes?: string }) =>
    apiFetch<{ item: PunchItem }>("/api/jobs/" + jobId + "/punch-list", {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  signOffPunchItem: (jobId: string, itemId: string, payload: { signoffPhotoUrl: string; notes?: string }) =>
    apiFetch<{ item: PunchItem }>("/api/jobs/" + jobId + "/punch-list/" + itemId + "/signoff", {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  addMilestone: (jobId: string, payload: { title: string; amountUsd: number; contractorPiUsername: string }) =>
    apiFetch<{ milestone: Milestone }>("/api/jobs/" + jobId + "/milestones", {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  confirmMilestonePaid: (jobId: string, milestoneId: string, receiptTxid: string) =>
    apiFetch<{ milestone: Milestone }>("/api/jobs/" + jobId + "/milestones/" + milestoneId + "/confirm", {
      method: "POST",
      body: JSON.stringify({ receiptTxid }),
    }),

  getPegPayQuote: () =>
    apiFetch<{
      publishableKey: string;
      piUsdRate: number;
      offers: { id: string; name: string; usdPrice: number; piAmount: number; billingLabel: string }[];
    }>("/api/pegpay/quote"),

  getFinalPayment: (jobId: string) =>
    apiFetch<{ payment: FinalPayment }>("/api/jobs/" + jobId + "/final-payment"),

  unlockPegPayOffer: (offerId: "project_shield" | "pro_contractor", jobId?: string, pegpayPaymentId?: string) =>
    apiFetch<{ ok: boolean; user: User; piAmount: number; pegpayPaymentId: string }>("/api/pegpay/unlock", {
      method: "POST",
      body: JSON.stringify({ offerId, jobId, pegpayPaymentId }),
    }),

  // Zero-login Contractor Portal
  getContractorPortal: (token: string) =>
    apiFetch<{
      contractorLabel: string;
      job: Job;
      winningQuote: Quote | null;
      changeOrders: ChangeOrder[];
      milestones: Milestone[];
    }>("/api/contractor/" + token),

  contractorSubmitChangeOrder: (
    token: string,
    payload: {
      proposerName: string;
      description: string;
      reason: string;
      priceDelta: number;
      timelineDelta?: string;
      photoDataUrl?: string | null;
    }
  ) =>
    apiFetch<{ changeOrder: ChangeOrder }>("/api/contractor/" + token + "/change-orders", {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  contractorSignScope: (token: string, contractorName: string, seen: { scopeVersion: number; scopeHash: string }) =>
    apiFetch<{ job: Job }>("/api/contractor/" + token + "/sign-scope", {
      method: "POST",
      body: JSON.stringify({ contractorName, scopeVersion: seen.scopeVersion, scopeHash: seen.scopeHash }),
    }),
};
