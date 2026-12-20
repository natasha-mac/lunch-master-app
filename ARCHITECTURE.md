# Lunch Master: Architecture

Lunch Master is one Cloudflare Worker that serves the web page and a small JSON API, backed by a Cloudflare D1 (SQLite) database. People get in with one shared group code, then pick their name and enter their personal PIN. Each outing is visible only to the people listed on it. Everything runs on free tiers; see `HOSTING_AND_COST_PLAN.md` for the limits and costs.

```
Browser ──HTTPS──► Cloudflare Worker "lunch-master"
                    ├─ /            static files from public/ (served by the platform, no Worker code runs)
                    ├─ /auth/*      group code + name → session cookie; Lock (sign-out)
                    ├─ /api/*       JSON API: validation → authorization → database → balances
                    └─ DB binding ─► D1 database "lunch_master"
GitHub Actions: CI on every push · manual deploy · weekly encrypted database backup
```

## Code map

| Path | What it does |
|---|---|
| `public/index.html` | The page. Same layout as the approved prototype (`prototype/index.html`). No inline scripts or styles, because the CSP forbids them. |
| `public/css/app.css` | The prototype's styles copied unchanged, plus a short section of additions (name picker, history). Fonts are self-hosted (`public/fonts`, copied by `npm run build`). |
| `public/js/app.js` | The browser app: renders, calls the API, polls for changes, shows dialogs, toasts and undo. |
| `public/js/shared/money.js` | Parses typed amounts (`2088-169-179`) into integer paise and formats money. Used by the browser and the server. |
| `public/js/shared/settle.js` | Balances and settle-up (the workbook's Summary sheet and `GenerateSettlement` macro). Used by the browser and the server, so both always agree. |
| `src/index.ts` | Worker entry: routes `/auth/*` and `/api/*`, and turns errors into JSON. |
| `src/http.ts` | Env type, errors, JSON responses, security headers, cookies, Origin check, tokens. |
| `src/auth.ts` | Group-code check (constant-time, wrong-code limit), name pick, sessions, Lock. |
| `src/validate.ts` | Server-side validation of every request body. |
| `src/api.ts` | API routes. |
| `src/db.ts` | All SQL. Multi-step changes run in one D1 batch (a transaction). |
| `migrations/` | Database schema, applied in order by `wrangler d1 migrations apply`. |
| `scripts/` | Group-code generator (`access-code.mjs`), font copy, local seed, test server, migration from the old artifact. |
| `test/` | Unit (vitest), API/integration (vitest + real local Worker), end-to-end (Playwright). |

## Request flow

1. Static files go straight from Cloudflare's asset store, with security headers from `public/_headers`. They don't count as Worker requests.
2. `/api/*` and `/auth/*` always run the Worker (`run_worker_first` in `wrangler.jsonc`).
3. For an API call the Worker:
   - checks `Origin` on every write (CSRF defence, on top of `SameSite=Lax` cookies);
   - looks up the session (cookie token → SHA-256 → `sessions` table);
   - rate-limits writes to 60 per person per minute;
   - validates the body;
   - checks the outing exists (404 otherwise);
   - runs the change as one D1 batch, which also bumps the outing's `rev` and writes an audit row;
   - returns the whole outing with balances computed by `settle.js`.

## Key design decisions

| Decision | Why |
|---|---|
| **Money in integer paise** | No floating-point drift. Each person's total share is their exact fair share rounded with the largest-remainder method, so shares add up to the total exactly and every balance is within 1 paisa of the workbook. Per-expense splits shown in the table and the export are rounded within each expense (ties rotate between people). |
| **Balances computed, never stored** | One source of truth (expenses + adjustments). The server returns them with every read; the browser never decides money on its own. |
| **Optimistic locking** | Expenses and outings carry a `version`. Saving with an old version returns 409, and the dialog explains it and keeps what you typed. |
| **Atomic preconditions with `_guard`** | D1 batches are transactions but have no "if". Inserting `(SELECT CASE WHEN version = ? THEN 1 ELSE 0 END)` into a table that only accepts `1` aborts the whole batch when the condition fails. |
| **"Mark as paid" checks the live list** | The client sends the pair, the amount and the `rev` it saw. The server recomputes the settle-up list and records the payment only if that exact payment is still suggested and nothing changed since. Two people pressing it at once record it once. |
| **Polling, not WebSockets** | Every 20 s while the tab is visible, and on focus, the page asks for the outing with `If-None-Match`. Unchanged → `304` with no body. That fits the free tier with large headroom. |
| **One group code** | The code gets you to the name step; it doesn't show any outing by itself. The code is 20 random characters (~121 bits); the server stores only its SHA-256 (`ACCESS_CODE_HASH` secret) and compares in constant time. Wrong codes: 10 per network per 15 minutes. No code configured → nobody gets in (fails closed). |
| **Names with a personal PIN** | After the code, each person picks or types a name (unique, ignoring case) and enters its PIN, 4–6 digits, chosen the first time the name is used. PINs are stored as salted SHA-256 fingerprints; 5 wrong PINs per name per 15 minutes, then 429. With 4–6 digits the protection is that limit plus the group code in front of it, not the hash. A forgotten PIN is cleared by the "Reset a PIN" GitHub workflow. Before someone has chosen a PIN, whoever first signs in with that name chooses it. The name is recorded on every change ("Added by …", Recent changes). |
| **Outings for their people only** | You see an outing when one of its people has your sign-in name (ignoring case). Listing, opening, editing, deleting, history and export all check this; to anyone else the outing answers 404, as if it didn't exist. Everyone listed can do everything in it, including deleting it, except that a payment ("Mark as paid", a hand-entered "paid" adjustment, or removing one) can only be recorded or removed by its payer or receiver; "owes" adjustments stay open to everyone listed. A new outing starts with its creator on the list; leaving yourself off needs a second Save. |
| **Sessions** | A random token in an HttpOnly, SameSite=Lax cookie (`__Host-` on HTTPS), 180 days. Only its SHA-256 is stored. Lock deletes it on the server. |
| **Strict CSP** | `script-src 'self'; style-src 'self'`, no third-party requests, self-hosted fonts. Inline style attributes are blocked, so bar widths and the chart size are set through the CSSOM. |
| **Portability** | All SQL is in `src/db.ts` and is plain SQLite. Moving to Turso, or to Postgres with small changes, needs no change elsewhere. The money logic is plain JS with no platform dependencies. |

## Phones and the home screen

- **Home-screen app:** `public/manifest.webmanifest`, icons in `public/icons/` (rendered from the SVGs by `node scripts/make-icons.mjs`), and Apple tags in `index.html`. Added to a home screen it opens full screen with the wine status bar. There is deliberately **no service worker**: nothing is cached offline, so figures are never stale.
- **Phone layout** (`app.css`, last section): expenses become two-line cards; dialogs keep Cancel/Save pinned at the bottom; notch-safe spacing (`env(safe-area-inset-*)`).
- **Touch screens** (`pointer: coarse`): every tap target is at least 44 px, and the amount field gets **+ − × ÷** keys because phone number pads have no signs. Desktop is unchanged.
- **"Add to home screen"** in the footer (phones and tablets only): uses Chrome's install prompt where available, otherwise shows the iPhone/Android steps. Hidden once it already runs from the home screen.

## Changes from the prototype (deliberate, visible)

- The lock screen stays, but the code is checked by the server, not by decrypting data in the browser. After the code you pick your name, once per device. **Lock** ends the session on the server and clears every figure from the page.
- Footer: **Download CSV / JSON** and **Recent changes** (audit history).
- Each expense shows "Added by …". The description in each row is a real button, so rows can be edited with the keyboard and screen readers.
- The settle-up footer says "A short way to settle up" instead of the incorrect "Fewest payments possible".
- Dialogs stay open until the server confirms the save and show the server's error message. Amounts must be above zero.
- Undo always acts on the outing it came from, even after switching outings.

The colours, fonts, layout, chart, receipt, balances, table and dialogs are unchanged.
