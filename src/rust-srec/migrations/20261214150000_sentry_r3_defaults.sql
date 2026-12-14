-- Sentry defaults: 30-day output retention (files included) and an automatic
-- session-complete remux to MP4 that keeps the source FLV.
UPDATE global_config
SET output_retention_days = CASE
        WHEN output_retention_days = 0 THEN 30
        ELSE output_retention_days
    END,
    output_retention_delete_files = CASE
        WHEN output_retention_days = 0 THEN 1
        ELSE output_retention_delete_files
    END,
    session_complete_pipeline = COALESCE(
        session_complete_pipeline,
        '{"name":"remux-mp4","steps":[{"id":"remux","step":{"type":"inline","processor":"remux","config":{"format":"mp4","remove_input_on_success":false}},"depends_on":[]}]}'
    );
