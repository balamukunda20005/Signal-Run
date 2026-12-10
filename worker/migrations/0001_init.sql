-- Signal Run competition: players, their sign-in tokens, their runs, and simple rate limits.

CREATE TABLE players (
  id          TEXT PRIMARY KEY,
  name        TEXT NOT NULL,             -- public leaderboard name, as typed
  name_key    TEXT NOT NULL,             -- lower case, for uniqueness
  email       TEXT NOT NULL,             -- as typed (private)
  email_key   TEXT NOT NULL,             -- normalised: one entry per address (Gmail dots and +tags ignored)
  terms       TEXT NOT NULL,             -- version of the terms accepted
  adult       INTEGER NOT NULL,          -- confirmed 18 or older
  created_at  INTEGER NOT NULL,
  ip_hash     TEXT,                      -- salted hash, for spotting duplicate entries; never the raw address
  device      TEXT,                      -- random id kept by the browser
  best_run    TEXT,                      -- id of the best-ranked counted run
  best_rings  INTEGER,
  best_score  INTEGER,
  best_at     INTEGER,                   -- when that run finished (earlier wins a tie)
  banned      INTEGER NOT NULL DEFAULT 0
);
CREATE UNIQUE INDEX players_email ON players(email_key);
CREATE UNIQUE INDEX players_name ON players(name_key);
CREATE INDEX players_rank ON players(best_rings DESC, best_score DESC, best_at ASC);
CREATE INDEX players_ip ON players(ip_hash);
CREATE INDEX players_device ON players(device);

CREATE TABLE tokens (
  hash        TEXT PRIMARY KEY,          -- SHA-256 of the token the browser keeps
  player_id   TEXT NOT NULL REFERENCES players(id),
  device      TEXT,
  created_at  INTEGER NOT NULL
);
CREATE INDEX tokens_player ON tokens(player_id);

CREATE TABLE runs (
  id          TEXT PRIMARY KEY,
  player_id   TEXT NOT NULL REFERENCES players(id),
  n           INTEGER NOT NULL,          -- 1..5
  seed        TEXT NOT NULL,
  hist        TEXT NOT NULL,             -- JSON History used for the Ring plan
  rules       INTEGER NOT NULL,          -- RULES_VERSION the run was dealt under
  status      TEXT NOT NULL,             -- live | done | abandoned
  started_at  INTEGER NOT NULL,
  finished_at INTEGER,
  ended       TEXT,                      -- crash | quit | reload | abandoned
  moves       TEXT,                      -- JSON [[step, dir], ...] as submitted
  steps       INTEGER,
  score       INTEGER,                   -- worked out by the server's replay
  rings       INTEGER,
  ring_names  TEXT,
  eaten       INTEGER,
  len         INTEGER,
  best_combo  INTEGER,
  time_ms     INTEGER,
  boosts      INTEGER,
  claimed     INTEGER,                   -- the score the browser showed (for spotting mismatches)
  flags       TEXT,                      -- comma list: mismatch, too_fast, late
  counts      INTEGER NOT NULL DEFAULT 0 -- 1 if eligible for the leaderboard
);
CREATE UNIQUE INDEX runs_player_n ON runs(player_id, n);

CREATE TABLE limits (
  k           TEXT PRIMARY KEY,
  n           INTEGER NOT NULL,
  reset_at    INTEGER NOT NULL
);
