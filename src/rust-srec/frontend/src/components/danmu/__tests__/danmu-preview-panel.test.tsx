import { fireEvent, render, screen } from '@testing-library/react';
import { setupI18n } from '@lingui/core';
import { I18nProvider } from '@lingui/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { DanmuPreviewPanel, isDue } from '../danmu-preview-panel';
import {
  flushDanmuPreviewNow,
  ingestDanmuPreview,
  resetDanmuPreviewQueue,
  useDanmuPreviewStore,
  type DanmuEntry,
  type DanmuEntryInput,
} from '@/store/danmu-preview';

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

const i18n = setupI18n({ locale: 'zh-CN', messages: { 'zh-CN': {} } });

function renderPanel(props: Partial<Parameters<typeof DanmuPreviewPanel>[0]>) {
  return render(
    <I18nProvider i18n={i18n}>
      <DanmuPreviewPanel {...props} />
    </I18nProvider>,
  );
}

describe('DanmuPreviewPanel', () => {
  beforeEach(() => {
    resetDanmuPreviewQueue();
    useDanmuPreviewStore.getState().clearAll();
  });

  it('shows every room when no streamer is bound', () => {
    ingestDanmuPreview(entry({ streamerId: 's1', content: '甲房间的弹幕' }));
    ingestDanmuPreview(entry({ streamerId: 's2', content: '乙房间的弹幕' }));
    flushDanmuPreviewNow();

    renderPanel({});

    expect(screen.getByText('甲房间的弹幕')).toBeInTheDocument();
    expect(screen.getByText('乙房间的弹幕')).toBeInTheDocument();
  });

  it('shows only the bound streamer and its name when one is given', () => {
    ingestDanmuPreview(entry({ streamerId: 's1', content: '甲房间的弹幕' }));
    ingestDanmuPreview(entry({ streamerId: 's2', content: '乙房间的弹幕' }));
    flushDanmuPreviewNow();

    renderPanel({ streamerId: 's2', streamerNames: { s2: '乙' } });

    expect(screen.getByText('乙房间的弹幕')).toBeInTheDocument();
    expect(screen.queryByText('甲房间的弹幕')).not.toBeInTheDocument();
    expect(screen.getByText('乙')).toBeInTheDocument();
  });

  it('invokes onHide from the header toggle', () => {
    const onHide = vi.fn();
    renderPanel({ streamerId: 's1', onHide });
    fireEvent.click(screen.getByRole('button', { name: 'Hide danmu sidebar' }));
    expect(onHide).toHaveBeenCalledOnce();
  });

  it('hides join messages by default and shows gift names with counts and prices', () => {
    ingestDanmuPreview(entry({ type: 'user_join', content: '进场了' }));
    ingestDanmuPreview(
      entry({
        type: 'gift',
        username: '送礼人',
        content: '小心心 x2 (5抖币)',
        giftName: '小心心',
        giftCount: 2,
        giftPrice: 5,
      }),
    );
    flushDanmuPreviewNow();

    renderPanel({ streamerId: 's1' });

    expect(screen.queryByText('进场了')).not.toBeInTheDocument();
    expect(screen.getByText('送礼人')).toBeInTheDocument();
    expect(screen.getByText(/小心心 x2/)).toBeInTheDocument();
  });
});

describe('isDue (delay alignment)', () => {
  const at = (timestampMs: number): DanmuEntry => ({
    ...entry({ timestampMs }),
    id: 1,
  });

  it('shows everything when no delay is configured', () => {
    expect(isDue(at(1_000), 0, 0)).toBe(true);
  });

  it('withholds an entry until the delay has elapsed', () => {
    const delay = 5;
    const now = 10_000;
    expect(isDue(at(now), now, delay)).toBe(false);
    expect(isDue(at(now - delay * 1000), now, delay)).toBe(true);
    expect(isDue(at(now - delay * 1000 - 1), now, delay)).toBe(true);
  });
});
