import { createLazyFileRoute, useNavigate } from '@tanstack/react-router';
import {
  useQuery,
  useQueryClient,
  keepPreviousData,
} from '@tanstack/react-query';
import { motion, AnimatePresence } from 'motion/react';
import { useMemo, useCallback } from 'react';
import { queryKeys } from '@/api/query-keys';
import { batchUpdateStreamers } from '@/server/functions';
import type { BatchStreamerAction } from '@/api/schemas';
import { streamersListQueryOptions } from '@/api/streamers';

import { Button } from '@/components/ui/button';
import {
  Plus,
  Users,
  Video,
  Wifi,
  WifiOff,
  AlertTriangle,
  Ban,
  ListChecks,
} from 'lucide-react';
import { Trans } from '@lingui/react/macro';
import { useLingui } from '@lingui/react';
import { msg, plural } from '@lingui/core/macro';
import { StreamerCard } from '@/components/streamers/streamer-card';
import { SearchInput } from '@/components/shared/search-input';
import { useUpdateSearch } from '@/hooks/use-update-search';
import { useListPagination } from '@/hooks/use-list-pagination';
import {
  useBatchActionMutation,
  useBatchSelection,
} from '@/hooks/use-batch-selection';
import { ListPagination } from '@/components/shared/list-pagination';
import { PageEmptyState } from '@/components/shared/list-panel';
import { CreateFab } from '@/components/shared/page-actions';
import { QueryError } from '@/components/shared/query-error';
import { useStreamerMutations } from '@/hooks/use-streamer-mutations';
import { CardSkeleton } from '@/components/shared/card-skeleton';
import { Badge } from '@/components/ui/badge';
import { DashboardHeader } from '@/components/shared/dashboard-header';
import { containerVariants, itemVariants } from '@/lib/animation';
import { StreamerBatchActionBar } from '@/components/streamers/streamer-batch-action-bar';
import { CARD_GRID } from '@/lib/grid';
import { cn } from '@/lib/utils';

export const Route = createLazyFileRoute('/_authed/_dashboard/streamers/')({
  component: StreamersPage,
});

function StreamersPage() {
  const { i18n } = useLingui();
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const STATE_FILTERS = [
    { value: 'all', label: i18n._(msg`All`), icon: Users },
    { value: 'LIVE', label: i18n._(msg`Live`), icon: Wifi },
    { value: 'NOT_LIVE', label: i18n._(msg`Offline`), icon: WifiOff },
    { value: 'ERROR', label: i18n._(msg`Error`), icon: AlertTriangle },
    { value: 'DISABLED', label: i18n._(msg`Disabled`), icon: Ban },
  ];

  const search = Route.useSearch();
  const updateSearch = useUpdateSearch<typeof search>();

  const { page, pageSize, paginationProps } = useListPagination({
    search,
    updateSearch,
  });
  const debouncedSearch = search.q ?? '';
  const stateFilter = search.state ?? 'all';

  const handleStateChange = useCallback(
    (value: string) => {
      updateSearch({
        state: value === 'all' ? undefined : value,
        page: undefined,
      });
    },
    [updateSearch],
  );

  const {
    data: streamersData,
    isLoading,
    isError,
    error,
    refetch,
  } = useQuery({
    ...streamersListQueryOptions({ ...search, size: pageSize }),
    placeholderData: keepPreviousData,
    refetchInterval: 10000,
  });

  const streamers = streamersData?.items || [];
  const totalCount = streamersData?.total || 0;

  const pageIds = useMemo(
    () => streamers.map((streamer) => streamer.id),
    [streamers],
  );

  const {
    selectionMode,
    selectedIds,
    setSelectedIds,
    allPageSelected,
    handleSelectionChange,
    selectPage,
    clearSelection,
    toggleSelectionMode,
    exitSelectionMode,
  } = useBatchSelection({
    pageIds,
    scope: [page, pageSize, debouncedSearch, stateFilter].join('|'),
  });

  const { handleDelete, handleToggle } = useStreamerMutations();

  const batchMutation = useBatchActionMutation({
    mutationFn: ({
      ids,
      action,
    }: {
      ids: string[];
      action: BatchStreamerAction;
    }) => batchUpdateStreamers({ data: { ids, action } }),
    invalidate: () =>
      void queryClient.invalidateQueries({ queryKey: queryKeys.streamers.all }),
    selection: { setSelectedIds, exitSelectionMode },
    successMessage: (succeeded) =>
      i18n._(
        msg`${plural(succeeded, {
          one: 'Processed # streamer',
          other: 'Processed # streamers',
        })}`,
      ),
    partialMessage: (succeeded, failed) =>
      i18n._(
        msg`${plural(succeeded, {
          one: 'Processed # streamer',
          other: 'Processed # streamers',
        })}; ${failed} failed`,
      ),
    errorMessage: i18n._(msg`Failed to process selected streamers`),
  });

  const handleBatchAction = useCallback(
    (action: BatchStreamerAction) => {
      if (selectedIds.size === 0 || batchMutation.isPending) return;
      batchMutation.mutate({ ids: Array.from(selectedIds), action });
    },
    [selectedIds, batchMutation],
  );

  return (
    <div className="space-y-6">
      <DashboardHeader
        icon={Video}
        title={<Trans>Streamers</Trans>}
        subtitle={<Trans>Manage monitored channels and recording status</Trans>}
        actions={
          <>
            <SearchInput
              defaultValue={debouncedSearch}
              onSearch={(value) =>
                updateSearch({ q: value || undefined, page: undefined })
              }
              placeholder={i18n._(msg`Search streamers...`)}
              className="flex-1 md:w-56 min-w-[200px]"
            />
            <Badge
              variant="secondary"
              className="h-9 px-3 text-sm whitespace-nowrap"
            >
              {totalCount} <Trans>total</Trans>
            </Badge>
          </>
        }
      >
        <div className="flex w-full flex-col gap-1 rounded-xl border border-border/60 bg-muted/30 p-1 sm:inline-flex sm:w-auto sm:flex-row sm:items-center sm:gap-0.5">
          <nav className="grid w-full grid-cols-5 gap-0.5 sm:flex sm:w-auto sm:items-center">
            {STATE_FILTERS.map((filter) => {
              const Icon = filter.icon;
              const isActive = stateFilter === filter.value;
              return (
                <button
                  key={filter.value}
                  onClick={() => handleStateChange(filter.value)}
                  aria-pressed={isActive}
                  className={`flex h-8 min-w-0 items-center justify-center gap-2 rounded-lg px-1.5 text-xs font-medium transition-colors sm:px-3 sm:text-sm ${
                    isActive
                      ? 'bg-background text-primary shadow-xs ring-1 ring-border/50'
                      : 'text-muted-foreground hover:bg-background/60 hover:text-foreground'
                  }`}
                >
                  <Icon className="hidden h-3.5 w-3.5 shrink-0 sm:block" />
                  <span className="truncate">{filter.label}</span>
                </button>
              );
            })}
          </nav>

          <div className="flex items-center justify-end gap-1 sm:ml-2">
            <Button
              variant="ghost"
              size="sm"
              onClick={toggleSelectionMode}
              aria-pressed={selectionMode}
              aria-label={i18n._(msg`Select streamers`)}
              className={`h-8 rounded-lg px-2.5 ${
                selectionMode
                  ? 'bg-background text-primary shadow-xs ring-1 ring-border/50'
                  : 'text-muted-foreground hover:bg-background/60 hover:text-foreground'
              }`}
            >
              <ListChecks className="h-3.5 w-3.5" />
              <span className="hidden lg:inline">
                <Trans>Select</Trans>
              </span>
            </Button>
          </div>
        </div>
      </DashboardHeader>

      <div className="pb-20">
        <AnimatePresence mode="wait" initial={false}>
          {isError && !streamersData ? (
            <QueryError
              key="error"
              title={<Trans>Failed to load streamers</Trans>}
              error={error}
              onRetry={() => void refetch()}
            />
          ) : isLoading ? (
            <motion.div
              key="loading"
              initial={false}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0, transition: { duration: 0.1 } }}
              className={cn(CARD_GRID, 'gap-6')}
            >
              {[1, 2, 3, 4, 5, 6, 7, 8].map((i) => (
                <CardSkeleton key={i}>
                  <div className="flex items-center gap-3">
                    <div className="h-10 w-10 rounded-full bg-muted" />
                    <div className="flex-1 space-y-1">
                      <div className="h-4 w-3/4 rounded bg-muted" />
                      <div className="h-3 w-1/2 rounded bg-muted" />
                    </div>
                  </div>
                  <div className="h-24 w-full rounded-md bg-muted" />
                </CardSkeleton>
              ))}
            </motion.div>
          ) : streamers.length > 0 ? (
            <motion.div
              key="list"
              className={cn(CARD_GRID, 'gap-6')}
              variants={containerVariants}
              initial="hidden"
              animate="visible"
              exit="exit"
            >
              {streamers.map((streamer) => (
                <motion.div key={streamer.id} variants={itemVariants}>
                  <StreamerCard
                    streamer={streamer}
                    selectionMode={selectionMode}
                    isSelected={selectedIds.has(streamer.id)}
                    onSelectionChange={handleSelectionChange}
                    onDelete={handleDelete}
                    onToggle={handleToggle}
                  />
                </motion.div>
              ))}
            </motion.div>
          ) : (
            <PageEmptyState
              key="empty"
              icon={Users}
              title={<Trans>No streamers found</Trans>}
              help={
                <Trans>
                  Try adjusting your search or filters, or add a new streamer to
                  start monitoring.
                </Trans>
              }
              action={
                <Button
                  onClick={() => navigate({ to: '/streamers/new' })}
                  size="lg"
                >
                  <Plus className="mr-2 h-5 w-5" />
                  <Trans>Add Streamer</Trans>
                </Button>
              }
            />
          )}
        </AnimatePresence>

        <ListPagination
          {...paginationProps}
          totalCount={streamersData?.total}
          aria-label={i18n._(msg`Streamer pagination`)}
        />

        <AnimatePresence>
          {!selectionMode && (
            <CreateFab
              label={i18n._(msg`Add Streamer`)}
              onClick={() => navigate({ to: '/streamers/new' })}
            />
          )}
        </AnimatePresence>
      </div>

      <AnimatePresence>
        {selectionMode && (
          <StreamerBatchActionBar
            selectedCount={selectedIds.size}
            pageCount={streamers.length}
            allPageSelected={allPageSelected}
            isPending={batchMutation.isPending}
            onSelectPage={selectPage}
            onClearSelection={clearSelection}
            onAction={handleBatchAction}
            onExit={toggleSelectionMode}
          />
        )}
      </AnimatePresence>
    </div>
  );
}
