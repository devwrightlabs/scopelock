import { useEffect, useState } from "react";
import type { JobBundle } from "../../shared/types.ts";
import type { FinalPayment } from "../../shared/finalPayment.ts";
import { formatPiValue } from "../../shared/currencyDisplay.ts";
import { api } from "../lib/api.ts";

type State =
  | { status: "loading" }
  | { status: "error"; message: string }
  | { status: "loaded"; payment: FinalPayment };

export function FinalPaymentRequest({ bundle }: { bundle: JobBundle }) {
  const [state, setState] = useState<State>({ status: "loading" });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let active = true;
    setState({ status: "loading" });
    api.getFinalPayment(bundle.job.id).then(
      ({ payment }) => {
        if (active) setState({ status: "loaded", payment });
      },
      (error: unknown) => {
        if (active) {
          setState({
            status: "error",
            message: error instanceof Error ? error.message : "Could not prepare the final payment.",
          });
        }
      },
    );
    return () => {
      active = false;
    };
  }, [bundle, attempt]);

  return (
    <section className="card stack" data-testid="final-payment-request">
      <h2 className="h2" style={{ margin: 0 }}>Final Payment to Contractor</h2>
      {state.status === "loading" && (
        <div className="stack" role="status" aria-label="Loading final payment">
          <div className="skeleton" style={{ height: 24 }} />
          <div className="skeleton" style={{ height: 24 }} />
          <div className="skeleton" style={{ height: 44 }} />
        </div>
      )}
      {state.status === "error" && (
        <div className="alert alert-high stack" role="alert">
          <span>{state.message} Your saved quote is safe.</span>
          <button type="button" className="btn btn-secondary" onClick={() => setAttempt((n) => n + 1)}>
            Retry
          </button>
        </div>
      )}
      {state.status === "loaded" && (
        <>
          <dl className="stack" style={{ margin: 0 }}>
            <div className="row-between">
              <dt>{state.payment.baseSource === "stored" ? "Saved agreed quote" : "Agreed quote (estimated at current rate)"}</dt>
              <dd style={{ margin: 0 }}>{formatPiValue(state.payment.basePi)}</dd>
            </div>
            {state.payment.changeOrders.map((co, idx) => (
              <div className="row-between" key={idx}>
                <dt>{co.label}</dt>
                <dd style={{ margin: 0 }}>{formatPiValue(co.pi, { signed: true })}</dd>
              </div>
            ))}
            {state.payment.paidLabel && (
              <div className="row-between">
                <dt>{state.payment.paidLabel}</dt>
                <dd style={{ margin: 0 }}>−{formatPiValue(state.payment.paidPi)}</dd>
              </div>
            )}
            <div className="row-between">
              <dt><strong>Final payment</strong></dt>
              <dd style={{ margin: 0 }} data-testid="final-payment-amount">
                <strong>{formatPiValue(state.payment.piAmount)}</strong>
              </dd>
            </div>
          </dl>
          {state.payment.card ? (
            <>
              <p className="tiny" style={{ margin: 0 }}>
                Pay {state.payment.card.contractorPiUsername} directly from your Pi Wallet. No platform fee is added.
                {" "}{state.payment.card.custodyNotice}
              </p>
              <a
                className="btn btn-secondary btn-full"
                style={{ minHeight: 44, display: "flex", alignItems: "center", justifyContent: "center" }}
                href={state.payment.card.piPayUri}
              >
                Pay {state.payment.card.piFormatted} with Pi
              </a>
            </>
          ) : (
            <p className="tiny" style={{ margin: 0 }}>
              {state.payment.piAmount <= 0
                ? "No remaining payment is due."
                : "The winning quote has no contractor Pi handle, so a direct payment link cannot be created."}
            </p>
          )}
        </>
      )}
    </section>
  );
}
