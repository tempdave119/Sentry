import {
  MAX_ENTRIES_PER_STREAMER,
  flushDanmuPreviewNow,
  ingestDanmuPreview,
  resetDanmuPreviewQueue,
  useDanmuPreviewStore,
  type DanmuEntryInput,
} from '../danmu-preview';

function entry(overrides: Partial<DanmuEntryInput> = {}): DanmuEntryInput {
  return {
    streamerId: 's1',
    type: 'chat',
    userId: 'u1',
    username: '观众',
    content: '你好',
    color: null,
    timestampMs: 1_790_000_000_000,
    giftName: '',
    giftCount: 0,
    giftPrice: 0,
    ...overrides,
  };
}

describe('danmu preview store', () => {
  beforeEach(() => {
    resetDanmuPreviewQueue();
    useDanmuPreviewStore.getState().clearAll();
  });

  it('batches ingested entries until the flush interval elapses', () => {
    ingestDanmuPreview(entry());
    expect(
      useDanmuPreviewStore.getState().byStreamer.get('s1'),
    ).toBeUndefined();

    flushDanmuPreviewNow();
    expect(useDanmuPreviewStore.getState().byStreamer.get('s1')).toHaveLength(
      1,
    );
  });

  it('keeps a bounded ring buffer per streamer, dropping the oldest', () => {
    for (let i = 0; i < MAX_ENTRIES_PER_STREAMER + 5; i++) {
      ingestDanmuPreview(entry({ content: `m${i}` }));
    }
    flushDanmuPreviewNow();

    const list = useDanmuPreviewStore.getState().byStreamer.get('s1');
    expect(list).toHaveLength(MAX_ENTRIES_PER_STREAMER);
    expect(list?.[0].content).toBe('m5');
    expect(list?.[list.length - 1].content).toBe(
      `m${MAX_ENTRIES_PER_STREAMER + 4}`,
    );
  });

  it('keeps streams isolated and assigns distinct local ids', () => {
    ingestDanmuPreview(entry({ streamerId: 's1', content: 'a' }));
    ingestDanmuPreview(entry({ streamerId: 's2', content: 'b' }));
    flushDanmuPreviewNow();

    const first = useDanmuPreviewStore.getState().byStreamer.get('s1');
    const second = useDanmuPreviewStore.getState().byStreamer.get('s2');
    expect(first).toHaveLength(1);
    expect(second).toHaveLength(1);
    expect(first?.[0].id).not.toBe(second?.[0].id);
  });

  it('bumps version on each commit and clears one streamer', () => {
    ingestDanmuPreview(entry({ streamerId: 's1' }));
    ingestDanmuPreview(entry({ streamerId: 's2' }));
    flushDanmuPreviewNow();

    const before = useDanmuPreviewStore.getState().version;
    useDanmuPreviewStore.getState().clearStreamer('s1');
    expect(useDanmuPreviewStore.getState().byStreamer.has('s1')).toBe(false);
    expect(useDanmuPreviewStore.getState().byStreamer.has('s2')).toBe(true);
    expect(useDanmuPreviewStore.getState().version).toBe(before + 1);
  });

  it('clearStreamer on an unknown id is a no-op', () => {
    const before = useDanmuPreviewStore.getState().version;
    useDanmuPreviewStore.getState().clearStreamer('nope');
    expect(useDanmuPreviewStore.getState().version).toBe(before);
  });
});
