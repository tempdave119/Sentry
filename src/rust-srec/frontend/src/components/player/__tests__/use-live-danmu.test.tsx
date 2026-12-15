import { QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, render } from '@testing-library/react';
import { sessionQueryOptions } from '@/api/session';
import { useLiveDanmu, type LiveDanmuEntry } from '../use-live-danmu';
import { MockWebSocket } from '@/test/mock-websocket';
import { newQueryClient } from '@/test/render';
import { testSession } from '@/test/session';

vi.mock('@/server/functions/auth', () => ({ checkAuthFn: vi.fn() }));

function Harness({
  handle,
  onEntries,
  onExpired,
}: {
  handle: string;
  onEntries: (entries: LiveDanmuEntry[]) => void;
  onExpired: () => void;
}) {
  useLiveDanmu(handle, onEntries, onExpired);
  return null;
}

function renderWithSession(handle: string) {
  const queryClient = newQueryClient();
  queryClient.setQueryData(
    sessionQueryOptions.queryKey,
    testSession({ accessToken: 'token' }),
  );
  const onEntries = vi.fn();
  const onExpired = vi.fn();
  const view = render(
    <QueryClientProvider client={queryClient}>
      <Harness handle={handle} onEntries={onEntries} onExpired={onExpired} />
    </QueryClientProvider>,
  );
  const rerender = (next: string) =>
    view.rerender(
      <QueryClientProvider client={queryClient}>
        <Harness handle={next} onEntries={onEntries} onExpired={onExpired} />
      </QueryClientProvider>,
    );
  return { onEntries, onExpired, rerender };
}

describe('useLiveDanmu', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    MockWebSocket.instances = [];
    vi.stubGlobal('WebSocket', MockWebSocket);
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('passes on valid entries of every type and skips malformed frames', () => {
    const { onEntries } = renderWithSession('h1');
    const [socket] = MockWebSocket.instances;
    expect(socket.url).toMatch(/\/parse\/danmu\/ws\?handle=h1&token=token$/);

    const entry = {
      type: 'gift',
      user_id: 'u1',
      username: 'a',
      content: '小心心 x1',
      color: null,
      timestamp_ms: 1_790_000_000_000,
      gift_name: '小心心',
      gift_count: 1,
      gift_price: 5,
    };
    act(() => {
      for (const data of [
        'not json',
        JSON.stringify({ type: 'unknown', items: [entry] }),
        JSON.stringify({ type: 'batch', items: [entry, { type: 'chat' }] }),
      ]) {
        socket.onmessage?.(new MessageEvent('message', { data }));
      }
    });

    expect(onEntries).toHaveBeenCalledExactlyOnceWith([entry]);
  });

  it('asks for a renewed handle when it expires and connects with it', () => {
    const { onExpired, rerender } = renderWithSession('h1');
    act(() => MockWebSocket.instances[0].emitClose(4404));
    act(() => {
      vi.advanceTimersByTime(30_000);
    });
    expect(onExpired).toHaveBeenCalledOnce();
    expect(MockWebSocket.instances).toHaveLength(1);

    rerender('h2');
    expect(MockWebSocket.instances).toHaveLength(2);
    expect(MockWebSocket.instances[1].url).toContain('handle=h2');
  });

  it('retries a full server slowly and any other drop promptly', () => {
    renderWithSession('h1');
    act(() => MockWebSocket.instances[0].emitClose(4429));
    act(() => {
      vi.advanceTimersByTime(14_000);
    });
    expect(MockWebSocket.instances).toHaveLength(1);
    act(() => {
      vi.advanceTimersByTime(1_000);
    });
    expect(MockWebSocket.instances).toHaveLength(2);

    act(() => MockWebSocket.instances[1].emitClose(1006));
    act(() => {
      vi.advanceTimersByTime(2_000);
    });
    expect(MockWebSocket.instances).toHaveLength(3);
  });
});
