-- Immutable per-UTC-day pre-aggregated analytics snapshots (0 write overhead on /api/ev)
CREATE TABLE IF NOT EXISTS analytics_daily_snapshots (
  day TEXT PRIMARY KEY,
  payload_json TEXT NOT NULL,
  computed_at TEXT NOT NULL DEFAULT (datetime('now'))
);
