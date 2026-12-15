import { createFileRoute } from '@tanstack/react-router';
import {
  recentSessionsQueryOptions,
  streamerSummaryQueryOptions,
  systemHealthQueryOptions,
} from '@/api/dashboard';
import { streamersListQueryOptions } from '@/api/streamers';
import { awaitOnServer } from '@/lib/route-prefetch';

export const Route = createFileRoute('/_authed/_dashboard/dashboard')({
  loader: ({ context: { queryClient } }) =>
    awaitOnServer(
      Promise.all([
        queryClient.prefetchQuery(systemHealthQueryOptions),
        queryClient.prefetchQuery(streamerSummaryQueryOptions),
        queryClient.prefetchQuery(recentSessionsQueryOptions),
        queryClient.prefetchQuery(streamersListQueryOptions({ size: 100 })),
      ]),
    ),
});
