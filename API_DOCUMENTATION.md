# Lunch Master: API

Base URL: the app's own origin (e.g. `https://lunch-master.<account>.workers.dev`). All bodies are JSON (`Content-Type: application/json`, max 32 KB).

**Authentication:** a session cookie (`__Host-lm_session` on HTTPS), set by `POST /auth/code`. There are no API keys.

**CSRF:** every non-GET request must carry an `Origin` header equal to the app's origin, or it gets `403 bad_origin`. Browsers do this automatically.

**Errors** always look like:
```json
{ "error": { "code": "validation_failed", "message": "Amount must be more than zero…", "details": { "field": "amount" } } }
```

| Status | Codes | Meaning |
|---|---|---|
| 400 | `validation_failed`, `invalid_json`, `invalid_reference` | Bad input. `details.field` names the field when there is one. |
| 401 | `unauthenticated`, `wrong_code` | Not signed in or session expired; wrong group code |
| 403 | `bad_origin` | Cross-site request |
| 404 / 405 | `not_found` / `method_not_allowed` | Doesn't exist / wrong method |
| 409 | `conflict`, `person_in_use`, `duplicate_name` | Someone changed it first, or the change would break integrity |
| 413 / 415 | `payload_too_large` / `unsupported_media_type` | Body over 32 KB / not JSON |
| 422 | `limit_reached` | App-level cap reached (outings, expenses, adjustments) |
| 429 | `rate_limited` | More than 60 writes in a minute, or 10 wrong codes from one network in 15 minutes |
| 500 / 503 | `internal_error`, `database_error`, `not_configured` | Server problem; details go to the Worker logs, never to the client |

**Amounts:** send `amount` as typed text: `"1196"`, `"1,196.50"`, `"2088-169-179"`, `"3300/2"`. The server parses it into paise and also stores the text. Responses use `amountPaise` (integer).

**The outing object** (returned by most endpoints as `outing`, or directly by `GET /api/outings/:id`):
```json
{
  "outing":   { "id": "…", "name": "Krishnagiri", "currency": "₹", "version": 1, "rev": 16, "createdAt": 0, "updatedAt": 0 },
  "members":  [ { "id": "…", "name": "Meera" } ],
  "expenses": [ { "id": "…", "date": "2026-09-19", "description": "Stay", "paidBy": "<memberId>", "amountPaise": 500000,
                  "expr": "5000", "version": 1, "shares": [ { "memberId": "…", "weight": 1 } ],
                  "createdByName": "Meera", "updatedByName": "Meera", "createdAt": 0, "updatedAt": 0 } ],
  "transfers": [ { "id": "…", "from": "<memberId>", "to": "<memberId>", "kind": "owes", "amountPaise": 100000,
                   "note": "Bet", "date": "2026-09-19", "createdByName": "Meera", "createdAt": 0 } ],
  "me": "<userId>",
  "summary": { "total": 3599800, "paid": {…}, "share": {…}, "adj": {…}, "net": { "<memberId>": 456385 },
               "perExpense": { "<expenseId>": { "<memberId>": 71429 } },
               "settle": [ { "from": "<memberId>", "to": "<memberId>", "amountPaise": 501114 } ] }
}
```
`net` > 0 means the person gets money back. `settle` is the suggested list of payments.

## Sign-in (`/auth`)

| Method | Path | Notes |
|---|---|---|
| POST | `/auth/code` `{code}` | Right code, no name → `{needName: true, names: [...]}` (the names already used, to pick from). Sets no cookie. |
| POST | `/auth/code` `{code, name}` | Right code → `{needPin: 'set' \| 'enter', name}`: `set` for a name with no PIN yet, `enter` otherwise (`name` as stored). Sets no cookie and creates nothing. |
| POST | `/auth/code` `{code, name, pin}` | Name without a PIN yet: the PIN becomes theirs (the person is created if new) → `{user: {id, name}}` and the session cookie (180 days). Name with a PIN: the right PIN → the same; wrong → 401 `wrong_pin`; after 5 wrong PINs for that name in 15 minutes → 429. A PIN is 4–6 digits (else 400, `field: pin`). If someone set a PIN for that name between the two steps → 409 `pin_taken`. Names are matched ignoring case (1–40 characters). |
| | | Wrong code → 401 `wrong_code`. After 10 wrong codes from one network in 15 minutes, every attempt from it gets 429. No code configured → 503 `not_configured`. Spaces around the code are ignored. |
| POST | `/auth/logout` | Deletes the session on the server and clears the cookie. 204. |

## Account and outings

| Method | Path | Who | Body / query | Returns |
|---|---|---|---|---|
| GET | `/api/health` | none | | `{ok, env}`; 503 if the database is unreachable |
| GET | `/api/me` | signed in | | `{user: {id, name}}` |
| GET | `/api/outings` | signed in | | `{outings: [{id, name, currency, rev, createdAt, updatedAt}]}`: only outings with you on their list |
| GET | `/api/people` | signed in | | `{names: [...]}`: sign-in names, for suggestions when listing people |
| POST | `/api/outings` | signed in | `{name, currency?, members: [{name}]}` (2–50 people) | 201 `{id, outing}` |
| GET | `/api/outings/:id` | signed in | optional `If-None-Match` | the outing + `ETag`; **304** if unchanged |
| PATCH | `/api/outings/:id` | signed in | `{name, currency, members: [{id?, name}], version}` | `{id, outing}`; members without `id` are added, missing ones removed (409 if used) |
| DELETE | `/api/outings/:id` | signed in | | 204; removes everything in it (the history stays) |

## Expenses

| Method | Path | Who | Body | Returns |
|---|---|---|---|---|
| POST | `/api/outings/:id/expenses` | signed in | `{date, description, paidBy, amount, split: [{memberId, weight?}]}` | 201 `{id, outing}` |
| PUT | `/api/outings/:id/expenses/:eid` | signed in | same + `version` | `{id, outing}`; 409 if `version` is stale |
| DELETE | `/api/outings/:id/expenses/:eid?version=N` | signed in | | `{outing}`; 409 if stale |

## Adjustments and payments

| Method | Path | Who | Body | Returns |
|---|---|---|---|---|
| POST | `/api/outings/:id/transfers` | signed in | `{from, to, kind: "paid"\|"owes", amount, note?, date?}` | 201 `{id, outing}` A `paid` one: 403 `not_involved` unless you are its payer or receiver. |
| DELETE | `/api/outings/:id/transfers/:tid` | signed in | | `{outing}` A `paid` one: 403 `not_involved` unless you are its payer or receiver. |
| POST | `/api/outings/:id/settle` | signed in | `{from, to, amountPaise, rev}` | 201 `{id, outing}`. Records a "paid" adjustment **only if** `rev` is current and the payment is in the current settle-up list; otherwise 409. 403 `not_involved` unless you are the payer or the receiver. |

## History and export

| Method | Path | Who | Returns |
|---|---|---|---|
| GET | `/api/outings/:id/activity` | signed in | `{activity: [{action, entity, entityId, detail, at, userName}]}`, newest first, last 50 |
| GET | `/api/outings/:id/export?format=csv` | signed in | CSV download (UTF-8 BOM, opens in Excel). Cells starting `= + - @` are prefixed with `'` so formulas can't run. |
| GET | `/api/outings/:id/export?format=json` | signed in | JSON download of the outing and balances |
