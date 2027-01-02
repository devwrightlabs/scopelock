export function LoadingSkeleton({ lines = 3 }: { lines?: number }) {
  return (
    <div className="card stack" role="status" aria-label="Loading">
      <div className="skeleton" style={{ height: 22, width: "58%" }} />
      {Array.from({ length: lines }).map((_, idx) => (
        <div
          key={idx}
          className="skeleton"
          style={{ height: 14, width: idx === lines - 1 ? "72%" : "100%" }}
        />
      ))}
    </div>
  );
}

export function ErrorBanner({
  message,
  onRetry,
}: {
  message: string;
  onRetry?: () => void;
}) {
  return (
    <div className="alert alert-high" role="alert">
      <strong>Something went wrong</strong>
      <span style={{ fontSize: 13 }}>{message}</span>
      {onRetry && (
        <div>
          <button type="button" className="btn btn-secondary" onClick={onRetry}>
            Try Again
          </button>
        </div>
      )}
    </div>
  );
}

export function EmptyState({
  title,
  description,
  actionLabel,
  onAction,
}: {
  title: string;
  description: string;
  actionLabel?: string;
  onAction?: () => void;
}) {
  return (
    <div className="card stack" style={{ textAlign: "center", padding: "24px 16px" }}>
      <div className="h2" style={{ marginBottom: 8 }}>{title}</div>
      <p className="muted" style={{ margin: 0 }}>{description}</p>
      {actionLabel && onAction && (
        <div style={{ marginTop: 8 }}>
          <button type="button" className="btn btn-primary" onClick={onAction}>
            {actionLabel}
          </button>
        </div>
      )}
    </div>
  );
}
