import { createLazyFileRoute } from '@tanstack/react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { msg } from '@lingui/core/macro';
import { Trans } from '@lingui/react/macro';
import { useLingui } from '@lingui/react';
import { toast } from 'sonner';
import { Check, Clock, Radio } from 'lucide-react';
import { useState } from 'react';

import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { Badge } from '@/components/ui/badge';
import {
  getLiveLogSummary,
  listLiveLogConfigs,
  listLiveLogSessions,
  saveLiveLogConfig,
} from '@/server/functions/liveHours';
import { listStreamers } from '@/server/functions/streamers';
import { formatLiveDuration } from '@/lib/live-hours';

export const Route = createLazyFileRoute('/_authed/_dashboard/live-hours/')({
  component: LiveHoursPage,
});

function formatTimestamp(
  ms: number | null | undefined,
  locale: string,
): string {
  if (ms === null || ms === undefined) return '—';
  return new Intl.DateTimeFormat(locale, {
    dateStyle: 'medium',
    timeStyle: 'medium',
  }).format(new Date(ms));
}

type ConfigDraft = {
  enabled: boolean;
  online_poll_windows: string;
  online_fallback_interval_secs: string;
  offline_poll_interval_secs: string;
  notify_enabled: boolean;
};

function draftFromConfig(config: {
  enabled: boolean;
  online_poll_windows: string | null;
  online_fallback_interval_secs: number;
  offline_poll_interval_secs: number;
  notify_enabled: boolean;
}): ConfigDraft {
  return {
    enabled: config.enabled,
    online_poll_windows: config.online_poll_windows ?? '',
    online_fallback_interval_secs: String(config.online_fallback_interval_secs),
    offline_poll_interval_secs: String(config.offline_poll_interval_secs),
    notify_enabled: config.notify_enabled,
  };
}

function LiveHoursPage() {
  const { i18n } = useLingui();
  const navigate = Route.useNavigate();
  const queryClient = useQueryClient();
  const { streamer_id: selectedStreamer } = Route.useSearch();
  const filter = selectedStreamer || 'all';
  const [drafts, setDrafts] = useState<Record<string, ConfigDraft>>({});

  const streamersQuery = useQuery({
    queryKey: ['streamers', 'live-hours'],
    queryFn: () => listStreamers({ data: { limit: 100 } }),
    staleTime: 30_000,
  });
  const configsQuery = useQuery({
    queryKey: ['live-hours', 'configs'],
    queryFn: () => listLiveLogConfigs(),
    refetchInterval: 15_000,
  });
  const sessionsQuery = useQuery({
    queryKey: ['live-hours', 'sessions', filter],
    queryFn: () =>
      listLiveLogSessions({
        data:
          filter === 'all'
            ? { limit: 100 }
            : { streamer_id: filter, limit: 100 },
      }),
    refetchInterval: 15_000,
  });
  const summaryQuery = useQuery({
    queryKey: ['live-hours', 'summary', filter],
    queryFn: () =>
      getLiveLogSummary({
        data: filter === 'all' ? {} : { streamer_id: filter },
      }),
    refetchInterval: 15_000,
  });

  const saveMutation = useMutation({
    mutationFn: saveLiveLogConfig,
    onSuccess: (_result, variables) => {
      const streamerId = variables.data.streamerId;
      setDrafts((prev) => {
        const next = { ...prev };
        delete next[streamerId];
        return next;
      });
      toast.success(i18n._(msg`Saved`));
      void queryClient.invalidateQueries({
        queryKey: ['live-hours', 'configs'],
      });
    },
    onError: (error: Error) => {
      toast.error(error.message || i18n._(msg`Save failed`));
    },
  });

  const streamers = streamersQuery.data?.items ?? [];
  const configs = configsQuery.data ?? [];
  const sessions = sessionsQuery.data ?? [];
  const summary = summaryQuery.data;

  const updateDraft = (
    streamerId: string,
    patch: Partial<ConfigDraft>,
    base: ConfigDraft,
  ) => {
    setDrafts((prev) => ({
      ...prev,
      [streamerId]: { ...(prev[streamerId] ?? base), ...patch },
    }));
  };

  return (
    <div className="mx-auto flex w-full max-w-6xl flex-col gap-6 p-4 sm:p-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-xl font-medium tracking-tight">
            <Trans>Live Hours</Trans>
          </h1>
          <p className="mt-1 text-sm text-muted-foreground">
            <Trans>
              Online and offline timestamps only. No video is recorded.
            </Trans>
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Label
            htmlFor="live-hours-streamer"
            className="text-sm text-muted-foreground"
          >
            <Trans>Streamer</Trans>
          </Label>
          <Select
            value={filter}
            onValueChange={(value) =>
              void navigate({
                search: value === 'all' ? {} : { streamer_id: value },
              })
            }
          >
            <SelectTrigger id="live-hours-streamer" className="h-9 w-48">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">
                <Trans>All streamers</Trans>
              </SelectItem>
              {streamers.map((streamer) => (
                <SelectItem key={streamer.id} value={streamer.id}>
                  {streamer.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <Card>
          <CardContent className="p-4">
            <div className="text-sm text-muted-foreground">
              <Trans>This week</Trans>
            </div>
            <div
              className="mt-1 text-2xl font-medium tabular-nums"
              style={{ fontVariantNumeric: 'tabular-nums' }}
            >
              {formatLiveDuration(summary?.week_secs, i18n.locale)}
            </div>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-4">
            <div className="text-sm text-muted-foreground">
              <Trans>This month</Trans>
            </div>
            <div className="mt-1 text-2xl font-medium tabular-nums">
              {formatLiveDuration(summary?.month_secs, i18n.locale)}
            </div>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-4">
            <div className="text-sm text-muted-foreground">
              <Trans>Live now</Trans>
            </div>
            <div className="mt-1 flex items-center gap-2 text-2xl font-medium tabular-nums">
              <Radio
                className="h-4 w-4 text-muted-foreground"
                aria-hidden="true"
              />
              {summary?.active_count ?? 0}
            </div>
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="flex items-center gap-2 text-base font-medium">
            <Clock className="h-4 w-4" aria-hidden="true" />
            <Trans>Time records</Trans>
          </CardTitle>
        </CardHeader>
        <CardContent className="px-0">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>
                  <Trans>Streamer</Trans>
                </TableHead>
                <TableHead>
                  <Trans>Online at</Trans>
                </TableHead>
                <TableHead>
                  <Trans>Offline at</Trans>
                </TableHead>
                <TableHead className="text-right">
                  <Trans>Duration</Trans>
                </TableHead>
                <TableHead className="text-right">
                  <Trans>Status</Trans>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {sessions.length === 0 ? (
                <TableRow>
                  <TableCell
                    colSpan={5}
                    className="py-8 text-center text-sm text-muted-foreground"
                  >
                    <Trans>
                      No live time records yet. Enable a streamer below to
                      start.
                    </Trans>
                  </TableCell>
                </TableRow>
              ) : (
                sessions.map((session) => (
                  <TableRow key={session.id}>
                    <TableCell className="min-w-0 truncate font-medium">
                      {session.streamer_name}
                    </TableCell>
                    <TableCell className="whitespace-nowrap tabular-nums">
                      {formatTimestamp(session.online_at, i18n.locale)}
                    </TableCell>
                    <TableCell className="whitespace-nowrap tabular-nums">
                      {formatTimestamp(session.offline_at, i18n.locale)}
                    </TableCell>
                    <TableCell className="whitespace-nowrap text-right tabular-nums">
                      {formatLiveDuration(session.duration_secs, i18n.locale)}
                    </TableCell>
                    <TableCell className="text-right">
                      {session.offline_at === null ? (
                        <Badge variant="outline">
                          <Trans>Live</Trans>
                        </Badge>
                      ) : (
                        <span className="text-sm text-muted-foreground">
                          <Trans>Ended</Trans>
                        </span>
                      )}
                    </TableCell>
                  </TableRow>
                ))
              )}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-base font-medium">
            <Trans>Per-streamer polling</Trans>
          </CardTitle>
        </CardHeader>
        <CardContent className="flex flex-col gap-3">
          {streamers.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              <Trans>Add a streamer first.</Trans>
            </p>
          ) : (
            streamers.map((streamer) => {
              const config = configs.find((c) => c.streamer_id === streamer.id);
              const baseDraft: ConfigDraft = config
                ? draftFromConfig(config)
                : {
                    enabled: false,
                    online_poll_windows: '',
                    online_fallback_interval_secs: '900',
                    offline_poll_interval_secs: '900',
                    notify_enabled: true,
                  };
              const draft = drafts[streamer.id] ?? baseDraft;
              const dirty = JSON.stringify(draft) !== JSON.stringify(baseDraft);
              return (
                <div
                  key={streamer.id}
                  className="flex flex-col gap-3 rounded-lg border p-3 lg:flex-row lg:items-end"
                >
                  <div className="flex min-w-0 flex-1 items-center gap-3 lg:pb-2">
                    <Switch
                      id={`lh-enable-${streamer.id}`}
                      checked={draft.enabled}
                      onCheckedChange={(checked) =>
                        updateDraft(
                          streamer.id,
                          { enabled: checked },
                          baseDraft,
                        )
                      }
                    />
                    <Label
                      htmlFor={`lh-enable-${streamer.id}`}
                      className="min-w-0 truncate font-medium"
                    >
                      {streamer.name}
                    </Label>
                  </div>
                  <div className="grid flex-1 grid-cols-1 gap-3 sm:grid-cols-3">
                    <div className="flex flex-col gap-1">
                      <Label
                        htmlFor={`lh-windows-${streamer.id}`}
                        className="text-xs text-muted-foreground"
                      >
                        <Trans>Online windows</Trans>
                      </Label>
                      <Input
                        id={`lh-windows-${streamer.id}`}
                        value={draft.online_poll_windows}
                        onChange={(e) =>
                          updateDraft(
                            streamer.id,
                            { online_poll_windows: e.target.value },
                            baseDraft,
                          )
                        }
                        placeholder="00:00-09:00=900, 09:00-24:00=300…"
                        autoComplete="off"
                        className="h-8 text-sm tabular-nums"
                      />
                    </div>
                    <div className="flex flex-col gap-1">
                      <Label
                        htmlFor={`lh-online-${streamer.id}`}
                        className="text-xs text-muted-foreground"
                      >
                        <Trans>Online fallback (s)</Trans>
                      </Label>
                      <Input
                        id={`lh-online-${streamer.id}`}
                        type="number"
                        min={60}
                        inputMode="numeric"
                        value={draft.online_fallback_interval_secs}
                        onChange={(e) =>
                          updateDraft(
                            streamer.id,
                            { online_fallback_interval_secs: e.target.value },
                            baseDraft,
                          )
                        }
                        autoComplete="off"
                        className="h-8 text-sm tabular-nums"
                      />
                    </div>
                    <div className="flex flex-col gap-1">
                      <Label
                        htmlFor={`lh-offline-${streamer.id}`}
                        className="text-xs text-muted-foreground"
                      >
                        <Trans>Offline interval (s)</Trans>
                      </Label>
                      <Input
                        id={`lh-offline-${streamer.id}`}
                        type="number"
                        min={60}
                        inputMode="numeric"
                        value={draft.offline_poll_interval_secs}
                        onChange={(e) =>
                          updateDraft(
                            streamer.id,
                            { offline_poll_interval_secs: e.target.value },
                            baseDraft,
                          )
                        }
                        autoComplete="off"
                        className="h-8 text-sm tabular-nums"
                      />
                    </div>
                  </div>
                  <div className="flex items-center gap-3 lg:pb-1">
                    <div className="flex items-center gap-2">
                      <Switch
                        id={`lh-notify-${streamer.id}`}
                        checked={draft.notify_enabled}
                        onCheckedChange={(checked) =>
                          updateDraft(
                            streamer.id,
                            { notify_enabled: checked },
                            baseDraft,
                          )
                        }
                      />
                      <Label
                        htmlFor={`lh-notify-${streamer.id}`}
                        className="text-xs text-muted-foreground"
                      >
                        <Trans>Notify</Trans>
                      </Label>
                    </div>
                    <Button
                      size="sm"
                      disabled={!dirty || saveMutation.isPending}
                      onClick={() =>
                        saveMutation.mutate({
                          data: {
                            streamerId: streamer.id,
                            data: {
                              enabled: draft.enabled,
                              online_poll_windows:
                                draft.online_poll_windows.trim() || null,
                              online_fallback_interval_secs: Number(
                                draft.online_fallback_interval_secs,
                              ),
                              offline_poll_interval_secs: Number(
                                draft.offline_poll_interval_secs,
                              ),
                              notify_enabled: draft.notify_enabled,
                            },
                          },
                        })
                      }
                    >
                      <Check className="h-3.5 w-3.5" aria-hidden="true" />
                      <Trans>Save</Trans>
                    </Button>
                  </div>
                </div>
              );
            })
          )}
        </CardContent>
      </Card>
    </div>
  );
}
