import { useEffect, useMemo, useRef, useState } from 'react';
import { Trans } from '@lingui/react/macro';
import { msg } from '@lingui/core/macro';
import { useLingui } from '@lingui/react';
import {
  ArrowDown,
  Gift,
  MessagesSquare,
  PanelRightClose,
  Timer,
} from 'lucide-react';
import { cn } from '@/lib/utils';
import { useDanmuPreviewStore, type DanmuEntry } from '@/store/danmu-preview';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';

/**
 * 预览面板渲染的条数上限：store 保留 2000 条用于回溯与计数，但 2000 个 DOM 节点
 * 在热门房间里会明显拖慢滚动；预览只关心"最近发生了什么"，取尾部若干条即可。
 */
const MAX_RENDERED = 150;

/** 距底部多近算"贴着底"（此时才跟随新消息自动滚动）。 */
const STICK_TO_BOTTOM_THRESHOLD_PX = 48;

/** 主播选择里"全部房间"的哨兵值（Radix Select 不接受空字符串）。 */
const ALL_ROOMS = '__all__';

/** 可选的画面延迟档位（秒）。直播流普遍比弹幕晚几秒，用来把两者对齐。 */
export const DELAY_OPTIONS_SEC = [0, 2, 5, 8, 15] as const;

interface DanmuPreviewPanelProps {
  /** 受控绑定：只显示该主播/房间的弹幕；给了它就不再显示来源选择器。 */
  streamerId?: string;
  /** 主播 id → 展示名。缺省时回退显示短 id。 */
  streamerNames?: Record<string, string>;
  /** 收起面板到边栏；提供后才显示收起按钮。 */
  onHide?: () => void;
  className?: string;
}

function typeBadgeClass(type: string): string {
  switch (type) {
    case 'gift':
    case 'super_chat':
      return 'text-amber-600 dark:text-amber-400 font-medium';
    case 'like':
      return 'text-pink-600 dark:text-pink-400';
    case 'stats':
      return 'text-sky-600 dark:text-sky-400';
    case 'room_info':
      return 'text-foreground/80 bg-muted/60 rounded px-1';
    case 'fans_club':
    case 'follow':
    case 'subscription':
      return 'text-emerald-600 dark:text-emerald-400';
    case 'user_join':
      return 'text-muted-foreground';
    default:
      return '';
  }
}

function formatTime(ms: number): string {
  const d = new Date(ms);
  const pad = (n: number) => n.toString().padStart(2, '0');
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

/** 展示名：拿不到名字时退化成短 id，避免满屏 UUID 前缀相同的困惑。 */
function displayName(
  streamerId: string,
  names?: Record<string, string>,
): string {
  const known = names?.[streamerId];
  if (known) return known;
  return streamerId.length > 8 ? `${streamerId.slice(0, 8)}…` : streamerId;
}

/**
 * 延迟档位下这条弹幕是否"该出现了"。
 *
 * 直播画面普遍比弹幕晚几秒，把弹幕按延迟压后显示，观感上就和画面对上了。
 */
export function isDue(
  entry: DanmuEntry,
  nowMs: number,
  delaySec: number,
): boolean {
  if (delaySec <= 0) return true;
  return entry.timestampMs + delaySec * 1000 <= nowMs;
}

function DanmuRow({ entry }: { entry: DanmuEntry }) {
  const { i18n } = useLingui();
  const isJoin = entry.type === 'user_join';
  const isGift = entry.type === 'gift' || entry.type === 'super_chat';

  return (
    <div
      className={cn(
        'px-2 py-0.5 text-sm leading-snug break-words',
        isJoin && 'text-muted-foreground text-xs',
      )}
    >
      <span className="text-muted-foreground mr-1.5 text-[11px] tabular-nums">
        {formatTime(entry.timestampMs)}
      </span>
      {!isJoin && entry.username && (
        <span className="text-foreground/70 mr-1.5">{entry.username}</span>
      )}
      <span className={typeBadgeClass(entry.type)}>
        {isGift && entry.giftName ? (
          <>
            {entry.giftName}
            {entry.giftCount > 0 && ` x${entry.giftCount}`}
            {entry.giftPrice > 0 &&
              ` (${entry.giftPrice} ${i18n._(msg`coins`)})`}
          </>
        ) : (
          entry.content
        )}
      </span>
    </div>
  );
}

/**
 * 实时弹幕预览面板（画面旁边的滚动列表）。
 *
 * 数据来自直播弹幕 WebSocket（`/parse/danmu/ws`），经 `store/danmu-preview`
 * 按 100ms 合批。与录制完全解耦：关掉这个面板不影响录制，面板卡顿也不会拖慢采集
 * （服务端订阅端落后时丢弃最旧消息）。
 */
export function DanmuPreviewPanel({
  streamerId,
  streamerNames,
  onHide,
  className,
}: DanmuPreviewPanelProps) {
  const { i18n } = useLingui();
  const version = useDanmuPreviewStore((s) => s.version);
  const [showJoins, setShowJoins] = useState(false);
  const [stickToBottom, setStickToBottom] = useState(true);
  // null = 全部房间；受控模式（给了 streamerId）下不参与过滤。
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [delaySec, setDelaySec] = useState<number>(0);
  const scrollRef = useRef<HTMLDivElement>(null);

  const isControlled = streamerId !== undefined;
  const activeId = isControlled ? streamerId : selectedId;

  // 延迟显示需要"当前时刻"参与过滤：只在开了延迟时起心跳，0 秒档位零开销。
  const [nowMs, setNowMs] = useState(() => Date.now());
  useEffect(() => {
    if (delaySec <= 0) return;
    setNowMs(Date.now());
    const timer = setInterval(() => setNowMs(Date.now()), 500);
    return () => clearInterval(timer);
  }, [delaySec]);

  // 读 store 内容（用 version 触发重算），再按需过滤。
  const { entries, joinCount, total, roomIds } = useMemo(() => {
    const byStreamer = useDanmuPreviewStore.getState().byStreamer;
    const all = activeId
      ? (byStreamer.get(activeId) ?? [])
      : Array.from(byStreamer.values()).flat();

    const joins = all.filter((e) => e.type === 'user_join').length;
    // 进场消息在热门房间约占七成，默认折叠，否则聊天会被刷没。
    const withoutJoins = showJoins
      ? all
      : all.filter((e) => e.type !== 'user_join');

    // 延迟档位：把弹幕压到"画面播到那一刻"再显示，抵消直播流相对弹幕的滞后。
    const visible = withoutJoins.filter((e) => isDue(e, nowMs, delaySec));

    return {
      entries: visible.slice(-MAX_RENDERED),
      joinCount: joins,
      total: all.length,
      roomIds: Array.from(byStreamer.keys()),
    };
  }, [version, activeId, showJoins, delaySec, nowMs]);

  // 贴底时才跟随（用户主动上滚查看历史时不打断）。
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
    <div
      className={cn(
        'flex h-full min-h-0 flex-col overflow-hidden rounded-xl border bg-card',
        className,
      )}
    >
      <div className="flex shrink-0 items-center gap-2 border-b px-3 py-2">
        <MessagesSquare className="text-muted-foreground h-4 w-4" />
        <span className="text-sm font-medium">
          <Trans>Live danmu</Trans>
        </span>
        <span className="text-muted-foreground text-xs tabular-nums">
          {total > 0 && `· ${total}`}
        </span>

        {/* 主播绑定：受控时显示当前绑定的房间；未受控时让用户自己选。 */}
        {isControlled ? (
          <span className="text-muted-foreground max-w-[10rem] truncate text-xs">
            {displayName(streamerId, streamerNames)}
          </span>
        ) : (
          <Select
            value={selectedId ?? ALL_ROOMS}
            onValueChange={(v) => setSelectedId(v === ALL_ROOMS ? null : v)}
          >
            <SelectTrigger
              size="sm"
              className="h-6 max-w-[10rem] px-2 text-xs"
              aria-label={i18n._(msg`Danmu source`)}
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={ALL_ROOMS}>
                <Trans>All rooms</Trans>
              </SelectItem>
              {roomIds.map((id) => (
                <SelectItem key={id} value={id}>
                  {displayName(id, streamerNames)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        )}

        {/* 延迟对齐：直播画面通常比弹幕晚若干秒，压一压就能对上。 */}
        <Select
          value={String(delaySec)}
          onValueChange={(v) => setDelaySec(Number(v))}
        >
          <SelectTrigger
            size="sm"
            className="h-6 w-[5.5rem] px-2 text-xs"
            aria-label={i18n._(msg`Danmu delay`)}
            title={i18n._(
              msg`Delay danmu to match the video, which usually trails the chat`,
            )}
          >
            <Timer className="h-3 w-3" />
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {DELAY_OPTIONS_SEC.map((sec) => (
              <SelectItem key={sec} value={String(sec)}>
                {sec === 0 ? (
                  <Trans context="danmu delay">Live</Trans>
                ) : (
                  `${sec}s`
                )}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>

        <button
          type="button"
          onClick={() => setShowJoins((v) => !v)}
          className={cn(
            'ml-auto rounded-md px-2 py-0.5 text-xs transition-colors',
            showJoins
              ? 'bg-primary/10 text-primary'
              : 'text-muted-foreground hover:bg-muted',
          )}
          title={i18n._(
            msg`Joins often make up most messages, so they are folded by default`,
          )}
        >
          {showJoins ? <Trans>Hide joins</Trans> : <Trans>Show joins</Trans>}
          {!showJoins && joinCount > 0 && ` (${joinCount})`}
        </button>

        {onHide && (
          <button
            type="button"
            onClick={onHide}
            aria-label={i18n._(msg`Hide danmu sidebar`)}
            title={i18n._(msg`Hide danmu sidebar`)}
            className="shrink-0 rounded-md p-1 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
          >
            <PanelRightClose className="h-3.5 w-3.5" />
          </button>
        )}
      </div>

      <div
        ref={scrollRef}
        onScroll={handleScroll}
        className="min-h-0 flex-1 overflow-y-auto py-1"
      >
        {entries.length === 0 ? (
          <div className="text-muted-foreground flex h-full items-center justify-center gap-2 text-sm">
            <Gift className="h-4 w-4" />
            {delaySec > 0 ? (
              <Trans>Waiting for danmu to catch up…</Trans>
            ) : (
              <Trans>Waiting for danmu… (stream offline or connecting)</Trans>
            )}
          </div>
        ) : (
          entries.map((entry) => <DanmuRow key={entry.id} entry={entry} />)
        )}
      </div>

      {!stickToBottom && (
        <button
          type="button"
          onClick={() => {
            const el = scrollRef.current;
            if (el) el.scrollTop = el.scrollHeight;
            setStickToBottom(true);
          }}
          className="bg-primary text-primary-foreground mx-auto mb-1 flex items-center gap-1 rounded-full px-3 py-1 text-xs shadow"
        >
          <ArrowDown className="h-3 w-3" />
          <Trans>Back to latest</Trans>
        </button>
      )}
    </div>
  );
}
