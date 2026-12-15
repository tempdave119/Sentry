import { Badge } from '@/components/ui/badge';
import { BackLink } from '@/components/shared/detail-page';
import { Trans } from '@lingui/react/macro';
import { msg } from '@lingui/core/macro';
import { useLingui } from '@lingui/react';

interface SessionHeaderProps {
  session: {
    id: string;
    title?: string | null;
    end_time?: string | null;
    streamer_name?: string | null;
  };
}

export function SessionHeader({ session }: SessionHeaderProps) {
  const { i18n } = useLingui();
  const isLive = !session.end_time;

  return (
    <div className="mb-6 flex flex-col gap-3">
      <BackLink to="/sessions" label={<Trans>Back to recordings</Trans>} />
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="min-w-0 truncate text-2xl font-bold tracking-tight text-foreground">
          {session.title || (
            <Trans context="recording detail">Recording details</Trans>
          )}
        </h1>
        <Badge variant={isLive ? 'destructive' : 'secondary'}>
          {isLive ? i18n._(msg`LIVE`) : i18n._(msg`Finished`)}
        </Badge>
      </div>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
        {session.streamer_name && (
          <span className="font-medium text-foreground/80">
            {session.streamer_name}
          </span>
        )}
        <span className="font-mono">ID: {session.id}</span>
      </div>
    </div>
  );
}
