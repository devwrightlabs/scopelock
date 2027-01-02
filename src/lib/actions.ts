export interface ActionFailure {
  key: string;
  label: string;
  detail: string | null;
  retrying: boolean;
}

interface FailureEntry extends ActionFailure {
  execute: () => unknown;
}

export class ApiError extends Error {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = "ApiError";
    this.status = status;
  }
}

function detailOf(error: unknown): string | null {
  if (error instanceof ApiError && error.status >= 400 && error.status < 500 && error.status !== 405) {
    return error.message;
  }
  if (error instanceof UserActionError) return error.message;
  return null;
}

export class UserActionError extends Error {}

export interface ActionController {
  subscribe(listener: () => void): () => void;
  getSnapshot(): readonly ActionFailure[];
  start(key: string, label: string, execute: () => unknown): Promise<void>;
  retry(key: string): Promise<void>;
  reset(): void;
}

export function createActionController(): ActionController {
  let failures: FailureEntry[] = [];
  let snapshot: readonly ActionFailure[] = [];
  let pending = new Map<string, Promise<void>>();
  let generation = 0;
  const listeners = new Set<() => void>();

  function publish() {
    snapshot = failures.map(({ key, label, detail, retrying }) => ({ key, label, detail, retrying }));
    for (const listener of listeners) listener();
  }

  function execute(key: string, label: string, operation: () => unknown): Promise<void> {
    const currentGeneration = generation;
    const currentPending = pending;
    let started: Promise<unknown>;
    try {
      started = Promise.resolve(operation());
    } catch (error) {
      started = Promise.reject(error);
    }
    const promise = started
      .then(
        () => {
          if (currentGeneration !== generation) return;
          if (failures.some((f) => f.key === key)) {
            failures = failures.filter((f) => f.key !== key);
            publish();
          }
        },
        (error: unknown) => {
          if (currentGeneration !== generation) return;
          const entry: FailureEntry = {
            key,
            label,
            detail: detailOf(error),
            retrying: false,
            execute: operation,
          };
          failures = [...failures.filter((f) => f.key !== key), entry];
          publish();
        }
      )
      .finally(() => {
        if (currentPending.get(key) === promise) currentPending.delete(key);
      });
    currentPending.set(key, promise);
    return promise;
  }

  return {
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    getSnapshot() {
      return snapshot;
    },
    start(key, label, operation) {
      const existing = pending.get(key);
      if (existing) return existing;
      if (failures.some((f) => f.key === key)) {
        failures = failures.filter((f) => f.key !== key);
        publish();
      }
      return execute(key, label, operation);
    },
    retry(key) {
      const existing = pending.get(key);
      if (existing) return existing;
      const failure = failures.find((f) => f.key === key);
      if (!failure) return Promise.resolve();
      failures = failures.map((f) => (f.key === key ? { ...f, retrying: true } : f));
      publish();
      return execute(key, failure.label, failure.execute);
    },
    reset() {
      generation++;
      pending = new Map();
      failures = [];
      publish();
    },
  };
}
