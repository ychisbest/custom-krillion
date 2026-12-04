-- Custom Krillion Viral Lineage & Score Idempotency (0004_viral_lineage_and_idempotency.sql)
ALTER TABLE dives ADD COLUMN parent_dive_id TEXT;
ALTER TABLE dives ADD COLUMN root_dive_id TEXT;
ALTER TABLE dives ADD COLUMN gen INTEGER NOT NULL DEFAULT 0;
ALTER TABLE dives ADD COLUMN share_channel TEXT NOT NULL DEFAULT 'direct';
CREATE INDEX IF NOT EXISTS idx_dives_lineage ON dives(root_dive_id, parent_dive_id);

ALTER TABLE scores ADD COLUMN client_run_id TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS idx_scores_dive_run ON scores(dive_id, client_run_id) WHERE client_run_id IS NOT NULL;
