import { useJobState } from "../lib/useJobState.ts";
import { FinalPaymentRequest } from "./FinalPaymentRequest.tsx";
import { StickyCta } from "./StickyCta.tsx";
import { useEffect, useMemo, useState } from "react";
import type { JobBundle } from "../../shared/types.ts";
import { localStore } from "../lib/storage.ts";
import { useActions } from "./Actions.tsx";
import { UserActionError } from "../lib/actions.ts";
import { formatPiEstimate, formatPiValue, projectTotalPi, usdRefToPiEstimate } from "../../shared/currencyDisplay.ts";
import {
  isValidIsoDate,
  parseWarrantyRecord,
  paymentReleaseCheck,
  sanitizeCallbackNote,
  warrantyStatus,
  type WarrantyRecord,
} from "../../shared/jobProtection.ts";

function todayIso(): string {
  const d = new Date();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return d.getFullYear() + "-" + m + "-" + day;
}

export function FinalPaymentWarranty({
  bundle,
  piUsdRate,
}: {
  bundle: JobBundle;
  piUsdRate: number;
}) {
  const actions = useActions();
  const check = useMemo(() => paymentReleaseCheck(bundle), [bundle]);
  const winning = bundle.quotes.find((q) => q.id === bundle.job.winningQuoteId);
  const releasePi = (() => {
    if (!check.isLocked || !winning?.piAmounts) return null;
    const approved = bundle.changeOrders
      .filter((co) => co.status === "approved")
      .reduce((sum, co) => sum + (Number.isFinite(co.priceDelta) ? co.priceDelta : 0), 0);
    const base = projectTotalPi(winning, [approved], piUsdRate);
    const paid = usdRefToPiEstimate(check.confirmedPaidUsd, piUsdRate);
    if (base === null || paid === null) return null;
    const round = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
    const lockedTotalUsd = Math.max(0, base);
    const remainingUsd = Math.max(0, round(lockedTotalUsd - paid));
    const holdbackRatio = check.holdbackRatio ?? 0;
    const rawHoldbackPi = round(lockedTotalUsd * holdbackRatio);
    return {
      lockedTotalUsd,
      remainingUsd,
      holdbackUsd: Math.min(remainingUsd, rawHoldbackPi),
      suggestedReleaseUsd: Math.max(0, round(lockedTotalUsd - rawHoldbackPi - paid)),
    };
  })();
  const formatRelease = (field: "lockedTotalUsd" | "remainingUsd" | "holdbackUsd" | "suggestedReleaseUsd"): string =>
    releasePi ? formatPiValue(releasePi[field]) : formatPiEstimate(check[field], piUsdRate);
  const key = "scopelock-warranty-" + bundle.job.id;
  const [record, setRecord] = useJobState<WarrantyRecord | null>(bundle.job.id, null);
  const [completedOn, setCompletedOn] = useJobState(bundle.job.id, "");
  const [months, setMonths] = useJobState(bundle.job.id, "12");
  const [note, setNote] = useJobState(bundle.job.id, "");
  const [error, setError] = useJobState(bundle.job.id, "");
  const [loaded, setLoaded] = useJobState(bundle.job.id, false);

  useEffect(() => {
    try {
      const raw = localStore.getItem(key);
      if (raw) {
        const parsed = parseWarrantyRecord(JSON.parse(raw));
        if (parsed) {
          setRecord(parsed);
          setCompletedOn(parsed.completedOn);
          setMonths(String(parsed.warrantyMonths));
        } else {
          setRecord(null);
          setCompletedOn("");
          setMonths("12");
        }
      } else {
        setRecord(null);
        setCompletedOn("");
        setMonths("12");
      }
    } catch {
      setRecord(null);
      setCompletedOn("");
      setMonths("12");
    }
    setLoaded(true);
  }, [key]);

  function persist(next: WarrantyRecord) {
    setRecord(next);
    void actions.run(key, "Could not save the warranty on this device.", () => {
      if (!localStore.setItem(key, JSON.stringify(next))) {
        throw new UserActionError("This warranty is available in memory until you close or reload this page.");
      }
    });
  }

  function saveWarranty(e: React.FormEvent) {
    e.preventDefault();
    const warrantyMonths = Number(months);
    if (!isValidIsoDate(completedOn)) {
      setError("Enter a valid calendar completion date (YYYY-MM-DD).");
      return;
    }
    if (!Number.isFinite(warrantyMonths) || warrantyMonths < 1 || warrantyMonths > 120) {
      setError("Warranty length must be between 1 and 120 months.");
      return;
    }
    setError("");
    persist({
      completedOn,
      warrantyMonths: Math.round(warrantyMonths),
      callbacks: record?.callbacks ?? [],
    });
  }

  function addCallback(e: React.FormEvent) {
    e.preventDefault();
    const clean = sanitizeCallbackNote(note);
    if (!clean) {
      setError("Describe the callback, like “leak returned under the sink”.");
      return;
    }
    if (!record) {
      setError("Save the completion date before logging a callback.");
      return;
    }
    setError("");
    persist({
      ...record,
      callbacks: [{ id: "cb_" + Date.now(), date: todayIso(), note: clean }, ...record.callbacks].slice(0, 30),
    });
    setNote("");
  }

  const warranty = warrantyStatus(record, todayIso());
  const statusAlertClass =
    check.stage === "quoting"
      ? "alert alert-info"
      : check.ready
        ? "alert alert-ok"
        : "alert alert-medium";

  return (
    <div className="stack" data-testid="final-payment-warranty">
      <section className="card stack">
        <p className="tiny">Before you pay the last invoice</p>
        <h2 className="h2" style={{ margin: 0 }}>Final Payment Release Check</h2>
        <p style={{ margin: 0 }}>
          The expensive mistake is paying the balance while punch items or surprise change orders are still open.
          This check tells you what is still unresolved and suggests a holdback in Pi.
        </p>
        <div className={statusAlertClass} role="status" data-testid="release-check-status">
          <strong>{check.headline}</strong>
          <div>{check.detail}</div>
        </div>
        {check.isLocked && check.lockedTotalUsd > 0 && (
          <dl className="stack" style={{ margin: 0 }} data-testid="release-check-totals">
            <div className="row-between">
              <dt>Locked job total (est.)</dt>
              <dd style={{ margin: 0 }}>{formatRelease("lockedTotalUsd")}</dd>
            </div>
            <div className="row-between">
              <dt>Confirmed paid milestones (est.)</dt>
              <dd style={{ margin: 0 }}>{formatPiEstimate(check.confirmedPaidUsd, piUsdRate)}</dd>
            </div>
            <div className="row-between">
              <dt>Remaining balance (est.)</dt>
              <dd style={{ margin: 0 }}>{formatRelease("remainingUsd")}</dd>
            </div>
            <div className="row-between">
              <dt>Suggested holdback (est.)</dt>
              <dd style={{ margin: 0 }}>{formatRelease("holdbackUsd")}</dd>
            </div>
            <div className="row-between">
              <dt>Suggested release amount (est.)</dt>
              <dd style={{ margin: 0 }} data-testid="suggested-release-amount">
                {formatRelease("suggestedReleaseUsd")}
              </dd>
            </div>
          </dl>
        )}
        {check.isLocked && check.openPunch.length > 0 && (
          <ul>
            {check.openPunch.map((item, idx) => (
              <li key={idx}>Open punch: {item.title}</li>
            ))}
          </ul>
        )}
        {check.isLocked && check.pendingOrders.length > 0 && (
          <ul>
            {check.pendingOrders.map((co, idx) => (
              <li key={idx}>Pending change order {co.coNumber}: {co.description}</li>
            ))}
          </ul>
        )}
        <p className="tiny">
          This is a planning check on this device. Pi figures are estimates at the current PegPay rate. It does not move Pi
          and does not change the job record. Pay the contractor directly, non-custodial.
        </p>
      </section>

      {check.isLocked && winning && <FinalPaymentRequest bundle={bundle} />}

      <section className="card stack">
        <p className="tiny">After the crew leaves</p>
        <h2 className="h2" style={{ margin: 0 }}>Warranty &amp; Callback Tracker</h2>
        <p style={{ margin: 0 }}>
          Defects often show up weeks later, after the warranty window has quietly closed. Track the end date and
          log callbacks on this phone.
        </p>
        {!loaded ? (
          <p role="status">Loading warranty saved on this device…</p>
        ) : (
          <div
            className={
              warranty.phase === "expired"
                ? "alert alert-high"
                : warranty.phase === "ending-soon"
                  ? "alert alert-medium"
                  : "alert alert-info"
            }
            role="status"
            data-testid="warranty-status"
          >
            <strong>{warranty.headline}</strong>
            <div>{warranty.detail}</div>
          </div>
        )}
        <form id="warranty-form" className="stack" onSubmit={saveWarranty}>
          <label htmlFor="warranty-done">Job completion date</label>
          <input
            id="warranty-done"
            className="input"
            type="date"
            value={completedOn}
            onChange={(e) => setCompletedOn(e.target.value)}
          />
          <label htmlFor="warranty-months">Warranty length (months)</label>
          <input
            id="warranty-months"
            className="input"
            type="number"
            min={1}
            max={120}
            inputMode="numeric"
            value={months}
            onChange={(e) => setMonths(e.target.value)}
          />

        </form>
        <form className="stack" onSubmit={addCallback}>
          <label htmlFor="callback-note">Log a callback</label>
          <input
            id="callback-note"
            className="input"
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="What came back, and when you noticed"
            maxLength={180}
          />
          <button type="submit" className="btn btn-secondary btn-full">Add callback note</button>
        </form>
        {error && (
          <p className="alert alert-high" role="alert">{error}</p>
        )}
        {record && record.callbacks.length === 0 && (
          <p className="tiny">No callbacks logged yet.</p>
        )}
        {record && record.callbacks.length > 0 && (
          <ul>
            {record.callbacks.map((cb, idx) => (
              <li key={idx}>
                <strong>{cb.date}</strong> — {cb.note}
              </li>
            ))}
          </ul>
        )}
      </section>
      <StickyCta>
        <button type="submit" form="warranty-form" className="btn btn-primary" data-testid="sticky-save-warranty-btn">
          Save warranty on this device
        </button>
      </StickyCta>
    </div>
  );
}
