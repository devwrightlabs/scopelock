import type { JobBundle } from "../../shared/types.ts";

// These fields contain fixed workflow values and determine the shape of the view.
const STRUCTURE_FIELDS = new Set([
  "domain",
  "category",
  "status",
  "proposedBy",
  "stage",
  "severity",
  "actionType",
  "type",
  "kind",
  "code",
]);
const IMAGE_FIELDS = new Set(["photoDataUrl", "licensePhotoUrl", "insurancePhotoUrl"]);

/** Removes private values while keeping the hidden detail view's shape for later reuse. */
export function clearJobBundle(bundle: JobBundle): JobBundle {
  const ids = new Map<string, string>();
  // Register original identifiers so references remain attached to the same anonymous records.
  function register(value: unknown): void {
    if (Array.isArray(value)) {
      value.forEach(register);
    } else if (value !== null && typeof value === "object") {
      const record = value as Record<string, unknown>;
      if (typeof record.id === "string" && record.id && !ids.has(record.id)) {
        ids.set(record.id, "signed-out-" + ids.size);
      }
      Object.values(record).forEach(register);
    }
  }
  register(bundle);

  function clear(value: unknown, key: string): unknown {
    if (Array.isArray(value)) return value.map((item) => clear(item, ""));
    if (value !== null && typeof value === "object") {
      return Object.fromEntries(Object.entries(value).map(([name, item]) => [name, clear(item, name)]));
    }
    if (typeof value === "string") {
      if (value === "") return "";
      if (IMAGE_FIELDS.has(key)) return null;
      if (STRUCTURE_FIELDS.has(key)) return value;
      if (ids.has(value)) return ids.get(value);
      // A space keeps the existing text node without retaining its private content.
      return " ";
    }
    if (typeof value === "number") return value === 0 ? 0 : 1;
    return value;
  }
  return clear(bundle, "") as JobBundle;
}
