import { onLocalSessionChange, type SessionChange } from "./api.ts";
import { localStore } from "./storage.ts";

const CHANNEL_NAME = "scopelock-session";
const STORAGE_EVENT_KEY = "scopelock_session_event";

interface SessionMessage {
  change: SessionChange;
  nonce: string;
}

function parseMessage(value: unknown): SessionMessage | null {
  if (typeof value !== "object" || value === null) return null;
  const record = value as { change?: unknown; nonce?: unknown };
  if ((record.change !== "signed-out" && record.change !== "signed-in") || typeof record.nonce !== "string") return null;
  return { change: record.change, nonce: record.nonce };
}

/**
 * Notifies other tabs of sign-out and sign-in. BroadcastChannel is preferred;
 * browsers without it fall back to a storage event carrying no session token.
 */
export function startSessionSync(onRemoteChange: (change: SessionChange) => void, onRecheck: () => void): () => void {
  let channel: BroadcastChannel | null = null;
  if (typeof BroadcastChannel === "function") {
    try {
      channel = new BroadcastChannel(CHANNEL_NAME);
    } catch {
      channel = null;
    }
  }

  const stopLocal = onLocalSessionChange((change) => {
    const message: SessionMessage = { change, nonce: crypto.randomUUID() };
    if (channel) {
      channel.postMessage(message);
      return;
    }
    // A failed write is ignored by the helper; other tabs recheck on focus.
    localStore.setItem(STORAGE_EVENT_KEY, JSON.stringify(message));
  });

  const onChannelMessage = (event: MessageEvent<unknown>) => {
    const message = parseMessage(event.data);
    if (message) onRemoteChange(message.change);
  };
  channel?.addEventListener("message", onChannelMessage);

  const onStorage = (event: StorageEvent) => {
    if (channel || event.key !== STORAGE_EVENT_KEY || !event.newValue) return;
    try {
      const message = parseMessage(JSON.parse(event.newValue));
      if (message) onRemoteChange(message.change);
    } catch {
      onRecheck();
    }
  };
  const onFocus = () => onRecheck();
  const onVisibility = () => {
    if (document.visibilityState === "visible") onRecheck();
  };
  window.addEventListener("storage", onStorage);
  window.addEventListener("focus", onFocus);
  window.addEventListener("pageshow", onFocus);
  document.addEventListener("visibilitychange", onVisibility);

  return () => {
    stopLocal();
    channel?.removeEventListener("message", onChannelMessage);
    channel?.close();
    window.removeEventListener("storage", onStorage);
    window.removeEventListener("focus", onFocus);
    window.removeEventListener("pageshow", onFocus);
    document.removeEventListener("visibilitychange", onVisibility);
  };
}
