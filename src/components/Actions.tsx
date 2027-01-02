import { createContext, useContext, useState, useSyncExternalStore, type FormEvent, type ReactNode } from "react";
import { createActionController, type ActionController } from "../lib/actions.ts";

const ActionContext = createContext<ActionController | null>(null);

export function ActionProvider({ children }: { children: ReactNode }) {
  const [controller] = useState(createActionController);
  return <ActionContext.Provider value={controller}>{children}</ActionContext.Provider>;
}

function useController(): ActionController {
  const controller = useContext(ActionContext);
  if (!controller) throw new Error("ActionProvider is missing.");
  return controller;
}

export function useActions() {
  const controller = useController();

  function bind<A extends unknown[]>(key: string, label: string, handler: (...args: A) => unknown) {
    return (...args: A): Promise<void> => controller.start(key, label, () => handler(...args));
  }

  function submit<E extends FormEvent<HTMLFormElement>>(key: string, label: string, handler: (event: E) => unknown) {
    return (event: E): Promise<void> => {
      event.preventDefault();
      return controller.start(key, label, () => handler(event));
    };
  }

  function resumable(key: string, label: string, create: () => () => Promise<void>) {
    return (): Promise<void> => {
      const execute = create();
      return controller.start(key, label, execute);
    };
  }

  return { bind, submit, resumable, run: controller.start, reset: controller.reset };
}

export function ActionErrors({ inline = false }: { inline?: boolean } = {}) {
  const controller = useController();
  const failures = useSyncExternalStore(controller.subscribe, controller.getSnapshot);

  if (failures.length === 0) return null;
  return (
    <div className={inline ? "action-errors action-errors-inline" : "action-errors"}>
      {failures.map((failure) => (
        <div className="alert alert-high" role="alert" key={failure.key} data-testid="action-error">
          <strong>{failure.label}</strong>
          <span style={{ fontSize: 13 }}>Your previously saved data is safe.</span>
          {failure.detail && <span style={{ fontSize: 13 }}>{failure.detail}</span>}
          <div>
            <button
              type="button"
              className="btn btn-secondary"
              disabled={failure.retrying}
              onClick={() => {
                void controller.retry(failure.key);
              }}
            >
              {failure.retrying ? "Retrying..." : "Retry"}
            </button>
          </div>
        </div>
      ))}
    </div>
  );
}
