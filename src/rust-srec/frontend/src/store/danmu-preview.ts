import { create } from 'zustand';

// 实时弹幕预览（/parse/danmu/ws 的 batch 帧）。
//
// 三个刻意的设计取捨，都与"预览不得影响录制"这条硬约束有关：
//
// 1. **100ms 合批提交**：后端按批下发，这里累积到 pending 再统一提交，避免每条
//    消息都触发一次 React 重渲染。
// 2. **环形缓冲（每个直播间 2000 条）**：预览只保留最近若干条，超出丢弃最旧。
//    真值在落盘的 XML 里，内存里没必要留全量。
// 3. **丢消息是允许的**：预览是观察窗口，不是数据源。

export const MAX_ENTRIES_PER_STREAMER = 2000;

/** 合批提交间隔。 */
export const FLUSH_INTERVAL_MS = 100;

export interface DanmuEntry {
  /** 本地递增 id，用作 React key（服务端未下发消息 id）。 */
  id: number;
  streamerId: string;
  /** 稳定 token：chat / gift / super_chat / like / user_join / stats / fans_club / room_info / ... */
  type: string;
  userId: string;
  username: string;
  content: string;
  /** 文字颜色 `0xRRGGBB`，无颜色为 null。 */
  color: number | null;
  timestampMs: number;
  giftName: string;
  giftCount: number;
  giftPrice: number;
}

export type DanmuEntryInput = Omit<DanmuEntry, 'id'>;

interface DanmuPreviewState {
  /** 按直播间分组；每组的长度受 MAX_ENTRIES_PER_STREAMER 限制。 */
  byStreamer: Map<string, DanmuEntry[]>;
  /** 每次提交递增，供组件订阅以触发重渲染。 */
  version: number;
  clearStreamer: (streamerId: string) => void;
  clearAll: () => void;
}

export const useDanmuPreviewStore = create<DanmuPreviewState>((set) => ({
  byStreamer: new Map(),
  version: 0,

  clearStreamer: (streamerId) =>
    set((state) => {
      if (!state.byStreamer.has(streamerId)) return state;
      // 换一个 Map 实例，避免就地 mutate 让订阅者读到旧引用。
      const next = new Map(state.byStreamer);
      next.delete(streamerId);
      return { byStreamer: next, version: state.version + 1 };
    }),

  clearAll: () =>
    set((state) => ({
      byStreamer: new Map(),
      version: state.version + 1,
    })),
}));

// --- 合批写入（store 外部管理，避免进 state 造成额外重渲染） ---

let pending: DanmuEntryInput[] = [];
let nextId = 1;
let flushTimer: ReturnType<typeof setTimeout> | null = null;

function flush(): void {
  flushTimer = null;
  const batch = pending;
  pending = [];
  if (batch.length === 0) return;

  useDanmuPreviewStore.setState((state) => {
    // 就地更新 Map 内容，但返回新的 Map 实例：内容读取方拿到的始终是最新的。
    const byStreamer = new Map(state.byStreamer);
    for (const input of batch) {
      const list = byStreamer.get(input.streamerId) ?? [];
      list.push({ ...input, id: nextId++ });
      if (list.length > MAX_ENTRIES_PER_STREAMER) {
        list.splice(0, list.length - MAX_ENTRIES_PER_STREAMER);
      }
      byStreamer.set(input.streamerId, list);
    }
    return { byStreamer, version: state.version + 1 };
  });
}

/**
 * 记入一条预览弹幕。
 *
 * 同步返回、不阻塞：真正的写入发生在 100ms 后的合批提交里。
 */
export function ingestDanmuPreview(input: DanmuEntryInput): void {
  pending.push(input);
  if (flushTimer === null) {
    flushTimer = setTimeout(flush, FLUSH_INTERVAL_MS);
  }
}

/** 仅供测试：立刻提交挂起的弹幕，避免等待定时器。 */
export function flushDanmuPreviewNow(): void {
  if (flushTimer !== null) {
    clearTimeout(flushTimer);
    flushTimer = null;
  }
  flush();
}

/** 仅供测试：清空挂起队列与计时器。 */
export function resetDanmuPreviewQueue(): void {
  if (flushTimer !== null) {
    clearTimeout(flushTimer);
    flushTimer = null;
  }
  pending = [];
  nextId = 1;
}
