import { useQuery } from '@tanstack/react-query';
import { sessionQueryOptions } from '@/api/session';
import { useAuthedWebSocket } from '@/hooks/use-authed-websocket';

/** The handle is unknown or expired; only a renewed one can connect. */
const CLOSE_UNKNOWN_HANDLE = 4404;
/** The platform has no chat to relay; retrying cannot help. */
const CLOSE_UNSUPPORTED = 4422;
/** Too many sockets are open; one may free up, so retry, but slowly. */
const CLOSE_TOO_MANY = 4429;
const TOO_MANY_MIN_DELAY_MS = 15_000;

/** One live danmu item as the server relays it (all message types). */
export interface LiveDanmuEntry {
  type: string;
  user_id: string;
  username: string;
  content: string;
  color: number | null;
  timestamp_ms: number;
  gift_name: string;
  gift_count: number;
  gift_price: number;
}

function isItem(value: unknown): value is LiveDanmuEntry {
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

/** The items in a `batch` frame; nothing for any other or malformed frame. */
function parseLiveDanmuFrame(data: unknown): LiveDanmuEntry[] {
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
  return items.filter(isItem);
}

/**
 * Streams a live source's chat to `onEntries` while mounted. Unexpected drops
 * are retried with backoff; a new `handle` opens a new socket. When the
 * server no longer knows the handle, `onExpired` is asked for a renewed one.
 */
export function useLiveDanmu(
  handle: string,
  onEntries: (entries: LiveDanmuEntry[]) => void,
  onExpired?: () => void,
): void {
  const { data: session } = useQuery({
    ...sessionQueryOptions,
    enabled: typeof window !== 'undefined',
  });
  const token = session?.token?.access_token;

  useAuthedWebSocket({
    accessToken: token,
    path: `/parse/danmu/ws?handle=${encodeURIComponent(handle)}`,
    debugLabel: 'DANMU WS',
    onMessage: (event) => {
      const entries = parseLiveDanmuFrame(event.data);
      if (entries.length > 0) onEntries(entries);
    },
    reconnectDelay: (event, delay) => {
      if (event.code === CLOSE_UNKNOWN_HANDLE) {
        onExpired?.();
        return null;
      }
      if (event.code === CLOSE_UNSUPPORTED) return null;
      if (event.code === CLOSE_TOO_MANY) {
        return Math.max(delay, TOO_MANY_MIN_DELAY_MS);
      }
      return delay;
    },
  });
}
