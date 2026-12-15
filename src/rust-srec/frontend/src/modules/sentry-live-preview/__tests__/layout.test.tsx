import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  LiveOverlayFeed,
  LIVE_PREVIEW_LABELS_EN,
  LivePreviewLayout,
  PreviewActionBar,
} from '../src';
import {
  flushDanmuPreviewNow,
  ingestDanmuPreview,
  resetDanmuPreviewQueue,
  useDanmuPreviewStore,
  type DanmuEntryInput,
} from '../src/store';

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

describe('LivePreviewLayout', () => {
  it('renders toolbar, video and danmu, and collapses/reopens via the side rail', () => {
    render(
      <LivePreviewLayout
        labels={LIVE_PREVIEW_LABELS_EN}
        toolbar={<div>toolbar</div>}
        video={<div>video-surface</div>}
        danmu={({ hide }) => (
          <button type="button" onClick={hide}>
            danmu-surface
          </button>
        )}
      />,
    );
    expect(screen.getByText('toolbar')).toBeInTheDocument();
    expect(screen.getByText('video-surface')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'danmu-surface' }));
    expect(screen.queryByText('danmu-surface')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Show danmu sidebar' }));
    expect(screen.getByText('danmu-surface')).toBeInTheDocument();
  });
});

describe('PreviewActionBar', () => {
  it('offers joining monitoring when unmonitored', () => {
    const onAdd = vi.fn();
    render(
      <PreviewActionBar
        labels={LIVE_PREVIEW_LABELS_EN}
        monitored={false}
        recording={false}
        onAddToMonitoring={onAdd}
        onRemoveFromMonitoring={() => {}}
        onStartRecording={() => {}}
        onStopRecording={() => {}}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Add to monitoring' }));
    expect(onAdd).toHaveBeenCalledOnce();
  });

  it('shows recording controls and calls the matching handler', () => {
    const onStop = vi.fn();
    const onRemove = vi.fn();
    render(
      <PreviewActionBar
        labels={LIVE_PREVIEW_LABELS_EN}
        streamerName="Alice"
        monitored
        recording
        onAddToMonitoring={() => {}}
        onRemoveFromMonitoring={onRemove}
        onStartRecording={() => {}}
        onStopRecording={onStop}
      />,
    );
    expect(screen.getByText('Monitoring · Alice')).toBeInTheDocument();
    expect(screen.getByText('Recording')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Stop recording' }));
    expect(onStop).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole('button', { name: 'Unmonitor' }));
    expect(onRemove).toHaveBeenCalledOnce();
  });
});

describe('LiveOverlayFeed', () => {
  beforeEach(() => {
    resetDanmuPreviewQueue();
    useDanmuPreviewStore.getState().clearAll();
  });

  it('does not replay the backlog on mount and forwards new chat/super chats only', () => {
    ingestDanmuPreview(entry({ content: 'old' }));
    flushDanmuPreviewNow();
    const onItems = vi.fn();
    render(<LiveOverlayFeed previewKey="s1" onItems={onItems} />);
    expect(onItems).not.toHaveBeenCalled();

    act(() => {
      ingestDanmuPreview(entry({ type: 'chat', content: 'hello' }));
      ingestDanmuPreview(
        entry({ type: 'super_chat', content: 'thanks', color: 0xff8800 }),
      );
      ingestDanmuPreview(entry({ type: 'gift', content: 'rocket x1' }));
      flushDanmuPreviewNow();
    });

    expect(onItems).toHaveBeenCalledExactlyOnceWith([
      { text: 'hello', color: null, kind: 'chat', user: '观众' },
      { text: 'thanks', color: 0xff8800, kind: 'superchat', user: '观众' },
    ]);
  });
});
