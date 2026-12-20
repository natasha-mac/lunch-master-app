-- Lunch Master schema v1. Cloudflare D1 (SQLite). D1 enforces foreign keys.
-- Money is stored as INTEGER paise. Times are Unix milliseconds. Dates are 'YYYY-MM-DD'.

CREATE TABLE users (
  id          TEXT PRIMARY KEY,
  google_sub  TEXT UNIQUE,
  email       TEXT NOT NULL UNIQUE COLLATE NOCASE CHECK (length(email) BETWEEN 3 AND 254),
  name        TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 100),
  created_at  INTEGER NOT NULL
);

CREATE TABLE sessions (
  token_hash  TEXT PRIMARY KEY,               -- SHA-256 of the cookie token; the token itself is never stored
  user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at  INTEGER NOT NULL,
  expires_at  INTEGER NOT NULL
);
CREATE INDEX sessions_user ON sessions(user_id);
CREATE INDEX sessions_expiry ON sessions(expires_at);

CREATE TABLE outings (
  id          TEXT PRIMARY KEY,
  name        TEXT NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 80),
  currency    TEXT NOT NULL DEFAULT '₹' CHECK (length(currency) BETWEEN 1 AND 4),
  version     INTEGER NOT NULL DEFAULT 1,     -- optimistic lock for name/currency/people edits
  rev         INTEGER NOT NULL DEFAULT 1,     -- bumps on any change inside the outing (polling / ETag)
  created_by  TEXT NOT NULL REFERENCES users(id),
  created_at  INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL
);

CREATE TABLE outing_access (
  outing_id   TEXT NOT NULL REFERENCES outings(id) ON DELETE CASCADE,
  user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role        TEXT NOT NULL CHECK (role IN ('owner', 'editor')),
  created_at  INTEGER NOT NULL,
  PRIMARY KEY (outing_id, user_id)
);
CREATE INDEX outing_access_user ON outing_access(user_id);

-- People who share costs in an outing (names, not accounts).
CREATE TABLE members (
  id          TEXT PRIMARY KEY,
  outing_id   TEXT NOT NULL REFERENCES outings(id) ON DELETE CASCADE,
  name        TEXT NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 40),
  position    INTEGER NOT NULL,
  UNIQUE (outing_id, id)                      -- target of composite FKs: references stay inside one outing
);
CREATE UNIQUE INDEX members_name ON members(outing_id, name COLLATE NOCASE);

CREATE TABLE expenses (
  id            TEXT PRIMARY KEY,
  outing_id     TEXT NOT NULL REFERENCES outings(id) ON DELETE CASCADE,
  date          TEXT NOT NULL CHECK (date GLOB '[0-9][0-9][0-9][0-9]-[0-1][0-9]-[0-3][0-9]'),
  description   TEXT NOT NULL CHECK (length(trim(description)) BETWEEN 1 AND 120),
  paid_by       TEXT NOT NULL,
  amount_paise  INTEGER NOT NULL CHECK (typeof(amount_paise) = 'integer' AND amount_paise > 0 AND amount_paise <= 10000000000),
  expr          TEXT CHECK (expr IS NULL OR length(expr) <= 60),
  version       INTEGER NOT NULL DEFAULT 1,
  created_by    TEXT NOT NULL REFERENCES users(id),
  created_at    INTEGER NOT NULL,
  updated_by    TEXT NOT NULL REFERENCES users(id),
  updated_at    INTEGER NOT NULL,
  UNIQUE (outing_id, id),
  FOREIGN KEY (outing_id, paid_by) REFERENCES members(outing_id, id)
);
CREATE INDEX expenses_outing ON expenses(outing_id, date, created_at);
CREATE INDEX expenses_payer ON expenses(outing_id, paid_by);

CREATE TABLE expense_shares (
  outing_id   TEXT NOT NULL,
  expense_id  TEXT NOT NULL,
  member_id   TEXT NOT NULL,
  weight      INTEGER NOT NULL DEFAULT 1 CHECK (typeof(weight) = 'integer' AND weight BETWEEN 1 AND 100),
  PRIMARY KEY (expense_id, member_id),
  FOREIGN KEY (outing_id, expense_id) REFERENCES expenses(outing_id, id) ON DELETE CASCADE,
  FOREIGN KEY (outing_id, member_id) REFERENCES members(outing_id, id)
);
CREATE INDEX expense_shares_member ON expense_shares(outing_id, member_id);

-- "paid": a settle-up payment already made. "owes": a debt outside the shared bills (bet, loan).
CREATE TABLE transfers (
  id            TEXT PRIMARY KEY,
  outing_id     TEXT NOT NULL REFERENCES outings(id) ON DELETE CASCADE,
  from_member   TEXT NOT NULL,
  to_member     TEXT NOT NULL,
  kind          TEXT NOT NULL CHECK (kind IN ('paid', 'owes')),
  amount_paise  INTEGER NOT NULL CHECK (typeof(amount_paise) = 'integer' AND amount_paise > 0 AND amount_paise <= 10000000000),
  note          TEXT NOT NULL DEFAULT '' CHECK (length(note) <= 120),
  date          TEXT NOT NULL CHECK (date GLOB '[0-9][0-9][0-9][0-9]-[0-1][0-9]-[0-3][0-9]'),
  created_by    TEXT NOT NULL REFERENCES users(id),
  created_at    INTEGER NOT NULL,
  CHECK (from_member <> to_member),
  FOREIGN KEY (outing_id, from_member) REFERENCES members(outing_id, id),
  FOREIGN KEY (outing_id, to_member) REFERENCES members(outing_id, id)
);
CREATE INDEX transfers_outing ON transfers(outing_id, created_at);
CREATE INDEX transfers_from ON transfers(outing_id, from_member);
CREATE INDEX transfers_to ON transfers(outing_id, to_member);

CREATE TABLE invites (
  token_hash  TEXT PRIMARY KEY,               -- SHA-256 of the invite token
  outing_id   TEXT NOT NULL REFERENCES outings(id) ON DELETE CASCADE,
  role        TEXT NOT NULL DEFAULT 'editor' CHECK (role IN ('editor')),
  created_by  TEXT NOT NULL REFERENCES users(id),
  created_at  INTEGER NOT NULL,
  expires_at  INTEGER NOT NULL,
  revoked_at  INTEGER
);
CREATE INDEX invites_outing ON invites(outing_id);

-- Who changed what. No FK to outings so history outlives a deleted outing.
CREATE TABLE audit_log (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  outing_id   TEXT,
  user_id     TEXT,
  action      TEXT NOT NULL,
  entity      TEXT NOT NULL,
  entity_id   TEXT,
  detail      TEXT,                           -- JSON
  at          INTEGER NOT NULL
);
CREATE INDEX audit_outing ON audit_log(outing_id, at);

CREATE TABLE rate_limits (
  bucket        TEXT NOT NULL,
  window_start  INTEGER NOT NULL,
  count         INTEGER NOT NULL,
  PRIMARY KEY (bucket, window_start)
);

-- Inserting a row that is not exactly 1 aborts the whole batch (D1 batches are transactions).
-- Used for "only if the version still matches" preconditions. Always emptied at batch end.
CREATE TABLE _guard (ok INTEGER NOT NULL CHECK (ok = 1));
