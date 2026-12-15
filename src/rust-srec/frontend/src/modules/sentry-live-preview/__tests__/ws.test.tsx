import { act, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  parseLiveDanmuFrame,
  useLiveDanmuSocket,
  type UseLiveDanmuSocketOptions,
} from '../src/use-live-danmu-socket';

class FakeWebSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  static instances: FakeWebSocket[] = [];
  readyState = FakeWebSocket.CONNECTING;
  onopen: ((event: Event) => void) | null = null;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onclose: ((event: CloseEvent) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
  constructor(public readonly url: string) {
    FakeWebSocket.instances.push(this);
  }
  open() {
    this.readyState = FakeWebSocket.OPEN;
    this.onopen?.(new Event('open'));
  }
  message(data: string) {
    this.onmessage?.(new MessageEvent('message', { data }));
  }
  close() {
    this.readyState = FakeWebSocket.CLOSED;
  }
  emitClose(code: number) {
    this.readyState = FakeWebSocket.CLOSED;
    this.onclose?.(new CloseEvent('close', { code }));
  }
}

const validEntry = {
  type: 'chat',
  user_id: 'u1',
  username: 'alice',
  content: 'hi',
  color: 0xff0000,
  timestamp_ms: 1_790_000_000_000,
  gift_name: '',
  gift_count: 0,
  gift_price: 0,
};

function Harness(props: UseLiveDanmuSocketOptions) {
  useLiveDanmuSocket(props);
  return null;
}

function renderSocket(url = 'ws://example/danmu') {
  const onEntries = vi.fn();
  const onExpired = vi.fn();
  const view = render(
    <Harness
      url={url}
      onEntries={onEntries}
      onExpired={onExpired}
      WebSocketImpl={FakeWebSocket as unknown as typeof WebSocket}
    />,
  );
  return { onEntries, onExpired, view };
}

describe('useLiveDanmuSocket', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    FakeWebSocket.instances = [];
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('parses valid batch items and skips malformed frames', () => {
    expect(parseLiveDanmuFrame('not json')).toEqual([]);
    expect(
      parseLiveDanmuFrame(
        JSON.stringify({ type: 'other', items: [validEntry] }),
      ),
    ).toEqual([]);
    expect(
      parseLiveDanmuFrame(
        JSON.stringify({
          type: 'batch',
          items: [validEntry, { type: 'chat' }],
        }),
      ),
    ).toEqual([validEntry]);

    const { onEntries } = renderSocket();
    const [socket] = FakeWebSocket.instances;
    expect(socket.url).toBe('ws://example/danmu');
    act(() => {
      socket.message(
        JSON.stringify({
          type: 'batch',
          items: [validEntry, { type: 'chat' }],
        }),
      );
    });
    expect(onEntries).toHaveBeenCalledExactlyOnceWith([validEntry]);
  });

  it('calls onExpired on 4404 and stops retrying', () => {
    const { onExpired } = renderSocket();
    expect(FakeWebSocket.instances).toHaveLength(1);
    act(() => FakeWebSocket.instances[0].emitClose(4404));
    expect(onExpired).toHaveBeenCalledOnce();
    act(() => {
      vi.advanceTimersByTime(60_000);
    });
    expect(FakeWebSocket.instances).toHaveLength(1);
  });

  it('stops on 4422', () => {
    const { view } = renderSocket();
    act(() => FakeWebSocket.instances[0].emitClose(4422));
    act(() => {
      vi.advanceTimersByTime(60_000);
    });
    expect(FakeWebSocket.instances).toHaveLength(1);
    view.unmount();
  });

  it('retries 4429 slowly and other drops with backoff', () => {
    const { view } = renderSocket();
    act(() => FakeWebSocket.instances[0].emitClose(4429));
    act(() => {
      vi.advanceTimersByTime(14_000);
    });
    expect(FakeWebSocket.instances).toHaveLength(1);
    act(() => {
      vi.advanceTimersByTime(1_000);
    });
    expect(FakeWebSocket.instances).toHaveLength(2);
    act(() => FakeWebSocket.instances[1].open());
    act(() => FakeWebSocket.instances[1].emitClose(1006));
    act(() => {
      vi.advanceTimersByTime(1_000);
    });
    expect(FakeWebSocket.instances).toHaveLength(3);
    view.unmount();
  });
});
