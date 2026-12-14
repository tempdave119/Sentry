import { createFileRoute } from '@tanstack/react-router';
import { z } from 'zod';
import { StageSchema } from '@/api/schemas';
import { searchParamsValidator } from '@/lib/search-params';

export const globalSettingsSearch = searchParamsValidator({
  tab: z
    .enum(['recording', 'network', 'danmu'])
    .optional(),
  stage: StageSchema.optional(),
});

export const Route = createFileRoute('/_authed/_dashboard/config/global')({
  validateSearch: globalSettingsSearch,
});
