// DevWright Pi Auth client: sandbox-aware Pi.init + server-side /v2/me verification

interface PiSdk {
  init: (opts: { version: string; sandbox: boolean }) => void;
  authenticate: (
    scopes: string[],
    onIncompletePaymentFound: (payment: unknown) => void
  ) => Promise<{ accessToken: string; user: { uid: string; username: string } }>;
}

declare global {
  interface Window {
    Pi?: PiSdk;
    PegPay?: {
      init: (opts: { publishableKey: string }) => void;
      mountButton?: (selector: string, opts: { usdAmount: number; memo: string; onSuccess?: (p: { paymentId: string }) => void }) => void;
    };
  }
}

let piInitialized = false;

export function hasPiSdk(): boolean {
  return typeof window !== "undefined" && typeof window.Pi?.authenticate === "function";
}

export function isPiSandbox(): boolean {
  try {
    const loc = window.location as unknown as { ancestorOrigins?: ArrayLike<string>; hostname: string };
    const origins = Array.from(loc.ancestorOrigins ?? []);
    if (origins.some((o) => /sandbox\.minepi\.com/i.test(String(o)))) return true;
    if (/sandbox\.minepi\.com/i.test(document.referrer || "")) return true;
    if (/sandbox\.minepi\.com/i.test(loc.hostname || "")) return true;
  } catch {
    // ignore
  }
  return false;
}

export function isPiBrowserEnvironment(): boolean {
  if (typeof window === "undefined") return false;
  const ua = navigator.userAgent || "";
  let inIframe = false;
  try {
    inIframe = window.self !== window.top;
  } catch {
    inIframe = true;
  }
  return hasPiSdk() && (/PiBrowser/i.test(ua) || inIframe || /pinet\.com|minepi\.com/i.test(document.referrer || ""));
}

export function initPiSdk(): void {
  if (piInitialized || !hasPiSdk()) return;
  try {
    window.Pi?.init({ version: "2.0", sandbox: isPiSandbox() });
    piInitialized = true;
  } catch {
    // Ignore init errors outside Pi Browser
  }
}

export async function authenticateWithPiSdk(): Promise<string> {
  initPiSdk();
  if (!hasPiSdk()) {
    throw new Error("Pi SDK is not available in this browser.");
  }
  const result = await window.Pi!.authenticate(["username", "payments"], () => {});
  if (!result?.accessToken) {
    throw new Error("Pi sign-in did not return an access token.");
  }
  return result.accessToken;
}
