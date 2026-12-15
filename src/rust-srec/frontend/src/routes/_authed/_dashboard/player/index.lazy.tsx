import { createLazyFileRoute, useNavigate } from '@tanstack/react-router';
import React, {
  useState,
  useEffect,
  useRef,
  useMemo,
  Suspense,
  useCallback,
} from 'react';
import { createPortal } from 'react-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  createDirectDownload,
  createStreamer,
  listStreamers,
  parseUrl,
  parseUrlBatch,
  startStreamerRecording,
  stopStreamerRecording,
  updateStreamer,
} from '@/server/functions';
import { queryKeys } from '@/api/query-keys';
import { renewPlayback } from '@/server/functions/parse';
import { invalidateDirectDownloadQueries } from '@/api/direct-downloads';
import type {
  DirectStreamFormat,
  ParseUrlResponse,
  Streamer,
} from '@/api/schemas';
import { errorMessage } from '@/lib/api-error';
import { mergeHeadersCaseInsensitive } from '@/lib/direct-download-headers';
import { normalizeStreamerUrl } from '@/lib/url';
import { extractRoomId } from '@/lib/room-url';
import { DanmuPreviewPanel } from '@/components/danmu/danmu-preview-panel';
import { useDownloadStore } from '@/store/downloads';
import { UrlInputForm } from '@/components/player/url-input-form';
import { Button } from '@/components/ui/button';
import {
  StreamInfoCard,
  type StreamOption,
} from '@/components/player/stream-info-card';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  BellOff,
  BellPlus,
  Maximize2,
  Minimize2,
  PanelRightOpen,
  Play,
  Plus,
  Square,
  Video,
  Loader2,
} from 'lucide-react';
import { Trans } from '@lingui/react/macro';
import { useLingui } from '@lingui/react';
import { msg } from '@lingui/core/macro';
import { toast } from 'sonner';
import { motion, AnimatePresence } from 'motion/react';
import { cn } from '@/lib/utils';
import { AmbientBackground } from '@/components/shared/detail-page';
import { CreateFab } from '@/components/shared/page-actions';
import {
  selectInitialStream,
  renewalNeedsNewParse,
  selectRefreshedStream,
} from '@/components/player/stream-source';

/** A managed parse's playback, or the media info of an unmanaged one. */
const parsedMedia = (response: ParseUrlResponse) =>
  response.playback ?? response.media_info;

// Lazy loaded PlayerCard
const PlayerCard = React.lazy(() =>
  import('@/components/player/player-card').then((module) => ({
    default: module.PlayerCard,
  })),
);

export const Route = createLazyFileRoute('/_authed/_dashboard/player/')({
  component: PlayerPage,
});

interface PlayerInstance {
  id: string;
  currentStream: StreamOption;
  title: string;
  headers?: Record<string, string>;
  /** Custom headers entered by the user (excluding Cookie), kept for source refresh. */
  customHeaders?: Record<string, string>;
  /** Optional explicit direct format hint, kept for source refresh. */
  format?: DirectStreamFormat;
  /** The explicitly selected account, reused when the source is parsed again. */
  credentialId?: string;
  response: ParseUrlResponse;
  muted: boolean;
  volume: number;
}

/** What a parse was asked with, kept so the source can be parsed again. */
interface ParseRequest {
  cookies?: string;
  credential_id?: string;
  headers?: Record<string, string>;
  format?: DirectStreamFormat;
}

function makePlayer(
  id: string,
  title: string,
  request: ParseRequest,
  response: ParseUrlResponse,
  currentStream: StreamOption,
): PlayerInstance {
  const mergedHeaders = mergeHeadersCaseInsensitive(
    request.headers,
    request.cookies ? { Cookie: request.cookies } : undefined,
  );
  return {
    id,
    currentStream,
    title,
    headers: mergedHeaders,
    customHeaders: request.headers,
    format: request.format,
    credentialId: request.credential_id,
    response,
    muted: false,
    volume: 0.5,
  };
}

function PlayerPage() {
  const { i18n } = useLingui();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [players, setPlayers] = useState<PlayerInstance[]>([]);
  const [isImmersive, setIsImmersive] = useState(false);
  const [isAddStreamOpen, setIsAddStreamOpen] = useState(false);
  const [downloadingPlayerId, setDownloadingPlayerId] = useState<string | null>(
    null,
  );

  // 监控列表用来把正在预览的直播间对上已监控的主播：展示名字、绑定弹幕与
  // 监控/录制操作都基于这层对应关系。
  const { data: streamersData } = useQuery({
    queryKey: ['streamers', 'player-binding'],
    queryFn: () => listStreamers({ data: { limit: 100 } }),
    staleTime: 30_000,
  });
  const streamers = streamersData?.items;
  const streamerNames = useMemo(() => {
    const map: Record<string, string> = {};
    for (const streamer of streamers ?? []) map[streamer.id] = streamer.name;
    return map;
  }, [streamers]);
  const streamerByRoom = useMemo(() => {
    const map = new Map<string, Streamer>();
    for (const streamer of streamers ?? []) {
      const roomId = extractRoomId(streamer.url);
      if (roomId) map.set(roomId, streamer);
    }
    return map;
  }, [streamers]);

  const { url } = Route.useSearch();
  const autoPlayProcessed = useRef<string | null>(null);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setIsImmersive(false);
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, []);

  const parseSingleMutation = useMutation({
    mutationFn: (data: ParseRequest & { url: string }) => parseUrl({ data }),
    onSuccess: (response, variables) => {
      if (players.some((p) => p.title === variables.url)) {
        toast.warning(i18n._(msg`This stream is already active`));
        return;
      }

      if (response.success && parsedMedia(response)) {
        const firstStream = selectInitialStream(parsedMedia(response));
        if (firstStream) {
          const newPlayer = makePlayer(
            Date.now().toString(),
            variables.url,
            variables,
            response,
            firstStream,
          );
          setPlayers((prev) => [...prev, newPlayer]);
          toast.success(i18n._(msg`Stream parsed successfully`));
        } else {
          toast.error(i18n._(msg`No playable stream found in response`));
        }
      } else {
        toast.error(response.error || i18n._(msg`Failed to parse URL`));
      }
    },
    onError: (error) => {
      toast.error(
        i18n._(
          msg`Parse error: ${error instanceof Error ? error.message : i18n._(msg`Unknown error`)}`,
        ),
      );
    },
  });

  const parseBatchMutation = useMutation({
    mutationFn: (data: ParseRequest & { urls: string[] }) => {
      const requests = data.urls.map((url) => ({
        url,
        cookies: data.cookies,
        credential_id: data.credential_id,
        headers: data.headers,
        format: data.format,
      }));
      return parseUrlBatch({ data: requests });
    },
    onSuccess: (responses, variables) => {
      const newPlayers: PlayerInstance[] = [];
      let skippedCount = 0;

      responses.forEach((response, index) => {
        const url = variables.urls[index];

        // Check for duplicates in existing players or current batch
        const isDuplicate =
          players.some((p) => p.title === url) ||
          newPlayers.some((p) => p.title === url);

        if (isDuplicate) {
          skippedCount++;
          return;
        }

        if (response.success && parsedMedia(response)) {
          const firstStream = selectInitialStream(parsedMedia(response));
          if (firstStream) {
            newPlayers.push(
              makePlayer(
                `${Date.now()}-${index}`,
                url || `Stream ${index + 1}`,
                variables,
                response,
                firstStream,
              ),
            );
          }
        }
      });

      if (newPlayers.length > 0) {
        setPlayers((prev) => [...prev, ...newPlayers]);
        toast.success(
          i18n._(msg`${newPlayers.length} stream(s) added successfully`),
        );
      }

      if (skippedCount > 0) {
        toast.warning(i18n._(msg`Skipped ${skippedCount} duplicate stream(s)`));
      } else if (newPlayers.length === 0 && responses.length > 0) {
        // Nothing added and not just because of duplicates (e.g. all failed)
        if (skippedCount === 0)
          toast.error(i18n._(msg`No playable streams found`));
      }
    },
    onError: (error) => {
      toast.error(
        i18n._(
          msg`Batch parse error: ${error instanceof Error ? error.message : i18n._(msg`Unknown error`)}`,
        ),
      );
    },
  });

  // Auto-play from URL parameter
  const parseSingle = parseSingleMutation.mutate;
  useEffect(() => {
    const normalized = url ? normalizeStreamerUrl(url) : '';
    if (
      normalized &&
      !players.some((p) => p.title === normalized) &&
      autoPlayProcessed.current !== normalized
    ) {
      autoPlayProcessed.current = normalized;
      parseSingle({ url: normalized });
    }
  }, [url, players, parseSingle]);

  const handleRemovePlayer = useCallback((id: string) => {
    setPlayers((prev) => prev.filter((p) => p.id !== id));
  }, []);

  const handleStreamChange = useCallback(
    (playerId: string, stream: StreamOption) => {
      setPlayers((prev) =>
        prev.map((p) =>
          p.id === playerId ? { ...p, currentStream: stream } : p,
        ),
      );
    },
    [],
  );

  const handleRefreshSource = async (player: PlayerInstance) => {
    const parseAgain = () =>
      parseUrl({
        data: {
          url: player.title,
          cookies: player.headers?.Cookie,
          headers: player.customHeaders,
          format: player.format,
          credential_id: player.credentialId,
        },
      });
    const response = player.response.playback
      ? await renewPlayback({ data: player.response.playback.handle }).catch(
          (error: unknown) => {
            if (renewalNeedsNewParse(error)) return parseAgain();
            throw error;
          },
        )
      : await parseAgain();
    if (
      !response.success ||
      !selectRefreshedStream(parsedMedia(response), player.currentStream)
    ) {
      throw new Error('Stream refresh failed');
    }
    setPlayers((current) =>
      current.map((item) => {
        if (item.id !== player.id) return item;
        const currentStream = selectRefreshedStream(
          parsedMedia(response),
          item.currentStream,
        );
        return currentStream ? { ...item, response, currentStream } : item;
      }),
    );
  };

  const directDownloadMutation = useMutation({
    mutationFn: (player: PlayerInstance) => {
      const mergedHeaders = mergeHeadersCaseInsensitive(
        player.currentStream.headers,
        player.headers,
      );
      const streamFormat = player.currentStream.format?.toLowerCase();
      const directFormat: DirectStreamFormat =
        streamFormat === 'flv'
          ? 'flv'
          : streamFormat === 'hls'
            ? 'hls'
            : (player.format ?? 'auto');
      const displayTitle =
        typeof player.response.media_info?.title === 'string' &&
        player.response.media_info.title.trim()
          ? player.response.media_info.title.trim()
          : undefined;
      return createDirectDownload({
        data: {
          url: player.currentStream.url,
          name: displayTitle,
          format: directFormat,
          headers: mergedHeaders,
        },
      });
    },
    onMutate: (player) => setDownloadingPlayerId(player.id),
    onSuccess: () => {
      void invalidateDirectDownloadQueries(queryClient);
      toast.success(i18n._(msg`Download started`), {
        action: {
          label: i18n._(msg`View Downloads`),
          onClick: () => void navigate({ to: '/downloads' }),
        },
      });
    },
    onError: (err) => {
      toast.error(errorMessage(err, i18n._(msg`Failed to start download`)));
    },
    onSettled: () => setDownloadingPlayerId(null),
  });

  const handleMuteChange = useCallback((playerId: string, muted: boolean) => {
    setPlayers((prev) => {
      const player = prev.find((p) => p.id === playerId);
      if (player && player.muted === muted) return prev;
      return prev.map((p) => (p.id === playerId ? { ...p, muted } : p));
    });
  }, []);

  const handleVolumeChange = React.useCallback(
    (playerId: string, volume: number) => {
      setPlayers((prev) => {
        const player = prev.find((p) => p.id === playerId);
        if (player && Math.abs(player.volume - volume) < 0.01) return prev;
        return prev.map((p) => (p.id === playerId ? { ...p, volume } : p));
      });
    },
    [],
  );

  const refreshStreamers = useCallback(
    () =>
      void queryClient.invalidateQueries({ queryKey: queryKeys.streamers.all }),
    [queryClient],
  );

  const addToMonitorMutation = useMutation({
    mutationFn: async ({
      url,
      name,
      existing,
    }: {
      url: string;
      name: string;
      existing?: Streamer;
    }) => {
      if (existing) {
        return updateStreamer({
          data: { id: existing.id, data: { enabled: true } },
        });
      }
      return createStreamer({ data: { url, name, enabled: true } });
    },
    onSuccess: () => {
      refreshStreamers();
      toast.success(i18n._(msg`Added to monitoring`));
    },
    onError: (error) => {
      toast.error(
        errorMessage(error, i18n._(msg`Failed to update monitoring`)),
      );
    },
  });

  const removeFromMonitorMutation = useMutation({
    mutationFn: (streamer: Streamer) =>
      updateStreamer({ data: { id: streamer.id, data: { enabled: false } } }),
    onSuccess: () => {
      refreshStreamers();
      toast.success(i18n._(msg`Removed from monitoring`));
    },
    onError: (error) => {
      toast.error(
        errorMessage(error, i18n._(msg`Failed to update monitoring`)),
      );
    },
  });

  const startRecordingMutation = useMutation({
    mutationFn: (streamerId: string) =>
      startStreamerRecording({ data: streamerId }),
    onSuccess: () => {
      refreshStreamers();
      toast.success(i18n._(msg`Recording requested`));
    },
    onError: (error) => {
      toast.error(errorMessage(error, i18n._(msg`Failed to start recording`)));
    },
  });

  const stopRecordingMutation = useMutation({
    mutationFn: (streamerId: string) =>
      stopStreamerRecording({ data: streamerId }),
    onSuccess: (result) => {
      if (result.stopped === 0) {
        toast.info(i18n._(msg`No active recording for this streamer`));
      } else {
        toast.success(i18n._(msg`Recording stopped`));
      }
    },
    onError: (error) => {
      toast.error(errorMessage(error, i18n._(msg`Failed to stop recording`)));
    },
  });

  const isActing =
    addToMonitorMutation.isPending ||
    removeFromMonitorMutation.isPending ||
    startRecordingMutation.isPending ||
    stopRecordingMutation.isPending;

  const isLoading =
    parseSingleMutation.isPending || parseBatchMutation.isPending;

  const playerGrid = (
    <motion.div
      key={isImmersive ? 'immersive' : 'standard'}
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      transition={{ delay: 0.2 }}
      className={cn(
        isImmersive
          ? 'fixed inset-0 z-[100] bg-background/95 backdrop-blur-sm p-6 pt-20 overflow-y-auto grid gap-6 content-start'
          : 'grid gap-8',
        players.length === 1 ? 'grid-cols-1' : 'grid-cols-1 2xl:grid-cols-2',
      )}
    >
      {isImmersive && (
        <Button
          size="sm"
          variant="outline"
          className="fixed top-6 right-8 z-[200] shadow-md gap-2 ring-1 ring-foreground/10"
          onClick={() => setIsImmersive(false)}
        >
          <Minimize2 className="h-4 w-4" />
          <span className="sr-only sm:not-sr-only">
            <Trans>Exit Immersive</Trans>
          </span>
        </Button>
      )}
      {players.map((player, index) => (
        <motion.div
          key={player.id}
          initial={{ opacity: 0, scale: 0.95 }}
          animate={{ opacity: 1, scale: 1 }}
          transition={{ delay: index * 0.1 }}
          className="w-full"
        >
          <PlayerItem
            player={player}
            streamer={(() => {
              const roomId = extractRoomId(player.title);
              return roomId ? streamerByRoom.get(roomId) : undefined;
            })()}
            streamerNames={streamerNames}
            isActing={isActing}
            onAddToMonitor={(payload) => addToMonitorMutation.mutate(payload)}
            onRemoveFromMonitoring={(streamer) =>
              removeFromMonitorMutation.mutate(streamer)
            }
            onStartRecording={(id) => startRecordingMutation.mutate(id)}
            onStopRecording={(id) => stopRecordingMutation.mutate(id)}
            onRemove={() => handleRemovePlayer(player.id)}
            onRefreshSource={() => handleRefreshSource(player)}
            onDownload={
              !player.response.playback &&
              Boolean(player.currentStream.url.trim()) &&
              (player.currentStream.format?.toLowerCase() === 'flv' ||
                player.currentStream.format?.toLowerCase() === 'hls')
                ? () => directDownloadMutation.mutate(player)
                : undefined
            }
            downloading={downloadingPlayerId === player.id}
            onStreamSelect={(stream) => handleStreamChange(player.id, stream)}
            onMuteChange={(muted) => handleMuteChange(player.id, muted)}
            onVolumeChange={(volume) => handleVolumeChange(player.id, volume)}
          />
        </motion.div>
      ))}
    </motion.div>
  );

  return (
    <div className="relative overflow-x-hidden selection:bg-primary/20">
      <AmbientBackground />

      <div className="relative z-10 w-full pb-20">
        {/* Header */}
        <motion.div
          initial={{ opacity: 0, y: 20 }}
          animate={{ opacity: 1, y: 0 }}
          className="mb-12"
        >
          <div className="flex items-center justify-between mb-2">
            <div className="flex items-center gap-4">
              <div className="flex items-center justify-center w-16 h-16 rounded-2xl shadow-xl ring-1 ring-white/10 backdrop-blur-md bg-gradient-to-br from-primary/20 to-primary/5">
                <Video className="h-8 w-8 text-primary" />
              </div>
              <div>
                <h1 className="text-3xl font-bold tracking-tight">
                  <Trans>Stream Player</Trans>
                </h1>
                <p className="text-muted-foreground">
                  <Trans>Parse and play live streams</Trans>
                </p>
              </div>
            </div>
            {players.length > 0 && (
              <Button
                variant="outline"
                size="sm"
                className="gap-2 hidden sm:flex"
                onClick={() => setIsImmersive(!isImmersive)}
              >
                {isImmersive ? (
                  <>
                    <Minimize2 className="h-4 w-4" />
                    <Trans>Exit Immersive</Trans>
                  </>
                ) : (
                  <>
                    <Maximize2 className="h-4 w-4" />
                    <Trans>Immersive Mode</Trans>
                  </>
                )}
              </Button>
            )}
          </div>
        </motion.div>

        {/* Players Grid */}
        {players.length > 0 ? (
          isImmersive ? (
            createPortal(playerGrid, document.body)
          ) : (
            playerGrid
          )
        ) : isLoading ? (
          <motion.div
            key="loading"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            className="flex flex-col items-center justify-center min-h-[60vh] text-center space-y-6"
          >
            <div className="relative">
              <div className="absolute inset-0 bg-primary/20 blur-3xl rounded-full" />
              <div className="relative p-8 rounded-full bg-gradient-to-br from-background/80 to-background/40 backdrop-blur-xl border border-white/10 shadow-2xl ring-1 ring-white/5">
                <Loader2 className="h-20 w-20 text-primary/80 animate-spin" />
              </div>
            </div>
            <div className="space-y-2">
              <h3 className="text-3xl font-bold tracking-tight text-foreground/90">
                <Trans>Parsing Stream...</Trans>
              </h3>
              <p className="text-muted-foreground text-lg max-w-md mx-auto leading-relaxed">
                <Trans>Please wait while we resolve the stream URL.</Trans>
              </p>
            </div>
          </motion.div>
        ) : (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            transition={{ delay: 0.2 }}
            className="flex flex-col items-center justify-center min-h-[60vh] text-center space-y-6"
          >
            <div className="relative">
              <div className="absolute inset-0 bg-primary/20 blur-3xl rounded-full" />
              <div className="relative p-8 rounded-full bg-gradient-to-br from-background/80 to-background/40 backdrop-blur-xl border border-white/10 shadow-2xl ring-1 ring-white/5">
                <Video className="h-20 w-20 text-primary/80" />
              </div>
            </div>
            <div className="space-y-2">
              <h3 className="text-3xl font-bold tracking-tight text-foreground/90">
                <Trans>Ready to Watch</Trans>
              </h3>
              <p className="text-muted-foreground text-lg max-w-md mx-auto leading-relaxed">
                <Trans>Add a stream to start your viewing session.</Trans>
              </p>
            </div>
            <Button
              size="lg"
              className="mt-8 gap-2 rounded-full h-12 px-8 text-base shadow-xl shadow-primary/20 hover:shadow-primary/30 transition-all duration-300 hover:scale-105"
              onClick={() => setIsAddStreamOpen(true)}
            >
              <Plus className="h-5 w-5" />
              <Trans>Add Stream</Trans>
            </Button>
          </motion.div>
        )}

        {/* FAB */}
        <AnimatePresence>
          {!isImmersive && players.length > 0 && (
            <CreateFab
              label={i18n._(msg`Add Stream`)}
              onClick={() => setIsAddStreamOpen(true)}
            />
          )}
        </AnimatePresence>

        {/* Add Stream Dialog */}
        <Dialog open={isAddStreamOpen} onOpenChange={setIsAddStreamOpen}>
          <DialogContent className="sm:max-w-lg max-h-[90vh] overflow-y-auto border-border/50 bg-background/80 backdrop-blur-xl duration-200">
            <DialogHeader>
              <DialogTitle>
                <Trans>Add Stream</Trans>
              </DialogTitle>
              <DialogDescription>
                <Trans>Enter a URL to parse and play a stream</Trans>
              </DialogDescription>
            </DialogHeader>
            <div className="mt-4">
              <UrlInputForm
                onSubmitSingle={(data) => {
                  parseSingleMutation.mutate(data);
                  setIsAddStreamOpen(false);
                }}
                onSubmitBatch={(data) => {
                  parseBatchMutation.mutate(data);
                  setIsAddStreamOpen(false);
                }}
                isLoading={isLoading}
              />
            </div>
          </DialogContent>
        </Dialog>
      </div>
    </div>
  );
}

interface PlayerItemProps {
  player: PlayerInstance;
  /** 监控列表中与当前房间对应的主播（含禁用）；未监控时为 undefined。 */
  streamer?: Streamer;
  streamerNames: Record<string, string>;
  isActing: boolean;
  onAddToMonitor: (payload: {
    url: string;
    name: string;
    existing?: Streamer;
  }) => void;
  onRemoveFromMonitoring: (streamer: Streamer) => void;
  onStartRecording: (streamerId: string) => void;
  onStopRecording: (streamerId: string) => void;
  onRemove: () => void;
  onRefreshSource: () => Promise<void>;
  onDownload?: () => void;
  downloading?: boolean;
  onStreamSelect: (stream: StreamOption) => void;
  onMuteChange: (muted: boolean) => void;
  onVolumeChange: (volume: number) => void;
}

const PlayerItem = React.memo(function PlayerItem({
  player,
  streamer,
  streamerNames,
  isActing,
  onAddToMonitor,
  onRemoveFromMonitoring,
  onStartRecording,
  onStopRecording,
  onRemove,
  onRefreshSource,
  onDownload,
  downloading,
  onStreamSelect,
  onMuteChange,
  onVolumeChange,
}: PlayerItemProps) {
  const { i18n } = useLingui();
  const [danmuOpen, setDanmuOpen] = useState(true);
  const headers = React.useMemo(
    () =>
      mergeHeadersCaseInsensitive(player.currentStream.headers, player.headers),
    [player.currentStream.headers, player.headers],
  );
  const channelTitle =
    player.response.playback?.title ??
    (typeof player.response.media_info?.title === 'string' &&
    player.response.media_info.title.trim()
      ? player.response.media_info.title
      : undefined);
  const creator =
    player.response.playback?.artist ??
    (typeof player.response.media_info?.artist === 'string'
      ? player.response.media_info.artist
      : undefined);
  const monitorName = (
    channelTitle ||
    creator ||
    extractRoomId(player.title) ||
    player.title.trim() ||
    'Streamer'
  ).trim();
  const panelNames = React.useMemo(
    () => ({
      ...streamerNames,
      [player.id]: streamer?.name || channelTitle || creator || player.title,
    }),
    [
      streamerNames,
      player.id,
      streamer?.name,
      channelTitle,
      creator,
      player.title,
    ],
  );

  // 直播弹幕与预览面板绑定在这个 player 的 key 上（每路预览独立 WS），
  // 因此多路播放时弹幕不会混流。
  const downloadsVersion = useDownloadStore((s) => s.version);
  const isRecording = React.useMemo(() => {
    if (!streamer) return false;
    const downloads = useDownloadStore.getState();
    return (
      downloads.getDownloadsByStreamer(streamer.id).length > 0 ||
      Boolean(downloads.getQueuedForStreamer(streamer.id))
    );
  }, [streamer, downloadsVersion]);
  const isMonitored = Boolean(
    streamer && streamer.enabled && streamer.state !== 'DISABLED',
  );

  return (
    // 左画面 + 右弹幕；弹幕面板可收起为右侧窄边栏，再点开即可恢复。
    // 高度封顶 62vh，避免弹幕面板被拉伸到与 16:9 画面等高。
    <div className="flex w-full flex-col gap-2">
      <div className="flex shrink-0 flex-wrap items-center gap-2">
        {isMonitored && streamer ? (
          <>
            <span className="text-muted-foreground truncate text-xs">
              {i18n._(msg`Monitoring`)}{' '}
              {streamer.name ? `· ${streamer.name}` : ''}
            </span>
            {isRecording && (
              <span className="bg-destructive/10 text-destructive rounded px-1.5 py-0.5 text-[11px]">
                <Trans context="preview action">Recording</Trans>
              </span>
            )}
            <div className="ml-auto flex items-center gap-1.5">
              {isRecording ? (
                <Button
                  size="sm"
                  variant="outline"
                  className="h-7 gap-1 px-2 text-xs"
                  disabled={isActing}
                  onClick={() => onStopRecording(streamer.id)}
                >
                  <Square className="h-3 w-3" />
                  <Trans>Stop recording</Trans>
                </Button>
              ) : (
                <Button
                  size="sm"
                  variant="outline"
                  className="h-7 gap-1 px-2 text-xs"
                  disabled={isActing}
                  onClick={() => onStartRecording(streamer.id)}
                >
                  <Play className="h-3 w-3" />
                  <Trans>Start recording</Trans>
                </Button>
              )}
              <Button
                size="sm"
                variant="ghost"
                className="h-7 gap-1 px-2 text-xs text-muted-foreground"
                disabled={isActing}
                onClick={() => onRemoveFromMonitoring(streamer)}
              >
                <BellOff className="h-3 w-3" />
                <Trans>Unmonitor</Trans>
              </Button>
            </div>
          </>
        ) : (
          <Button
            size="sm"
            variant="outline"
            className="h-7 gap-1 px-2 text-xs"
            disabled={isActing}
            onClick={() =>
              onAddToMonitor({
                url: player.title,
                name: monitorName,
                existing: streamer,
              })
            }
          >
            <BellPlus className="h-3 w-3" />
            <Trans>Add to monitoring</Trans>
          </Button>
        )}
      </div>

      <div
        className={cn(
          'grid w-full grid-cols-1 items-start gap-3 transition-[grid-template-columns] duration-200 md:grid-cols-[minmax(0,1fr)_340px]',
          !danmuOpen && 'md:grid-cols-[minmax(0,1fr)_44px]',
        )}
      >
        <div className="h-[min(62vh,660px)] min-h-[360px]">
          <Suspense
            fallback={
              <div className="flex h-full w-full items-center justify-center rounded-xl bg-muted/10">
                <Loader2 className="h-8 w-8 animate-spin text-muted-foreground" />
              </div>
            }
          >
            <PlayerCard
              url={player.currentStream.url}
              title={
                channelTitle ??
                (typeof player.response.media_info?.title === 'string' &&
                player.response.media_info.title.trim()
                  ? player.response.media_info.title
                  : undefined)
              }
              sourceUrl={player.title}
              creator={creator}
              quality={player.currentStream.quality}
              sourceDetails={player.currentStream}
              onRefreshSource={onRefreshSource}
              mediaType={player.currentStream.format}
              isLive={player.response.is_live}
              liveDanmuHandle={player.response.danmu_handle}
              liveDanmuKey={player.id}
              headers={headers}
              streamData={player.currentStream.data}
              onDownload={onDownload}
              downloading={downloading}
              onRemove={onRemove}
              muted={player.muted}
              volume={player.volume}
              onMuteChange={onMuteChange}
              onVolumeChange={onVolumeChange}
              contentClassName="min-h-0"
              settingsContent={
                <StreamInfoCard
                  mediaInfo={parsedMedia(player.response)}
                  selectedStream={player.currentStream}
                  onStreamSelect={onStreamSelect}
                />
              }
            />
          </Suspense>
        </div>

        {danmuOpen ? (
          <DanmuPreviewPanel
            streamerId={player.id}
            streamerNames={panelNames}
            onHide={() => setDanmuOpen(false)}
            className="h-[min(62vh,660px)] min-h-[360px]"
          />
        ) : (
          <button
            type="button"
            onClick={() => setDanmuOpen(true)}
            aria-label={i18n._(msg`Show danmu sidebar`)}
            title={i18n._(msg`Show danmu sidebar`)}
            className="flex h-11 w-full items-center justify-center gap-2 rounded-xl border bg-card text-muted-foreground transition-colors hover:bg-muted/40 hover:text-foreground md:h-[min(62vh,660px)] md:min-h-[360px] md:flex-col"
          >
            <PanelRightOpen className="h-4 w-4 shrink-0" />
            <span className="text-xs tracking-wide md:[writing-mode:vertical-rl]">
              <Trans>Live danmu</Trans>
            </span>
          </button>
        )}
      </div>
    </div>
  );
});
