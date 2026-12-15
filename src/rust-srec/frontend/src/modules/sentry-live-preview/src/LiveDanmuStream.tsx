import { useEffect, useRef } from 'react';
import { ingestDanmuPreview, useDanmuPreviewStore } from './store';
import type { LiveDanmuEntry, OverlayDanmuItem } from './types';
import { useLiveDanmuSocket } from './use-live-danmu-socket';

export interface LiveDanmuStreamProps {
  /** Full WebSocket URL including credentials, or null to stay closed. */
  url: string | null | undefined;
  /** Preview store key for this stream (streamer id / room key / player id). */
  previewKey: string;
  /** Called when the server no longer knows the handle (close code 4404). */
  onExpired?: () => void;
}

/**
 * Owns the live danmu WebSocket for one preview key and feeds every message
 * type into the preview store. Mount it at player level (independent of the
 * video overlay toggle) so the panel stays fed while overlay danmu is hidden;
 * unmounting clears that key.
 */
export function LiveDanmuStream({
  url,
  previewKey,
  onExpired,
}: LiveDanmuStreamProps) {
  useLiveDanmuSocket({
    url,
    onEntries: (entries) => {
      for (const entry of entries) {
        ingestDanmuPreview(toInput(previewKey, entry));
      }
    },
    onExpired,
  });

  useEffect(() => {
    return () => {
      useDanmuPreviewStore.getState().clearStreamer(previewKey);
    };
  }, [previewKey]);

  return null;
}

export interface LiveOverlayFeedProps {
  previewKey: string;
  /** Push chat/super-chat comments to the host's video overlay. */
  onItems: (items: OverlayDanmuItem[]) => void;
}

/**
 * Feeds chat and super chats from the preview store into a host overlay.
 * Mounting mid-stream does not replay the backlog; mount it before entries
 * arrive if you need every message.
 */
export function LiveOverlayFeed({ previewKey, onItems }: LiveOverlayFeedProps) {
  const version = useDanmuPreviewStore((state) => state.version);
  const last = useRef<{ key: string; id: number } | null>(null);
  const onItemsRef = useRef(onItems);
  useEffect(() => {
    onItemsRef.current = onItems;
  });

  useEffect(() => {
    const entries =
      useDanmuPreviewStore.getState().byStreamer.get(previewKey) ?? [];
    const latest = entries.at(-1)?.id ?? 0;
    if (last.current?.key !== previewKey) {
      last.current = { key: previewKey, id: latest };
      return;
    }
    const fresh = entries.filter((entry) => entry.id > last.current!.id);
    if (fresh.length === 0) return;
    last.current = { key: previewKey, id: latest };
    const items: OverlayDanmuItem[] = [];
    for (const entry of fresh) {
      if (entry.type === 'chat' || entry.type === 'super_chat') {
        items.push({
          text: entry.content,
          color: entry.color,
          kind: entry.type === 'super_chat' ? 'superchat' : 'chat',
          user: entry.username,
        });
      }
    }
    if (items.length > 0) onItemsRef.current(items);
  }, [version, previewKey]);

  return null;
}

function toInput(streamerId: string, entry: LiveDanmuEntry) {
  return {
    streamerId,
    type: entry.type,
    userId: entry.user_id,
    username: entry.username,
    content: entry.content,
    color: entry.color,
    timestampMs: entry.timestamp_ms,
    giftName: entry.gift_name,
    giftCount: entry.gift_count,
    giftPrice: entry.gift_price,
  };
}
