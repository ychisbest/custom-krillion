-- Trim redundant secondary indexes on analytics_events to cut D1 rows_written amplification (5x -> 3x).
-- All analytics queries filter by ts_utc >= ?, covered by idx_analytics_ts_event.
DROP INDEX IF EXISTS idx_analytics_session;
DROP INDEX IF EXISTS idx_analytics_route_ts;
