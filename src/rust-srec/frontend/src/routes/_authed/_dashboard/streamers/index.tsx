import { createFileRoute } from '@tanstack/react-router';
import { z } from 'zod';
import { PAGE_SEARCH_PARAMS, searchParamsValidator } from '@/lib/search-params';
import { streamersListQueryOptions } from '@/api/streamers';
import { awaitOnServer } from '@/lib/route-prefetch';

const validateSearch = searchParamsValidator({
  ...PAGE_SEARCH_PARAMS,
  q: z.string().optional(),
  state: z.string().optional(),
});

export const Route = createFileRoute('/_authed/_dashboard/streamers/')({
  validateSearch,
  loaderDeps: ({ search }) => search,
  loader: ({ context: { queryClient }, deps }) =>
    awaitOnServer(queryClient.prefetchQuery(streamersListQueryOptions(deps))),
});
