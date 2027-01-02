import { useActions } from "./Actions.tsx";
import { useState } from "react";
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
}: JobListProps) {
  const actions = useActions();
  const [showCreate, setShowCreate] = useState(false);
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
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <main className="main-pad">
      <div className="row-between">
        <div>
          <h1 className="h2" style={{ margin: 0 }}>Your Protected Jobs</h1>
          <div className="tiny">Compare quotes, lock scope &amp; shield change orders</div>
        </div>
        {showCreate && (
          <button
            type="button"
            className="btn-quiet"
            onClick={() => setShowCreate(false)}
            data-testid="new-job-toggle-btn"
          >
            Close
          </button>
        )}
      </div>

      {showCreate && (
        <form id="create-job-form" className="card stack" onSubmit={actions.submit("create-job", "Could not create the job.", handleSubmit)} data-testid="create-job-form">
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


        </form>
      )}

      {error && <ErrorBanner message={error} onRetry={onRetry} />}

      {loading ? (
        <LoadingSkeleton lines={3} />
      ) : error ? null : jobs.length === 0 ? (
        <EmptyState
          title="No repair jobs yet"
          description="Create your first Home or Auto repair job to compare 2-5 quotes side by side and catch hidden add-ons before you sign."

        />
      ) : (
        <div className="stack">
          {jobs.map((job) => (
            <button
              key={job.id}
              type="button"
              className="card stack"
              style={{ textAlign: "left", cursor: "pointer", gap: 8 }}
              onClick={() => onSelectJob(job.id)}
              data-testid={"job-card-" + job.id}
            >
              <div className="job-card-price" data-testid={"job-card-price-" + job.id}>
                {job.priceUsd === null ? "No quote yet" : formatPiEstimate(job.priceUsd, piUsdRate)}
              </div>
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
              <div className="row" style={{ gap: 8 }}>
                <span className="badge badge-neutral">
                  {job.domain.toUpperCase()} • {CATEGORY_TEMPLATES[job.category]?.label || job.category}
                </span>
                <span className="badge badge-neutral">Scope v{job.scopeVersion}</span>
                {job.shieldUnlocked && <span className="badge badge-ok">Shield Active</span>}
              </div>
              {job.propertyOrVehicle && <div className="tiny">{job.propertyOrVehicle}</div>}
            </button>
          ))}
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
    </main>
  );
}
