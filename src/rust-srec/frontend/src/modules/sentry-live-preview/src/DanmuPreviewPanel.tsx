import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDown,
  Gift,
  MessagesSquare,
  PanelRightClose,
  Timer,
} from 'lucide-react';
import { resolveLabels, type LivePreviewLabels } from './labels';
import { useDanmuPreviewStore } from './store';
import type { DanmuEntry } from './types';
import './live-preview.css';

const MAX_RENDERED = 150;
const STICK_TO_BOTTOM_THRESHOLD_PX = 48;
const ALL_ROOMS = '__all__';
export const DELAY_OPTIONS_SEC = [0, 2, 5, 8, 15] as const;

export interface DanmuPreviewPanelProps {
  /** Controlled binding: show only this preview key; omit to offer a room selector. */
  streamerId?: string;
  /** Preview key → display name. Falls back to a short key. */
  streamerNames?: Record<string, string>;
  /** Collapse the panel into the side rail; hides the button when omitted. */
  onHide?: () => void;
  labels?: Partial<LivePreviewLabels>;
  className?: string;
}

function typeClass(type: string): string {
  switch (type) {
    case 'gift':
    case 'super_chat':
      return 'slp-type-gift';
    case 'like':
      return 'slp-type-like';
    case 'stats':
      return 'slp-type-stats';
    case 'room_info':
      return 'slp-type-room';
    case 'fans_club':
    case 'follow':
    case 'subscription':
      return 'slp-type-follow';
    case 'user_join':
      return 'slp-type-join';
    default:
      return '';
  }
}

function formatTime(ms: number): string {
  const d = new Date(ms);
  const pad = (n: number) => n.toString().padStart(2, '0');
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function displayName(
  streamerId: string,
  names?: Record<string, string>,
): string {
  const known = names?.[streamerId];
  if (known) return known;
  return streamerId.length > 8 ? `${streamerId.slice(0, 8)}…` : streamerId;
}

/** Whether an entry is due under the configured delay (seconds). */
export function isDue(
  entry: DanmuEntry,
  nowMs: number,
  delaySec: number,
): boolean {
  if (delaySec <= 0) return true;
  return entry.timestampMs + delaySec * 1000 <= nowMs;
}

function DanmuRow({
  entry,
  labels,
}: {
  entry: DanmuEntry;
  labels: LivePreviewLabels;
}) {
  const isJoin = entry.type === 'user_join';
  const isGift = entry.type === 'gift' || entry.type === 'super_chat';

  return (
    <div className={`slp-row${isJoin ? ' slp-row-join' : ''}`}>
      <span className="slp-time">{formatTime(entry.timestampMs)}</span>
      {!isJoin && entry.username && (
        <span className="slp-user">{entry.username}</span>
      )}
      <span className={`slp-content ${typeClass(entry.type)}`}>
        {isGift && entry.giftName ? (
          <>
            {entry.giftName}
            {entry.giftCount > 0 && ` x${entry.giftCount}`}
            {entry.giftPrice > 0 && ` (${entry.giftPrice} ${labels.coins})`}
          </>
        ) : (
          entry.content
        )}
      </span>
    </div>
  );
}

/**
 * Scrolling realtime danmu panel.
 *
 * Reads the batched preview store; hides join messages by default (they usually
 * dominate hot rooms), supports delay alignment 0/2/5/8/15s, sticks to the
 * bottom only while the user has not scrolled up, and stays decoupled from
 * recording.
 */
export function DanmuPreviewPanel({
  streamerId,
  streamerNames,
  onHide,
  labels: labelOverrides,
  className,
}: DanmuPreviewPanelProps) {
  const labels = useMemo(() => resolveLabels(labelOverrides), [labelOverrides]);
  const version = useDanmuPreviewStore((s) => s.version);
  const [showJoins, setShowJoins] = useState(false);
  const [stickToBottom, setStickToBottom] = useState(true);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [delaySec, setDelaySec] = useState<number>(0);
  const scrollRef = useRef<HTMLDivElement>(null);

  const isControlled = streamerId !== undefined;
  const activeId = isControlled ? streamerId : selectedId;

  const [nowMs, setNowMs] = useState(() => Date.now());
  useEffect(() => {
    if (delaySec <= 0) return;
    setNowMs(Date.now());
    const timer = setInterval(() => setNowMs(Date.now()), 500);
    return () => clearInterval(timer);
  }, [delaySec]);

  const { entries, joinCount, total, roomIds } = useMemo(() => {
    const byStreamer = useDanmuPreviewStore.getState().byStreamer;
    const all = activeId
      ? (byStreamer.get(activeId) ?? [])
      : Array.from(byStreamer.values()).flat();

    const joins = all.filter((e) => e.type === 'user_join').length;
    const withoutJoins = showJoins
      ? all
      : all.filter((e) => e.type !== 'user_join');
    const visible = withoutJoins.filter((e) => isDue(e, nowMs, delaySec));

    return {
      entries: visible.slice(-MAX_RENDERED),
      joinCount: joins,
      total: all.length,
      roomIds: Array.from(byStreamer.keys()),
    };
  }, [version, activeId, showJoins, delaySec, nowMs]);

  useEffect(() => {
    if (!stickToBottom) return;
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [entries, stickToBottom]);

  const handleScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    const distance = el.scrollHeight - el.scrollTop - el.clientHeight;
    setStickToBottom(distance <= STICK_TO_BOTTOM_THRESHOLD_PX);
  };

  return (
    <div className={`slp-panel${className ? ` ${className}` : ''}`}>
      <div className="slp-panel-header">
        <MessagesSquare className="slp-icon" aria-hidden="true" />
        <span className="slp-panel-title">{labels.liveDanmu}</span>
        <span className="slp-count">{total > 0 && `· ${total}`}</span>

        {isControlled ? (
          <span className="slp-bound-name">
            {displayName(streamerId, streamerNames)}
          </span>
        ) : (
          <select
            className="slp-select"
            aria-label={labels.danmuSource}
            value={selectedId ?? ALL_ROOMS}
            onChange={(event) =>
              setSelectedId(
                event.target.value === ALL_ROOMS ? null : event.target.value,
              )
            }
          >
            <option value={ALL_ROOMS}>{labels.allRooms}</option>
            {roomIds.map((id) => (
              <option key={id} value={id}>
                {displayName(id, streamerNames)}
              </option>
            ))}
          </select>
        )}

        <span className="slp-delay">
          <Timer className="slp-icon" aria-hidden="true" />
          <select
            className="slp-select slp-select-delay"
            aria-label={labels.danmuDelay}
            title={labels.delayTitle}
            value={String(delaySec)}
            onChange={(event) => setDelaySec(Number(event.target.value))}
          >
            {DELAY_OPTIONS_SEC.map((sec) => (
              <option key={sec} value={String(sec)}>
                {sec === 0 ? labels.delayLive : `${sec}s`}
              </option>
            ))}
          </select>
        </span>

        <button
          type="button"
          onClick={() => setShowJoins((value) => !value)}
          className={`slp-joins${showJoins ? ' slp-joins-active' : ''}`}
          title={labels.joinsTitle}
        >
          {showJoins ? labels.hideJoins : labels.showJoins}
          {!showJoins && joinCount > 0 && ` (${joinCount})`}
        </button>

        {onHide && (
          <button
            type="button"
            onClick={onHide}
            aria-label={labels.hideDanmuSidebar}
            title={labels.hideDanmuSidebar}
            className="slp-icon-btn"
          >
            <PanelRightClose className="slp-icon" aria-hidden="true" />
          </button>
        )}
      </div>

      <div ref={scrollRef} onScroll={handleScroll} className="slp-list">
        {entries.length === 0 ? (
          <div className="slp-empty">
            <Gift className="slp-icon" aria-hidden="true" />
            {delaySec > 0 ? labels.waitingCatchUp : labels.waitingDanmu}
          </div>
        ) : (
          entries.map((entry) => (
            <DanmuRow key={entry.id} entry={entry} labels={labels} />
          ))
        )}
      </div>

      {!stickToBottom && (
        <button
          type="button"
          className="slp-latest"
          onClick={() => {
            const el = scrollRef.current;
            if (el) el.scrollTop = el.scrollHeight;
            setStickToBottom(true);
          }}
        >
          <ArrowDown className="slp-icon" aria-hidden="true" />
          {labels.backToLatest}
        </button>
      )}
    </div>
  );
}
