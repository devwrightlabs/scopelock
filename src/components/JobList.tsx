import { useActions } from "./Actions.tsx";
import { useRef, useState } from "react";
import { JOBS_PER_PAGE, paginate } from "../lib/pagination.ts";
import type { Job, JobCategory, JobDomain } from "../../shared/types.ts";
import { CATEGORY_TEMPLATES } from "../../shared/quoteParser.ts";
import { EmptyState, ErrorBanner, LoadingSkeleton } from "./UiStates.tsx";

interface JobListProps {
  jobs: Job[];
  loading: boolean;
  error: string | null;
  onRetry: () => void;
  onSelectJob: (jobId: string) => void;
  hidden?: boolean;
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
  loading,
  error,
  onRetry,
  onSelectJob,
  onCreateJob,
  hidden = false,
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
    <div className="main-pad" hidden={hidden}>
      <div className="row-between">
        <div>
          <h1 ref={headingRef} tabIndex={-1} className="h2" style={{ margin: 0, scrollMarginTop: 16 }}>Your Protected Jobs</h1>
          <div className="tiny">Compare quotes, lock scope &amp; shield change orders</div>
        </div>
        <button
          type="button"
          className="btn btn-primary"
          onClick={() => setShowCreate((v) => !v)}
          data-testid="new-job-toggle-btn"
        >
          {showCreate ? "Close" : "+ New Job"}
        </button>
      </div>

      {showCreate && (
        <form className="card stack" onSubmit={actions.submit("create-job", "Could not create the job.", handleSubmit)} data-testid="create-job-form">
          <div className="h2" style={{ margin: 0 }}>Start a Protected Job</div>
          <div className="grid-2">
            <button
              type="button"
              className={"btn " + (domain === "home" ? "btn-primary" : "btn-secondary")}
              onClick={() => handleDomainSwitch("home")}
            >
              Home Repair
            </button>
            <button
              type="button"
              className={"btn " + (domain === "auto" ? "btn-primary" : "btn-secondary")}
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
              value={title}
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
              value={asset}
              onChange={(e) => setAsset(e.target.value)}
            />
          </div>

          {formErr && <div className="alert alert-high">{formErr}</div>}

          <button type="submit" className="btn btn-primary btn-full" disabled={submitting} data-testid="create-job-submit">
            {submitting ? "Creating Job..." : "Create Job & Open Quote X-Ray"}
          </button>
        </form>
      )}

      {error && <ErrorBanner message={error} onRetry={onRetry} />}

      {loading ? (
        <LoadingSkeleton lines={3} />
      ) : jobs.length === 0 ? (
        <EmptyState
          title="No repair jobs yet"
          description="Create your first Home or Auto repair job to compare 2-5 quotes side by side and catch hidden add-ons before you sign."
          actionLabel="Start Your First Job"
          onAction={() => setShowCreate(true)}
        />
      ) : (
        <div className="stack">
          {jobPage.visible.map((job) => (
            <button
              key={job.id}
              type="button"
              className="card stack"
              style={{ textAlign: "left", cursor: "pointer", gap: 6 }}
              onClick={() => onSelectJob(job.id)}
              data-testid={"job-card-" + job.id}
            >
              <div className="row-between" style={{ width: "100%" }}>
                <span className="h2" style={{ margin: 0 }}>{job.title}</span>
                <span
                  className={
                    "badge " +
                    (job.status === "locked" || job.status === "completed"
                      ? "badge-ok"
                      : job.status === "in_progress"
                      ? "badge-info"
                      : "badge-medium")
                  }
                >
                  {job.status.replace("_", " ")}
                </span>
              </div>
              <div className="row" style={{ gap: 6 }}>
                <span className="badge badge-neutral">
                  {job.domain.toUpperCase()} • {CATEGORY_TEMPLATES[job.category]?.label || job.category}
                </span>
                <span className="badge badge-neutral">Scope v{job.scopeVersion}</span>
                {job.shieldUnlocked && <span className="badge badge-ok">Shield Active</span>}
              </div>
              {job.propertyOrVehicle && <div className="tiny">{job.propertyOrVehicle}</div>}
            </button>
          ))}
          {jobPage.pageCount > 1 && (
            <nav className="card stack" aria-label="Job list pages" data-testid="job-list-pagination">
              <div className="tiny" aria-live="polite" style={{ textAlign: "center" }}>
                Showing {jobPage.start + 1}–{jobPage.end} of {jobs.length} jobs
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
    </div>
  );
}
