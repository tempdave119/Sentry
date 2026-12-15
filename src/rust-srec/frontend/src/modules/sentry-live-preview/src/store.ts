import { useSyncExternalStore } from 'react';
import type { DanmuEntry, DanmuEntryInput } from './types';
export type { DanmuEntry, DanmuEntryInput } from './types';

// 实时弹幕预览 store。
//
// 三个刻意的设计取舍，都与"预览不得影响录制"这条硬约束有关：
// 1. 100ms 合批提交：避免每条弹幕触发一次 React 重渲染。
// 2. 环形缓冲（每路 2000 条）：预览只保留最近若干条，真值在录制落盘里。
// 3. 丢消息是允许的：预览是观察窗口，不是数据源。

export const MAX_ENTRIES_PER_STREAMER = 2000;
export const FLUSH_INTERVAL_MS = 100;

export interface DanmuPreviewState {
  /** Grouped by preview key (streamer / room); bounded by MAX_ENTRIES_PER_STREAMER. */
  byStreamer: Map<string, DanmuEntry[]>;
  /** Incremented on every commit so subscribers re-render. */
  version: number;
  clearStreamer: (streamerId: string) => void;
  clearAll: () => void;
}

type Listener = () => void;
const listeners = new Set<Listener>();

function createState(
  byStreamer: Map<string, DanmuEntry[]>,
  version: number,
): DanmuPreviewState {
  return {
    byStreamer,
    version,
    clearStreamer: (streamerId) => {
      if (!state.byStreamer.has(streamerId)) return;
      const next = new Map(state.byStreamer);
      next.delete(streamerId);
      publish({ ...state, byStreamer: next, version: state.version + 1 });
    },
    clearAll: () => {
      publish({
        ...state,
        byStreamer: new Map(),
        version: state.version + 1,
      });
    },
  };
}

let state: DanmuPreviewState = createState(new Map(), 0);

function publish(next: DanmuPreviewState): void {
  state = next;
  for (const listener of listeners) listener();
}

function subscribe(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function getState(): DanmuPreviewState {
  return state;
}

/** Subscribe to the preview store; pass a selector such as `(s) => s.version`. */
export function useDanmuPreviewStore<T>(
  selector: (state: DanmuPreviewState) => T,
): T {
  return useSyncExternalStore(
    subscribe,
    () => selector(state),
    () => selector(state),
  );
}
useDanmuPreviewStore.getState = getState;

// --- 合批写入（store 外部管理，避免进 state 造成额外重渲染） ---

let pending: DanmuEntryInput[] = [];
let nextId = 1;
let flushTimer: ReturnType<typeof setTimeout> | null = null;

function flush(): void {
  flushTimer = null;
  const batch = pending;
  pending = [];
  if (batch.length === 0) return;

  const byStreamer = new Map(state.byStreamer);
  for (const input of batch) {
    // 就地更新列表内容，但 Map 本身换新实例，读取方始终拿到最新引用。
    const list = byStreamer.get(input.streamerId) ?? [];
    list.push({ ...input, id: nextId++ });
    if (list.length > MAX_ENTRIES_PER_STREAMER) {
      list.splice(0, list.length - MAX_ENTRIES_PER_STREAMER);
    }
    byStreamer.set(input.streamerId, list);
  }
  publish({ ...state, byStreamer, version: state.version + 1 });
}

/** Queue one preview entry; it is committed to the store after the 100ms batch window. */
export function ingestDanmuPreview(input: DanmuEntryInput): void {
  pending.push(input);
  if (flushTimer === null) {
    flushTimer = setTimeout(flush, FLUSH_INTERVAL_MS);
  }
}

/** Test helper: commit queued entries immediately. */
export function flushDanmuPreviewNow(): void {
  if (flushTimer !== null) {
    clearTimeout(flushTimer);
    flushTimer = null;
  }
  flush();
}

/** Test helper: clear the queue, timer and id counter. */
export function resetDanmuPreviewQueue(): void {
  if (flushTimer !== null) {
    clearTimeout(flushTimer);
    flushTimer = null;
  }
  pending = [];
  nextId = 1;
}

/** Clear every room's entries (keeps subscribers notified). */
export function clearAllDanmuPreview(): void {
  state.clearAll();
}
