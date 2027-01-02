import type { QuotePiAmounts, StoredPi } from "./piStorage.ts";

export type JobDomain = "home" | "auto";

export type JobCategory =
  | "plumbing"
  | "roofing"
  | "electrical"
  | "hvac"
  | "remodel"
  | "brakes"
  | "transmission"
  | "bodywork"
  | "diagnostics";

export type JobStatus = "quoting" | "locked" | "in_progress" | "completed";
export type UserTier = "free" | "project_shield" | "pro_contractor";

export interface User {
  id: string;
  piUid: string;
  username: string;
  tier: UserTier;
  createdAt: string;
}

export interface QuoteLineItem {
  piAmount?: StoredPi;
  description: string;
  category: "parts" | "labor" | "permit" | "disposal" | "allowance" | "other";
  amount: number;
}

export interface QuoteFlag {
  code: string;
  severity: "high" | "medium" | "info";
  title: string;
  detail: string;
  suggestedQuestion: string;
}

export interface Quote {
  /** Pi amounts recorded when the quote was saved. Absent on older quotes. */
  piAmounts?: QuotePiAmounts;
  id: string;
  jobId: string;
  contractorName: string;
  contractorPhone: string;
  contractorPiUsername: string;
  rawText: string;
  photoDataUrl?: string | null;
  partsTotal: number;
  laborTotal: number;
  otherTotal: number;
  totalAmount: number;
  warrantyText: string;
  timelineText: string;
  lineItems: QuoteLineItem[];
  flags: QuoteFlag[];
  licenseNumber: string;
  licensePhotoUrl?: string | null;
  insuranceExpiry: string;
  insurancePhotoUrl?: string | null;
  verifiedPro: boolean;
  createdAt: string;
}

export interface ScopeDefinition {
  piAllowances?: {
    cap?: StoredPi;
    used?: StoredPi;
  };
  summary: string;
  included: string[];
  excluded: string[];
  maxRevisions: number;
  revisionsUsed: number;
  allowanceCapUsd: number;
  allowanceUsedUsd: number;
  warrantyTerms: string;
  timelineTerms: string;
  cleanupAndDisposal: string;
  paymentScheduleNote: string;
}

export interface ScopeVersionRecord {
  id: string;
  jobId: string;
  version: number;
  scope: ScopeDefinition;
  scopeHash: string;
  ownerSignedName?: string | null;
  ownerSignedAt?: string | null;
  contractorSignedName?: string | null;
  contractorSignedAt?: string | null;
  createdAt: string;
}

export interface ContractorLink {
  id: string;
  jobId: string;
  tokenPreview: string;
  contractorLabel: string;
  revoked: boolean;
  views: number;
  lastViewedAt?: string | null;
  createdAt: string;
  shareToken?: string;
}

export interface ChangeOrder {
  id: string;
  jobId: string;
  coNumber: string;
  proposedBy: "contractor" | "owner";
  proposerName: string;
  description: string;
  reason: string;
  priceDelta: number;
  timelineDelta: string;
  photoDataUrl?: string | null;
  photoHash: string;
  scopeHashRef: string;
  status: "pending" | "approved" | "declined";
  decisionNote: string;
  decidedAt?: string | null;
  createdAt: string;
}

export interface ProgressPhoto {
  id: string;
  jobId: string;
  stage: "before" | "during" | "after";
  caption: string;
  photoDataUrl: string;
  sha256Hash: string;
  takenAt: string;
  createdAt: string;
}

export interface PunchItem {
  id: string;
  jobId: string;
  title: string;
  notes: string;
  status: "open" | "signed_off";
  signoffPhotoUrl?: string | null;
  signoffPhotoHash: string;
  signedOffAt?: string | null;
  createdAt: string;
}

export interface Milestone {
  id: string;
  jobId: string;
  title: string;
  amountUsd: number;
  contractorPiUsername: string;
  status: "pending" | "requested" | "confirmed_paid";
  receiptTxid: string;
  confirmedAt?: string | null;
  createdAt: string;
}

export interface Job {
  id: string;
  ownerId: string;
  title: string;
  domain: JobDomain;
  category: JobCategory;
  propertyOrVehicle: string;
  status: JobStatus;
  winningQuoteId?: string | null;
  scope: ScopeDefinition;
  scopeVersion: number;
  scopeHash: string;
  ownerSignedName?: string | null;
  ownerSignedAt?: string | null;
  contractorSignedName?: string | null;
  contractorSignedAt?: string | null;
  shieldUnlocked: boolean;
  createdAt: string;
  updatedAt: string;
}

/** Job list entry with the winning quote total, or the first quote total while quoting. */
export interface JobListItem extends Job {
  priceUsd: number | null;
}

export interface JobBundle {
  job: Job;
  quotes: Quote[];
  scopeVersions: ScopeVersionRecord[];
  contractorLinks: ContractorLink[];
  changeOrders: ChangeOrder[];
  photos: ProgressPhoto[];
  punchItems: PunchItem[];
  milestones: Milestone[];
}

export interface PartsMarkupOutlier {
  quoteId: string;
  contractorName: string;
  partsTotal: number;
  benchmarkParts: number;
  markupPercent: number;
  dollarDiff: number;
}

export interface DriftAlert {
  id: string;
  severity: "high" | "medium" | "info";
  title: string;
  message: string;
  actionLabel?: string;
  actionType?: "draft_co" | "review_co" | "export_pdf" | "open_punch";
}
