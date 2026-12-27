import type {
  ChangeOrder,
  ContractorLink,
  Job,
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

let sessionToken: string | null =
  typeof window !== "undefined" ? window.localStorage.getItem("scopelock_token") : null;

export function setSessionToken(token: string | null): void {
  sessionToken = token;
  if (typeof window !== "undefined") {
    if (token) window.localStorage.setItem("scopelock_token", token);
    else window.localStorage.removeItem("scopelock_token");
  }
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
    credentials: "include",
  });
  const data = (await res.json().catch(() => ({}))) as { error?: string } & T;
  if (!res.ok) {
    throw new Error(data.error || "Request failed (" + res.status + ")");
  }
  return data;
}

export const api = {
  health: () =>
    apiFetch<{ ok: boolean; app: string; mode: string; localSandboxAuth: boolean }>("/api/health"),

  me: () => apiFetch<{ user: User | null }>("/api/auth/me"),

  signInWithPi: async (accessToken: string) => {
    const res = await apiFetch<{ user: User; sessionToken: string }>("/api/auth/pi", {
      method: "POST",
      body: JSON.stringify({ accessToken }),
    });
    setSessionToken(res.sessionToken);
    return res.user;
  },

  signInSandboxDemo: async (username = "pioneer_homeowner") => {
    const res = await apiFetch<{ user: User; sessionToken: string }>("/api/auth/demo", {
      method: "POST",
      body: JSON.stringify({ username }),
    });
    setSessionToken(res.sessionToken);
    return res.user;
  },

  logout: async () => {
    await apiFetch<{ ok: boolean }>("/api/auth/logout", { method: "POST" });
    setSessionToken(null);
  },

  listJobs: () => apiFetch<{ jobs: Job[] }>("/api/jobs"),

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
