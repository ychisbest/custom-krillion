-- Index dives(created_at) so /api/analytics/summary lineage & channel queries avoid full table scans.
CREATE INDEX IF NOT EXISTS idx_dives_created_at ON dives(created_at);
