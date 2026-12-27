import type { D1Database } from "@cloudflare/workers-types";
import type {
  ChangeOrder,
  ContractorLink,
  Job,
  JobBundle,
  Milestone,
  ProgressPhoto,
  PunchItem,
  Quote,
  ScopeDefinition,
  ScopeVersionRecord,
  User,
  UserTier,
} from "../shared/types.ts";
import { generateId } from "./shield.ts";

export interface ScopeLockRepo {
  upsertUser(piUid: string, username: string): Promise<User>;
  getUserById(id: string): Promise<User | null>;
  updateUserTier(id: string, tier: UserTier): Promise<void>;

  listJobs(ownerId: string): Promise<Job[]>;
  getJob(jobId: string): Promise<Job | null>;
  createJob(job: Job, initialVersion: ScopeVersionRecord, defaultPunch: PunchItem[]): Promise<Job>;
  updateJob(job: Job): Promise<void>;

  listQuotes(jobId: string): Promise<Quote[]>;
  getQuote(quoteId: string): Promise<Quote | null>;
  createQuote(quote: Quote): Promise<Quote>;
  updateQuote(quote: Quote): Promise<void>;
  deleteQuote(quoteId: string): Promise<void>;

  listScopeVersions(jobId: string): Promise<ScopeVersionRecord[]>;
  addScopeVersion(ver: ScopeVersionRecord): Promise<void>;
  updateLatestScopeVersionSignatures(
    jobId: string,
    version: number,
    sigs: {
      ownerSignedName?: string | null;
      ownerSignedAt?: string | null;
      contractorSignedName?: string | null;
      contractorSignedAt?: string | null;
    }
  ): Promise<void>;

  listContractorLinks(jobId: string): Promise<ContractorLink[]>;
  createContractorLink(link: ContractorLink & { tokenHash: string }): Promise<void>;
  findContractorLinkByHash(tokenHash: string): Promise<(ContractorLink & { tokenHash: string }) | null>;
  incrementContractorLinkView(linkId: string): Promise<void>;
  revokeContractorLink(linkId: string, jobId: string): Promise<boolean>;

  listChangeOrders(jobId: string): Promise<ChangeOrder[]>;
  getChangeOrder(coId: string): Promise<ChangeOrder | null>;
  createChangeOrder(co: ChangeOrder): Promise<ChangeOrder>;
  updateChangeOrder(co: ChangeOrder): Promise<void>;
  /**
   * Apply a decision only while the change order is still pending.
   * Approving a credit is refused when the resulting project total would be negative.
   * The check and the write happen in one conditional update so concurrent decisions cannot overwrite each other.
   */
  decideChangeOrderIfPending(
    co: ChangeOrder
  ): Promise<"applied" | "not_pending" | "would_go_negative">;
  /**
   * Delete a quote, but refuse when it is the winning quote and approved credits
   * would leave the project total below zero once that quote is gone.
   */
  deleteQuoteUnlessNegativeCredit(quoteId: string, jobId: string): Promise<"deleted" | "blocked" | "missing">;
  /**
   * Change the recorded winning quote (or clear it) only when the resulting project total
   * (new winning quote, or 0 when cleared, plus approved change orders) would not be negative.
   * The check and the write happen in one conditional update.
   */
  setWinningQuoteUnlessNegative(
    jobId: string,
    winningQuoteId: string | null,
    updatedAt: string
  ): Promise<"applied" | "missing_quote" | "would_go_negative">;
  /** Update only the job's title, property, and status. Never writes winning_quote_id or scope fields. */
  updateJobDetails(
    jobId: string,
    fields: { title?: string; propertyOrVehicle?: string; status?: Job["status"] },
    updatedAt: string
  ): Promise<void>;
  /** Move a job from locked to in_progress, touching only the status. Leaves the winner and every other field as stored. */
  markLockedJobInProgress(jobId: string, updatedAt: string): Promise<void>;
  /**
   * Record the first winning quote only while the job still has none recorded.
   * Touches only winning_quote_id, so a winner chosen by a concurrent request is never replaced
   * and no other column is written from a stale copy.
   */
  assignFirstWinningQuoteIfNone(jobId: string, quoteId: string, updatedAt: string): Promise<boolean>;
  /**
   * Clear the winning quote only while it still points at this quote (used after that quote is deleted).
   * Touches only winning_quote_id.
   */
  clearWinningQuoteIfMatches(jobId: string, quoteId: string, updatedAt: string): Promise<void>;
  /**
   * Change the recorded winning quote and, in the same atomic write, move the job to a new
   * unsigned scope version whose hash covers the new winning quote and its total.
   * The write applies only while the job still has the scope version, hash, and winner the caller read.
   * mode "set": apply winningQuoteId (or clear it when null) unless the resulting total would be negative.
   * mode "first": record winningQuoteId only while no winner is recorded.
   * mode "clear": clear the winner only while it still points at winningQuoteId.
   * Returns "unchanged" when the stored winner already equals the requested one (nothing is written).
   */
  changeWinningQuoteWithSnapshot(
    jobId: string,
    winningQuoteId: string | null,
    mode: "set" | "first" | "clear",
    updatedAt: string,
    expected: { scopeVersion: number; scopeHash: string; winningQuoteId: string | null },
    snapshot: { scopeVersion: number; scopeHash: string; versionId: string }
  ): Promise<"applied" | "unchanged" | "stale" | "missing_quote" | "would_go_negative" | "completed">;
  /**
   * Replace a stored scope hash written in the PR #9 format with the current format (which also covers
   * the winning contractor's name and Pi username). Only the hash columns of the job and its current
   * history record change, and only while the job still has the expected version, hash, and winner and
   * the winning quote still has the total, name, and Pi username the new hash was computed from.
   * Signatures are never touched.
   */
  upgradeScopeHashFormat(
    jobId: string,
    expected: { scopeVersion: number; scopeHash: string; winningQuoteId: string | null },
    newHash: string,
    winner: { quoteId: string; totalAmount: number; contractorName: string; contractorPiUsername: string } | null
  ): Promise<boolean>;
  /**
   * Save a quote edit. When the quote is the job's winning quote and its contractor name or Pi username
   * changed, the job also moves to a new unsigned scope version in the same atomic D1 batch.
   * Returns "stale" (nothing written) when the job, winner, or quote identity changed since the caller read them,
   * and "completed" when the winning contractor identity would change on a completed job.
   * snapshot is null when the caller saw no reason to require new signatures.
   */
  updateQuoteAndResignIfWinnerIdentityChanged(
    quote: Quote,
    expectedQuote: { contractorName: string; contractorPiUsername: string },
    updatedAt: string,
    expected: { scopeVersion: number; scopeHash: string; winningQuoteId: string | null },
    snapshot: { scopeVersion: number; scopeHash: string; versionId: string } | null
  ): Promise<"saved" | "resigned" | "stale" | "missing" | "completed">;
  /**
   * Delete a quote and, when it is the recorded winning quote, clear the winner and move the job to a
   * new unsigned scope version, all in one atomic D1 batch.
   * Keeps the negative-credit guard of deleteQuoteUnlessNegativeCredit.
   */
  deleteQuoteAndResignIfWinner(
    quoteId: string,
    jobId: string,
    updatedAt: string,
    expected: { scopeVersion: number; scopeHash: string; winningQuoteId: string | null },
    snapshot: { scopeVersion: number; scopeHash: string; versionId: string }
  ): Promise<"deleted" | "deleted_winner" | "blocked" | "missing" | "completed" | "stale">;
  /**
   * Mark a milestone confirmed paid only while both parties have signed the job's current scope version.
   */
  confirmMilestoneIfSigned(
    milestoneId: string,
    jobId: string,
    receiptTxid: string,
    confirmedAt: string
  ): Promise<"confirmed" | "signatures_required">;
  /**
   * Update the job's title and property, and set status to completed only while both parties have
   * signed the current scope version. Returns false when completion was requested but signatures are missing.
   */
  updateJobDetailsForCompletion(
    jobId: string,
    fields: { title?: string; propertyOrVehicle?: string },
    updatedAt: string
  ): Promise<boolean>;
  /** Mark the project shield unlocked. Touches only shield_unlocked. */
  markShieldUnlocked(jobId: string, updatedAt: string): Promise<void>;
  /**
   * Save a scope revision: scope, version, hash, cleared signatures, and status locked -> quoting
   * (decided from the stored status). Never writes winning_quote_id or shield_unlocked.
   */
  saveScopeRevision(
    jobId: string,
    revision: { scope: ScopeDefinition; scopeVersion: number; scopeHash: string },
    updatedAt: string,
    expected: { scopeVersion: number; scopeHash: string },
    versionRecord: ScopeVersionRecord
  ): Promise<"saved" | "stale">;
  /**
   * Record one party's scope signature, touching only that party's signature columns and the status.
   * Locking is decided from the stored row:
   * - "both_signed_while_quoting": lock only when the other party has signed and the stored status is quoting.
   * - "owner_signed": lock whenever the owner has signed (contractor link behavior).
   * Never writes winning_quote_id, scope fields, or shield_unlocked.
   */
  recordScopeSignature(
    jobId: string,
    role: "owner" | "contractor",
    signerName: string,
    signedAt: string,
    lockRule: "both_signed_while_quoting" | "owner_signed",
    expected: { scopeVersion: number; scopeHash: string }
  ): Promise<"recorded" | "stale">;
  /** Copy the stored job signatures onto a scope version record, so a stale copy cannot restore an old signature. */
  syncScopeVersionSignaturesFromJob(jobId: string, version: number): Promise<void>;

  listPhotos(jobId: string): Promise<ProgressPhoto[]>;
  createPhoto(photo: ProgressPhoto): Promise<ProgressPhoto>;

  listPunchItems(jobId: string): Promise<PunchItem[]>;
  getPunchItem(itemId: string): Promise<PunchItem | null>;
  createPunchItem(item: PunchItem): Promise<PunchItem>;
  updatePunchItem(item: PunchItem): Promise<void>;

  listMilestones(jobId: string): Promise<Milestone[]>;
  getMilestone(milestoneId: string): Promise<Milestone | null>;
  createMilestone(m: Milestone): Promise<Milestone>;
  updateMilestone(m: Milestone): Promise<void>;

  recordPegPayUnlock(rec: {
    userId: string;
    jobId?: string | null;
    offerId: string;
    usdAmount: number;
    piAmount: number;
    piUsdRate: number;
    pegpayPaymentId: string;
  }): Promise<void>;

  getJobBundle(jobId: string): Promise<JobBundle | null>;
}

function parseJson<T>(raw: unknown, fallback: T): T {
  if (typeof raw !== "string" || !raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export class D1ScopeLockRepo implements ScopeLockRepo {
  private db: D1Database;
  constructor(db: D1Database) {
    this.db = db;
  }

  private mapJob(row: Record<string, unknown>): Job {
    return {
      id: String(row.id),
      ownerId: String(row.owner_id),
      title: String(row.title),
      domain: row.domain as Job["domain"],
      category: row.category as Job["category"],
      propertyOrVehicle: String(row.property_or_vehicle || ""),
      status: row.status as Job["status"],
      winningQuoteId: row.winning_quote_id ? String(row.winning_quote_id) : null,
      scope: parseJson<ScopeDefinition>(row.scope_json, {
        summary: "",
        included: [],
        excluded: [],
        maxRevisions: 2,
        revisionsUsed: 0,
        allowanceCapUsd: 0,
        allowanceUsedUsd: 0,
        warrantyTerms: "",
        timelineTerms: "",
        cleanupAndDisposal: "",
        paymentScheduleNote: "",
      }),
      scopeVersion: Number(row.scope_version || 1),
      scopeHash: String(row.scope_hash || ""),
      ownerSignedName: row.owner_signed_name ? String(row.owner_signed_name) : null,
      ownerSignedAt: row.owner_signed_at ? String(row.owner_signed_at) : null,
      contractorSignedName: row.contractor_signed_name ? String(row.contractor_signed_name) : null,
      contractorSignedAt: row.contractor_signed_at ? String(row.contractor_signed_at) : null,
      shieldUnlocked: Boolean(row.shield_unlocked),
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
    };
  }

  private mapQuote(row: Record<string, unknown>): Quote {
    return {
      id: String(row.id),
      jobId: String(row.job_id),
      contractorName: String(row.contractor_name),
      contractorPhone: String(row.contractor_phone || ""),
      contractorPiUsername: String(row.contractor_pi_username || ""),
      rawText: String(row.raw_text || ""),
      photoDataUrl: row.photo_data_url ? String(row.photo_data_url) : null,
      partsTotal: Number(row.parts_total || 0),
      laborTotal: Number(row.labor_total || 0),
      otherTotal: Number(row.other_total || 0),
      totalAmount: Number(row.total_amount || 0),
      warrantyText: String(row.warranty_text || ""),
      timelineText: String(row.timeline_text || ""),
      lineItems: parseJson(row.line_items_json, []),
      flags: parseJson(row.flags_json, []),
      licenseNumber: String(row.license_number || ""),
      licensePhotoUrl: row.license_photo_url ? String(row.license_photo_url) : null,
      insuranceExpiry: String(row.insurance_expiry || ""),
      insurancePhotoUrl: row.insurance_photo_url ? String(row.insurance_photo_url) : null,
      verifiedPro: Boolean(row.verified_pro),
      createdAt: String(row.created_at),
    };
  }

  async upsertUser(piUid: string, username: string): Promise<User> {
    const existing = await this.db
      .prepare("SELECT * FROM users WHERE pi_uid = ?")
      .bind(piUid)
      .first<Record<string, unknown>>();
    if (existing) {
      if (String(existing.username) !== username) {
        await this.db.prepare("UPDATE users SET username = ? WHERE id = ?").bind(username, existing.id).run();
      }
      return {
        id: String(existing.id),
        piUid: String(existing.pi_uid),
        username,
        tier: (existing.tier as UserTier) || "free",
        createdAt: String(existing.created_at),
      };
    }
    const id = generateId("usr");
    const createdAt = new Date().toISOString();
    await this.db
      .prepare("INSERT INTO users (id, pi_uid, username, tier, created_at) VALUES (?, ?, ?, 'free', ?)")
      .bind(id, piUid, username, createdAt)
      .run();
    return { id, piUid, username, tier: "free", createdAt };
  }

  async getUserById(id: string): Promise<User | null> {
    const row = await this.db.prepare("SELECT * FROM users WHERE id = ?").bind(id).first<Record<string, unknown>>();
    if (!row) return null;
    return {
      id: String(row.id),
      piUid: String(row.pi_uid),
      username: String(row.username),
      tier: (row.tier as UserTier) || "free",
      createdAt: String(row.created_at),
    };
  }

  async updateUserTier(id: string, tier: UserTier): Promise<void> {
    await this.db.prepare("UPDATE users SET tier = ? WHERE id = ?").bind(tier, id).run();
  }

  async listJobs(ownerId: string): Promise<Job[]> {
    const res = await this.db
      .prepare("SELECT * FROM jobs WHERE owner_id = ? ORDER BY updated_at DESC")
      .bind(ownerId)
      .all<Record<string, unknown>>();
    return (res.results || []).map((r) => this.mapJob(r));
  }

  async getJob(jobId: string): Promise<Job | null> {
    const row = await this.db.prepare("SELECT * FROM jobs WHERE id = ?").bind(jobId).first<Record<string, unknown>>();
    return row ? this.mapJob(row) : null;
  }

  async createJob(job: Job, initialVersion: ScopeVersionRecord, defaultPunch: PunchItem[]): Promise<Job> {
    await this.db
      .prepare(
        "INSERT INTO jobs (id, owner_id, title, domain, category, property_or_vehicle, status, winning_quote_id, scope_json, scope_version, scope_hash, owner_signed_name, owner_signed_at, contractor_signed_name, contractor_signed_at, shield_unlocked, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
      )
      .bind(
        job.id,
        job.ownerId,
        job.title,
        job.domain,
        job.category,
        job.propertyOrVehicle,
        job.status,
        job.winningQuoteId || null,
        JSON.stringify(job.scope),
        job.scopeVersion,
        job.scopeHash,
        job.ownerSignedName || null,
        job.ownerSignedAt || null,
        job.contractorSignedName || null,
        job.contractorSignedAt || null,
        job.shieldUnlocked ? 1 : 0,
        job.createdAt,
        job.updatedAt
      )
      .run();

    await this.addScopeVersion(initialVersion);
    for (const p of defaultPunch) {
      await this.createPunchItem(p);
    }
    return job;
  }

  async updateJob(job: Job): Promise<void> {
    await this.db
      .prepare(
        "UPDATE jobs SET title=?, property_or_vehicle=?, status=?, winning_quote_id=?, scope_json=?, scope_version=?, scope_hash=?, owner_signed_name=?, owner_signed_at=?, contractor_signed_name=?, contractor_signed_at=?, shield_unlocked=?, updated_at=? WHERE id=?"
      )
      .bind(
        job.title,
        job.propertyOrVehicle,
        job.status,
        job.winningQuoteId || null,
        JSON.stringify(job.scope),
        job.scopeVersion,
        job.scopeHash,
        job.ownerSignedName || null,
        job.ownerSignedAt || null,
        job.contractorSignedName || null,
        job.contractorSignedAt || null,
        job.shieldUnlocked ? 1 : 0,
        job.updatedAt,
        job.id
      )
      .run();
  }

  async listQuotes(jobId: string): Promise<Quote[]> {
    const res = await this.db
      .prepare("SELECT * FROM quotes WHERE job_id = ? ORDER BY created_at ASC")
      .bind(jobId)
      .all<Record<string, unknown>>();
    return (res.results || []).map((r) => this.mapQuote(r));
  }

  async getQuote(quoteId: string): Promise<Quote | null> {
    const row = await this.db.prepare("SELECT * FROM quotes WHERE id = ?").bind(quoteId).first<Record<string, unknown>>();
    return row ? this.mapQuote(row) : null;
  }

  async createQuote(q: Quote): Promise<Quote> {
    await this.db
      .prepare(
        "INSERT INTO quotes (id, job_id, contractor_name, contractor_phone, contractor_pi_username, raw_text, photo_data_url, parts_total, labor_total, other_total, total_amount, warranty_text, timeline_text, line_items_json, flags_json, license_number, license_photo_url, insurance_expiry, insurance_photo_url, verified_pro, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
      )
      .bind(
        q.id,
        q.jobId,
        q.contractorName,
        q.contractorPhone,
        q.contractorPiUsername,
        q.rawText,
        q.photoDataUrl || null,
        q.partsTotal,
        q.laborTotal,
        q.otherTotal,
        q.totalAmount,
        q.warrantyText,
        q.timelineText,
        JSON.stringify(q.lineItems),
        JSON.stringify(q.flags),
        q.licenseNumber,
        q.licensePhotoUrl || null,
        q.insuranceExpiry,
        q.insurancePhotoUrl || null,
        q.verifiedPro ? 1 : 0,
        q.createdAt
      )
      .run();
    return q;
  }

  async updateQuote(q: Quote): Promise<void> {
    await this.db
      .prepare(
        "UPDATE quotes SET contractor_name=?, contractor_phone=?, contractor_pi_username=?, license_number=?, license_photo_url=?, insurance_expiry=?, insurance_photo_url=?, verified_pro=? WHERE id=?"
      )
      .bind(
        q.contractorName,
        q.contractorPhone,
        q.contractorPiUsername,
        q.licenseNumber,
        q.licensePhotoUrl || null,
        q.insuranceExpiry,
        q.insurancePhotoUrl || null,
        q.verifiedPro ? 1 : 0,
        q.id
      )
      .run();
  }

  async deleteQuote(quoteId: string): Promise<void> {
    await this.db.prepare("DELETE FROM quotes WHERE id = ?").bind(quoteId).run();
  }

  async listScopeVersions(jobId: string): Promise<ScopeVersionRecord[]> {
    const res = await this.db
      .prepare("SELECT * FROM scope_versions WHERE job_id = ? ORDER BY version DESC")
      .bind(jobId)
      .all<Record<string, unknown>>();
    return (res.results || []).map((r) => ({
      id: String(r.id),
      jobId: String(r.job_id),
      version: Number(r.version),
      scope: parseJson<ScopeDefinition>(r.scope_json, {} as ScopeDefinition),
      scopeHash: String(r.scope_hash),
      ownerSignedName: r.owner_signed_name ? String(r.owner_signed_name) : null,
      ownerSignedAt: r.owner_signed_at ? String(r.owner_signed_at) : null,
      contractorSignedName: r.contractor_signed_name ? String(r.contractor_signed_name) : null,
      contractorSignedAt: r.contractor_signed_at ? String(r.contractor_signed_at) : null,
      createdAt: String(r.created_at),
    }));
  }

  async addScopeVersion(ver: ScopeVersionRecord): Promise<void> {
    await this.db
      .prepare(
        "INSERT INTO scope_versions (id, job_id, version, scope_json, scope_hash, owner_signed_name, owner_signed_at, contractor_signed_name, contractor_signed_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
      )
      .bind(
        ver.id,
        ver.jobId,
        ver.version,
        JSON.stringify(ver.scope),
        ver.scopeHash,
        ver.ownerSignedName || null,
        ver.ownerSignedAt || null,
        ver.contractorSignedName || null,
        ver.contractorSignedAt || null,
        ver.createdAt
      )
      .run();
  }

  async updateLatestScopeVersionSignatures(
    jobId: string,
    version: number,
    sigs: {
      ownerSignedName?: string | null;
      ownerSignedAt?: string | null;
      contractorSignedName?: string | null;
      contractorSignedAt?: string | null;
    }
  ): Promise<void> {
    await this.db
      .prepare(
        "UPDATE scope_versions SET owner_signed_name=?, owner_signed_at=?, contractor_signed_name=?, contractor_signed_at=? WHERE job_id=? AND version=?"
      )
      .bind(
        sigs.ownerSignedName || null,
        sigs.ownerSignedAt || null,
        sigs.contractorSignedName || null,
        sigs.contractorSignedAt || null,
        jobId,
        version
      )
      .run();
  }

  async listContractorLinks(jobId: string): Promise<ContractorLink[]> {
    const res = await this.db
      .prepare("SELECT * FROM contractor_links WHERE job_id = ? ORDER BY created_at DESC")
      .bind(jobId)
      .all<Record<string, unknown>>();
    return (res.results || []).map((r) => ({
      id: String(r.id),
      jobId: String(r.job_id),
      tokenPreview: String(r.token_preview),
      contractorLabel: String(r.contractor_label || ""),
      revoked: Boolean(r.revoked),
      views: Number(r.views || 0),
      lastViewedAt: r.last_viewed_at ? String(r.last_viewed_at) : null,
      createdAt: String(r.created_at),
    }));
  }

  async createContractorLink(link: ContractorLink & { tokenHash: string }): Promise<void> {
    await this.db
      .prepare(
        "INSERT INTO contractor_links (id, job_id, token_hash, token_preview, contractor_label, revoked, views, last_viewed_at, created_at) VALUES (?, ?, ?, ?, ?, 0, 0, NULL, ?)"
      )
      .bind(link.id, link.jobId, link.tokenHash, link.tokenPreview, link.contractorLabel, link.createdAt)
      .run();
  }

  async findContractorLinkByHash(tokenHash: string): Promise<(ContractorLink & { tokenHash: string }) | null> {
    const r = await this.db
      .prepare("SELECT * FROM contractor_links WHERE token_hash = ?")
      .bind(tokenHash)
      .first<Record<string, unknown>>();
    if (!r) return null;
    return {
      id: String(r.id),
      jobId: String(r.job_id),
      tokenHash: String(r.token_hash),
      tokenPreview: String(r.token_preview),
      contractorLabel: String(r.contractor_label || ""),
      revoked: Boolean(r.revoked),
      views: Number(r.views || 0),
      lastViewedAt: r.last_viewed_at ? String(r.last_viewed_at) : null,
      createdAt: String(r.created_at),
    };
  }

  async incrementContractorLinkView(linkId: string): Promise<void> {
    await this.db
      .prepare("UPDATE contractor_links SET views = views + 1, last_viewed_at = ? WHERE id = ?")
      .bind(new Date().toISOString(), linkId)
      .run();
  }

  async revokeContractorLink(linkId: string, jobId: string): Promise<boolean> {
    const res = await this.db
      .prepare("UPDATE contractor_links SET revoked = 1 WHERE id = ? AND job_id = ?")
      .bind(linkId, jobId)
      .run();
    return Boolean(res.meta?.changes);
  }

  async listChangeOrders(jobId: string): Promise<ChangeOrder[]> {
    const res = await this.db
      .prepare("SELECT * FROM change_orders WHERE job_id = ? ORDER BY created_at ASC")
      .bind(jobId)
      .all<Record<string, unknown>>();
    return (res.results || []).map((r) => ({
      id: String(r.id),
      jobId: String(r.job_id),
      coNumber: String(r.co_number),
      proposedBy: r.proposed_by as ChangeOrder["proposedBy"],
      proposerName: String(r.proposer_name || ""),
      description: String(r.description),
      reason: String(r.reason || ""),
      priceDelta: Number(r.price_delta || 0),
      timelineDelta: String(r.timeline_delta || ""),
      photoDataUrl: r.photo_data_url ? String(r.photo_data_url) : null,
      photoHash: String(r.photo_hash || ""),
      scopeHashRef: String(r.scope_hash_ref || ""),
      status: r.status as ChangeOrder["status"],
      decisionNote: String(r.decision_note || ""),
      decidedAt: r.decided_at ? String(r.decided_at) : null,
      createdAt: String(r.created_at),
    }));
  }

  async getChangeOrder(coId: string): Promise<ChangeOrder | null> {
    const r = await this.db.prepare("SELECT * FROM change_orders WHERE id = ?").bind(coId).first<Record<string, unknown>>();
    if (!r) return null;
    return {
      id: String(r.id),
      jobId: String(r.job_id),
      coNumber: String(r.co_number),
      proposedBy: r.proposed_by as ChangeOrder["proposedBy"],
      proposerName: String(r.proposer_name || ""),
      description: String(r.description),
      reason: String(r.reason || ""),
      priceDelta: Number(r.price_delta || 0),
      timelineDelta: String(r.timeline_delta || ""),
      photoDataUrl: r.photo_data_url ? String(r.photo_data_url) : null,
      photoHash: String(r.photo_hash || ""),
      scopeHashRef: String(r.scope_hash_ref || ""),
      status: r.status as ChangeOrder["status"],
      decisionNote: String(r.decision_note || ""),
      decidedAt: r.decided_at ? String(r.decided_at) : null,
      createdAt: String(r.created_at),
    };
  }

  async createChangeOrder(co: ChangeOrder): Promise<ChangeOrder> {
    await this.db
      .prepare(
        "INSERT INTO change_orders (id, job_id, co_number, proposed_by, proposer_name, description, reason, price_delta, timeline_delta, photo_data_url, photo_hash, scope_hash_ref, status, decision_note, decided_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
      )
      .bind(
        co.id,
        co.jobId,
        co.coNumber,
        co.proposedBy,
        co.proposerName,
        co.description,
        co.reason,
        co.priceDelta,
        co.timelineDelta,
        co.photoDataUrl || null,
        co.photoHash,
        co.scopeHashRef,
        co.status,
        co.decisionNote,
        co.decidedAt || null,
        co.createdAt
      )
      .run();
    return co;
  }

  async setWinningQuoteUnlessNegative(
    jobId: string,
    winningQuoteId: string | null,
    updatedAt: string
  ): Promise<"applied" | "missing_quote" | "would_go_negative"> {
    if (winningQuoteId !== null) {
      const quote = await this.getQuote(winningQuoteId);
      if (!quote || quote.jobId !== jobId) return "missing_quote";
    }
    const res = await this.db
      .prepare(
        `UPDATE jobs
         SET winning_quote_id = ?, updated_at = ?
         WHERE id = ?
           AND (
             ? IS NULL
             OR EXISTS (SELECT 1 FROM quotes WHERE quotes.id = ? AND quotes.job_id = jobs.id)
           )
           AND ROUND(
             COALESCE((
               SELECT q.total_amount FROM quotes q
               WHERE q.id = ? AND q.job_id = jobs.id
             ), 0)
             + COALESCE((
               SELECT SUM(c.price_delta) FROM change_orders c
               WHERE c.job_id = jobs.id AND c.status = 'approved'
             ), 0)
           , 2) >= 0`
      )
      .bind(winningQuoteId, updatedAt, jobId, winningQuoteId, winningQuoteId, winningQuoteId)
      .run();
    if (res.meta?.changes) return "applied";
    if (winningQuoteId !== null) {
      const quote = await this.getQuote(winningQuoteId);
      if (!quote || quote.jobId !== jobId) return "missing_quote";
    }
    return "would_go_negative";
  }

  async updateJobDetails(
    jobId: string,
    fields: { title?: string; propertyOrVehicle?: string; status?: Job["status"] },
    updatedAt: string
  ): Promise<void> {
    await this.db
      .prepare(
        `UPDATE jobs SET
           title = COALESCE(?, title),
           property_or_vehicle = COALESCE(?, property_or_vehicle),
           status = COALESCE(?, status),
           updated_at = ?
         WHERE id = ?`
      )
      .bind(fields.title ?? null, fields.propertyOrVehicle ?? null, fields.status ?? null, updatedAt, jobId)
      .run();
  }

  async markLockedJobInProgress(jobId: string, updatedAt: string): Promise<void> {
    await this.db
      .prepare("UPDATE jobs SET status = 'in_progress', updated_at = ? WHERE id = ? AND status = 'locked'")
      .bind(updatedAt, jobId)
      .run();
  }

  async assignFirstWinningQuoteIfNone(jobId: string, quoteId: string, updatedAt: string): Promise<boolean> {
    const res = await this.db
      .prepare(
        `UPDATE jobs SET winning_quote_id = ?, updated_at = ?
         WHERE id = ? AND winning_quote_id IS NULL
           AND EXISTS (SELECT 1 FROM quotes WHERE quotes.id = ? AND quotes.job_id = jobs.id)`
      )
      .bind(quoteId, updatedAt, jobId, quoteId)
      .run();
    return Boolean(res.meta?.changes);
  }

  async clearWinningQuoteIfMatches(jobId: string, quoteId: string, updatedAt: string): Promise<void> {
    await this.db
      .prepare("UPDATE jobs SET winning_quote_id = NULL, updated_at = ? WHERE id = ? AND winning_quote_id = ?")
      .bind(updatedAt, jobId, quoteId)
      .run();
  }

  async changeWinningQuoteWithSnapshot(
    jobId: string,
    winningQuoteId: string | null,
    mode: "set" | "first" | "clear",
    updatedAt: string,
    expected: { scopeVersion: number; scopeHash: string; winningQuoteId: string | null },
    snapshot: { scopeVersion: number; scopeHash: string; versionId: string }
  ): Promise<"applied" | "unchanged" | "stale" | "missing_quote" | "would_go_negative" | "completed"> {
    const job = await this.getJob(jobId);
    if (!job) return "stale";
    const currentWinner = job.winningQuoteId ?? null;
    const target = mode === "clear" ? null : winningQuoteId;
    if (mode === "clear" && currentWinner !== winningQuoteId) return "unchanged";
    if (mode === "first" && currentWinner !== null) return "unchanged";
    if (mode === "set" && currentWinner === target) {
      if (target !== null) {
        const quote = await this.getQuote(target);
        if (!quote || quote.jobId !== jobId) return "missing_quote";
      }
      return "unchanged";
    }
    if (job.status === "completed") return "completed";
    if (target !== null) {
      const quote = await this.getQuote(target);
      if (!quote || quote.jobId !== jobId) return "missing_quote";
    }
    if (job.scopeVersion !== expected.scopeVersion || job.scopeHash !== expected.scopeHash || currentWinner !== (expected.winningQuoteId ?? null)) {
      return "stale";
    }
    const guardSql =
      mode === "set"
        ? ` AND (
             ? IS NULL
             OR EXISTS (SELECT 1 FROM quotes WHERE quotes.id = ? AND quotes.job_id = jobs.id)
           )
           AND ROUND(
             COALESCE((SELECT q.total_amount FROM quotes q WHERE q.id = ? AND q.job_id = jobs.id), 0)
             + COALESCE((SELECT SUM(c.price_delta) FROM change_orders c WHERE c.job_id = jobs.id AND c.status = 'approved'), 0)
           , 2) >= 0`
        : mode === "first"
          ? " AND winning_quote_id IS NULL AND EXISTS (SELECT 1 FROM quotes WHERE quotes.id = ? AND quotes.job_id = jobs.id)"
          : " AND winning_quote_id = ?";
    const guardBinds: unknown[] = mode === "set" ? [target, target, target] : mode === "first" ? [target] : [winningQuoteId];
    const results = await this.db.batch([
      this.db
        .prepare(
          `UPDATE jobs SET
             winning_quote_id = ?,
             scope_version = ?,
             scope_hash = ?,
             owner_signed_name = NULL,
             owner_signed_at = NULL,
             contractor_signed_name = NULL,
             contractor_signed_at = NULL,
             status = CASE WHEN status = 'locked' THEN 'quoting' ELSE status END,
             updated_at = ?
           WHERE id = ? AND scope_version = ? AND scope_hash = ? AND winning_quote_id IS ? AND status != 'completed'` + guardSql
        )
        .bind(
          target,
          snapshot.scopeVersion,
          snapshot.scopeHash,
          updatedAt,
          jobId,
          expected.scopeVersion,
          expected.scopeHash,
          expected.winningQuoteId ?? null,
          ...guardBinds
        ),
      this.db
        .prepare(
          `INSERT INTO scope_versions (id, job_id, version, scope_json, scope_hash, owner_signed_name, owner_signed_at, contractor_signed_name, contractor_signed_at, created_at)
           SELECT ?, ?, ?, scope_json, ?, NULL, NULL, NULL, NULL, ?
           FROM jobs
           WHERE id = ? AND scope_version = ? AND scope_hash = ?`
        )
        .bind(snapshot.versionId, jobId, snapshot.scopeVersion, snapshot.scopeHash, updatedAt, jobId, snapshot.scopeVersion, snapshot.scopeHash),
    ]);
    if ((results[0]?.meta?.changes ?? 0) > 0) return "applied";
    const after = await this.getJob(jobId);
    if (!after) return "stale";
    if (target !== null) {
      const quote = await this.getQuote(target);
      if (!quote || quote.jobId !== jobId) return mode === "clear" ? "unchanged" : "missing_quote";
    }
    if (after.scopeVersion !== expected.scopeVersion || after.scopeHash !== expected.scopeHash || (after.winningQuoteId ?? null) !== (expected.winningQuoteId ?? null)) {
      return "stale";
    }
    if (after.status === "completed") return "completed";
    return mode === "set" ? "would_go_negative" : "unchanged";
  }

  async upgradeScopeHashFormat(
    jobId: string,
    expected: { scopeVersion: number; scopeHash: string; winningQuoteId: string | null },
    newHash: string,
    winner: { quoteId: string; totalAmount: number; contractorName: string; contractorPiUsername: string } | null
  ): Promise<boolean> {
    const winnerSql = winner
      ? " AND EXISTS (SELECT 1 FROM quotes q WHERE q.id = ? AND q.job_id = jobs.id AND q.total_amount = ? AND q.contractor_name = ? AND q.contractor_pi_username = ?)"
      : " AND winning_quote_id IS NULL";
    const winnerBinds: unknown[] = winner ? [winner.quoteId, winner.totalAmount, winner.contractorName, winner.contractorPiUsername] : [];
    const results = await this.db.batch([
      this.db
        .prepare(
          "UPDATE jobs SET scope_hash = ? WHERE id = ? AND scope_version = ? AND scope_hash = ? AND winning_quote_id IS ?" + winnerSql
        )
        .bind(newHash, jobId, expected.scopeVersion, expected.scopeHash, expected.winningQuoteId ?? null, ...winnerBinds),
      this.db
        .prepare(
          `UPDATE scope_versions SET scope_hash = ?
           WHERE job_id = ? AND version = ? AND scope_hash = ?
             AND EXISTS (SELECT 1 FROM jobs WHERE id = ? AND scope_version = ? AND scope_hash = ?)`
        )
        .bind(newHash, jobId, expected.scopeVersion, expected.scopeHash, jobId, expected.scopeVersion, newHash),
    ]);
    return (results[0]?.meta?.changes ?? 0) > 0;
  }

  async updateQuoteAndResignIfWinnerIdentityChanged(
    quote: Quote,
    expectedQuote: { contractorName: string; contractorPiUsername: string },
    updatedAt: string,
    expected: { scopeVersion: number; scopeHash: string; winningQuoteId: string | null },
    snapshot: { scopeVersion: number; scopeHash: string; versionId: string } | null
  ): Promise<"saved" | "resigned" | "stale" | "missing" | "completed"> {
    const existing = await this.getQuote(quote.id);
    if (!existing || existing.jobId !== quote.jobId) return "missing";
    const jobId = quote.jobId;
    const quoteId = quote.id;
    const identityChanged =
      quote.contractorName !== expectedQuote.contractorName || quote.contractorPiUsername !== expectedQuote.contractorPiUsername;
    const quoteUpdate = (guardSql: string, guardBinds: unknown[]) =>
      this.db
        .prepare(
          `UPDATE quotes SET contractor_name=?, contractor_phone=?, contractor_pi_username=?, license_number=?, license_photo_url=?, insurance_expiry=?, insurance_photo_url=?, verified_pro=?
           WHERE id = ? AND job_id = ? AND contractor_name = ? AND contractor_pi_username = ?` + guardSql
        )
        .bind(
          quote.contractorName,
          quote.contractorPhone,
          quote.contractorPiUsername,
          quote.licenseNumber,
          quote.licensePhotoUrl || null,
          quote.insuranceExpiry,
          quote.insurancePhotoUrl || null,
          quote.verifiedPro ? 1 : 0,
          quoteId,
          jobId,
          expectedQuote.contractorName,
          expectedQuote.contractorPiUsername,
          ...guardBinds
        );

    if (!snapshot || !identityChanged) {
      // Plain save. If the identity changes, it must not be the winning quote (the caller decided that from its read).
      const guard = identityChanged
        ? " AND NOT EXISTS (SELECT 1 FROM jobs WHERE jobs.id = quotes.job_id AND jobs.winning_quote_id = quotes.id)"
        : "";
      const res = await quoteUpdate(guard, []).run();
      if (res.meta?.changes) return "saved";
      const still = await this.getQuote(quoteId);
      if (!still) return "missing";
      return "stale";
    }

    const job = await this.getJob(jobId);
    if (!job) return "missing";
    if ((job.winningQuoteId ?? null) !== quoteId) return "stale";
    if (job.status === "completed") return "completed";
    if (
      job.scopeVersion !== expected.scopeVersion ||
      job.scopeHash !== expected.scopeHash ||
      (job.winningQuoteId ?? null) !== (expected.winningQuoteId ?? null)
    ) {
      return "stale";
    }
    const results = await this.db.batch([
      quoteUpdate(
        ` AND EXISTS (
            SELECT 1 FROM jobs
            WHERE jobs.id = quotes.job_id AND jobs.winning_quote_id = quotes.id
              AND jobs.scope_version = ? AND jobs.scope_hash = ? AND jobs.status != 'completed'
          )`,
        [expected.scopeVersion, expected.scopeHash]
      ),
      this.db
        .prepare(
          `UPDATE jobs SET
             scope_version = ?,
             scope_hash = ?,
             owner_signed_name = NULL,
             owner_signed_at = NULL,
             contractor_signed_name = NULL,
             contractor_signed_at = NULL,
             status = CASE WHEN status = 'locked' THEN 'quoting' ELSE status END,
             updated_at = ?
           WHERE id = ? AND scope_version = ? AND scope_hash = ? AND winning_quote_id = ? AND status != 'completed'
             AND EXISTS (SELECT 1 FROM quotes q WHERE q.id = ? AND q.job_id = jobs.id AND q.contractor_name = ? AND q.contractor_pi_username = ?)`
        )
        .bind(
          snapshot.scopeVersion,
          snapshot.scopeHash,
          updatedAt,
          jobId,
          expected.scopeVersion,
          expected.scopeHash,
          quoteId,
          quoteId,
          quote.contractorName,
          quote.contractorPiUsername
        ),
      this.db
        .prepare(
          `INSERT INTO scope_versions (id, job_id, version, scope_json, scope_hash, owner_signed_name, owner_signed_at, contractor_signed_name, contractor_signed_at, created_at)
           SELECT ?, ?, ?, scope_json, ?, NULL, NULL, NULL, NULL, ?
           FROM jobs
           WHERE id = ? AND scope_version = ? AND scope_hash = ?`
        )
        .bind(snapshot.versionId, jobId, snapshot.scopeVersion, snapshot.scopeHash, updatedAt, jobId, snapshot.scopeVersion, snapshot.scopeHash),
    ]);
    if ((results[1]?.meta?.changes ?? 0) > 0 && (results[0]?.meta?.changes ?? 0) > 0) return "resigned";
    if ((results[0]?.meta?.changes ?? 0) > 0 || (results[1]?.meta?.changes ?? 0) > 0) {
      throw new Error("Quote identity update and scope version write disagreed.");
    }
    const after = await this.getJob(jobId);
    if (after && after.status === "completed" && (after.winningQuoteId ?? null) === quoteId) return "completed";
    if (!(await this.getQuote(quoteId))) return "missing";
    return "stale";
  }

  async deleteQuoteAndResignIfWinner(
    quoteId: string,
    jobId: string,
    updatedAt: string,
    expected: { scopeVersion: number; scopeHash: string; winningQuoteId: string | null },
    snapshot: { scopeVersion: number; scopeHash: string; versionId: string }
  ): Promise<"deleted" | "deleted_winner" | "blocked" | "missing" | "completed" | "stale"> {
    const existing = await this.getQuote(quoteId);
    if (!existing || existing.jobId !== jobId) return "missing";
    const job = await this.getJob(jobId);
    if (!job) return "missing";
    const isWinner = (job.winningQuoteId ?? null) === quoteId;
    if (isWinner && job.status === "completed") return "completed";
    if (
      job.scopeVersion !== expected.scopeVersion ||
      job.scopeHash !== expected.scopeHash ||
      (job.winningQuoteId ?? null) !== (expected.winningQuoteId ?? null)
    ) {
      return "stale";
    }
    // The quote is deleted only when it is not the winner, or when it is the winner and the job still has
    // the scope version and hash the new version was computed from and is not completed.
    // The winner is cleared and the new unsigned version recorded in the same batch, only if the quote is gone.
    const results = await this.db.batch([
      this.db
        .prepare(
          `DELETE FROM quotes
           WHERE id = ?
             AND job_id = ?
             AND NOT (
               EXISTS (SELECT 1 FROM jobs WHERE jobs.id = quotes.job_id AND jobs.winning_quote_id = quotes.id)
               AND ROUND(COALESCE((
                 SELECT SUM(price_delta) FROM change_orders
                 WHERE change_orders.job_id = quotes.job_id AND change_orders.status = 'approved'
               ), 0), 2) < 0
             )
             AND (
               NOT EXISTS (SELECT 1 FROM jobs WHERE jobs.id = quotes.job_id AND jobs.winning_quote_id = quotes.id)
               OR EXISTS (
                 SELECT 1 FROM jobs
                 WHERE jobs.id = quotes.job_id AND jobs.winning_quote_id = quotes.id
                   AND jobs.scope_version = ? AND jobs.scope_hash = ? AND jobs.status != 'completed'
               )
             )`
        )
        .bind(quoteId, jobId, expected.scopeVersion, expected.scopeHash),
      this.db
        .prepare(
          `UPDATE jobs SET
             winning_quote_id = NULL,
             scope_version = ?,
             scope_hash = ?,
             owner_signed_name = NULL,
             owner_signed_at = NULL,
             contractor_signed_name = NULL,
             contractor_signed_at = NULL,
             status = CASE WHEN status = 'locked' THEN 'quoting' ELSE status END,
             updated_at = ?
           WHERE id = ? AND winning_quote_id = ? AND scope_version = ? AND scope_hash = ? AND status != 'completed'
             AND NOT EXISTS (SELECT 1 FROM quotes WHERE quotes.id = ?)`
        )
        .bind(snapshot.scopeVersion, snapshot.scopeHash, updatedAt, jobId, quoteId, expected.scopeVersion, expected.scopeHash, quoteId),
      this.db
        .prepare(
          `INSERT INTO scope_versions (id, job_id, version, scope_json, scope_hash, owner_signed_name, owner_signed_at, contractor_signed_name, contractor_signed_at, created_at)
           SELECT ?, ?, ?, scope_json, ?, NULL, NULL, NULL, NULL, ?
           FROM jobs
           WHERE id = ? AND scope_version = ? AND scope_hash = ? AND winning_quote_id IS NULL`
        )
        .bind(snapshot.versionId, jobId, snapshot.scopeVersion, snapshot.scopeHash, updatedAt, jobId, snapshot.scopeVersion, snapshot.scopeHash),
    ]);
    const deletedRows = results[0]?.meta?.changes ?? 0;
    const clearedRows = results[1]?.meta?.changes ?? 0;
    if (deletedRows > 0) return clearedRows > 0 ? "deleted_winner" : "deleted";
    const still = await this.getQuote(quoteId);
    if (!still) return "missing";
    const after = await this.getJob(jobId);
    if (after && (after.winningQuoteId ?? null) === quoteId) {
      if (after.status === "completed") return "completed";
      let approved = 0;
      const cos = await this.listChangeOrders(jobId);
      for (const co of cos) if (co.status === "approved") approved += co.priceDelta;
      if (Math.round(approved * 100) / 100 < 0) return "blocked";
    }
    return "stale";
  }

  async confirmMilestoneIfSigned(
    milestoneId: string,
    jobId: string,
    receiptTxid: string,
    confirmedAt: string
  ): Promise<"confirmed" | "signatures_required"> {
    const res = await this.db
      .prepare(
        `UPDATE milestones SET status = 'confirmed_paid', receipt_txid = ?, confirmed_at = ?
         WHERE id = ? AND job_id = ?
           AND EXISTS (
             SELECT 1 FROM jobs
             WHERE jobs.id = milestones.job_id
               AND jobs.owner_signed_name IS NOT NULL AND jobs.owner_signed_name != ''
               AND jobs.contractor_signed_name IS NOT NULL AND jobs.contractor_signed_name != ''
           )`
      )
      .bind(receiptTxid, confirmedAt, milestoneId, jobId)
      .run();
    return res.meta?.changes ? "confirmed" : "signatures_required";
  }

  async updateJobDetailsForCompletion(
    jobId: string,
    fields: { title?: string; propertyOrVehicle?: string },
    updatedAt: string
  ): Promise<boolean> {
    const res = await this.db
      .prepare(
        `UPDATE jobs SET
           title = COALESCE(?, title),
           property_or_vehicle = COALESCE(?, property_or_vehicle),
           status = 'completed',
           updated_at = ?
         WHERE id = ?
           AND owner_signed_name IS NOT NULL AND owner_signed_name != ''
           AND contractor_signed_name IS NOT NULL AND contractor_signed_name != ''`
      )
      .bind(fields.title ?? null, fields.propertyOrVehicle ?? null, updatedAt, jobId)
      .run();
    return Boolean(res.meta?.changes);
  }

  async markShieldUnlocked(jobId: string, updatedAt: string): Promise<void> {
    await this.db
      .prepare("UPDATE jobs SET shield_unlocked = 1, updated_at = ? WHERE id = ?")
      .bind(updatedAt, jobId)
      .run();
  }

  async saveScopeRevision(
    jobId: string,
    revision: { scope: ScopeDefinition; scopeVersion: number; scopeHash: string },
    updatedAt: string,
    expected: { scopeVersion: number; scopeHash: string },
    versionRecord: ScopeVersionRecord
  ): Promise<"saved" | "stale"> {
    // Only save when the stored scope is still the version and hash the editor loaded,
    // so two concurrent edits cannot both create the same next version number.
    // The job update and the new history record are written in one D1 batch (atomic).
    const results = await this.db.batch([
      this.db
        .prepare(
          `UPDATE jobs SET
             scope_json = ?,
             scope_version = ?,
             scope_hash = ?,
             owner_signed_name = NULL,
             owner_signed_at = NULL,
             contractor_signed_name = NULL,
             contractor_signed_at = NULL,
             status = CASE WHEN status = 'locked' THEN 'quoting' ELSE status END,
             updated_at = ?
           WHERE id = ? AND scope_version = ? AND scope_hash = ?`
        )
        .bind(
          JSON.stringify(revision.scope),
          revision.scopeVersion,
          revision.scopeHash,
          updatedAt,
          jobId,
          expected.scopeVersion,
          expected.scopeHash
        ),
      this.db
        .prepare(
          `INSERT INTO scope_versions (id, job_id, version, scope_json, scope_hash, owner_signed_name, owner_signed_at, contractor_signed_name, contractor_signed_at, created_at)
           SELECT ?, ?, ?, ?, ?, NULL, NULL, NULL, NULL, ?
           WHERE EXISTS (SELECT 1 FROM jobs WHERE id = ? AND scope_version = ? AND scope_hash = ?)`
        )
        .bind(
          versionRecord.id,
          jobId,
          revision.scopeVersion,
          JSON.stringify(revision.scope),
          revision.scopeHash,
          versionRecord.createdAt,
          jobId,
          revision.scopeVersion,
          revision.scopeHash
        ),
    ]);
    return (results[0]?.meta?.changes ?? 0) > 0 ? "saved" : "stale";
  }

  async recordScopeSignature(
    jobId: string,
    role: "owner" | "contractor",
    signerName: string,
    signedAt: string,
    lockRule: "both_signed_while_quoting" | "owner_signed",
    expected: { scopeVersion: number; scopeHash: string }
  ): Promise<"recorded" | "stale"> {
    const own = role === "owner" ? "owner" : "contractor";
    const other = role === "owner" ? "contractor" : "owner";
    const statusExpr =
      lockRule === "owner_signed"
        ? "CASE WHEN owner_signed_name IS NOT NULL AND owner_signed_name != '' THEN 'locked' ELSE status END"
        : "CASE WHEN status = 'quoting' AND " + other + "_signed_name IS NOT NULL AND " + other + "_signed_name != '' THEN 'locked' ELSE status END";
    // Record the signature only while the stored scope is still the version and hash the signer saw,
    // and copy the stored signatures onto that same version's history record in the same D1 batch (atomic).
    const results = await this.db.batch([
      this.db
        .prepare(
          "UPDATE jobs SET " + own + "_signed_name = ?, " + own + "_signed_at = ?, status = " + statusExpr +
            ", updated_at = ? WHERE id = ? AND scope_version = ? AND scope_hash = ?"
        )
        .bind(signerName, signedAt, signedAt, jobId, expected.scopeVersion, expected.scopeHash),
      this.db
        .prepare(
          `UPDATE scope_versions SET
             owner_signed_name = (SELECT owner_signed_name FROM jobs WHERE jobs.id = scope_versions.job_id),
             owner_signed_at = (SELECT owner_signed_at FROM jobs WHERE jobs.id = scope_versions.job_id),
             contractor_signed_name = (SELECT contractor_signed_name FROM jobs WHERE jobs.id = scope_versions.job_id),
             contractor_signed_at = (SELECT contractor_signed_at FROM jobs WHERE jobs.id = scope_versions.job_id)
           WHERE job_id = ? AND version = ? AND scope_hash = ?
             AND EXISTS (SELECT 1 FROM jobs WHERE id = ? AND scope_version = ? AND scope_hash = ?)`
        )
        .bind(jobId, expected.scopeVersion, expected.scopeHash, jobId, expected.scopeVersion, expected.scopeHash),
    ]);
    return (results[0]?.meta?.changes ?? 0) > 0 ? "recorded" : "stale";
  }

  async syncScopeVersionSignaturesFromJob(jobId: string, version: number): Promise<void> {
    await this.db
      .prepare(
        `UPDATE scope_versions SET
           owner_signed_name = (SELECT owner_signed_name FROM jobs WHERE jobs.id = scope_versions.job_id),
           owner_signed_at = (SELECT owner_signed_at FROM jobs WHERE jobs.id = scope_versions.job_id),
           contractor_signed_name = (SELECT contractor_signed_name FROM jobs WHERE jobs.id = scope_versions.job_id),
           contractor_signed_at = (SELECT contractor_signed_at FROM jobs WHERE jobs.id = scope_versions.job_id)
         WHERE job_id = ? AND version = ?`
      )
      .bind(jobId, version)
      .run();
  }

  async updateChangeOrder(co: ChangeOrder): Promise<void> {
    await this.db
      .prepare("UPDATE change_orders SET status=?, decision_note=?, decided_at=? WHERE id=?")
      .bind(co.status, co.decisionNote, co.decidedAt || null, co.id)
      .run();
  }

  async decideChangeOrderIfPending(
    co: ChangeOrder
  ): Promise<"applied" | "not_pending" | "would_go_negative"> {
    const res = await this.db
      .prepare(
        `UPDATE change_orders
         SET status = ?, decision_note = ?, decided_at = ?
         WHERE id = ?
           AND status = 'pending'
           AND (
             ? <> 'approved'
             OR ROUND(
               COALESCE((
                 SELECT q.total_amount
                 FROM jobs j
                 JOIN quotes q ON q.id = j.winning_quote_id
                 WHERE j.id = change_orders.job_id
               ), 0)
               + COALESCE((
                 SELECT SUM(c2.price_delta)
                 FROM change_orders c2
                 WHERE c2.job_id = change_orders.job_id
                   AND c2.status = 'approved'
               ), 0)
               + price_delta
             , 2) >= 0
           )`
      )
      .bind(co.status, co.decisionNote, co.decidedAt || null, co.id, co.status)
      .run();
    if (res.meta?.changes) return "applied";
    const current = await this.getChangeOrder(co.id);
    if (!current || current.status !== "pending") return "not_pending";
    return "would_go_negative";
  }

  async deleteQuoteUnlessNegativeCredit(
    quoteId: string,
    jobId: string
  ): Promise<"deleted" | "blocked" | "missing"> {
    const existing = await this.getQuote(quoteId);
    if (!existing || existing.jobId !== jobId) return "missing";
    const res = await this.db
      .prepare(
        `DELETE FROM quotes
         WHERE id = ?
           AND job_id = ?
           AND NOT (
             EXISTS (
               SELECT 1 FROM jobs
               WHERE jobs.id = quotes.job_id
                 AND jobs.winning_quote_id = quotes.id
             )
             AND ROUND(COALESCE((
               SELECT SUM(price_delta)
               FROM change_orders
               WHERE change_orders.job_id = quotes.job_id
                 AND change_orders.status = 'approved'
             ), 0), 2) < 0
           )`
      )
      .bind(quoteId, jobId)
      .run();
    if (res.meta?.changes) return "deleted";
    const still = await this.getQuote(quoteId);
    if (!still) return "missing";
    return "blocked";
  }

  async listPhotos(jobId: string): Promise<ProgressPhoto[]> {
    const res = await this.db
      .prepare("SELECT * FROM progress_photos WHERE job_id = ? ORDER BY taken_at DESC")
      .bind(jobId)
      .all<Record<string, unknown>>();
    return (res.results || []).map((r) => ({
      id: String(r.id),
      jobId: String(r.job_id),
      stage: r.stage as ProgressPhoto["stage"],
      caption: String(r.caption),
      photoDataUrl: String(r.photo_data_url),
      sha256Hash: String(r.sha256_hash),
      takenAt: String(r.taken_at),
      createdAt: String(r.created_at),
    }));
  }

  async createPhoto(p: ProgressPhoto): Promise<ProgressPhoto> {
    await this.db
      .prepare(
        "INSERT INTO progress_photos (id, job_id, stage, caption, photo_data_url, sha256_hash, taken_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)"
      )
      .bind(p.id, p.jobId, p.stage, p.caption, p.photoDataUrl, p.sha256Hash, p.takenAt, p.createdAt)
      .run();
    return p;
  }

  async listPunchItems(jobId: string): Promise<PunchItem[]> {
    const res = await this.db
      .prepare("SELECT * FROM punch_items WHERE job_id = ? ORDER BY created_at ASC")
      .bind(jobId)
      .all<Record<string, unknown>>();
    return (res.results || []).map((r) => ({
      id: String(r.id),
      jobId: String(r.job_id),
      title: String(r.title),
      notes: String(r.notes || ""),
      status: r.status as PunchItem["status"],
      signoffPhotoUrl: r.signoff_photo_url ? String(r.signoff_photo_url) : null,
      signoffPhotoHash: String(r.signoff_photo_hash || ""),
      signedOffAt: r.signed_off_at ? String(r.signed_off_at) : null,
      createdAt: String(r.created_at),
    }));
  }

  async getPunchItem(itemId: string): Promise<PunchItem | null> {
    const r = await this.db.prepare("SELECT * FROM punch_items WHERE id = ?").bind(itemId).first<Record<string, unknown>>();
    if (!r) return null;
    return {
      id: String(r.id),
      jobId: String(r.job_id),
      title: String(r.title),
      notes: String(r.notes || ""),
      status: r.status as PunchItem["status"],
      signoffPhotoUrl: r.signoff_photo_url ? String(r.signoff_photo_url) : null,
      signoffPhotoHash: String(r.signoff_photo_hash || ""),
      signedOffAt: r.signed_off_at ? String(r.signed_off_at) : null,
      createdAt: String(r.created_at),
    };
  }

  async createPunchItem(item: PunchItem): Promise<PunchItem> {
    await this.db
      .prepare(
        "INSERT INTO punch_items (id, job_id, title, notes, status, signoff_photo_url, signoff_photo_hash, signed_off_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)"
      )
      .bind(
        item.id,
        item.jobId,
        item.title,
        item.notes,
        item.status,
        item.signoffPhotoUrl || null,
        item.signoffPhotoHash,
        item.signedOffAt || null,
        item.createdAt
      )
      .run();
    return item;
  }

  async updatePunchItem(item: PunchItem): Promise<void> {
    await this.db
      .prepare("UPDATE punch_items SET status=?, notes=?, signoff_photo_url=?, signoff_photo_hash=?, signed_off_at=? WHERE id=?")
      .bind(
        item.status,
        item.notes,
        item.signoffPhotoUrl || null,
        item.signoffPhotoHash,
        item.signedOffAt || null,
        item.id
      )
      .run();
  }

  async listMilestones(jobId: string): Promise<Milestone[]> {
    const res = await this.db
      .prepare("SELECT * FROM milestones WHERE job_id = ? ORDER BY created_at ASC")
      .bind(jobId)
      .all<Record<string, unknown>>();
    return (res.results || []).map((r) => ({
      id: String(r.id),
      jobId: String(r.job_id),
      title: String(r.title),
      amountUsd: Number(r.amount_usd || 0),
      contractorPiUsername: String(r.contractor_pi_username || ""),
      status: r.status as Milestone["status"],
      receiptTxid: String(r.receipt_txid || ""),
      confirmedAt: r.confirmed_at ? String(r.confirmed_at) : null,
      createdAt: String(r.created_at),
    }));
  }

  async getMilestone(milestoneId: string): Promise<Milestone | null> {
    const r = await this.db.prepare("SELECT * FROM milestones WHERE id = ?").bind(milestoneId).first<Record<string, unknown>>();
    if (!r) return null;
    return {
      id: String(r.id),
      jobId: String(r.job_id),
      title: String(r.title),
      amountUsd: Number(r.amount_usd || 0),
      contractorPiUsername: String(r.contractor_pi_username || ""),
      status: r.status as Milestone["status"],
      receiptTxid: String(r.receipt_txid || ""),
      confirmedAt: r.confirmed_at ? String(r.confirmed_at) : null,
      createdAt: String(r.created_at),
    };
  }

  async createMilestone(m: Milestone): Promise<Milestone> {
    await this.db
      .prepare(
        "INSERT INTO milestones (id, job_id, title, amount_usd, contractor_pi_username, status, receipt_txid, confirmed_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)"
      )
      .bind(
        m.id,
        m.jobId,
        m.title,
        m.amountUsd,
        m.contractorPiUsername,
        m.status,
        m.receiptTxid,
        m.confirmedAt || null,
        m.createdAt
      )
      .run();
    return m;
  }

  async updateMilestone(m: Milestone): Promise<void> {
    await this.db
      .prepare("UPDATE milestones SET status=?, receipt_txid=?, confirmed_at=? WHERE id=?")
      .bind(m.status, m.receiptTxid, m.confirmedAt || null, m.id)
      .run();
  }

  async recordPegPayUnlock(rec: {
    userId: string;
    jobId?: string | null;
    offerId: string;
    usdAmount: number;
    piAmount: number;
    piUsdRate: number;
    pegpayPaymentId: string;
  }): Promise<void> {
    await this.db
      .prepare(
        "INSERT INTO pegpay_unlocks (id, user_id, job_id, offer_id, usd_amount, pi_amount, pi_usd_rate, pegpay_payment_id, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'completed', ?)"
      )
      .bind(
        generateId("pp"),
        rec.userId,
        rec.jobId || null,
        rec.offerId,
        rec.usdAmount,
        rec.piAmount,
        rec.piUsdRate,
        rec.pegpayPaymentId,
        new Date().toISOString()
      )
      .run();
  }

  async getJobBundle(jobId: string): Promise<JobBundle | null> {
    const job = await this.getJob(jobId);
    if (!job) return null;
    const [quotes, scopeVersions, contractorLinks, changeOrders, photos, punchItems, milestones] = await Promise.all([
      this.listQuotes(jobId),
      this.listScopeVersions(jobId),
      this.listContractorLinks(jobId),
      this.listChangeOrders(jobId),
      this.listPhotos(jobId),
      this.listPunchItems(jobId),
      this.listMilestones(jobId),
    ]);
    return { job, quotes, scopeVersions, contractorLinks, changeOrders, photos, punchItems, milestones };
  }
}

export class MemoryScopeLockRepo implements ScopeLockRepo {
  users = new Map<string, User>();
  jobs = new Map<string, Job>();
  quotes = new Map<string, Quote>();
  scopeVersions = new Map<string, ScopeVersionRecord[]>();
  contractorLinks = new Map<string, ContractorLink & { tokenHash: string }>();
  changeOrders = new Map<string, ChangeOrder>();
  photos = new Map<string, ProgressPhoto>();
  punchItems = new Map<string, PunchItem>();
  milestones = new Map<string, Milestone>();
  unlocks: unknown[] = [];

  async upsertUser(piUid: string, username: string): Promise<User> {
    for (const u of this.users.values()) {
      if (u.piUid === piUid) {
        u.username = username;
        return { ...u };
      }
    }
    const user: User = { id: generateId("usr"), piUid, username, tier: "free", createdAt: new Date().toISOString() };
    this.users.set(user.id, user);
    return { ...user };
  }
  async getUserById(id: string): Promise<User | null> {
    const u = this.users.get(id);
    return u ? { ...u } : null;
  }
  async updateUserTier(id: string, tier: UserTier): Promise<void> {
    const u = this.users.get(id);
    if (u) u.tier = tier;
  }
  async listJobs(ownerId: string): Promise<Job[]> {
    return [...this.jobs.values()].filter((j) => j.ownerId === ownerId).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }
  async getJob(jobId: string): Promise<Job | null> {
    const j = this.jobs.get(jobId);
    return j ? structuredClone(j) : null;
  }
  async createJob(job: Job, initialVersion: ScopeVersionRecord, defaultPunch: PunchItem[]): Promise<Job> {
    this.jobs.set(job.id, structuredClone(job));
    this.scopeVersions.set(job.id, [structuredClone(initialVersion)]);
    for (const p of defaultPunch) this.punchItems.set(p.id, structuredClone(p));
    return structuredClone(job);
  }
  async updateJob(job: Job): Promise<void> {
    this.jobs.set(job.id, structuredClone(job));
  }
  async listQuotes(jobId: string): Promise<Quote[]> {
    return [...this.quotes.values()].filter((q) => q.jobId === jobId).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }
  async getQuote(quoteId: string): Promise<Quote | null> {
    const q = this.quotes.get(quoteId);
    return q ? structuredClone(q) : null;
  }
  async createQuote(quote: Quote): Promise<Quote> {
    this.quotes.set(quote.id, structuredClone(quote));
    return structuredClone(quote);
  }
  async updateQuote(quote: Quote): Promise<void> {
    this.quotes.set(quote.id, structuredClone(quote));
  }
  async deleteQuote(quoteId: string): Promise<void> {
    this.quotes.delete(quoteId);
  }
  async listScopeVersions(jobId: string): Promise<ScopeVersionRecord[]> {
    return [...(this.scopeVersions.get(jobId) || [])].sort((a, b) => b.version - a.version);
  }
  async addScopeVersion(ver: ScopeVersionRecord): Promise<void> {
    const list = this.scopeVersions.get(ver.jobId) || [];
    list.push(structuredClone(ver));
    this.scopeVersions.set(ver.jobId, list);
  }
  async updateLatestScopeVersionSignatures(
    jobId: string,
    version: number,
    sigs: {
      ownerSignedName?: string | null;
      ownerSignedAt?: string | null;
      contractorSignedName?: string | null;
      contractorSignedAt?: string | null;
    }
  ): Promise<void> {
    const list = this.scopeVersions.get(jobId) || [];
    const target = list.find((v) => v.version === version);
    if (target) {
      target.ownerSignedName = sigs.ownerSignedName ?? null;
      target.ownerSignedAt = sigs.ownerSignedAt ?? null;
      target.contractorSignedName = sigs.contractorSignedName ?? null;
      target.contractorSignedAt = sigs.contractorSignedAt ?? null;
    }
  }
  async listContractorLinks(jobId: string): Promise<ContractorLink[]> {
    return [...this.contractorLinks.values()]
      .filter((l) => l.jobId === jobId)
      .map(({ tokenHash: _th, ...rest }) => ({ ...rest }));
  }
  async createContractorLink(link: ContractorLink & { tokenHash: string }): Promise<void> {
    this.contractorLinks.set(link.id, { ...link });
  }
  async findContractorLinkByHash(tokenHash: string): Promise<(ContractorLink & { tokenHash: string }) | null> {
    for (const l of this.contractorLinks.values()) {
      if (l.tokenHash === tokenHash) return { ...l };
    }
    return null;
  }
  async incrementContractorLinkView(linkId: string): Promise<void> {
    const l = this.contractorLinks.get(linkId);
    if (l) {
      l.views += 1;
      l.lastViewedAt = new Date().toISOString();
    }
  }
  async revokeContractorLink(linkId: string, jobId: string): Promise<boolean> {
    const l = this.contractorLinks.get(linkId);
    if (!l || l.jobId !== jobId) return false;
    l.revoked = true;
    return true;
  }
  async listChangeOrders(jobId: string): Promise<ChangeOrder[]> {
    return [...this.changeOrders.values()].filter((c) => c.jobId === jobId).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }
  async getChangeOrder(coId: string): Promise<ChangeOrder | null> {
    const c = this.changeOrders.get(coId);
    return c ? structuredClone(c) : null;
  }
  async createChangeOrder(co: ChangeOrder): Promise<ChangeOrder> {
    this.changeOrders.set(co.id, structuredClone(co));
    return structuredClone(co);
  }
  async updateChangeOrder(co: ChangeOrder): Promise<void> {
    this.changeOrders.set(co.id, structuredClone(co));
  }

  async setWinningQuoteUnlessNegative(
    jobId: string,
    winningQuoteId: string | null,
    updatedAt: string
  ): Promise<"applied" | "missing_quote" | "would_go_negative"> {
    const job = this.jobs.get(jobId);
    if (!job) return "would_go_negative";
    let base = 0;
    if (winningQuoteId !== null) {
      const quote = this.quotes.get(winningQuoteId);
      if (!quote || quote.jobId !== jobId) return "missing_quote";
      base = quote.totalAmount;
    }
    let approved = 0;
    for (const other of this.changeOrders.values()) {
      if (other.jobId === jobId && other.status === "approved") approved += other.priceDelta;
    }
    if (Math.round((base + approved) * 100) / 100 < 0) return "would_go_negative";
    job.winningQuoteId = winningQuoteId;
    job.updatedAt = updatedAt;
    return "applied";
  }

  async updateJobDetails(
    jobId: string,
    fields: { title?: string; propertyOrVehicle?: string; status?: Job["status"] },
    updatedAt: string
  ): Promise<void> {
    const job = this.jobs.get(jobId);
    if (!job) return;
    if (fields.title !== undefined) job.title = fields.title;
    if (fields.propertyOrVehicle !== undefined) job.propertyOrVehicle = fields.propertyOrVehicle;
    if (fields.status !== undefined) job.status = fields.status;
    job.updatedAt = updatedAt;
  }

  async markLockedJobInProgress(jobId: string, updatedAt: string): Promise<void> {
    const job = this.jobs.get(jobId);
    if (!job || job.status !== "locked") return;
    job.status = "in_progress";
    job.updatedAt = updatedAt;
  }

  async assignFirstWinningQuoteIfNone(jobId: string, quoteId: string, updatedAt: string): Promise<boolean> {
    const job = this.jobs.get(jobId);
    const quote = this.quotes.get(quoteId);
    if (!job || job.winningQuoteId || !quote || quote.jobId !== jobId) return false;
    job.winningQuoteId = quoteId;
    job.updatedAt = updatedAt;
    return true;
  }

  async clearWinningQuoteIfMatches(jobId: string, quoteId: string, updatedAt: string): Promise<void> {
    const job = this.jobs.get(jobId);
    if (!job || job.winningQuoteId !== quoteId) return;
    job.winningQuoteId = null;
    job.updatedAt = updatedAt;
  }

  async changeWinningQuoteWithSnapshot(
    jobId: string,
    winningQuoteId: string | null,
    mode: "set" | "first" | "clear",
    updatedAt: string,
    expected: { scopeVersion: number; scopeHash: string; winningQuoteId: string | null },
    snapshot: { scopeVersion: number; scopeHash: string; versionId: string }
  ): Promise<"applied" | "unchanged" | "stale" | "missing_quote" | "would_go_negative" | "completed"> {
    const job = this.jobs.get(jobId);
    if (!job) return "stale";
    const currentWinner = job.winningQuoteId ?? null;
    const target = mode === "clear" ? null : winningQuoteId;
    if (mode === "clear" && currentWinner !== winningQuoteId) return "unchanged";
    if (mode === "first" && currentWinner !== null) return "unchanged";
    if (target !== null) {
      const quote = this.quotes.get(target);
      if (!quote || quote.jobId !== jobId) return "missing_quote";
    }
    if (mode === "set" && currentWinner === target) return "unchanged";
    if (job.status === "completed") return "completed";
    if (job.scopeVersion !== expected.scopeVersion || job.scopeHash !== expected.scopeHash || currentWinner !== (expected.winningQuoteId ?? null)) {
      return "stale";
    }
    if (mode === "set") {
      let base = 0;
      if (target !== null) base = this.quotes.get(target)?.totalAmount ?? 0;
      let approved = 0;
      for (const other of this.changeOrders.values()) {
        if (other.jobId === jobId && other.status === "approved") approved += other.priceDelta;
      }
      if (Math.round((base + approved) * 100) / 100 < 0) return "would_go_negative";
    }
    job.winningQuoteId = target;
    job.scopeVersion = snapshot.scopeVersion;
    job.scopeHash = snapshot.scopeHash;
    job.ownerSignedName = null;
    job.ownerSignedAt = null;
    job.contractorSignedName = null;
    job.contractorSignedAt = null;
    if (job.status === "locked") job.status = "quoting";
    job.updatedAt = updatedAt;
    await this.addScopeVersion({
      id: snapshot.versionId,
      jobId,
      version: snapshot.scopeVersion,
      scope: structuredClone(job.scope),
      scopeHash: snapshot.scopeHash,
      ownerSignedName: null,
      ownerSignedAt: null,
      contractorSignedName: null,
      contractorSignedAt: null,
      createdAt: updatedAt,
    });
    return "applied";
  }

  async upgradeScopeHashFormat(
    jobId: string,
    expected: { scopeVersion: number; scopeHash: string; winningQuoteId: string | null },
    newHash: string,
    winner: { quoteId: string; totalAmount: number; contractorName: string; contractorPiUsername: string } | null
  ): Promise<boolean> {
    const job = this.jobs.get(jobId);
    if (!job) return false;
    if (job.scopeVersion !== expected.scopeVersion || job.scopeHash !== expected.scopeHash || (job.winningQuoteId ?? null) !== (expected.winningQuoteId ?? null)) return false;
    if (winner) {
      const q = this.quotes.get(winner.quoteId);
      if (!q || q.jobId !== jobId || q.totalAmount !== winner.totalAmount || q.contractorName !== winner.contractorName || q.contractorPiUsername !== winner.contractorPiUsername) return false;
    } else if ((job.winningQuoteId ?? null) !== null) {
      return false;
    }
    const old = job.scopeHash;
    job.scopeHash = newHash;
    for (const v of this.scopeVersions.get(jobId) || []) {
      if (v.version === expected.scopeVersion && v.scopeHash === old) v.scopeHash = newHash;
    }
    return true;
  }

  async updateQuoteAndResignIfWinnerIdentityChanged(
    quote: Quote,
    expectedQuote: { contractorName: string; contractorPiUsername: string },
    updatedAt: string,
    expected: { scopeVersion: number; scopeHash: string; winningQuoteId: string | null },
    snapshot: { scopeVersion: number; scopeHash: string; versionId: string } | null
  ): Promise<"saved" | "resigned" | "stale" | "missing" | "completed"> {
    const existing = this.quotes.get(quote.id);
    if (!existing || existing.jobId !== quote.jobId) return "missing";
    if (existing.contractorName !== expectedQuote.contractorName || existing.contractorPiUsername !== expectedQuote.contractorPiUsername) return "stale";
    const job = this.jobs.get(quote.jobId);
    const identityChanged =
      quote.contractorName !== expectedQuote.contractorName || quote.contractorPiUsername !== expectedQuote.contractorPiUsername;
    const isWinner = !!job && (job.winningQuoteId ?? null) === quote.id;
    if (!snapshot || !identityChanged || !isWinner) {
      if (identityChanged && isWinner) return "stale";
      this.quotes.set(quote.id, structuredClone(quote));
      return "saved";
    }
    if (!job) return "missing";
    if (job.status === "completed") return "completed";
    if (job.scopeVersion !== expected.scopeVersion || job.scopeHash !== expected.scopeHash || (job.winningQuoteId ?? null) !== (expected.winningQuoteId ?? null)) return "stale";
    this.quotes.set(quote.id, structuredClone(quote));
    job.scopeVersion = snapshot.scopeVersion;
    job.scopeHash = snapshot.scopeHash;
    job.ownerSignedName = null;
    job.ownerSignedAt = null;
    job.contractorSignedName = null;
    job.contractorSignedAt = null;
    if (job.status === "locked") job.status = "quoting";
    job.updatedAt = updatedAt;
    await this.addScopeVersion({
      id: snapshot.versionId,
      jobId: job.id,
      version: snapshot.scopeVersion,
      scope: structuredClone(job.scope),
      scopeHash: snapshot.scopeHash,
      ownerSignedName: null,
      ownerSignedAt: null,
      contractorSignedName: null,
      contractorSignedAt: null,
      createdAt: updatedAt,
    });
    return "resigned";
  }

  async deleteQuoteAndResignIfWinner(
    quoteId: string,
    jobId: string,
    updatedAt: string,
    expected: { scopeVersion: number; scopeHash: string; winningQuoteId: string | null },
    snapshot: { scopeVersion: number; scopeHash: string; versionId: string }
  ): Promise<"deleted" | "deleted_winner" | "blocked" | "missing" | "completed" | "stale"> {
    const quote = this.quotes.get(quoteId);
    if (!quote || quote.jobId !== jobId) return "missing";
    const job = this.jobs.get(jobId);
    if (!job) return "missing";
    const isWinner = (job.winningQuoteId ?? null) === quoteId;
    if (isWinner && job.status === "completed") return "completed";
    if (job.scopeVersion !== expected.scopeVersion || job.scopeHash !== expected.scopeHash || (job.winningQuoteId ?? null) !== (expected.winningQuoteId ?? null)) return "stale";
    if (isWinner) {
      let approved = 0;
      for (const other of this.changeOrders.values()) {
        if (other.jobId === jobId && other.status === "approved") approved += other.priceDelta;
      }
      if (Math.round(approved * 100) / 100 < 0) return "blocked";
    }
    this.quotes.delete(quoteId);
    if (!isWinner) return "deleted";
    job.winningQuoteId = null;
    job.scopeVersion = snapshot.scopeVersion;
    job.scopeHash = snapshot.scopeHash;
    job.ownerSignedName = null;
    job.ownerSignedAt = null;
    job.contractorSignedName = null;
    job.contractorSignedAt = null;
    if (job.status === "locked") job.status = "quoting";
    job.updatedAt = updatedAt;
    await this.addScopeVersion({
      id: snapshot.versionId,
      jobId,
      version: snapshot.scopeVersion,
      scope: structuredClone(job.scope),
      scopeHash: snapshot.scopeHash,
      ownerSignedName: null,
      ownerSignedAt: null,
      contractorSignedName: null,
      contractorSignedAt: null,
      createdAt: updatedAt,
    });
    return "deleted_winner";
  }

  async confirmMilestoneIfSigned(
    milestoneId: string,
    jobId: string,
    receiptTxid: string,
    confirmedAt: string
  ): Promise<"confirmed" | "signatures_required"> {
    const ms = this.milestones.get(milestoneId);
    const job = this.jobs.get(jobId);
    if (!ms || ms.jobId !== jobId || !job || !job.ownerSignedName || !job.contractorSignedName) return "signatures_required";
    ms.status = "confirmed_paid";
    ms.receiptTxid = receiptTxid;
    ms.confirmedAt = confirmedAt;
    return "confirmed";
  }

  async updateJobDetailsForCompletion(
    jobId: string,
    fields: { title?: string; propertyOrVehicle?: string },
    updatedAt: string
  ): Promise<boolean> {
    const job = this.jobs.get(jobId);
    if (!job || !job.ownerSignedName || !job.contractorSignedName) return false;
    if (fields.title !== undefined) job.title = fields.title;
    if (fields.propertyOrVehicle !== undefined) job.propertyOrVehicle = fields.propertyOrVehicle;
    job.status = "completed";
    job.updatedAt = updatedAt;
    return true;
  }

  async markShieldUnlocked(jobId: string, updatedAt: string): Promise<void> {
    const job = this.jobs.get(jobId);
    if (!job) return;
    job.shieldUnlocked = true;
    job.updatedAt = updatedAt;
  }

  async saveScopeRevision(
    jobId: string,
    revision: { scope: ScopeDefinition; scopeVersion: number; scopeHash: string },
    updatedAt: string,
    expected: { scopeVersion: number; scopeHash: string },
    versionRecord: ScopeVersionRecord
  ): Promise<"saved" | "stale"> {
    const job = this.jobs.get(jobId);
    if (!job || job.scopeVersion !== expected.scopeVersion || job.scopeHash !== expected.scopeHash) return "stale";
    job.scope = structuredClone(revision.scope);
    job.scopeVersion = revision.scopeVersion;
    job.scopeHash = revision.scopeHash;
    job.ownerSignedName = null;
    job.ownerSignedAt = null;
    job.contractorSignedName = null;
    job.contractorSignedAt = null;
    if (job.status === "locked") job.status = "quoting";
    job.updatedAt = updatedAt;
    await this.addScopeVersion({ ...versionRecord, jobId, version: revision.scopeVersion, scope: revision.scope, scopeHash: revision.scopeHash });
    return "saved";
  }

  async recordScopeSignature(
    jobId: string,
    role: "owner" | "contractor",
    signerName: string,
    signedAt: string,
    lockRule: "both_signed_while_quoting" | "owner_signed",
    expected: { scopeVersion: number; scopeHash: string }
  ): Promise<"recorded" | "stale"> {
    const job = this.jobs.get(jobId);
    if (!job || job.scopeVersion !== expected.scopeVersion || job.scopeHash !== expected.scopeHash) return "stale";
    if (role === "owner") {
      job.ownerSignedName = signerName;
      job.ownerSignedAt = signedAt;
    } else {
      job.contractorSignedName = signerName;
      job.contractorSignedAt = signedAt;
    }
    if (lockRule === "owner_signed") {
      if (job.ownerSignedName) job.status = "locked";
    } else if (job.ownerSignedName && job.contractorSignedName && job.status === "quoting") {
      job.status = "locked";
    }
    job.updatedAt = signedAt;
    await this.syncScopeVersionSignaturesFromJob(jobId, expected.scopeVersion);
    return "recorded";
  }

  async syncScopeVersionSignaturesFromJob(jobId: string, version: number): Promise<void> {
    const job = this.jobs.get(jobId);
    const ver = (this.scopeVersions.get(jobId) || []).find((v) => v.version === version);
    if (!job || !ver) return;
    ver.ownerSignedName = job.ownerSignedName ?? null;
    ver.ownerSignedAt = job.ownerSignedAt ?? null;
    ver.contractorSignedName = job.contractorSignedName ?? null;
    ver.contractorSignedAt = job.contractorSignedAt ?? null;
  }

  async decideChangeOrderIfPending(
    co: ChangeOrder
  ): Promise<"applied" | "not_pending" | "would_go_negative"> {
    const current = this.changeOrders.get(co.id);
    if (!current || current.status !== "pending") return "not_pending";
    if (co.status === "approved") {
      const job = this.jobs.get(current.jobId);
      const winning = job?.winningQuoteId ? this.quotes.get(job.winningQuoteId) : undefined;
      const base = winning?.totalAmount ?? 0;
      let approved = 0;
      for (const other of this.changeOrders.values()) {
        if (other.jobId === current.jobId && other.status === "approved") approved += other.priceDelta;
      }
      const next = Math.round((base + approved + current.priceDelta) * 100) / 100;
      if (next < 0) return "would_go_negative";
    }
    this.changeOrders.set(
      co.id,
      structuredClone({
        ...current,
        status: co.status,
        decisionNote: co.decisionNote,
        decidedAt: co.decidedAt,
      })
    );
    return "applied";
  }

  async deleteQuoteUnlessNegativeCredit(
    quoteId: string,
    jobId: string
  ): Promise<"deleted" | "blocked" | "missing"> {
    const quote = this.quotes.get(quoteId);
    if (!quote || quote.jobId !== jobId) return "missing";
    const job = this.jobs.get(jobId);
    if (job?.winningQuoteId === quoteId) {
      let approved = 0;
      for (const other of this.changeOrders.values()) {
        if (other.jobId === jobId && other.status === "approved") approved += other.priceDelta;
      }
      if (Math.round(approved * 100) / 100 < 0) return "blocked";
    }
    this.quotes.delete(quoteId);
    return "deleted";
  }
  async listPhotos(jobId: string): Promise<ProgressPhoto[]> {
    return [...this.photos.values()].filter((p) => p.jobId === jobId).sort((a, b) => b.takenAt.localeCompare(a.takenAt));
  }
  async createPhoto(photo: ProgressPhoto): Promise<ProgressPhoto> {
    this.photos.set(photo.id, structuredClone(photo));
    return structuredClone(photo);
  }
  async listPunchItems(jobId: string): Promise<PunchItem[]> {
    return [...this.punchItems.values()].filter((p) => p.jobId === jobId).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }
  async getPunchItem(itemId: string): Promise<PunchItem | null> {
    const p = this.punchItems.get(itemId);
    return p ? structuredClone(p) : null;
  }
  async createPunchItem(item: PunchItem): Promise<PunchItem> {
    this.punchItems.set(item.id, structuredClone(item));
    return structuredClone(item);
  }
  async updatePunchItem(item: PunchItem): Promise<void> {
    this.punchItems.set(item.id, structuredClone(item));
  }
  async listMilestones(jobId: string): Promise<Milestone[]> {
    return [...this.milestones.values()].filter((m) => m.jobId === jobId).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }
  async getMilestone(milestoneId: string): Promise<Milestone | null> {
    const m = this.milestones.get(milestoneId);
    return m ? structuredClone(m) : null;
  }
  async createMilestone(m: Milestone): Promise<Milestone> {
    this.milestones.set(m.id, structuredClone(m));
    return structuredClone(m);
  }
  async updateMilestone(m: Milestone): Promise<void> {
    this.milestones.set(m.id, structuredClone(m));
  }
  async recordPegPayUnlock(rec: {
    userId: string;
    jobId?: string | null;
    offerId: string;
    usdAmount: number;
    piAmount: number;
    piUsdRate: number;
    pegpayPaymentId: string;
  }): Promise<void> {
    this.unlocks.push(rec);
  }
  async getJobBundle(jobId: string): Promise<JobBundle | null> {
    const job = await this.getJob(jobId);
    if (!job) return null;
    const [quotes, scopeVersions, contractorLinks, changeOrders, photos, punchItems, milestones] = await Promise.all([
      this.listQuotes(jobId),
      this.listScopeVersions(jobId),
      this.listContractorLinks(jobId),
      this.listChangeOrders(jobId),
      this.listPhotos(jobId),
      this.listPunchItems(jobId),
      this.listMilestones(jobId),
    ]);
    return { job, quotes, scopeVersions, contractorLinks, changeOrders, photos, punchItems, milestones };
  }
}
