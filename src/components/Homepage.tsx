import { ScopeLockLogo } from "./Logo.tsx";

interface HomepageProps {
  signingIn: boolean;
  authError: string | null;
  localSandboxAuth: boolean;
  onSignInWithPi: () => void;
  onRetryClearError: () => void;
}

export function Homepage({
  signingIn,
  authError,
  localSandboxAuth,
  onSignInWithPi,
  onRetryClearError,
}: HomepageProps) {
  return (
    <div className="main-pad" style={{ paddingTop: 18 }}>
      <section className="card-dark stack" style={{ gap: 14 }}>
        <div className="row" style={{ gap: 12 }}>
          <ScopeLockLogo size={44} />
          <div>
            <div style={{ fontSize: 20, fontWeight: 800, letterSpacing: "-0.02em" }}>ScopeLock</div>
            <div style={{ fontSize: 12.5, color: "#94a3b8" }}>Home &amp; Auto Job Protection Suite</div>
          </div>
        </div>

        <h1 className="h1" style={{ color: "#ffffff", marginTop: 4 }}>
          Stop getting burned by vague repair quotes and surprise mid-job add-ons.
        </h1>

        <p style={{ margin: 0, fontSize: 14.5, color: "#cbd5e1", lineHeight: 1.5 }}>
          Compare 2-5 contractor or mechanic quotes side by side, catch missing permits and parts markups before you sign, lock every extra into a 15-second photo Change Order, and export a small-claims-ready PDF pack in one tap.
        </p>

        {authError && (
          <div className="alert alert-high" role="alert">
            <span>{authError}</span>
            <button type="button" className="btn btn-secondary" onClick={onRetryClearError}>
              Dismiss
            </button>
          </div>
        )}

        <button
          type="button"
          className="btn btn-pi"
          onClick={onSignInWithPi}
          disabled={signingIn}
          data-testid="sign-in-pi-btn"
        >
          {signingIn ? "Signing in with Pi..." : "Sign in with Pi"}
        </button>

        <div style={{ fontSize: 11.5, color: "#94a3b8", textAlign: "center" }}>
          {localSandboxAuth
            ? "Pi Browser verified via /v2/me • Local sandbox mode ready"
            : "Verified Pi Browser sign-in • Zero email or password required"}
        </div>
      </section>

      <section className="card stack">
        <div className="h2">How ScopeLock protects every Home &amp; Auto job</div>
        <div className="stack" style={{ gap: 10 }}>
          <div className="row" style={{ alignItems: "flex-start", flexWrap: "nowrap" }}>
            <span className="badge badge-info">1</span>
            <div>
              <div className="h3">Multi-Quote X-Ray</div>
              <div className="muted">Paste or snap 2-5 bids. Auto-flags missing permits, disposal, warranties, vague TBD allowances, and parts markups.</div>
            </div>
          </div>
          <div className="row" style={{ alignItems: "flex-start", flexWrap: "nowrap" }}>
            <span className="badge badge-ok">2</span>
            <div>
              <div className="h3">Dual-Signed Scope &amp; SHA-256 Hash</div>
              <div className="muted">Included vs. Explicitly Excluded matrix + ready-to-text clarifying questions + timestamped Scope of Work PDF.</div>
            </div>
          </div>
          <div className="row" style={{ alignItems: "flex-start", flexWrap: "nowrap" }}>
            <span className="badge badge-medium">3</span>
            <div>
              <div className="h3">Mid-Job Change-Order Shield</div>
              <div className="muted">Share a zero-login link with your contractor. Every extra requires photo + price + your 1-tap Approve before work starts.</div>
            </div>
          </div>
          <div className="row" style={{ alignItems: "flex-start", flexWrap: "nowrap" }}>
            <span className="badge badge-neutral">4</span>
            <div>
              <div className="h3">Photo Proof, Punch List &amp; Evidence Pack</div>
              <div className="muted">Before/During/After SHA-256 photo log, snag sign-off before final payment, and 1-tap Dispute Evidence Pack PDF.</div>
            </div>
          </div>
        </div>
      </section>

      <section className="card stack" style={{ gap: 6 }}>
        <div className="row-between">
          <span className="h3" style={{ margin: 0 }}>Non-Custodial by Design</span>
          <span className="badge badge-ok">Zero Escrow</span>
        </div>
        <p className="muted" style={{ margin: 0 }}>
          First quote check is free. Unlock Project Shield in Pi via PegPay, and pay contractors directly to their own Pi wallet with zero platform holds.
        </p>
        <div className="pegpay-attr">Powered by PegPay</div>
      </section>
    </div>
  );
}
