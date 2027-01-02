import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { Job, JobBundle, JobCategory, JobDomain, JobListItem, User } from "../shared/types.ts";
import { detectScopeDrift } from "../shared/driftDetector.ts";
import { adoptRemoteSignIn, api, applyRemoteSignOut, clearLocalSession, recheckSession, syncSignedOutFromOtherTabs } from "./lib/api.ts";
import { startSessionSync } from "./lib/sessionSync.ts";
import { clearJobBundle } from "./lib/clearJobBundle.ts";
import { authenticateWithPiSdk, initPiSdk, isPiBrowserEnvironment } from "./lib/pi.ts";
import { ScopeLockLogo } from "./components/Logo.tsx";
import { Homepage } from "./components/Homepage.tsx";
import { JobList } from "./components/JobList.tsx";
import { QuoteXRay } from "./components/QuoteXRay.tsx";
import { ScopeKit } from "./components/ScopeKit.tsx";
import { ChangeOrderShield } from "./components/ChangeOrderShield.tsx";
import { ProgressPunch } from "./components/ProgressPunch.tsx";
import { PegPayPanel } from "./components/PegPayPanel.tsx";
import { FinalPaymentWarranty } from "./components/FinalPaymentWarranty.tsx";
import { ContractorPortal } from "./components/ContractorPortal.tsx";
import { ActionErrors, useActions } from "./components/Actions.tsx";
import { UserActionError } from "./lib/actions.ts";
import { ErrorBanner, LoadingSkeleton } from "./components/UiStates.tsx";

type JobTab = "xray" | "scope" | "shield" | "progress" | "protect" | "pegpay";

const SIGNED_OUT_USER: User = { id: "", piUid: "", username: "", tier: "free", createdAt: "" };

function parseContractorTokenFromUrl(): string | null {
  const m = window.location.pathname.match(/^\/c\/([a-f0-9]{16,96})$/i);
  return m ? m[1] : null;
}

export function App() {
  const actions = useActions();
  const resetActions = actions.reset;
  const [contractorToken, setContractorToken] = useState<string | null>(() => parseContractorTokenFromUrl());
  const [bootLoading, setBootLoading] = useState(true);
  const [user, setUser] = useState<User | null>(null);
  const [localSandboxAuth, setLocalSandboxAuth] = useState(false);
  const [piUsdRate, setPiUsdRate] = useState<number>(0);
  const [signingIn, setSigningIn] = useState(false);
  const [logoutNotice, setLogoutNotice] = useState<"none" | "retry" | "retrying">("none");

  const [jobs, setJobs] = useState<JobListItem[]>([]);
  const [jobsLoading, setJobsLoading] = useState(true);
  const [jobsError, setJobsError] = useState<string | null>(null);

  const [activeJobId, setActiveJobId] = useState<string | null>(null);
  const [bundle, setBundle] = useState<JobBundle | null>(null);
  const [bundleLoading, setBundleLoading] = useState(false);
  const [bundleError, setBundleError] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<JobTab>("xray");
  const [latestShareUrl, setLatestShareUrl] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [jobListUsed, setJobListUsed] = useState(false);
  const toastTimer = useRef<number | null>(null);
  if (user && !jobListUsed) setJobListUsed(true);

  const clearToast = useCallback(() => {
    if (toastTimer.current !== null) window.clearTimeout(toastTimer.current);
    toastTimer.current = null;
  }, []);
  useEffect(() => clearToast, [clearToast]);

  const notify = useCallback((msg: string) => {
    clearToast();
    setToast(msg);
    toastTimer.current = window.setTimeout(() => {
      toastTimer.current = null;
      setToast(null);
    }, 3200);
  }, [clearToast]);

  useEffect(() => {
    const onPop = () => {
      resetActions();
      setContractorToken(parseContractorTokenFromUrl());
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, [resetActions]);

  const jobsRequest = useRef(0);
  const refreshJobs = useCallback(async () => {
    const request = ++jobsRequest.current;
    setJobsLoading(true);
    setJobsError(null);
    try {
      const res = await api.listJobs();
      if (request === jobsRequest.current) setJobs(res.jobs);
    } catch {
      if (request === jobsRequest.current) {
        setJobsError("Could not load your jobs. Your previously saved data is safe.");
      }
    } finally {
      if (request === jobsRequest.current) setJobsLoading(false);
    }
  }, []);

  const [visitedTabs, setVisitedTabs] = useState<JobTab[]>(["xray"]);
  if (!visitedTabs.includes(activeTab)) setVisitedTabs([...visitedTabs, activeTab]);
  const bundleRequest = useRef(0);

  const refreshBundle = useCallback(async (jobId: string) => {
    const request = ++bundleRequest.current;
    setBundleLoading(true);
    setBundleError(null);
    try {
      const b = await api.getJobBundle(jobId);
      if (request === bundleRequest.current) setBundle(b);
    } catch {
      if (request === bundleRequest.current) {
        setBundleError("Could not load this job. Your previously saved data is safe.");
      }
    } finally {
      if (request === bundleRequest.current) setBundleLoading(false);
    }
  }, []);

  useEffect(() => {
    initPiSdk();
    (async () => {
      try {
        const [health, me, pp] = await Promise.all([
          api.health().catch(() => ({ ok: true, app: "ScopeLock", mode: "sandbox", localSandboxAuth: false })),
          api.me().catch(() => ({ user: null })),
          api.getPegPayQuote().catch(() => null),
        ]);
        setLocalSandboxAuth(Boolean(health.localSandboxAuth));
        if (typeof pp?.piUsdRate === "number" && Number.isFinite(pp.piUsdRate) && pp.piUsdRate > 0) setPiUsdRate(pp.piUsdRate);
        if (me.user) {
          setUser(me.user);
        }
      } finally {
        setBootLoading(false);
      }
    })();
  }, []);

  useEffect(() => {
    if (user && !contractorToken) {
      refreshJobs();
    }
  }, [user, contractorToken, refreshJobs]);

  useEffect(() => {
    if (activeJobId && user && !contractorToken) {
      refreshBundle(activeJobId);
    }
  }, [activeJobId, user, contractorToken, refreshBundle]);

  const handleSignInWithPi = async () => {
    setSigningIn(true);
    try {
      let signedInUser: User;
      if (isPiBrowserEnvironment()) {
        const accessToken = await authenticateWithPiSdk();
        signedInUser = await api.signInWithPi(accessToken);
      } else if (localSandboxAuth) {
        signedInUser = await api.signInSandboxDemo("pioneer_homeowner");
      } else {
        throw new UserActionError("Open ScopeLock inside Pi Browser to sign in with Pi.");
      }
      setLogoutNotice("none");
      setJobsLoading(true);
      setUser(signedInUser);
    } finally {
      setSigningIn(false);
    }
  };

  const handleLogout = async () => {
    bundleRequest.current++;
    jobsRequest.current++;
    setJobsError(null);
    clearLocalSession();
    resetActions();
    setUser(null);
    setJobsLoading(true);
    setActiveJobId(null);
    document.querySelectorAll<HTMLInputElement>('.app-shell input[type="file"]').forEach((input) => {
      input.value = "";
    });
    setBundle((previous) => previous ? clearJobBundle(previous) : null);
    setJobs([]);
    setLatestShareUrl(null);
    setBundleLoading(false);
    setBundleError(null);
    clearToast();
    setToast(null);
    setLogoutNotice("none");
    try {
      await api.logout();
    } catch {
      setLogoutNotice("retry");
    }
  };

  const handleRetryLogout = async () => {
    setLogoutNotice("retrying");
    try {
      await api.retryLogout();
      setLogoutNotice("none");
    } catch {
      setLogoutNotice("retry");
    }
  };

  const clearSignedInState = useCallback(() => {
    bundleRequest.current++;
    jobsRequest.current++;
    document.querySelectorAll<HTMLInputElement>('.app-shell input[type="file"]').forEach((input) => {
      input.value = "";
    });
    clearToast();
    resetActions();
    setUser(null);
    setJobsLoading(true);
    setActiveJobId(null);
    setBundle((previous) => previous ? clearJobBundle(previous) : null);
    setBundleLoading(false);
    setBundleError(null);
    setJobs([]);
    setJobsError(null);
    setLatestShareUrl(null);
    setToast(null);
  }, [resetActions, clearToast]);

  const userId = user?.id ?? null;
  useEffect(() => {
    let cancelled = false;
    const showSignedOut = () => {
      if (cancelled) return;
      clearSignedInState();
    };
    const recheck = async () => {
      if (syncSignedOutFromOtherTabs()) {
        showSignedOut();
        return;
      }
      adoptRemoteSignIn();
      try {
        const sessionUser = await recheckSession();
        if (cancelled) return;
        if (!sessionUser) {
          if (userId) showSignedOut();
          return;
        }
        if (sessionUser.id !== userId) {
          bundleRequest.current++;
          jobsRequest.current++;
          document.querySelectorAll<HTMLInputElement>('.app-shell input[type="file"]').forEach((input) => {
            input.value = "";
          });
          resetActions();
          setActiveJobId(null);
          setBundle((previous) => previous ? clearJobBundle(previous) : null);
          setBundleError(null);
          setJobs([]);
          setJobsError(null);
          setLatestShareUrl(null);
          setLogoutNotice("none");
        }
        setUser(sessionUser);
      } catch {
        // A failed recheck leaves the current screen unchanged.
      }
    };
    return startSessionSync(
      (change) => {
        if (change === "signed-out") {
          applyRemoteSignOut();
          showSignedOut();
          return;
        }
        adoptRemoteSignIn(true);
        void recheck();
      },
      () => {
        void recheck();
      }
    );
  }, [clearSignedInState, resetActions, userId]);

  const openSharePath = (sharePath: string) => {
    resetActions();
    window.history.pushState({}, "", sharePath);
    setContractorToken(parseContractorTokenFromUrl());
  };

  const backFromContractorPortal = () => {
    resetActions();
    window.history.pushState({}, "", "/");
    setContractorToken(null);
    if (activeJobId) {
      refreshBundle(activeJobId);
    }
  };

  // Retained views are hidden instead of unmounted; do not leave keyboard focus inside them.
  useLayoutEffect(() => {
    const focused = document.activeElement;
    if (focused instanceof HTMLElement && focused.closest("[hidden]")) focused.blur();
  });

  // Zero-login Contractor Portal View
  if (contractorToken) {
    return <ContractorPortal token={contractorToken} piUsdRate={piUsdRate > 0 ? piUsdRate : null} onBackToApp={backFromContractorPortal} />;
  }

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="brand-row">
          <ScopeLockLogo size={30} />
          <div>
            <span className="brand-title">ScopeLock</span>
            <span className="brand-sub">{user ? "@" + user.username : "Home & Auto Job Shield"}</span>
          </div>
        </div>
          <div className="row" style={{ gap: 8 }} hidden={!user}>
              <button
                hidden={!activeJobId}
                type="button"
                className="btn btn-ghost"
                onClick={() => {
                  resetActions();
                  bundleRequest.current++;
                  setActiveJobId(null);
                  setBundleLoading(false);
                  setBundleError(null);
                  setLatestShareUrl(null);
                  void refreshJobs();
                }}
              >
                All Jobs
              </button>

            <button type="button" className="btn btn-ghost" onClick={handleLogout}>
              Sign Out
            </button>
          </div>
      </header>
      <ActionErrors />

      {bootLoading ? (
        <div className="main-pad">
          <LoadingSkeleton lines={4} />
        </div>
      ) : (
        <>
        {!user && logoutNotice !== "none" && (
          <div style={{ margin: "16px 16px 0" }}>
            <div className="alert alert-medium" role="alert" data-testid="logout-notice">
              <span style={{ fontSize: 13 }}>
                You're signed out on this device. We couldn't reach the server to end the session everywhere. Retry.
              </span>
              <div>
                  <button
                    type="button"
                    className="btn btn-secondary"
                    onClick={handleRetryLogout}
                    disabled={logoutNotice === "retrying" || signingIn}
                  >
                    {logoutNotice === "retrying" ? "Retrying..." : "Retry"}
                  </button>
              </div>
            </div>
          </div>
          )}
        <main>
        <Homepage
          hidden={Boolean(user)}
          signingIn={signingIn}
          localSandboxAuth={localSandboxAuth}
          onSignInWithPi={actions.bind("sign-in", "Could not sign in.", handleSignInWithPi)}
        />
          {(user || jobListUsed) && (
        <JobList
          signedOut={!user}
          hidden={!user || Boolean(activeJobId)}
          jobs={user ? jobs : []}
           piUsdRate={piUsdRate > 0 ? piUsdRate : null}
          loading={jobsLoading}
          error={jobsError}
          onRetry={refreshJobs}
          onSelectJob={(id) => {
            resetActions();
            setActiveJobId(id);
            setActiveTab("xray");
            setLatestShareUrl(null);
          }}
          onCreateJob={async (payload: {
            title: string;
            domain: JobDomain;
            category: JobCategory;
            propertyOrVehicle: string;
          }) => {
            const res = await api.createJob(payload);
            bundleRequest.current++;
            setJobs((prev) => [{ ...res.job, priceUsd: null }, ...prev]);
            setActiveJobId(res.job.id);
            setBundle(res.bundle);
            setActiveTab("xray");
            notify("Protected job created.");
          }}
        />
          )}
          {jobListUsed && (
            <div className="main-pad" hidden={!(user && activeJobId && bundle && bundle.job.id !== activeJobId)}>
              {user && activeJobId && bundleError ? (
                <ErrorBanner message={bundleError} onRetry={() => activeJobId && refreshBundle(activeJobId)} />
              ) : (
                <LoadingSkeleton lines={5} />
              )}
            </div>
          )}
          {(user || bundle) && (activeJobId || bundle) ? (
        <div className="main-pad" data-testid="job-detail" inert={!user} hidden={!user || !activeJobId || Boolean(bundle && bundle.job.id !== activeJobId)}>
          {bundleError && activeJobId && (!bundle || bundle.job.id === activeJobId) && (
            <ErrorBanner message={bundleError} onRetry={() => activeJobId && refreshBundle(activeJobId)} />
          )}
          {bundleLoading && !bundle ? (
            <LoadingSkeleton lines={5} />
          ) : bundle ? (
            <>
              {bundleLoading && !bundleError && <LoadingSkeleton lines={5} />}
              <div className="job-detail-content" hidden={bundleLoading || Boolean(bundleError)}>
              <div className="card stack" style={{ gap: 8, padding: "16px 16px" }}>
                <div className="row-between">
                  <h1 className="h2" style={{ margin: 0 }}>{bundle.job.title}</h1>
                  <span className="badge badge-info">{bundle.job.status.replace("_", " ")}</span>
                </div>
                <div className="tiny">
                  {bundle.job.domain.toUpperCase()} • {bundle.job.category.toUpperCase()}
                  {bundle.job.propertyOrVehicle ? " • " + bundle.job.propertyOrVehicle : ""}
                </div>
              </div>

              <nav className="tabbar" aria-label="Job sections">
                {(
                  [
                    ["xray", "1. Quote X-Ray"],
                    ["scope", "2. Scope & PDF"],
                    ["shield", "3. Change Orders"],
                    ["progress", "4. Photos & Punch"],
                    ["protect", "5. Final Pay & Warranty"],
                    ["pegpay", "6. Shield & Pay"],
                  ] as const
                ).map(([id, label]) => (
                  <button
                    key={id}
                    type="button"
                    className={"tab-btn" + (activeTab === id ? " active" : "")}
                    onClick={() => setActiveTab(id)}
                    data-testid={"tab-" + id}
                  >
                    {label}
                  </button>
                ))}
              </nav>

              {visitedTabs.map((tab) => (
                <div key={tab} hidden={activeTab !== tab}>
                {((activeTab: JobTab) => {
                const winningQuote =
                  bundle.quotes.find((q) => q.id === bundle.job.winningQuoteId) || bundle.quotes[0];
                const driftAlerts = detectScopeDrift(
                  bundle.job,
                  winningQuote,
                  bundle.changeOrders,
                  bundle.punchItems,
                  piUsdRate > 0 ? piUsdRate : null
                );

                if (activeTab === "xray") {
                  return (
                    <QuoteXRay
                      job={bundle.job}
                      quotes={bundle.quotes}
                      piUsdRate={piUsdRate > 0 ? piUsdRate : null}
                      onAddQuote={async (p) => {
                        await api.addQuote(bundle.job.id, p);
                        await refreshBundle(bundle.job.id);
                      }}
                      onSelectWinner={async (qid) => {
                        await api.updateJob(bundle.job.id, { winningQuoteId: qid });
                        await refreshBundle(bundle.job.id);
                        notify("Winning bid selected.");
                      }}
                      onDeleteQuote={async (qid) => {
                        await api.deleteQuote(bundle.job.id, qid);
                        await refreshBundle(bundle.job.id);
                      }}
                      onGoToScope={() => setActiveTab("scope")}
                    />
                  );
                }

                if (activeTab === "scope") {
                  return (
                    <ScopeKit
                      job={bundle.job}
                      quotes={bundle.quotes}
                      scopeVersions={bundle.scopeVersions}
                      ownerUsername={user?.username ?? ""}
                      piUsdRate={piUsdRate > 0 ? piUsdRate : null}
                      onUpdateQuote={async (qid, patch) => {
                        await api.updateQuote(bundle.job.id, qid, patch);
                        await refreshBundle(bundle.job.id);
                      }}
                      onUpdateScope={async (scope) => {
                        try {
                          await api.updateScope(bundle.job.id, scope, {
                            scopeVersion: bundle.job.scopeVersion,
                            scopeHash: bundle.job.scopeHash,
                          });
                        } catch (e) {
                          await refreshBundle(bundle.job.id);
                          throw e;
                        }
                        await refreshBundle(bundle.job.id);
                      }}
                      onSignScope={async (role, signerName) => {
                        try {
                          await api.signScope(bundle.job.id, role, signerName, {
                            scopeVersion: bundle.job.scopeVersion,
                            scopeHash: bundle.job.scopeHash,
                          });
                        } catch (e) {
                          await refreshBundle(bundle.job.id);
                          throw e;
                        }
                        await refreshBundle(bundle.job.id);
                        notify(role === "owner" ? "Owner signature recorded." : "Contractor signature recorded.");
                      }}
                      onNotify={notify}
                    />
                  );
                }

                if (activeTab === "shield") {
                  return (
                    <ChangeOrderShield
                      job={bundle.job}
                      winningQuote={winningQuote}
                      quotes={bundle.quotes}
                      links={bundle.contractorLinks}
                      changeOrders={bundle.changeOrders}
                      scopeVersions={bundle.scopeVersions}
                      driftAlerts={driftAlerts}
                      piUsdRate={piUsdRate > 0 ? piUsdRate : null}
                      latestShareUrl={latestShareUrl}
                      onCreateLink={async (lbl) => {
                        const res = await api.createContractorLink(bundle.job.id, lbl);
                        setLatestShareUrl(res.sharePath);
                        await refreshBundle(bundle.job.id);
                        notify("Zero-login contractor link created.");
                      }}
                      onRevokeLink={async (linkId) => {
                        await api.revokeContractorLink(bundle.job.id, linkId);
                        setLatestShareUrl(null);
                        await refreshBundle(bundle.job.id);
                        notify("Contractor link revoked.");
                      }}
                      onCreateChangeOrder={async (p) => {
                        await api.createChangeOrder(bundle.job.id, p);
                        await refreshBundle(bundle.job.id);
                        notify("Change order logged.");
                      }}
                      onDecideChangeOrder={async (coId, decision, note) => {
                        try {
                          await api.decideChangeOrder(bundle.job.id, coId, decision, note);
                        } catch (e) {
                          await refreshBundle(bundle.job.id);
                          throw e;
                        }
                        await refreshBundle(bundle.job.id);
                        notify("Change order " + decision + ".");
                      }}
                      onOpenSharePath={openSharePath}
                      onNotify={notify}
                    />
                  );
                }

                if (activeTab === "progress") {
                  return (
                    <ProgressPunch
                      bundle={bundle}
                      piUsdRate={piUsdRate > 0 ? piUsdRate : null}
                      onAddPhoto={async (p) => {
                        await api.addPhoto(bundle.job.id, p);
                        await refreshBundle(bundle.job.id);
                      }}
                      onAddPunchItem={async (p) => {
                        await api.addPunchItem(bundle.job.id, p);
                        await refreshBundle(bundle.job.id);
                      }}
                      onSignOffPunch={async (itemId, p) => {
                        await api.signOffPunchItem(bundle.job.id, itemId, p);
                        await refreshBundle(bundle.job.id);
                      }}
                      onNotify={notify}
                    />
                  );
                }

                if (activeTab === "protect") {
                  return <FinalPaymentWarranty bundle={bundle} piUsdRate={piUsdRate} />;
                }

                return (
                  <PegPayPanel
                    user={user ?? SIGNED_OUT_USER}
                    job={bundle.job}
                    bundle={bundle}
                    winningQuote={winningQuote}
                    milestones={bundle.milestones}
                    piUsdRate={piUsdRate}
                    onUnlockOffer={async (offerId) => {
                      const res = await api.unlockPegPayOffer(offerId, bundle.job.id);
                      setUser(res.user);
                      await refreshBundle(bundle.job.id);
                      notify("Unlocked via PegPay (" + res.piAmount.toFixed(2) + " Pi)!");
                    }}
                    onAddMilestone={async (p) => {
                      await api.addMilestone(bundle.job.id, p);
                      await refreshBundle(bundle.job.id);
                    }}
                    onConfirmMilestone={async (msId, txid) => {
                      await api.confirmMilestonePaid(bundle.job.id, msId, txid);
                      await refreshBundle(bundle.job.id);
                      notify("Direct payment receipt logged.");
                    }}
                    onNotify={notify}
                  />
                );
              })(tab)}
                </div>
              ))}
              </div>
            </>
            ) : null}
        </div>
          ) : null}
        </main>
        </>
      )}

      <div className="toast" role="status" aria-live="polite" hidden={!toast}>
        {toast || ""}
      </div>
    </div>
  );
}
