import { useEffect, useMemo, useState } from "react";
import type { JobBundle } from "../../shared/types.ts";
import {
  formatPiAmount,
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
  const check = useMemo(() => paymentReleaseCheck(bundle), [bundle]);
  const key = "scopelock-warranty-" + bundle.job.id;
  const [record, setRecord] = useState<WarrantyRecord | null>(null);
  const [completedOn, setCompletedOn] = useState("");
  const [months, setMonths] = useState("12");
  const [note, setNote] = useState("");
  const [error, setError] = useState("");
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    try {
      const raw = localStorage.getItem(key);
      if (raw) {
        const parsed = JSON.parse(raw) as WarrantyRecord;
        setRecord(parsed);
        setCompletedOn(parsed.completedOn || "");
        setMonths(String(parsed.warrantyMonths || 12));
      } else {
        setRecord(null);
      }
    } catch {
      setRecord(null);
    }
    setLoaded(true);
  }, [key]);

  function persist(next: WarrantyRecord) {
    setRecord(next);
    try {
      localStorage.setItem(key, JSON.stringify(next));
    } catch {
      setError("Could not save the warranty on this device.");
    }
  }

  function saveWarranty(e: React.FormEvent) {
    e.preventDefault();
    const warrantyMonths = Number(months);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(completedOn)) {
      setError("Enter the completion date.");
      return;
    }
    if (!Number.isFinite(warrantyMonths) || warrantyMonths < 1 || warrantyMonths > 120) {
      setError("Warranty length must be between 1 and 120 months.");
      return;
    }
    setError("");
    persist({
      completedOn,
      warrantyMonths,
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

  return (
    <div className="stack" data-testid="final-payment-warranty">
      <section className="card stack">
        <p className="tiny">Before you pay the last invoice</p>
        <h2 className="h2" style={{ margin: 0 }}>Final Payment Release Check</h2>
        <p style={{ margin: 0 }}>
          The expensive mistake is paying the balance while punch items or surprise change orders are still open.
          This check tells you what is still unresolved and suggests a holdback in Pi.
        </p>
        <div className={check.ready ? "alert alert-ok" : "alert alert-medium"} role="status">
          <strong>{check.headline}</strong>
          <div>{check.detail}</div>
        </div>
        {check.lockedTotalUsd > 0 && (
          <dl className="stack" style={{ margin: 0 }}>
            <div className="row-between">
              <dt>Locked job total</dt>
              <dd style={{ margin: 0 }}>{formatPiAmount(check.lockedTotalUsd, piUsdRate)}</dd>
            </div>
            <div className="row-between">
              <dt>Suggested holdback</dt>
              <dd style={{ margin: 0 }}>{formatPiAmount(check.holdbackUsd, piUsdRate)}</dd>
            </div>
            <div className="row-between">
              <dt>Safe to release now</dt>
              <dd style={{ margin: 0 }}>{formatPiAmount(check.releasableUsd, piUsdRate)}</dd>
            </div>
          </dl>
        )}
        {check.openPunch.length > 0 && (
          <ul>
            {check.openPunch.map((item) => (
              <li key={item.id}>Open punch: {item.title}</li>
            ))}
          </ul>
        )}
        {check.pendingOrders.length > 0 && (
          <ul>
            {check.pendingOrders.map((co) => (
              <li key={co.id}>Pending change order {co.coNumber}: {co.description}</li>
            ))}
          </ul>
        )}
        <p className="tiny">
          This is a planning check on this device. It does not move Pi and does not change the job record.
          Pay the contractor directly, non-custodial.
        </p>
      </section>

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
          >
            <strong>{warranty.headline}</strong>
            <div>{warranty.detail}</div>
          </div>
        )}
        <form className="stack" onSubmit={saveWarranty}>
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
          <button type="submit" className="btn btn-primary btn-full">Save warranty on this device</button>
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
            {record.callbacks.map((cb) => (
              <li key={cb.id}>
                <strong>{cb.date}</strong> — {cb.note}
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
