import { useEffect, useRef } from 'react';
import {
  ingestDanmuPreview,
  useDanmuPreviewStore,
} from '@/store/danmu-preview';
import type { DanmuOverlay, LiveDanmuItem } from './danmu-overlay';
import { useLiveDanmu, type LiveDanmuEntry } from './use-live-danmu';

/**
 * Owns the live danmu WebSocket for one player: ingests every message type
 * into the preview store and asks for a renewed handle when the server forgot
 * it. Living above the overlay toggle keeps the preview panel fed even when
 * danmu over the video is hidden.
 */
export function LiveDanmuStream({
  handle,
  previewKey,
  onExpired,
}: {
  handle: string;
  previewKey: string;
  onExpired?: () => void;
}) {
  useLiveDanmu(
    handle,
    (entries) => {
      for (const entry of entries) {
        ingestDanmuPreview(toInput(previewKey, entry));
      }
    },
    onExpired,
  );

  useEffect(() => {
    return () => {
      useDanmuPreviewStore.getState().clearStreamer(previewKey);
    };
  }, [previewKey]);

  return null;
}

/** Feeds chat and super chats from the preview store into the video overlay. */
export function LiveOverlayFeed({
  previewKey,
  overlay,
}: {
  previewKey: string;
  overlay: DanmuOverlay;
}) {
  const version = useDanmuPreviewStore((state) => state.version);
  const last = useRef<{ key: string; id: number } | null>(null);

  useEffect(() => {
    const entries =
      useDanmuPreviewStore.getState().byStreamer.get(previewKey) ?? [];
    const latest = entries.at(-1)?.id ?? 0;
    if (last.current?.key !== previewKey) {
      // Mounting or switching rooms mid-stream should not replay the backlog.
      last.current = { key: previewKey, id: latest };
      return;
    }
    const fresh = entries.filter((entry) => entry.id > last.current!.id);
    if (fresh.length === 0) return;
    last.current = { key: previewKey, id: latest };
    const items: LiveDanmuItem[] = [];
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
    if (items.length > 0) overlay.push(items);
  }, [version, previewKey, overlay]);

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
