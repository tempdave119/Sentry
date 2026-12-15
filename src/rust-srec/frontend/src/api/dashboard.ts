import { queryOptions } from '@tanstack/react-query';
import { queryKeys } from '@/api/query-keys';
import { getSystemHealth } from '@/server/functions/system';
import { listSessions } from '@/server/functions/sessions';
import { getStreamerSummary } from '@/server/functions/streamers';

// The dashboard's summaries, shared by its route loader and the page so the
// page finds the entries the loader filled.

export const systemHealthQueryOptions = queryOptions({
  queryKey: queryKeys.health,
  queryFn: () => getSystemHealth(),
});

export const streamerSummaryQueryOptions = queryOptions({
  queryKey: queryKeys.streamers.summary(),
  queryFn: () => getStreamerSummary(),
});

export const recentSessionsQueryOptions = queryOptions({
  queryKey: queryKeys.sessions.list({ limit: 20 }),
  queryFn: () => listSessions({ data: { limit: 20 } }),
});
