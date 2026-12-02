-- Custom Krillion First-Party Behavioral Analytics (0002_analytics.sql)
CREATE TABLE IF NOT EXISTS analytics_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ts_utc TEXT NOT NULL,
  session_id TEXT NOT NULL,
  event TEXT NOT NULL,
  path TEXT NOT NULL DEFAULT '/',
  route_group TEXT NOT NULL DEFAULT 'other',
  source TEXT NOT NULL DEFAULT 'direct',
  device TEXT NOT NULL DEFAULT 'desktop',
  country TEXT NOT NULL DEFAULT 'XX',
  props_json TEXT NOT NULL DEFAULT '{}'
);

CREATE INDEX IF NOT EXISTS idx_analytics_ts_event ON analytics_events(ts_utc, event);
CREATE INDEX IF NOT EXISTS idx_analytics_session ON analytics_events(session_id, ts_utc);
CREATE INDEX IF NOT EXISTS idx_analytics_route_ts ON analytics_events(route_group, ts_utc);
