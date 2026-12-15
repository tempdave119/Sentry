import { createLazyFileRoute, Link } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import { Trans } from '@lingui/react/macro';
import { msg } from '@lingui/core/macro';
import { useLingui } from '@lingui/react';
import {
  Activity,
  Bell,
  ChevronRight,
  Film,
  HardDrive,
  Plus,
  Radio,
  RefreshCw,
  Video,
} from 'lucide-react';
import { memo, useMemo, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Progress } from '@/components/ui/progress';
import { Skeleton } from '@/components/ui/skeleton';
import { DecoratedCard } from '@/components/shared/decorated-card';
import { QueryError } from '@/components/shared/query-error';
import { StreamerCard } from '@/components/streamers/streamer-card';
import { StreamerAvatar } from '@/components/shared/streamer-avatar';
import { useStreamerMutations } from '@/hooks/use-streamer-mutations';
import { useHydrated } from '@/hooks/use-hydrated';
import { useDownloadStore } from '@/store/downloads';
import { listChannels, listSessions } from '@/server/functions';
import {
  recentSessionsQueryOptions,
  streamerSummaryQueryOptions,
  systemHealthQueryOptions,
} from '@/api/dashboard';
import { queryKeys } from '@/api/query-keys';
import { streamersListQueryOptions } from '@/api/streamers';
import { groupDisksByMountPoint } from '@/components/health/storage-usage-card';
import type { ComponentHealth } from '@/api/schemas/system';
import type { Session } from '@/api/schemas/session';
import type { NotificationChannel } from '@/api/schemas/notifications';
import { formatBytes, formatTimecode } from '@/lib/format';
import {
  formatLocalizedDuration,
  formatShortRelativeTime,
} from '@/lib/datetime';
import { getMediaUrl } from '@/lib/url';
import { CARD_GRID, STAT_GRID } from '@/lib/grid';
import { cn } from '@/lib/utils';

export const Route = createLazyFileRoute('/_authed/_dashboard/dashboard')({
  component: Dashboard,
});

const RECENT_SESSION_LIMIT = 6;
const STREAMER_CARD_LIMIT = 8;

function StatCard({
  title,
  icon,
  iconClass,
  value,
  unit,
  footer,
  badge,
  to,
}: {
  title: string;
  icon: React.ReactNode;
  iconClass?: string;
  value: React.ReactNode;
  unit?: string;
  footer?: React.ReactNode;
  badge?: React.ReactNode;
  to?: string;
}) {
  const body = (
    <DecoratedCard
      hover={to ? 'interactive' : undefined}
      className="flex h-full flex-col gap-2.5 py-4"
    >
      <div className="flex items-center justify-between gap-2 px-4">
        <div className="flex min-w-0 items-center gap-2">
          <div
            className={cn(
              'flex size-6 shrink-0 items-center justify-center rounded-md ring-1 ring-inset ring-black/5 dark:ring-white/5',
              iconClass ?? 'bg-secondary/50 text-secondary-foreground',
            )}
          >
            {icon}
          </div>
          <span className="truncate text-xs font-medium text-muted-foreground">
            {title}
          </span>
        </div>
        {badge}
      </div>
      <div className="flex min-w-0 flex-col gap-1 px-4">
        <div className="flex min-w-0 items-baseline gap-1.5">
          <span className="truncate text-[25px] font-bold leading-none tracking-tight tabular-nums">
            {value}
          </span>
          {unit && (
            <span className="shrink-0 text-xs font-medium text-muted-foreground">
              {unit}
            </span>
          )}
        </div>
        {footer && (
          <div className="truncate text-xs text-muted-foreground tabular-nums">
            {footer}
          </div>
        )}
      </div>
    </DecoratedCard>
  );
  return to ? (
    <Link
      to={to}
      className="block h-full rounded-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      {body}
    </Link>
  ) : (
    body
  );
}

function diskSummary(components: ComponentHealth[]) {
  const disks = components.filter((c) => c.name.startsWith('disk:'));
  const worst = disks.reduce<ComponentHealth | undefined>(
    (acc, candidate) =>
      (candidate.disk?.used_percent ?? -1) > (acc?.disk?.used_percent ?? -1)
        ? candidate
        : acc,
    disks[0],
  );
  const groups = groupDisksByMountPoint(components);
  return { worst, extraDiskCount: Math.max(0, groups.length - 1) };
}

function channelEnabled(channel: NotificationChannel): boolean {
  const settings = channel.settings as Record<string, unknown> | null;
  return settings?.enabled !== false;
}

const STATUS_LABEL: Record<string, string> = {
  Telegram: 'Telegram',
  Email: 'Email',
};

function RecentSessionCard({
  session,
  mounted,
  accessToken,
}: {
  session: Session;
  mounted: boolean;
  accessToken: string | undefined;
}) {
  const { i18n } = useLingui();
  const [failedThumbUrl, setFailedThumbUrl] = useState<string | null>(null);
  const thumbnailUrl = useMemo(
    () => getMediaUrl(session.thumbnail_url, accessToken),
    [session.thumbnail_url, accessToken],
  );
  const showThumbnail = thumbnailUrl != null && failedThumbUrl !== thumbnailUrl;
  const endedAt = session.end_time ?? session.start_time;
  const durationClock =
    session.duration_secs && session.duration_secs > 0
      ? formatTimecode(session.duration_secs)
      : null;

  return (
    <Link
      to="/sessions/$sessionId"
      params={{ sessionId: session.id }}
      className="block h-full rounded-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      <DecoratedCard hover="interactive" className="justify-between gap-4 p-5">
        <div className="min-w-0 space-y-3">
          <div className="flex min-w-0 items-center gap-2.5">
            <StreamerAvatar
              src={session.streamer_avatar}
              name={session.streamer_name}
              className="size-8 shrink-0 border border-border/60"
              fallbackClassName="text-xs font-semibold"
            />
            <span
              className="min-w-0 flex-1 truncate text-sm font-semibold leading-tight text-foreground"
              title={session.streamer_name}
            >
              {session.streamer_name}
            </span>
            <span className="shrink-0 text-xs tabular-nums text-muted-foreground/80">
              {mounted ? formatShortRelativeTime(endedAt, i18n.locale) : '-'}
            </span>
          </div>
          <div className="flex min-w-0 items-center justify-between gap-3">
            <p
              className={cn(
                'min-w-0 flex-1 text-sm leading-snug text-foreground/80 transition-colors group-hover/card:text-primary',
                showThumbnail ? 'line-clamp-2 wrap-break-word' : 'truncate',
              )}
              title={session.title || undefined}
            >
              {session.title || <Trans>Untitled Stream</Trans>}
            </p>
            {showThumbnail && (
              <img
                src={thumbnailUrl}
                alt=""
                aria-hidden="true"
                loading="lazy"
                onError={() => setFailedThumbUrl(thumbnailUrl)}
                className="aspect-video w-16 shrink-0 rounded-md border border-border/50 bg-muted object-cover"
              />
            )}
          </div>
        </div>
        <div className="flex min-w-0 items-center justify-between gap-2 text-xs tabular-nums text-muted-foreground">
          {durationClock && (
            <span className="inline-flex shrink-0 items-center rounded-md bg-secondary/80 px-2 py-0.5 font-mono text-xs font-medium text-secondary-foreground">
              {durationClock}
            </span>
          )}
          <span className="ml-auto truncate">
            {formatBytes(session.total_size_bytes)}
            {session.danmu_count != null && session.danmu_count > 0
              ? ` · ${session.danmu_count} ${i18n._(msg`danmaku`)}`
              : null}
          </span>
        </div>
      </DecoratedCard>
    </Link>
  );
}

const RecentCard = memo(RecentSessionCard);

function Dashboard() {
  const { i18n } = useLingui();
  const mounted = useHydrated();
  const { user } = Route.useRouteContext();
  const accessToken = user?.token?.access_token;
  const { handleDelete, handleToggle } = useStreamerMutations();

  const {
    data: health,
    isLoading: isHealthLoading,
    error: healthError,
    refetch: refetchHealth,
  } = useQuery({ ...systemHealthQueryOptions, refetchInterval: 10000 });

  const { data: streamerSummary } = useQuery({
    ...streamerSummaryQueryOptions,
    refetchInterval: 10000,
  });

  const {
    data: streamersData,
    isLoading: isStreamersLoading,
    error: streamersError,
    refetch: refetchStreamers,
  } = useQuery({
    ...streamersListQueryOptions({ size: 100 }),
    refetchInterval: 10000,
  });

  const { data: channels, isLoading: isChannelsLoading } = useQuery({
    queryKey: queryKeys.notifications.channels(),
    queryFn: () => listChannels(),
    refetchInterval: 60000,
  });

  const { data: recentSessionsData, isLoading: isRecentSessionsLoading } =
    useQuery({ ...recentSessionsQueryOptions, refetchInterval: 30000 });

  const todayStart = useMemo(() => {
    if (!mounted) return null;
    const start = new Date();
    start.setHours(0, 0, 0, 0);
    return start.toISOString();
  }, [mounted]);

  const { data: todayData } = useQuery({
    queryKey: queryKeys.sessions.list({ dashboardToday: todayStart ?? 'ssr' }),
    queryFn: () =>
      listSessions({ data: { limit: 1, from_date: todayStart as string } }),
    enabled: Boolean(todayStart),
    refetchInterval: 30000,
  });

  const recordingCount = useDownloadStore((s) => s.viewsById.size);
  const queuedCount = useDownloadStore((s) => s.queuedByStreamer.size);

  const streamers = useMemo(() => {
    const items = [...(streamersData?.items ?? [])];
    const rank = (state: string) =>
      state === 'LIVE' ? 0 : state === 'DISABLED' ? 2 : 1;
    items.sort((a, b) => rank(a.state) - rank(b.state));
    return items;
  }, [streamersData]);

  const completedSessions = useMemo(
    () =>
      (recentSessionsData?.items ?? [])
        .filter((s): s is Session & { end_time: string } => s.end_time != null)
        .sort(
          (a, b) =>
            new Date(b.end_time).getTime() - new Date(a.end_time).getTime(),
        )
        .slice(0, RECENT_SESSION_LIMIT),
    [recentSessionsData],
  );

  const disk = useMemo(() => diskSummary(health?.components ?? []), [health]);
  const diskInfo = disk.worst?.disk;
  const healthFailing =
    health != null &&
    ['degraded', 'unhealthy'].includes(health.status.toLowerCase());
  const enabledChannels = (channels ?? []).filter(channelEnabled);
  const liveCount = streamerSummary?.live ?? 0;
  const monitoredCount = streamerSummary
    ? Math.max(0, streamerSummary.total - streamerSummary.disabled)
    : 0;

  return (
    <div className="@container space-y-8">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-foreground">
            <Trans context="page title">Watch Desk</Trans>
          </h1>
          <p className="text-sm text-muted-foreground">
            <Trans>Live status, recordings and channels at a glance</Trans>
          </p>
        </div>
        <div className="flex items-center gap-2">
          {healthError && !health && (
            <Button
              variant="outline"
              size="sm"
              onClick={() => void refetchHealth()}
            >
              <RefreshCw className="mr-1.5 h-3.5 w-3.5" />
              <Trans>Retry</Trans>
            </Button>
          )}
          <Button
            variant={healthFailing ? 'destructive' : 'outline'}
            size="sm"
            asChild
          >
            <Link to="/system/health">
              <Activity className="mr-1.5 h-3.5 w-3.5" />
              <Trans>System Health</Trans>
            </Link>
          </Button>
          <Button size="sm" asChild>
            <Link to="/streamers/new">
              <Plus className="mr-1.5 h-4 w-4" />
              <Trans>Add Streamer</Trans>
            </Link>
          </Button>
        </div>
      </div>

      <section className={STAT_GRID}>
        <StatCard
          title={i18n._(msg`Live now`)}
          icon={<Radio className="h-3.5 w-3.5" />}
          iconClass="bg-emerald-500/10 text-emerald-600 dark:text-emerald-400"
          value={liveCount}
          footer={
            <>
              {monitoredCount} {i18n._(msg`Monitored`)}
            </>
          }
          badge={
            liveCount > 0 ? (
              <Badge variant="secondary" className="text-[11px]">
                <span className="mr-1 h-1.5 w-1.5 rounded-full bg-emerald-500" />
                <Trans context="kpi-status">Active</Trans>
              </Badge>
            ) : undefined
          }
          to="/streamers"
        />
        <StatCard
          title={i18n._(msg`Active Recordings`)}
          icon={<Video className="h-3.5 w-3.5" />}
          iconClass="bg-red-500/10 text-red-500"
          value={recordingCount}
          footer={
            queuedCount > 0 ? (
              <>
                {queuedCount} {i18n._(msg`queued`)}
              </>
            ) : (
              i18n._(msg`No queue`)
            )
          }
        />
        <StatCard
          title={i18n._(msg`Today's recordings`)}
          icon={<Film className="h-3.5 w-3.5" />}
          iconClass="bg-violet-500/10 text-violet-600 dark:text-violet-400"
          value={todayData?.total ?? '—'}
          footer={
            recentSessionsData?.total != null ? (
              <>
                {i18n._(msg`Archived`)} {recentSessionsData.total}
              </>
            ) : undefined
          }
          to="/sessions"
        />
        <StatCard
          title={i18n._(msg`Storage`)}
          icon={<HardDrive className="h-3.5 w-3.5" />}
          iconClass="bg-amber-500/10 text-amber-600 dark:text-amber-400"
          value={diskInfo ? `${Math.round(diskInfo.used_percent)}%` : '—'}
          footer={
            diskInfo ? (
              <>
                {formatBytes(diskInfo.available_bytes)} {i18n._(msg`free`)},{' '}
                {formatBytes(diskInfo.total_bytes)}
              </>
            ) : (
              i18n._(msg`Disk usage unavailable`)
            )
          }
          to="/system/health"
        />
      </section>

      <section className="grid gap-4 @3xl:grid-cols-2">
        <DecoratedCard className="gap-3 p-5">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-sm font-semibold">
              <HardDrive className="h-4 w-4 text-amber-600 dark:text-amber-400" />
              <span>{i18n._(msg`Storage channels`)}</span>
            </div>
            <Link
              to="/system/health"
              className="text-xs text-muted-foreground hover:text-foreground"
            >
              <Trans>System Health</Trans>
              <ChevronRight className="ml-0.5 inline h-3 w-3" />
            </Link>
          </div>
          {isHealthLoading && !health ? (
            <Skeleton className="h-10 w-full" />
          ) : diskInfo ? (
            <>
              <Progress value={diskInfo.used_percent} className="h-2" />
              <div className="flex items-center justify-between text-xs text-muted-foreground tabular-nums">
                <span className="truncate font-mono">{diskInfo.path}</span>
                <span className="shrink-0">
                  {formatBytes(diskInfo.used_bytes)} /{' '}
                  {formatBytes(diskInfo.total_bytes)}
                  {disk.extraDiskCount > 0
                    ? ` · +${disk.extraDiskCount}`
                    : null}
                </span>
              </div>
              {health && (
                <p className="text-xs text-muted-foreground">
                  <Trans>Uptime</Trans>{' '}
                  {formatLocalizedDuration(health.uptime_secs, i18n.locale)}
                </p>
              )}
            </>
          ) : (
            <p className="text-sm text-muted-foreground">
              <Trans>No storage probe reported</Trans>
            </p>
          )}
        </DecoratedCard>

        <DecoratedCard className="gap-3 p-5">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-sm font-semibold">
              <Bell className="h-4 w-4 text-sky-600 dark:text-sky-400" />
              <span>{i18n._(msg`Notification channels`)}</span>
            </div>
            <Link
              to="/notifications"
              className="text-xs text-muted-foreground hover:text-foreground"
            >
              <Trans>Manage</Trans>
              <ChevronRight className="ml-0.5 inline h-3 w-3" />
            </Link>
          </div>
          {isChannelsLoading && !channels ? (
            <Skeleton className="h-10 w-full" />
          ) : (channels?.length ?? 0) === 0 ? (
            <p className="text-sm text-muted-foreground">
              <Trans>No notification channel configured</Trans>
            </p>
          ) : (
            <div className="flex flex-wrap items-center gap-2">
              {(channels ?? []).map((channel) => (
                <span
                  key={channel.id}
                  className={cn(
                    'inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs',
                    channelEnabled(channel)
                      ? 'border-emerald-500/20 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400'
                      : 'border-border/60 bg-muted/40 text-muted-foreground',
                  )}
                >
                  <span
                    className={cn(
                      'h-1.5 w-1.5 rounded-full',
                      channelEnabled(channel)
                        ? 'bg-emerald-500'
                        : 'bg-muted-foreground/50',
                    )}
                  />
                  {channel.name} ·{' '}
                  {STATUS_LABEL[channel.channel_type] ?? channel.channel_type}
                </span>
              ))}
              <span className="text-xs text-muted-foreground tabular-nums">
                {enabledChannels.length}/{(channels ?? []).length}{' '}
                {i18n._(msg`enabled`)}
              </span>
            </div>
          )}
        </DecoratedCard>
      </section>

      <section className="space-y-4">
        <div className="flex items-center justify-between gap-4">
          <h2 className="flex items-center gap-3 text-xl font-bold tracking-tight text-foreground">
            <div className="rounded-lg bg-primary/10 p-2 text-primary">
              <Radio className="h-5 w-5" />
            </div>
            <Trans>Streamers</Trans>
          </h2>
          <Button variant="outline" size="sm" asChild>
            <Link to="/streamers">
              <Trans>View All</Trans>
            </Link>
          </Button>
        </div>

        {streamersError && !streamersData ? (
          <QueryError
            title={<Trans>Failed to load streamers</Trans>}
            error={streamersError}
            onRetry={() => void refetchStreamers()}
          />
        ) : isStreamersLoading ? (
          <div className={cn(CARD_GRID, 'gap-4')}>
            {Array.from({ length: 4 }, (_, i) => (
              <Skeleton key={i} className="h-40 w-full rounded-xl" />
            ))}
          </div>
        ) : streamers.length > 0 ? (
          <div className={cn(CARD_GRID, 'gap-4')}>
            {streamers.slice(0, STREAMER_CARD_LIMIT).map((streamer) => (
              <StreamerCard
                key={streamer.id}
                streamer={streamer}
                onDelete={handleDelete}
                onToggle={handleToggle}
              />
            ))}
          </div>
        ) : (
          <div className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-dashed border-border/60 bg-card-surface px-5 py-4">
            <p className="text-sm text-muted-foreground">
              <Trans>
                No streamers yet. Add a Douyin room to start watching.
              </Trans>
            </p>
            <Button size="sm" asChild>
              <Link to="/streamers/new">
                <Plus className="mr-1.5 h-4 w-4" />
                <Trans>Add Streamer</Trans>
              </Link>
            </Button>
          </div>
        )}
      </section>

      <section className="space-y-4">
        <div className="flex items-center justify-between gap-4">
          <h2 className="flex items-center gap-3 text-xl font-bold tracking-tight text-foreground">
            <div className="rounded-lg bg-primary/10 p-2 text-primary">
              <Film className="h-5 w-5" />
            </div>
            <Trans>Recent Recordings</Trans>
          </h2>
          <Button variant="outline" size="sm" asChild>
            <Link to="/sessions">
              <Trans>View All</Trans>
            </Link>
          </Button>
        </div>
        {isRecentSessionsLoading ? (
          <div className={cn(CARD_GRID, 'gap-4')}>
            {Array.from({ length: 3 }, (_, i) => (
              <Skeleton key={i} className="h-32 w-full rounded-xl" />
            ))}
          </div>
        ) : completedSessions.length > 0 ? (
          <div className={cn(CARD_GRID, 'gap-4')}>
            {completedSessions.map((session) => (
              <RecentCard
                key={session.id}
                session={session}
                mounted={mounted}
                accessToken={accessToken}
              />
            ))}
          </div>
        ) : (
          <div className="rounded-xl border border-dashed border-border/60 bg-card-surface px-5 py-4 text-sm text-muted-foreground">
            <Trans>Completed recordings will appear here.</Trans>
          </div>
        )}
      </section>
    </div>
  );
}
