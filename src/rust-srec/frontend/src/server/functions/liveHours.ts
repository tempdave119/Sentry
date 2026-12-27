import { createServerFn } from '@/server/createServerFn';
import { parseInput, validateWith } from '../validate';
import { fetchBackend } from '../api';
import { backendPath, PathIdSchema, withQuery } from '../backend-path';
import { z } from 'zod';

export const LiveLogConfigSchema = z.object({
  streamer_id: z.string(),
  streamer_name: z.string(),
  enabled: z.boolean(),
  online_poll_windows: z.string().nullable(),
  online_fallback_interval_secs: z.number(),
  offline_poll_interval_secs: z.number(),
  notify_enabled: z.boolean(),
});

export const LiveLogSessionSchema = z.object({
  id: z.string(),
  streamer_id: z.string(),
  streamer_name: z.string(),
  online_at: z.number(),
  offline_at: z.number().nullable(),
  duration_secs: z.number().nullable(),
});

export const LiveLogSummarySchema = z.object({
  week_secs: z.number(),
  month_secs: z.number(),
  active_count: z.number(),
});

const LiveLogConfigInputSchema = z.object({
  enabled: z.boolean(),
  online_poll_windows: z.string().nullable().optional(),
  online_fallback_interval_secs: z.number().int().min(60),
  offline_poll_interval_secs: z.number().int().min(60),
  notify_enabled: z.boolean(),
});

const ListSessionsSchema = z.object({
  streamer_id: z.string().optional(),
  limit: z.number().int().min(1).max(500).optional(),
  offset: z.number().int().min(0).optional(),
});

const SummaryInputSchema = z.object({
  streamer_id: z.string().optional(),
});

export const listLiveLogConfigs = createServerFn({ method: 'GET' }).handler(
  async () =>
    z.array(LiveLogConfigSchema).parse(await fetchBackend('/live-log/configs')),
);

export const saveLiveLogConfig = createServerFn({ method: 'POST' })
  .validator(
    (d: {
      streamerId: string;
      data: z.input<typeof LiveLogConfigInputSchema>;
    }) => ({
      streamerId: parseInput(PathIdSchema, d.streamerId),
      data: parseInput(LiveLogConfigInputSchema, d.data),
    }),
  )
  .handler(async ({ data: { streamerId, data } }) => {
    const json = await fetchBackend(
      backendPath`/live-log/configs/${streamerId}`,
      {
        method: 'PUT',
        body: JSON.stringify(data),
      },
    );
    return LiveLogConfigSchema.parse(json);
  });

export const listLiveLogSessions = createServerFn({ method: 'GET' })
  .validator(validateWith(ListSessionsSchema))
  .handler(async ({ data }) => {
    const params = new URLSearchParams();
    if (data.streamer_id) params.set('streamer_id', data.streamer_id);
    if (data.limit !== undefined) params.set('limit', String(data.limit));
    if (data.offset !== undefined) params.set('offset', String(data.offset));
    const json = await fetchBackend(withQuery('/live-log/sessions', params));
    return z.array(LiveLogSessionSchema).parse(json);
  });

export const getLiveLogSummary = createServerFn({ method: 'GET' })
  .validator(validateWith(SummaryInputSchema))
  .handler(async ({ data }) => {
    const params = new URLSearchParams();
    if (data.streamer_id) params.set('streamer_id', data.streamer_id);
    const json = await fetchBackend(withQuery('/live-log/summary', params));
    return LiveLogSummarySchema.parse(json);
  });
