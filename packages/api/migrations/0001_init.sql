-- gitforage accounts, first schema. This is the whole list of what is stored.
-- Timestamps are Unix epoch milliseconds.

CREATE TABLE users (
  github_id  INTEGER PRIMARY KEY CHECK (github_id > 0),
  login      TEXT    NOT NULL,
  avatar_url TEXT    NOT NULL,
  created_at INTEGER NOT NULL
);

-- Only the SHA-256 of the session id is stored; the id itself lives in the cookie.
CREATE TABLE sessions (
  hash       TEXT    PRIMARY KEY,
  github_id  INTEGER NOT NULL REFERENCES users (github_id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL
);
CREATE INDEX sessions_by_user ON sessions (github_id);

CREATE TABLE prefs (
  github_id  INTEGER PRIMARY KEY REFERENCES users (github_id) ON DELETE CASCADE,
  json       TEXT    NOT NULL,
  updated_at INTEGER NOT NULL
);

-- share: reserved for a later opt-in to aggregate counts. Defaults to 0; nothing reads it yet.
CREATE TABLE marks (
  github_id  INTEGER NOT NULL REFERENCES users (github_id) ON DELETE CASCADE,
  full_name  TEXT    NOT NULL COLLATE NOCASE,
  mark       TEXT    NOT NULL CHECK (mark IN ('keep', 'skip')),
  share      INTEGER NOT NULL DEFAULT 0 CHECK (share IN (0, 1)),
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (github_id, full_name)
);

-- Sign-in attempts in flight: keyed by the SHA-256 of the OAuth state, holding the PKCE
-- verifier server-side. Single use (deleted when the callback reads it), 10-minute expiry.
CREATE TABLE oauth_states (
  state_hash TEXT    PRIMARY KEY,
  verifier   TEXT    NOT NULL,
  return_to  TEXT    NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX oauth_states_by_expiry ON oauth_states (expires_at);
