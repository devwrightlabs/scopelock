import { useJobState } from "../lib/useJobState.ts";
import { StickyCta } from "./StickyCta.tsx";
import { ActionErrors, useActions } from "./Actions.tsx";
import { FinalPaymentRequest } from "./FinalPaymentRequest.tsx";
import { milestonePaymentPi } from "../../shared/finalPayment.ts";
import { useEffect, useRef, useState } from "react";
import type { Job, JobBundle, Milestone, Quote, User } from "../../shared/types.ts";
import {
  PEGPAY_OFFERS,
  buildDirectPaymentRequestCard,
} from "../../shared/pegpay.ts";
import {
  formatPiEstimate,
  formatPiValue,
  isValidPiUsdRate,
  piEstimateRateNotice,
} from "../../shared/currencyDisplay.ts";
import { buildQrCells } from "../lib/qr.ts";

interface PegPayPanelProps {
  user: User;
  job: Job;
  winningQuote?: Quote;
  bundle: JobBundle;
  milestones: Milestone[];
  piUsdRate: number;
  onUnlockOffer: (offerId: "project_shield" | "pro_contractor") => Promise<void>;
  onAddMilestone: (payload: { title: string; amountUsd: number; contractorPiUsername: string }) => Promise<void>;
  onConfirmMilestone: (milestoneId: string, receiptTxid: string) => Promise<void>;
  onNotify: (msg: string) => void;
}

function MiniQrSvg({ payload }: { payload: string }) {
  const cells = buildQrCells(payload, 15);
  const path = cells
    .flatMap((row, r) => row.flatMap((on, c) => (on ? ["M" + c + " " + r + "h1v1h-1z"] : [])))
    .join("");
  return (
    <svg width="88" height="88" viewBox="0 0 15 15" aria-label="Direct Pi payment QR">
      <rect width="15" height="15" fill="#ffffff" />
      <path d={path} fill="#0f172a" />
    </svg>
  );
}

export function PegPayPanel({
  user,
  job,
  winningQuote,
  bundle,
  milestones,
  piUsdRate,
  onUnlockOffer,
  onAddMilestone,
  onConfirmMilestone,
  onNotify,
}: PegPayPanelProps) {
  const actions = useActions();
  const validRate = isValidPiUsdRate(piUsdRate) ? piUsdRate : null;
  const [msTitle, setMsTitle] = useJobState(job.id, "Final Walk-Through Release");
  const [msAmount, setMsAmount] = useJobState(job.id, String(winningQuote?.totalAmount || 500));
  const [msHandle, setMsHandle] = useJobState(job.id, winningQuote?.contractorPiUsername || "harborline_mech");
  const [txInputs, setTxInputs] = useJobState<Record<string, string>>(job.id, {});
  const [busy, setBusy] = useJobState(job.id, false);
  const [confirmOfferId, setConfirmOfferId] = useJobState<"project_shield" | "pro_contractor" | null>(job.id, null);
  const confirmButtonRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (confirmOfferId) confirmButtonRef.current?.focus();
  }, [confirmOfferId]);

  const handleUnlock = async (offerId: "project_shield" | "pro_contractor") => {
    setBusy(true);
    try {
      await onUnlockOffer(offerId);
    } finally {
      setBusy(false);
    }
  };

  const handleCreateMilestone = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!msTitle.trim() || !msHandle.trim()) return;
    setBusy(true);
    try {
      await onAddMilestone({
        title: msTitle.trim(),
        amountUsd: Math.max(1, Number(msAmount) || 0),
        contractorPiUsername: msHandle.trim(),
      });
      setMsTitle("");
      onNotify("Zero-custody Direct Payment-Request Card created.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="stack">
      {winningQuote && <FinalPaymentRequest bundle={bundle} />}

      {/* Platform Unlocks via Public PegPay SDK (Pi-Only Display) */}
      <div className="card stack">
        <div className="row-between">
          <div>
            <div className="h2" style={{ margin: 0 }}>ScopeLock Protection Tiers</div>
            <div className="tiny">Non-custodial Pi checkout • {piEstimateRateNotice(validRate)}</div>
          </div>
          <span className="badge badge-ok">{job.shieldUnlocked || user.tier === "pro_contractor" ? "Shield Active" : "Free Tier"}</span>
        </div>

        <div className="stack">
          {PEGPAY_OFFERS.map((offer) => {
            const isUnlocked =
              offer.id === "free" ||
              (offer.id === "project_shield" && (job.shieldUnlocked || user.tier === "pro_contractor")) ||
              (offer.id === "pro_contractor" && user.tier === "pro_contractor");

            return (
              <div
                key={offer.id}
                style={{
                  border: offer.badge ? "2px solid #0f766e" : "1px solid #e2e8f0",
                  borderRadius: 12,
                  padding: 16,
                }}
                className="stack"
                data-testid={"pegpay-offer-" + offer.id}
              >
                <div className="row-between">
                  <div>
                    <div className="h3" style={{ margin: 0 }}>{offer.name}</div>
                    <div className="tiny">{offer.billingLabel}</div>
                  </div>
                  <div style={{ textAlign: "right" }}>
                    <div style={{ fontSize: 18, fontWeight: 800, color: "#0f766e" }}>
                      {formatPiEstimate(offer.usdPrice, validRate)}
                    </div>
                    {offer.badge && <span className="badge badge-ok">{offer.badge}</span>}
                  </div>
                </div>
                <div className="muted">{offer.tagline}</div>
                <ul style={{ margin: "8px 0", paddingLeft: 16, fontSize: 12.5, color: "#334155" }}>
                  {offer.features.map((f) => (
                    <li key={f}>{f}</li>
                  ))}
                </ul>
                {offer.id !== "free" && (
                  <button
                    type="button"
                    className={"btn " + (isUnlocked ? "btn-success" : "btn-secondary") + " btn-full"}
                    disabled={busy || isUnlocked}
                    onClick={() => setConfirmOfferId(offer.id as "project_shield" | "pro_contractor")}
                    data-testid={"unlock-" + offer.id + "-btn"}
                  >
                    {isUnlocked ? "Unlocked" : "Unlock with Pi (" + formatPiEstimate(offer.usdPrice, validRate) + ")"}
                  </button>
                )}
              </div>
            );
          })}
        </div>
        <div className="pegpay-attr">Powered by PegPay</div>
      </div>

      {confirmOfferId && (() => {
        const offer = PEGPAY_OFFERS.find((o) => o.id === confirmOfferId);
        if (!offer) return null;
        const amount = formatPiEstimate(offer.usdPrice, validRate);
        const payLabel = "Pay " + amount;
        return (
          <div className="sheet-backdrop" onClick={() => !busy && setConfirmOfferId(null)}>
            <div
              className="sheet"
              role="dialog"
              aria-modal="true"
              aria-labelledby="payment-sheet-title"
              data-testid="payment-confirm-sheet"
              onClick={(e) => e.stopPropagation()}
              onKeyDown={(e) => {
                if (e.key === "Escape" && !busy) setConfirmOfferId(null);
              }}
            >
              <ActionErrors inline />
              <div className="h2" id="payment-sheet-title" style={{ margin: 0 }}>Confirm Pi payment</div>
              <dl className="sheet-lines">
                <div className="sheet-line">
                  <dt>{offer.name} <span className="tiny">({offer.billingLabel})</span></dt>
                  <dd>{amount}</dd>
                </div>
                <div className="sheet-line">
                  <dt>Fee</dt>
                  <dd data-testid="payment-fee">0.00 Pi</dd>
                </div>
                <div className="sheet-line sheet-total">
                  <dt>Total</dt>
                  <dd data-testid="payment-total">{amount}</dd>
                </div>
              </dl>
              <p className="muted" style={{ margin: 0 }}>
                You will approve this payment in Pi Wallet. ScopeLock never holds your Pi.
              </p>
              <button
                type="button"
                className="btn-quiet sheet-cancel"
                disabled={busy}
                onClick={() => setConfirmOfferId(null)}
                data-testid="payment-cancel-btn"
              >
                Cancel
              </button>
              <button
                ref={confirmButtonRef}
                type="button"
                className="btn btn-pi"
                disabled={busy || !validRate}
                onClick={actions.bind("unlock-" + offer.id, "Could not unlock this offer.", async () => {
                  await handleUnlock(offer.id as "project_shield" | "pro_contractor");
                  setConfirmOfferId(null);
                })}
                data-testid="payment-pay-btn"
              >
                {busy ? "Processing..." : payLabel}
              </button>
            </div>
          </div>
        );
      })()}

      {/* CRITICAL CUSTODY GUARDRAIL: Zero-Custody Direct Owner-to-Contractor Payment-Request Cards */}
      <div className="card stack">
        <div className="row-between">
          <div>
            <div className="h2" style={{ margin: 0 }}>Direct Milestone Payment Cards</div>
            <div className="tiny">Zero custody • Paid straight to contractor&apos;s own Pi wallet</div>
          </div>
          <span className="badge badge-info">No Escrow</span>
        </div>

        <div className="alert alert-info" style={{ padding: "8px 8px", fontSize: 12.5 }}>
          ScopeLock never holds funds or routes peer-to-peer money through a platform wallet. Send Pi directly to your contractor&apos;s handle and log the receipt below.
        </div>

        <form id="milestone-form" className="stack" onSubmit={actions.submit("create-milestone", "Could not create the payment milestone.", handleCreateMilestone)}>
          <div className="field">
            <label htmlFor="ms-title">Milestone / Change-Order Label</label>
            <input id="ms-title" className="input" value={msTitle} onChange={(e) => setMsTitle(e.target.value)} placeholder="e.g., Completion Milestone" />
          </div>
          <div className="grid-2">
            <div className="field">
              <label htmlFor="ms-amt">Agreed Value (reference amount)</label>
              <input id="ms-amt" className="input" type="number" min="1" value={msAmount} onChange={(e) => setMsAmount(e.target.value)} />
              <div className="tiny">Pi estimate at the live rate: {formatPiEstimate(Number(msAmount) || 0, validRate)}</div>
            </div>
            <div className="field">
              <label htmlFor="ms-handle">Contractor Pi Handle</label>
              <input id="ms-handle" className="input" value={msHandle} onChange={(e) => setMsHandle(e.target.value)} placeholder="harborline_mech" />
            </div>
          </div>
          <button type="submit" className="btn btn-secondary btn-full" disabled={busy} data-testid="create-milestone-btn">
            Create Direct Payment-Request Card ({formatPiValue(milestonePaymentPi(winningQuote, bundle.changeOrders, { amountUsd: Math.max(1, Math.round((Number(msAmount) || 0) * 100) / 100) }, validRate).pi)})
          </button>
        </form>

        {milestones.length === 0 && (
          <div className="empty-inline" data-testid="milestones-empty-state">
            <div className="h3" style={{ margin: 0 }}>No payment milestones yet</div>
            <p className="muted" style={{ margin: 0 }}>Create a milestone to get a direct payment-request card for your contractor.</p>
            <button
              type="button"
              className="btn-quiet"
              onClick={() => document.getElementById("ms-title")?.focus()}
              data-testid="milestones-empty-cta"
            >
              Add a Milestone
            </button>
          </div>
        )}

        {milestones.map((m, idx) => {
          const selected = milestonePaymentPi(winningQuote, bundle.changeOrders, m, validRate);
          const card = selected.pi !== null
            ? buildDirectPaymentRequestCard({
                contractorPiUsername: m.contractorPiUsername,
                amountUsd: m.amountUsd,
                jobTitle: job.title,
                milestoneTitle: m.title,
                exactPi: selected.pi,
              })
            : null;
          const displayPi = selected.stored
            ? formatPiValue(selected.pi)
            : formatPiEstimate(m.amountUsd, validRate, { withEstimateTag: true });
          return (
            <div
              key={idx}
              style={{ border: "1px solid #cbd5e1", borderRadius: 12, padding: 16, background: "#f8fafc" }}
              className="stack"
              data-testid={"milestone-card-" + m.id}
            >
              <div className="row-between">
                <strong>{m.title}</strong>
                <span className={"badge " + (m.status === "confirmed_paid" ? "badge-ok" : "badge-medium")}>
                  {m.status === "confirmed_paid" ? "Receipt Confirmed" : "Direct Pay Ready"}
                </span>
              </div>
              {selected.changesPi !== null && winningQuote?.piAmounts && (
                <div className="tiny">
                  Saved quote {formatPiValue(winningQuote.piAmounts.total.pi)}; approved change orders{" "}
                  {formatPiValue(selected.changesPi, { signed: true, withEstimateTag: true })}
                </div>
              )}
              <div className="row" style={{ alignItems: "center", gap: 16, flexWrap: "nowrap" }}>
                <div style={{ border: "1px solid #e2e8f0", borderRadius: 8, padding: 8, background: "#fff" }}>
                  {card ? <MiniQrSvg payload={card.piPayUri} /> : null}
                </div>
                <div className="stack" style={{ gap: 8, flex: 1 }}>
                  <div style={{ fontSize: 18, fontWeight: 800, color: "#0f766e" }}>{displayPi}</div>
                  <div style={{ fontSize: 13 }}>Pay directly to: <strong>{card ? card.contractorPiUsername : "@" + (m.contractorPiUsername || "contractor").replace(/^@+/, "")}</strong></div>
                  <div className="tiny">{card ? card.memo : "ScopeLock: " + job.title + " - " + m.title}</div>
                </div>
              </div>
              <div className="tiny">{card ? card.custodyNotice : "Direct peer-to-peer payment straight to the contractor Pi wallet. ScopeLock never holds escrow or routes funds."}</div>

              {m.status !== "confirmed_paid" ? (
                <div className="row">
                  <input
                    className="input"
                    style={{ flex: 1 }}
                    placeholder="Optional Pi TxID / receipt note"
                    value={txInputs[m.id] || ""}
                    onChange={(e) => setTxInputs((prev) => ({ ...prev, [m.id]: e.target.value }))}
                  />
                  <button
                    type="button"
                    className="btn btn-success"
                    onClick={actions.bind("confirm-milestone-" + m.id, "Could not save the payment receipt.", () => onConfirmMilestone(m.id, txInputs[m.id] || "direct-pi-receipt"))}
                    data-testid="confirm-milestone-btn"
                  >
                    Mark Paid
                  </button>
                </div>
              ) : (
                <div className="tiny" style={{ color: "#047857" }}>
                  Confirmed {m.confirmedAt ? new Date(m.confirmedAt).toLocaleString() : ""} • Receipt: {m.receiptTxid}
                </div>
              )}
            </div>
          );
        })}
      </div>
      {!confirmOfferId && (() => {
        const nextOffer = PEGPAY_OFFERS.find(
          (offer) =>
            (offer.id === "project_shield" && !(job.shieldUnlocked || user.tier === "pro_contractor")) ||
            (offer.id === "pro_contractor" && user.tier !== "pro_contractor")
        );
        if (nextOffer && nextOffer.id !== "free") {
          const offerId = nextOffer.id;
          return (
            <StickyCta>
              <button type="button" className="btn btn-primary" disabled={busy} onClick={() => setConfirmOfferId(offerId)} data-testid="sticky-unlock-btn">
                Unlock {nextOffer.name} with Pi ({formatPiEstimate(nextOffer.usdPrice, validRate)})
              </button>
            </StickyCta>
          );
        }
        return (
          <StickyCta>
            <button type="submit" form="milestone-form" className="btn btn-primary" disabled={busy} data-testid="sticky-create-milestone-btn">
              Create Direct Payment-Request Card
            </button>
          </StickyCta>
        );
      })()}
    </div>
  );
}
