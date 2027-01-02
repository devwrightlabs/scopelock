import { useActions } from "./Actions.tsx";
import { useRef, useState } from "react";
import { JOBS_PER_PAGE, paginate } from "../lib/pagination.ts";
import type { JobCategory, JobDomain, JobListItem } from "../../shared/types.ts";
import { formatPiEstimate } from "../../shared/currencyDisplay.ts";
import { CATEGORY_TEMPLATES } from "../../shared/quoteParser.ts";
import { EmptyState, ErrorBanner, LoadingSkeleton } from "./UiStates.tsx";
import { StickyCta } from "./StickyCta.tsx";

interface JobListProps {
  jobs: JobListItem[];
  piUsdRate: number | null;
  loading: boolean;
  error: string | null;
  onRetry: () => void;
  onSelectJob: (jobId: string) => void;
  hidden?: boolean;
  signedOut?: boolean;
  onCreateJob: (payload: {
    title: string;
    domain: JobDomain;
    category: JobCategory;
    propertyOrVehicle: string;
  }) => Promise<void>;
}

const HOME_CATS: JobCategory[] = ["plumbing", "roofing", "electrical", "hvac", "remodel"];
const AUTO_CATS: JobCategory[] = ["brakes", "transmission", "bodywork", "diagnostics"];

export function JobList({
  jobs,
  piUsdRate,
  loading,
  error,
  onRetry,
  onSelectJob,
  onCreateJob,
  hidden = false,
  signedOut = false,
}: JobListProps) {
  const actions = useActions();
  const [showCreate, setShowCreate] = useState(false);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const [page, setPage] = useState(0);
  const jobPage = paginate(jobs, page, JOBS_PER_PAGE);
  const changePage = (next: number) => {
    setPage(next);
    headingRef.current?.focus({ preventScroll: true });
    headingRef.current?.scrollIntoView({ block: "start" });
  };
  const [domain, setDomain] = useState<JobDomain>("home");
  const [category, setCategory] = useState<JobCategory>("plumbing");
  const [title, setTitle] = useState("");
  const [asset, setAsset] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [formErr, setFormErr] = useState<string | null>(null);
  const [createMounted, setCreateMounted] = useState(false);
  const [cardSlots, setCardSlots] = useState(0);
  const [listMounted, setListMounted] = useState(false);
  const [hasPagination, setHasPagination] = useState(false);
  const [wasSignedOut, setWasSignedOut] = useState(signedOut);

  // Signing out clears private content while retaining the empty card elements for reuse.
  if (signedOut !== wasSignedOut) {
    setWasSignedOut(signedOut);
    if (signedOut) {
      setShowCreate(false);
      setPage(0);
      setDomain("home");
      setCategory("plumbing");
      setTitle("");
      setAsset("");
      setFormErr(null);
    }
  }
  if (!signedOut && !loading && jobs.length > 0) {
    if (jobPage.visible.length > cardSlots) setCardSlots(jobPage.visible.length);
    if (!listMounted) setListMounted(true);
  }
  if (showCreate && !createMounted) setCreateMounted(true);
  if (!signedOut && !loading && jobPage.pageCount > 1 && !hasPagination) setHasPagination(true);

  const categories = domain === "home" ? HOME_CATS : AUTO_CATS;

  const handleDomainSwitch = (next: JobDomain) => {
    setDomain(next);
    setCategory(next === "home" ? "plumbing" : "brakes");
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim()) {
      setFormErr("Give this repair job a short name (e.g., Water Heater Replacement).");
      return;
    }
    setSubmitting(true);
    setFormErr(null);
    try {
      await onCreateJob({
        title: title.trim(),
        domain,
        category,
        propertyOrVehicle: asset.trim(),
      });
      setTitle("");
      setAsset("");
      setShowCreate(false);
      setPage(0);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div hidden={hidden} className="main-pad">
      <div className="row-between">
        <div>
          <h1 ref={headingRef} tabIndex={-1} className="h2" style={{ margin: 0, scrollMarginTop: 16 }}>Your Protected Jobs</h1>
          <div className="tiny">Compare quotes, lock scope &amp; shield change orders</div>
        </div>
        <button
          type="button"
          className="btn-quiet"
          hidden={!showCreate || signedOut}
          onClick={() => setShowCreate(false)}
          data-testid={showCreate && !signedOut ? "new-job-toggle-btn" : undefined}
        >
          Close
        </button>
      </div>

      {(showCreate || createMounted) && (
        <form id="create-job-form" hidden={!showCreate || signedOut} className="card stack" onSubmit={actions.submit("create-job", "Could not create the job.", handleSubmit)} data-testid="create-job-form">
          <div className="h2" style={{ margin: 0 }}>Start a Protected Job</div>
          <div className="grid-2">
            <button
              type="button"
              className={"btn " + (domain === "home" ? "btn-secondary is-selected" : "btn-secondary")}
              onClick={() => handleDomainSwitch("home")}
            >
              Home Repair
            </button>
            <button
              type="button"
              className={"btn " + (domain === "auto" ? "btn-secondary is-selected" : "btn-secondary")}
              onClick={() => handleDomainSwitch("auto")}
            >
              Auto Repair
            </button>
          </div>

          <div className="field">
            <label htmlFor="job-category">Job Category</label>
            <select
              id="job-category"
              className="select"
              value={category}
              onChange={(e) => setCategory(e.target.value as JobCategory)}
            >
              {categories.map((c) => (
                <option key={c} value={c}>
                  {CATEGORY_TEMPLATES[c].label}
                </option>
              ))}
            </select>
          </div>

          <div className="field">
            <label htmlFor="job-title">Job Title</label>
            <input
              id="job-title"
              className="input"
              placeholder={domain === "home" ? "e.g., 50-Gal Water Heater Replacement" : "e.g., Front & Rear Brake Pads + Rotors"}
              value={signedOut ? "" : title}
              onChange={(e) => setTitle(e.target.value)}
              data-testid="job-title-input"
            />
          </div>

          <div className="field">
            <label htmlFor="job-asset">{domain === "home" ? "Property Address / Room (optional)" : "Vehicle Year / Make / Model (optional)"}</label>
            <input
              id="job-asset"
              className="input"
              placeholder={domain === "home" ? "e.g., 412 Oak St - Garage" : "e.g., 2021 Honda CR-V"}
              value={signedOut ? "" : asset}
              onChange={(e) => setAsset(e.target.value)}
            />
          </div>

          {formErr && !signedOut && <div className="alert alert-high">{formErr}</div>}


        </form>
      )}

      {error && !signedOut && <ErrorBanner message={error} onRetry={onRetry} />}

      <div className="loading-slot" hidden={!loading || signedOut}><LoadingSkeleton lines={3} /></div>
      {!loading && !error && !signedOut && jobs.length === 0 && (
        <EmptyState
          title="No repair jobs yet"
          description="Create your first Home or Auto repair job to compare 2-5 quotes side by side and catch hidden add-ons before you sign."

        />
      )}
      {(listMounted || (!loading && !signedOut && jobs.length > 0)) && (
        <div className="stack" hidden={signedOut || loading || jobs.length === 0}>
          {Array.from({ length: Math.max(cardSlots, loading || signedOut ? 0 : jobPage.visible.length) }, (_, index) => {
            const job = signedOut || loading ? undefined : jobPage.visible[index];
            return (
            <button
              key={index}
              type="button"
              className="card stack"
              hidden={!job}
              style={{ textAlign: "left", cursor: "pointer", gap: 8 }}
              onClick={() => { if (job) onSelectJob(job.id); }}
              data-testid={job ? "job-card-" + job.id : undefined}
            >
              <div className="job-card-price" data-testid={job ? "job-card-price-" + job.id : undefined}>
                {job ? (job.priceUsd === null ? "No quote yet" : formatPiEstimate(job.priceUsd, piUsdRate)) : " "}
              </div>
              <div className="row-between" style={{ width: "100%" }}>
                <span className="h2" style={{ margin: 0 }}>{job ? job.title : " "}</span>
                <span
                  className={
                    job && (job.status === "locked" || job.status === "completed")
                      ? "badge badge-ok"
                      : job?.status === "in_progress"
                      ? "badge badge-info"
                      : "badge badge-medium"
                  }
                >
                  {job ? job.status.replace("_", " ") : " "}
                </span>
              </div>
              <div className="row" style={{ gap: 8 }}>
                <span className="badge badge-neutral">
                  {job ? job.domain.toUpperCase() + " • " + (CATEGORY_TEMPLATES[job.category]?.label || job.category) : " "}
                </span>
                <span className="badge badge-neutral">{job ? "Scope v" + job.scopeVersion : " "}</span>
                <span className="badge badge-ok" hidden={!job?.shieldUnlocked}>{job?.shieldUnlocked ? "Shield Active" : " "}</span>
              </div>
              <div className="tiny" hidden={!job?.propertyOrVehicle}>{job?.propertyOrVehicle || " "}</div>
            </button>
            );
          })}
          {(hasPagination || (!signedOut && !loading && jobPage.pageCount > 1)) && (
            <nav className="card stack" aria-label="Job list pages" data-testid="job-list-pagination"
              hidden={signedOut || loading || jobPage.pageCount <= 1}>
              <div className="tiny" aria-live="polite" style={{ textAlign: "center" }}>
                {signedOut || loading ? "" : "Showing " + (jobPage.start + 1) + "–" + jobPage.end + " of " + jobs.length + " jobs"}
              </div>
              <div style={{ display: "grid", gridTemplateColumns: "minmax(0, 1fr) minmax(0, 1fr)", gap: 8 }}>
                <button
                  type="button"
                  className="btn btn-secondary"
                  disabled={jobPage.page === 0}
                  onClick={() => changePage(jobPage.page - 1)}
                  data-testid="jobs-prev-page"
                >
                  Previous
                </button>
                <button
                  type="button"
                  className="btn btn-secondary"
                  disabled={jobPage.page === jobPage.pageCount - 1}
                  onClick={() => changePage(jobPage.page + 1)}
                  data-testid="jobs-next-page"
                >
                  Next
                </button>
              </div>
            </nav>
          )}
        </div>
      )}
      <StickyCta>
        {showCreate ? (
          <button type="submit" form="create-job-form" className="btn btn-primary" disabled={submitting} data-testid="create-job-submit">
            {submitting ? "Creating Job..." : "Create Job & Open Quote X-Ray"}
          </button>
        ) : (
          <button type="button" className="btn btn-primary" onClick={() => setShowCreate(true)} data-testid="new-job-toggle-btn">
            {jobs.length === 0 && !loading && !error ? "Start Your First Job" : "+ New Job"}
          </button>
        )}
      </StickyCta>
    </div>
  );
}
