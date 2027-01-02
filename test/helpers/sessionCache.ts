import { beforeEach } from "vitest";

export const cachedSessions = new Map<string, Response>();

function keyOf(request: RequestInfo | URL): string {
  return typeof request === "string" ? request : request instanceof URL ? request.href : request.url;
}

export const memoryCache = {
  async match(request: RequestInfo | URL): Promise<Response | undefined> {
    const response = cachedSessions.get(keyOf(request));
    return response?.clone();
  },
  async put(request: RequestInfo | URL, response: Response): Promise<void> {
    cachedSessions.set(keyOf(request), response.clone());
  },
  async delete(request: RequestInfo | URL): Promise<boolean> {
    return cachedSessions.delete(keyOf(request));
  },
};

function resetSessionCache() {
  cachedSessions.clear();
  Object.defineProperty(globalThis, "caches", {
    configurable: true,
    writable: true,
    value: { default: memoryCache },
  });
}

resetSessionCache();
beforeEach(resetSessionCache);
