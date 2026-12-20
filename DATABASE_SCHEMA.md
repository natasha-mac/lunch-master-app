# Lunch Master: Database Schema

Cloudflare D1 (SQLite) with foreign keys enforced. The source of truth is `migrations/` (`0001_init.sql`, then `0002_group_code.sql`, which replaced Google accounts with names, then `0003_personal_pin.sql`, which added personal PINs and ended existing sessions); this page explains the result.

Conventions: money is **INTEGER paise**. Times are Unix **milliseconds**. Dates are `'YYYY-MM-DD'` text. IDs are random URL-safe strings (16 characters).

## Tables

| Table | Purpose | Key columns and rules |
|---|---|---|
| `users` | Names people picked after entering the group code | `name` unique (case-insensitive), 1–40 characters; `pin_hash` = salted SHA-256 of their PIN, empty until chosen |
| `sessions` | Signed-in browsers | `token_hash` = SHA-256 of the cookie token (the token itself is never stored); `expires_at` (180 days) |
| `outings` | A trip or a running tab | `version` (optimistic lock for name and people); `rev` (bumps on **any** change inside the outing; used for ETag polling and "Mark as paid") |
| `members` | Names that share costs (not accounts) | `UNIQUE(outing_id, id)` is the target of composite foreign keys; name unique per outing, ignoring case; `position` keeps the order |
| `expenses` | Bills | `amount_paise` CHECK: integer, > 0, ≤ 10¹⁰; `expr` = the typed sum (e.g. `3300/2`); FK `(outing_id, paid_by)` → members; `version`; `created_by` / `updated_by` → users |
| `expense_shares` | Who splits each bill | PK `(expense_id, member_id)`; `weight` 1–100 (the UI uses 1); composite FKs keep the expense and member in the same outing |
| `transfers` | Adjustments | `kind` = `paid` (a settle-up payment made) or `owes` (a debt outside the bills, e.g. a bet); CHECK `from_member <> to_member`; composite FKs |
| `audit_log` | Who changed what | No FK to outings, so history outlives a deleted outing; `detail` is JSON |
| `rate_limits` | Per-person write counter and wrong-code counter | PK `(bucket, window_start)`; old windows are pruned automatically |
| `_guard` | Batch preconditions | `CHECK (ok = 1)`; always emptied at the end of each batch. See ARCHITECTURE.md. |

## Integrity guarantees (enforced by the database, not only the app)

- An expense can't be paid by, or split with, someone from **another outing**. Composite foreign keys `(outing_id, member_id)` → `members(outing_id, id)` enforce this.
- A person who appears in any expense or adjustment **can't be deleted** (FK violation → API 409 `person_in_use`).
- Amounts must be whole paise above zero. Dates must be well-formed.
- Deleting an outing **cascades** in one statement: people, expenses, shares, adjustments.
- Two people in one outing can't share a name, ignoring case.

Each of these was probed directly against a local D1 database, and the API tests (`test/api/integrity.test.js`) cover them again through the API.

## Indexes

`sessions(user_id)`, `sessions(expires_at)`, `members(outing_id, name NOCASE)` unique, `expenses(outing_id, date, created_at)`, `expenses(outing_id, paid_by)`, `expense_shares(outing_id, member_id)`, `transfers(outing_id, created_at)`, `transfers(outing_id, from_member)`, `transfers(outing_id, to_member)`, `audit_log(outing_id, at)`.

## Migrations

- Files in `migrations/` are numbered and applied in order. D1 records the applied ones in `d1_migrations`.
- Local: `npm run db:migrate:local`. Production: the deploy workflow runs `wrangler d1 migrations apply lunch_master --remote` before deploying.
- **Rules:** never edit a migration that has been applied. Add a new file. Changes that would drop or rewrite data need the owner's explicit approval and a fresh backup first.

## Backups and restore

- **Time Travel** (built into D1): restore to any minute in the last 7 days on the Free plan:
  `npx wrangler d1 time-travel restore lunch_master --timestamp <unix-seconds or RFC3339>`
- **Weekly encrypted export** (`ops/github-workflows/backup.yml`, run from a private copy of the repository): `wrangler d1 export` → AES-256 with `BACKUP_PASSPHRASE` → private workflow artifact kept 90 days.
  To restore: download the artifact, then
  `openssl enc -d -aes-256-cbc -pbkdf2 -iter 600000 -in backup.sql.enc -out backup.sql`,
  then load it into a **new** database and point `wrangler.jsonc` at it (never overwrite the live one blind).
- **In-app export:** every outing can be downloaded as CSV or JSON from the footer.

## Capacity (free plan)

| Limit | Free plan | Lunch Master estimate |
|---|---|---|
| Storage per database | 500 MB | < 5 MB after years |
| Rows read per day | 5,000,000 | ~70,000 at 20 active people |
| Rows written per day | 100,000 | ~500 |

App-level caps protect the quota: 500 outings in total, 2,000 expenses and 1,000 adjustments per outing, and 60 writes per person per minute.
