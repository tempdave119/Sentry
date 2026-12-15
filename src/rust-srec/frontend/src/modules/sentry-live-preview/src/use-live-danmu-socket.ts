import { useEffect, useRef } from 'react';
import type { LiveDanmuEntry } from './types';

/** The handle is unknown or expired; only a renewed one can connect. */
export const CLOSE_UNKNOWN_HANDLE = 4404;
/** The platform has no chat to relay; retrying cannot help. */
export const CLOSE_UNSUPPORTED = 4422;
/** Too many sockets are open; one may free up, so retry, but slowly. */
export const CLOSE_TOO_MANY = 4429;
const TOO_MANY_MIN_DELAY_MS = 15_000;
const DEFAULT_BASE_DELAY_MS = 1_000;
const DEFAULT_MAX_DELAY_MS = 30_000;

export function isLiveDanmuEntry(value: unknown): value is LiveDanmuEntry {
  if (!value || typeof value !== 'object') return false;
  const item = value as Record<string, unknown>;
  return (
    typeof item.type === 'string' &&
    typeof item.user_id === 'string' &&
    typeof item.username === 'string' &&
    typeof item.content === 'string' &&
    (item.color === null || typeof item.color === 'number') &&
    typeof item.timestamp_ms === 'number' &&
    typeof item.gift_name === 'string' &&
    typeof item.gift_count === 'number' &&
    typeof item.gift_price === 'number'
  );
}

/** The items in a `{ type: "batch", items: [...] }` frame; nothing for other or malformed frames. */
export function parseLiveDanmuFrame(data: unknown): LiveDanmuEntry[] {
  if (typeof data !== 'string') return [];
  let frame: unknown;
  try {
    frame = JSON.parse(data);
  } catch {
    return [];
  }
  if (!frame || typeof frame !== 'object') return [];
  const { type, items } = frame as Record<string, unknown>;
  if (type !== 'batch' || !Array.isArray(items)) return [];
  return items.filter(isLiveDanmuEntry);
}

export interface UseLiveDanmuSocketOptions {
  /** Full WebSocket URL including credentials, or null/undefined to stay closed. */
  url: string | null | undefined;
  onEntries: (entries: LiveDanmuEntry[]) => void;
  /** Called when the server no longer knows the handle (close code 4404). */
  onExpired?: () => void;
  /** First reconnect delay; doubles up to reconnectMaxDelayMs. */
  reconnectBaseDelayMs?: number;
  reconnectMaxDelayMs?: number;
  /** Override the WebSocket constructor (tests). */
  WebSocketImpl?: typeof WebSocket;
}

/**
 * Streams live danmu batches from `url` to `onEntries`.
 *
 * Unexpected drops reconnect with exponential backoff; close 4404 calls
 * `onExpired` and stops retrying until `url` changes; 4422 stops; 4429 waits
 * at least 15s before retrying. Nothing is recorded or persisted here.
 */
export function useLiveDanmuSocket({
  url,
  onEntries,
  onExpired,
  reconnectBaseDelayMs = DEFAULT_BASE_DELAY_MS,
  reconnectMaxDelayMs = DEFAULT_MAX_DELAY_MS,
  WebSocketImpl,
}: UseLiveDanmuSocketOptions): void {
  const onEntriesRef = useRef(onEntries);
  const onExpiredRef = useRef(onExpired);
  useEffect(() => {
    onEntriesRef.current = onEntries;
    onExpiredRef.current = onExpired;
  });

  useEffect(() => {
    if (!url || typeof window === 'undefined') return;
    const SocketCtor = WebSocketImpl ?? window.WebSocket;
    if (!SocketCtor) return;

    let stopped = false;
    let socket: WebSocket | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let attempt = 0;

    const connect = () => {
      if (stopped) return;
      const ws = new SocketCtor(url);
      socket = ws;
      ws.onopen = () => {
        if (ws === socket) attempt = 0;
      };
      ws.onmessage = (event: MessageEvent) => {
        if (ws !== socket) return;
        const entries = parseLiveDanmuFrame(event.data);
        if (entries.length > 0) onEntriesRef.current(entries);
      };
      ws.onerror = () => {
        // The close event always follows and owns reconnect decisions.
      };
      ws.onclose = (event: CloseEvent) => {
        if (ws !== socket) return;
        socket = null;
        if (stopped) return;
        if (event.code === CLOSE_UNKNOWN_HANDLE) {
          onExpiredRef.current?.();
          return;
        }
        if (event.code === CLOSE_UNSUPPORTED) return;
        const backoff = Math.min(
          reconnectBaseDelayMs * 2 ** attempt,
          reconnectMaxDelayMs,
        );
        const delay =
          event.code === CLOSE_TOO_MANY
            ? Math.max(backoff, TOO_MANY_MIN_DELAY_MS)
            : backoff;
        attempt += 1;
        timer = setTimeout(connect, delay);
      };
    };

    connect();
    return () => {
      stopped = true;
      if (timer !== undefined) clearTimeout(timer);
      const ws = socket;
      socket = null;
      if (
        ws &&
        (ws.readyState === SocketCtor.OPEN ||
          ws.readyState === SocketCtor.CONNECTING)
      ) {
        ws.close();
      }
    };
  }, [url, reconnectBaseDelayMs, reconnectMaxDelayMs, WebSocketImpl]);
}
