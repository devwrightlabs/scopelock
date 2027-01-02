import { useCallback, useState, type Dispatch, type SetStateAction } from "react";

/** Keeps component state while the same job is open and resets it when another job reuses the view. */
export function useJobState<T>(
  jobId: string,
  initial: T | (() => T),
): [T, Dispatch<SetStateAction<T>>] {
  const create = (): T => (typeof initial === "function" ? (initial as () => T)() : initial);
  const [state, setState] = useState(() => ({ jobId, value: create() }));

  let value = state.value;
  if (state.jobId !== jobId) {
    value = create();
    setState({ jobId, value });
  }

  const update = useCallback<Dispatch<SetStateAction<T>>>(
    (action) => {
      setState((previous) => {
        if (previous.jobId !== jobId) return previous;
        const next =
          typeof action === "function"
            ? (action as (previous: T) => T)(previous.value)
            : action;
        return Object.is(next, previous.value) ? previous : { jobId, value: next };
      });
    },
    [jobId],
  );

  return [value, update];
}
