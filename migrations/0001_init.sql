-- Custom Krillion D1 Schema (0001_init.sql)
CREATE TABLE IF NOT EXISTS dives (
  id TEXT PRIMARY KEY,
  edit_token_hash TEXT NOT NULL,
  title TEXT NOT NULL,
  creator_name TEXT NOT NULL DEFAULT 'Diver',
  config_json TEXT NOT NULL,
  visibility TEXT NOT NULL DEFAULT 'unlisted',
  plays INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_dives_visibility_plays ON dives(visibility, plays DESC);

CREATE TABLE IF NOT EXISTS scores (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  dive_id TEXT NOT NULL,
  player_name TEXT NOT NULL,
  depth INTEGER NOT NULL,
  score INTEGER NOT NULL,
  grid_text TEXT NOT NULL DEFAULT '',
  funny_miss TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_scores_dive_rank ON scores(dive_id, depth DESC, score DESC, id ASC);

CREATE TABLE IF NOT EXISTS missed_answers (
  dive_id TEXT NOT NULL,
  prompt_idx INTEGER NOT NULL,
  word TEXT NOT NULL,
  display_word TEXT NOT NULL,
  hits INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (dive_id, prompt_idx, word)
);

CREATE INDEX IF NOT EXISTS idx_missed_dive_hits ON missed_answers(dive_id, prompt_idx, hits DESC);

CREATE TABLE IF NOT EXISTS rate_limits (
  bucket_key TEXT PRIMARY KEY,
  hits INTEGER NOT NULL DEFAULT 1,
  window_start INTEGER NOT NULL
);
