import { useQuery } from '@tanstack/react-query';
import { sessionQueryOptions } from '@/api/session';
import { buildWebSocketUrl } from '@/lib/url';
import { LiveDanmuStream as LivePreviewDanmuStream } from '@/modules/sentry-live-preview';

/**
 * App adapter: resolves the session token and full WebSocket URL for the
 * standalone live-preview package's stream component.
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
  const { data: session } = useQuery({
    ...sessionQueryOptions,
    enabled: typeof window !== 'undefined',
  });
  const token = session?.token?.access_token;
  const url = token
    ? buildWebSocketUrl(token, `/parse/danmu/ws?handle=${encodeURIComponent(handle)}`)
    : null;
  return (
    <LivePreviewDanmuStream
      url={url}
      previewKey={previewKey}
      onExpired={onExpired}
    />
  );
}
