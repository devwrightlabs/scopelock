type StorageArea = "localStorage" | "sessionStorage";

export interface SafeStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): boolean;
  removeItem(key: string): boolean;
}

function createSafeStorage(area: StorageArea): SafeStorage {
  const memory = new Map<string, string | null>();
  const unpersisted = new Set<string>();

  function storage(): Storage | null {
    return typeof window === "undefined" ? null : window[area];
  }

  function persist(key: string, value: string | null): boolean {
    memory.set(key, value);
    try {
      const target = storage();
      if (!target) {
        unpersisted.add(key);
        return false;
      }
      if (value === null) target.removeItem(key);
      else target.setItem(key, value);
      unpersisted.delete(key);
      return true;
    } catch {
      unpersisted.add(key);
      return false;
    }
  }

  return {
    getItem(key) {
      if (unpersisted.has(key)) return memory.get(key) ?? null;
      try {
        const target = storage();
        if (!target) return memory.get(key) ?? null;
        const value = target.getItem(key);
        memory.set(key, value);
        return value;
      } catch {
        return memory.get(key) ?? null;
      }
    },
    setItem(key, value) {
      return persist(key, String(value));
    },
    removeItem(key) {
      return persist(key, null);
    },
  };
}

export const localStore = createSafeStorage("localStorage");
export const sessionStore = createSafeStorage("sessionStorage");
