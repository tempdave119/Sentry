-- Sentry: global default time-of-day polling schedule (JSON or compact string).
ALTER TABLE global_config ADD COLUMN poll_windows TEXT;
