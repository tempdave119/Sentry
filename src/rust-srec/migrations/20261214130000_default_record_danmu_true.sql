-- Sentry default: danmaku collection is part of normal recording behavior.
-- The upstream schema seeds record_danmu = FALSE; flip existing and fresh databases.
UPDATE global_config SET record_danmu = TRUE;
