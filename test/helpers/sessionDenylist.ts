import type { SessionDenylist } from "../../worker/sessionRevocation.ts";

export function memoryDenylist() {
  const entries = new Map<string, { value: string; expiresAt: number; ttl: number }>();
  const kv: SessionDenylist = {
    async get(key) {
      const entry = entries.get(key);
      if (!entry) return null;
      if (entry.expiresAt <= Date.now()) {
        entries.delete(key);
        return null;
      }
      return entry.value;
    },
    async put(key, value, options) {
      if (options.expirationTtl < 60) throw new Error("Invalid expiration_ttl");
      entries.set(key, {
        value,
        ttl: options.expirationTtl,
        expiresAt: Date.now() + options.expirationTtl * 1000,
      });
    },
  };
  return Object.assign(kv, { entries });
}
