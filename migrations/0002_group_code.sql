-- Sign-in by one group code instead of Google accounts.
-- People are now identified by the name they pick after entering the code, so `users` loses the
-- Google/email columns, and per-outing access and invite links go (everyone in the group sees every outing).
-- Rebuilds `users` with the standard SQLite steps; foreign keys from other tables keep pointing at it.
-- Outings, expenses, adjustments and history are kept. Existing sessions end (everyone enters the code once).

PRAGMA defer_foreign_keys = on;

CREATE TABLE users_new (
  id          TEXT PRIMARY KEY,
  name        TEXT NOT NULL UNIQUE COLLATE NOCASE CHECK (length(trim(name)) BETWEEN 1 AND 40),
  created_at  INTEGER NOT NULL
);
-- Names become the identity, so they must be unique (ignoring case). Duplicates get " 2", " 3", ... in sign-up order.
INSERT INTO users_new (id, name, created_at)
SELECT id, CASE WHEN rn = 1 THEN n ELSE substr(n, 1, 36) || ' ' || rn END, created_at
FROM (
  SELECT id, created_at, n,
         row_number() OVER (PARTITION BY lower(n) ORDER BY created_at, id) AS rn
  FROM (SELECT id, created_at, substr(coalesce(nullif(trim(name), ''), 'Person'), 1, 40) AS n FROM users)
);

DROP TABLE invites;
DROP TABLE outing_access;
DROP TABLE users;
ALTER TABLE users_new RENAME TO users;

PRAGMA defer_foreign_keys = off;
