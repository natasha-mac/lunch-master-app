# Lunch Master — Production Readiness Audit

Audit date: 6 Dec 2026. Scope: the whole application as it exists today. No code was changed for this audit.

## 0. Verdict

**Lunch Master is a well-behaved prototype, not a production application.** The UI and the settlement maths are solid and match the original Excel to the paisa. But the app has never run end-to-end against its real shared database. It has no backend of its own, so nothing is enforced server-side. It has no per-person identity, no tests, no version control and no backups. Several data-integrity bugs would produce wrong money records under normal multi-user use.

The most important finding is structural. The app runs inside a Claude artifact, and that platform cannot meet most of your acceptance criteria. It has no server-side validation or roles, no migrations, no CI/CD deploy, no monitoring and no custom domain, and every user needs a Claude account. Making Lunch Master "deployable and usable by real users" in the sense of your brief means moving it to its own hosting with a small backend. The UI can be carried over almost unchanged (section 6).

| Area | Rating | One-line reason |
|---|---|---|
| UI / UX | Good | Approved direction. Minor accessibility gaps. |
| Business logic (split + settle) | Good, with caveats | Matches Excel. Uses floating-point money. One misleading claim in the UI. |
| Data persistence | Unverified | The live shared database has never been written to by the real page. |
| Backend | Absent | No server code exists. All logic runs in the browser. |
| Authentication | Weak | One shared group password, no individual accounts, no rotation. |
| Authorization | Absent | Anyone with write access to the page can delete or alter all data, even without the password. |
| Testing | Absent | No automated tests. Only manual checks done during this session. |
| Deployment / ops | Absent | No repo, no CI, no monitoring, no backups. Source lives in a temporary session folder. |

---

## 1. Existing application architecture

### 1.1 What exists

| Item | Detail |
|---|---|
| Source | One file, `index.html` (~400 lines): inline CSS, inline vanilla JavaScript, no framework, no build step, no dependencies except Google Fonts (Fraunces, Inter). |
| Hosting | Published as a private Claude artifact. Shared with nobody (`read: owner`). |
| Runtime | Runs in a sandboxed iframe on claude.ai with a platform content-security policy. Network access only to the platform APIs and whitelisted CDNs. |
| Database | The artifact platform's `db` capability: a hosted JSON document store (Firestore-like), realtime snapshots, last-writer-wins, **no transactions, no server-side validation, no server code**. 25,000-document cap. |
| Access rules | Default platform rules (`db: {}`): any signed-in person the page is shared with can read; Contributor level and above can write and delete **any** document. |
| Identity | `user` capability declared, used only to check `can("data.write")`. User identity is never recorded on data. |
| Encryption | Every record is AES-GCM-256 encrypted in the browser. The key comes from the group password via PBKDF2-SHA-256 (310,000 iterations). The salt and a password verifier are hard-coded in the page. |
| Offline fallback | If the platform database is unavailable (signed out, not served, or no answer within ~10 s), the app silently switches to a **browser-only localStorage store** (`localDb`, `index.html:229`). |
| Version history | The artifact platform keeps prior page versions (4 so far), which is the only version history. No git. |

### 1.2 Runtime flow

```
Browser (claude.ai iframe)
 ├─ Lock screen ── password ─► PBKDF2 ─► AES key ─► verify against CHECK blob
 │                                  └─ "Remember" stores the raw key in localStorage
 ├─ claude.use("db") ──► platform document store (realtime)      ← shared mode
 │        └─ null ──► localDb() in localStorage                    ← browser-only mode
 ├─ onSnapshot(trips / expenses / transfers) ─► decrypt each doc ─► in-memory maps
 ├─ compute(): balances + greedy settlement (pure function)
 └─ render(): rebuilds the whole page and the SVG flow on every change
```

### 1.3 Data model (as stored)

```
trips/{tripId}                       { v, iv, ct } → { name, cur, members:[{id,name}], created }
trips/{tripId}/expenses/{expenseId}  { v, iv, ct } → { date, desc, paidBy, expr, amount, split:{memberId:1}, created }
trips/{tripId}/transfers/{id}        { v, iv, ct } → { from, to, kind:"paid"|"owes", amount, note, date, created }
```

Live contents checked today: 15 documents (1 outing, 13 expenses, 1 adjustment), all seeded by me from the Excel file. **No document has ever been written by the real page in shared mode.**

### 1.4 Business logic (parity with `Krishnagiri_Split.xlsm`)

| Excel | App | Difference |
|---|---|---|
| `Spend` row: 1/0 per person, `Share = Amount / SUM(flags)` | `split:{id:1}`, `each = amount / Σweights` | Same for 0/1. The app's maths supports weights (e.g. 2 shares), but the UI cannot set them. In Excel, a flag of 2 would quietly break the formulas. |
| `Summary`: `SUMIF` paid, `SUMPRODUCT` owed, net | `compute()` paid / share / net | Same. |
| Macro `GenerateSettlement`: largest debtor pays largest creditor, repeat | Same greedy loop | The app adds a ₹0.005 tolerance. The macro has none, so float residue could create ₹0.00 payments. |
| Bet column applied by hand *after* settlement | "Owes" adjustment applied to balances *before* settlement | The result is the same here (Tara → Rohan ₹4,167.14), but payment order can differ in other data. This is a business-logic change made in the prototype and it needs your sign-off. |
| — | "Paid" adjustments (mark-as-paid) | New feature. Not in Excel. |

---

## 2. Feature-by-feature audit

Status key: **Works** = verified by me in a browser. **Local only** = verified only in browser-only mode. **Untested live** = the code path for the shared database has never run. **Bug** = defect confirmed by reading the code.

| # | Feature | Status | Evidence / notes |
|---|---|---|---|
| F1 | Lock screen, password check | Works (local) | Wrong password rejected, right one accepted (tested on localhost). It **fails on non-secure origins** (seen in the preview's `data:` snapshot). claude.ai is HTTPS, so this is expected to work there, but that hasn't been verified. |
| F2 | Remember on this device | Works (local) | Stores the **raw AES key** in localStorage indefinitely (`index.html:325`). See S4. |
| F3 | Lock button | Works, Bug | Unsubscribes and hides the app, but **leaves all rendered data in the DOM** (`index.html:334`). Anyone with dev tools on that device can still read the last outing. |
| F4 | Shared realtime data | **Untested live** | Every shared-mode write, read, live update and error path is unexercised. This is the core of the app. |
| F5 | Browser-only fallback | Works, **hazard** | Switches silently when the database is unavailable. In this session your "Daily Lunch" outing was saved only in a preview browser and never reached the group. Users cannot tell which mode they're in except from a footer line. |
| F6 | Create / edit outing, members, currency | Works (local) | Validation: name required, ≥2 people, unique names. Concurrent edits to members overwrite each other (whole-document write). |
| F7 | Delete outing | Works (local), **Bug** | Deletes children one by one from the browser (`index.html:379`). A network drop midway leaves orphaned or partial data. There's no undo for an outing. |
| F8 | Add / edit expense | Works (local), **Bugs** | (a) **Negative and zero amounts accepted** (`index.html:352-354`, no `> 0` check). (b) The dialog closes *before* the save resolves, so a failed save loses the typed entry. (c) No length limits on text. |
| F9 | Amount expressions (`2088-169-179`) | Works | Own safe parser (no `eval`). Unit-checked manually. |
| F10 | Delete expense + undo | Works (local), **Bug** | Undo writes to the *currently selected* outing (`path()` uses the global `tid`, `index.html:257`). Switch outing within 6 s and click Undo, and the expense is restored into the **wrong outing**. |
| F11 | Settlement list ("Settle up") | Works | Numbers match Excel exactly (verified). The UI copy "Fewest payments possible" is **false**. The greedy method is a good heuristic but not guaranteed minimal (finding the true minimum is NP-hard). |
| F12 | Mark as paid | Works (local), **Bug** | Uses the row's *index* into `last.settle` (`index.html:384`). If another person's change arrives between render and click, the index points to a **different pair and amount**, recording a wrong payment. This is realistic in live use. |
| F13 | Adjustments ("paid" / "owes") + remove + undo | Works (local) | Same wrong-outing undo bug as F10. |
| F14 | Balances panel | Works | Display only. |
| F15 | Who-pays-whom flow chart | Works | Not keyboard-accessible, but the same data is in the settle list. |
| F16 | Expense filter | Works | Text match on description, payer, date. No sort controls, no pagination (fine at current scale). |
| F17 | Copy for group chat | Works (local) | Falls back to a selectable textarea when clipboard access is refused. Not verified inside claude.ai. |
| F18 | Read-only mode for viewers | **Untested** | Depends on `user.can("data.write")`, never exercised. |
| F19 | Top "+ Add expense" button | Works (local) | Verified it opens the form. |
| F20 | Loading / empty / error states | Partial | Loading timeout and empty states exist. Records that fail to decrypt are **silently dropped** (`index.html:245`), so totals become wrong with no warning. Write errors show only a 6-second toast. |
| F21 | Dark / light theme, phone layout | Works | Checked at 375 px and 1280 px in both schemes. |

**Mock or hard-coded data:** none remains in the production path. The Krishnagiri data is real data seeded into the database. Hard-coded items: the password salt and verifier, the ₹ default, and the `en-IN` number format.

---

## 3. Prototype vs production gap analysis

| Production need | Today | Gap |
|---|---|---|
| Real users sign in individually | One shared password | No identity, no "who added this", no revocation per person |
| Roles enforced server-side | No server | Any writer can delete everything |
| Validation enforced server-side | Browser only | A modified client or console call can write anything |
| Atomic operations | None | Outing deletion, member edits and settle-up are non-atomic |
| Audit trail / history | None | Disputes over money cannot be resolved ("who changed this?") |
| Exact money arithmetic | JS floats, rounded to 2 dp for display | Should be integer paise end-to-end |
| Backups and export | None | Deleting the artifact erases all data. There's no export button. |
| Version control | None | Code lives in a temporary session folder and in artifact versions |
| Tests and CI | None | — |
| Monitoring and error logging | None | Errors are visible only to the user who hits them |
| Custom domain, HTTPS under your control | claude.ai URL only | Not possible on the current platform |
| Users without a Claude account | Cannot open it | Every friend needs a Claude account and an explicit share |
| Password rotation | Impossible without re-encrypting by hand | The current password also appears in our chat transcript |

---

## 4. Database and backend audit

There is no backend. The findings below are about the document store and the client code that substitutes for a backend.

1. **No server-side validation or constraints.** Any document shape is accepted. Referential integrity (an expense's `paidBy` must be a member) exists only in the UI.
2. **No transactions.** Multi-document operations (delete outing, settle-up) can half-complete.
3. **Last-writer-wins on whole documents.** Two people editing the same expense, or adding members at the same time, silently lose one edit. There's no version check.
4. **Client clock ordering.** `created` comes from each device's clock, so ordering can be wrong across devices.
5. **Silent data loss on decrypt failure.** Undecryptable records vanish from totals instead of being flagged.
6. **Encrypted fields are not queryable.** Search, sorting and any future reporting must load and decrypt everything in the browser. This is acceptable for hundreds of expenses but not thousands.
7. **Indexing / query optimisation:** not applicable (no queries beyond "whole collection").
8. **Migrations:** none. Documents carry `v:1`, but no code reads it.
9. **Connection pooling / rate limiting:** handled (opaquely) by the platform. It can't be configured or monitored.
10. **Capacity:** 25,000 documents per artifact. At about 1 document per expense, that's fine for a friend group for years, but it's a hard ceiling.
11. **Backups / recovery:** none. Point-in-time recovery doesn't exist on this platform as far as I can see.

---

## 5. Security audit

| ID | Finding | Severity | Detail |
|---|---|---|---|
| S1 | No server-side authorization | **Critical** | Anyone the page is shared with at Contributor level can delete or overwrite every record **without knowing the password**. Encryption protects confidentiality, not integrity or availability. |
| S2 | Ciphertext not bound to its location | High | AES-GCM is used without associated data. A writer can copy an encrypted expense to a new path (double-counting it) or move it into another outing. The app will accept it as genuine. Old versions can be replayed. |
| S3 | Shared password model | High | No per-person revocation. Anyone who ever had the password keeps access forever (including copies of data they downloaded). Rotation needs every record re-encrypted, and no tool exists. |
| S4 | Raw key in localStorage | Medium | "Remember" stores the extractable AES key with no expiry. Any script injection, malicious extension, or shared device gets permanent decryption ability. |
| S5 | Password exposure | Medium | The current password appears in this chat transcript. Treat it as known to anyone who can see this conversation. **Rotate before real use.** |
| S6 | Offline brute-force | Low | The verifier and salt are public in the page source, so guesses can be tested offline. A 9-character random password (~56 bits) with 310k PBKDF2 iterations is impractical to brute-force today. Human-chosen passwords would not be. |
| S7 | XSS | Low | All dynamic values pass through `esc()` or `textContent`. No `innerHTML` with raw data, no `eval`. The platform CSP limits script sources. No issues found. |
| S8 | Lock leaves data in the DOM | Low | See F3. |
| S9 | CSRF / CORS / headers | N/A today | No own server. These become required in the standalone architecture (section 6). |
| S10 | Third-party requests | Low | Google Fonts loads on every visit (privacy and availability). Self-host in production. |
| S11 | Dependency vulnerabilities | None | No dependencies. |
| S12 | File uploads | N/A | None. |

---

## 6. Hosting and deployment recommendations

> **Update 6 Dec 2026:** after the zero-cost requirement (₹0/month, no credit cards), Option B (Azure) is **withdrawn**. The recommended stack is now **Cloudflare Workers + D1 + Google sign-in + GitHub Actions**. See `HOSTING_AND_COST_PLAN.md` for the evaluation, limits, cost comparison and the item-by-item changes to the roadmap below (§6 of that document). The findings in sections 1–5 of this audit are unchanged.

### Option A: Stay on Claude artifacts and harden it

- **What it can fix:** the bugs in section 2, integer money, binding ciphertext to its path (AAD), stricter platform rules (e.g. only the owner deletes outings), recording the platform user id on each change, a JSON export for backups, and removing the silent local fallback.
- **What it can never meet:** server-side validation or roles, migrations, CI/CD, monitoring, a custom domain, or users without Claude accounts.
- **Cost:** none.
- **Verdict:** fine if Lunch Master only ever serves your own group of Claude users. It does **not** satisfy acceptance criteria 4, 7, 9 or 10.

### Option B: Standalone web app on Azure (recommended for your stated goal)

Keep the current HTML/CSS and interaction design. Move the logic into small modules and add a thin API with a relational database.

| Layer | Choice | Why |
|---|---|---|
| Frontend | Same vanilla JS/CSS split into ES modules. Vite build only for bundling and fingerprinting, no UI framework. | Preserves the approved UI exactly and adds no runtime dependencies. |
| Hosting | **Azure Static Web Apps, Free plan** | Free HTTPS, custom domains with free certificates, GitHub Actions deploys, preview environments per pull request. |
| API | **Azure Functions (Node.js / TypeScript), managed by Static Web Apps** | Serverless, scales to zero, same repo. |
| Database | **Azure SQL Database, free offer** (serverless, auto-pause) | Relational fit (groups → members → expenses → shares → transfers), constraints, transactions, built-in automated backups and point-in-time restore. |
| Auth | Static Web Apps built-in auth (decision below) | Server-verified identity on every API call. No passwords to store. |
| Secrets | Static Web Apps application settings. Key Vault only if a secret needs rotation outside deploys. | Avoids an unneeded paid resource. |
| Monitoring | Application Insights (pay-as-you-go with a monthly free data allowance) | Errors, request logs, availability test on `/api/health`. |
| CI/CD | GitHub Actions: lint → unit → API → e2e → deploy to preview → manual approval → production | Repeatable, with rollback by redeploying a previous tag. |

**Expected cost:** about ₹0/month at friend-group scale if the free allowances hold. Pricing and free-offer limits change, so **I will check current pricing and get your approval before creating any resource.** The one likely paid item is Google sign-in (see decision D2).

### Option C: Non-Azure alternatives (for comparison)

Supabase (Postgres + auth incl. Google, free tier) with Vercel or Netlify is a faster route to Google login, and its free tier fits this scale. It doesn't match your Azure preference, so I'm mentioning it for transparency only.

### Data migration (applies to B and C)

This is a one-off, **non-destructive** export. The page decrypts the current data with the group password and downloads JSON, which is then imported by a script into the new database. The artifact and its data stay untouched until you approve a cutover.

---

## 7. Prioritised implementation roadmap (written for Option B; the Azure-specific items are remapped to Cloudflare in `HOSTING_AND_COST_PLAN.md` §6)

Each item: what is missing → why it matters → what to build → dependencies → how it will be tested.

### P0 — Blockers

| ID | Item | Why | Build | Depends on | Test |
|---|---|---|---|---|---|
| P0-1 | **Permanent repo + version control** | The code exists only in a temporary session folder and artifact versions. | Project folder, git repo on GitHub, `main` protected | — | Repo exists. CI runs on push. |
| P0-2 | **Server-side data layer** | Nothing is enforced today. | Azure SQL schema: `groups`, `members`, `memberships(role)`, `expenses`, `expense_shares`, `transfers`, `audit_log`. Amounts as integer paise (`BIGINT`, `CHECK > 0`). Foreign keys, unique member name per group. Versioned SQL migration scripts. | P0-1 | Migration up/down on a throwaway DB. Constraint tests (negative amount rejected, orphan rejected). |
| P0-3 | **Authentication** | Shared password has no identity and no revocation. | Static Web Apps auth (provider per D2). `users` table linked to the identity provider id. Group invite links with expiry. | P0-2, D2 | Auth tests: unauthenticated → 401, other group's data → 403/404. |
| P0-4 | **API with server-side authorization and validation** | Clients must not be trusted. | REST endpoints for groups, members, expenses, transfers and settlement (computed server-side from the same pure function). Input schema validation, `If-Match` version checks for concurrent edits, transactions for multi-row changes. | P0-2, P0-3 | API tests per endpoint: happy path, validation errors, 401/403, version conflict 409, transaction rollback. |
| P0-5 | **Settlement logic as a tested pure module** | Money correctness is the product. | Extract `compute()` into a module working in integer paise. Golden test using the Krishnagiri data (must reproduce ₹5,011.14 / 4,167.14 / 3,517.14 / 2,779.57 / 661.57 / 385.14). | — | Unit tests, including property tests that balances always sum to 0 and settlements clear all balances. |
| P0-6 | **Fix confirmed money bugs** | Wrong records under normal use. | Mark-paid by pair and amount, not index (F12). Undo bound to its outing (F10). Amount > 0 (F8a). Keep dialog open until saved (F8b). Atomic outing delete via API (F7). | P0-4 | Regression test per bug (e2e for F12 race with two browser contexts). |
| P0-7 | **Remove the silent browser-only mode** | Users enter data nobody else sees (it happened in this session). | Production has one data source. Offline means read-only plus a clear banner. | P0-4 | E2E: API down → banner, no local writes. |
| P0-8 | **Data migration and cutover** | Preserve the existing Krishnagiri data. | Export page/script (decrypt → JSON), import script, a count and total reconciliation report. | P0-2, D1 | Imported totals equal the source totals (₹35,998 and every balance). |

### P1 — Essential functionality and security

| ID | Item | Why | Build | Test |
|---|---|---|---|---|
| P1-1 | Roles | Not everyone should delete outings. | `owner` / `member` per group. Only owners manage members and delete outings. Enforced in the API. | Authorization matrix tests. |
| P1-2 | Audit log + "added by" | Money disputes | Every write records user, time and before/after values. "Added by Rohan" shown on rows. | DB integrity tests. UI shows attribution. |
| P1-3 | Security headers and CSRF | Standard hardening | `staticwebapp.config.json`: CSP (self-hosted fonts), HSTS, `X-Content-Type-Options`, `Referrer-Policy`, frame-ancestors. Same-origin API plus `SameSite` cookies (Static Web Apps auth). | Header check in CI. ZAP baseline scan. |
| P1-4 | Rate limiting / abuse | Protect the API | Per-user request caps in Functions, payload size limits | API tests for 429. |
| P1-5 | Export (CSV/JSON) and backups | Ownership of data | Export button per outing. Azure SQL automated backups with documented restore. | Restore drill on a copy. |
| P1-6 | Honest UI copy | "Fewest payments possible" is false. | Reword to "A short way to settle up". | Copy review. |
| P1-7 | Error states | Silent failures today | Inline errors on forms, retry, banner for API outage, surfaced count of failed records. | E2E with injected failures. |
| P1-8 | Accessibility fixes | Usability | 44 px targets for link-buttons, real `<button>`s for clickable rows, `aria-describedby` on form errors, contrast check of muted text. | axe-core in Playwright. Keyboard-only walkthrough. |

### P2 — Performance, reliability, maintainability

| ID | Item | Build | Test |
|---|---|---|---|
| P2-1 | CI/CD pipeline | GitHub Actions: lint, unit, API (against SQL in a container), Playwright e2e, deploy to preview environment, manual approval to production | Pipeline green on a pull request |
| P2-2 | Monitoring | Application Insights, `/api/health` (checks DB), availability test, alert on error rate | Health endpoint test. Alert fires in a drill. |
| P2-3 | Rendering efficiency | Update only changed sections; debounce filter input | Render-time test with 2,000 synthetic expenses |
| P2-4 | Pagination / sorting | Server-side paging for expense lists over ~200 rows | API + UI tests |
| P2-5 | Self-hosted fonts, cache headers, fingerprinted assets | Vite build | Lighthouse in CI (performance ≥ 90) |
| P2-6 | Documentation set | `ARCHITECTURE.md`, `DATABASE_SCHEMA.md`, `API_DOCUMENTATION.md`, `DEPLOYMENT.md`, `ENVIRONMENT_VARIABLES.md`, `PROJECT_STATUS.md`, `.env.example` | Reviewed per milestone |
| P2-7 | Rollback procedure | Tagged releases. Redeploy a previous tag. Expand/contract DB migrations so rollback never needs a destructive down-migration. | Rollback drill on preview |

### P3 — Optional enhancements

Unequal splits (weights or exact amounts, which the maths already supports), receipt photos (needs Azure Storage and upload hardening), installable PWA with offline drafts, multiple currencies, recurring lunches, UPI payment links, email or WhatsApp reminders.

### Milestones

1. **M1 Foundations:** P0-1, P0-5 (logic module + golden tests). No user-visible change.
2. **M2 Backend:** P0-2, P0-3, P0-4 on a local SQL instance. API tests green.
3. **M3 Frontend wiring:** P0-6, P0-7, P1-6, P1-7 with the existing UI. E2E green locally.
4. **M4 Hardening:** P1-1 to P1-5, P1-8.
5. **M5 Infrastructure** (needs your cost approval): Azure resources, P2-1, P2-2, preview deploy.
6. **M6 Migration and launch** (needs your approval): P0-8 on preview, reconciliation, production deploy, rotate or retire the artifact.

---

## 8. Decisions needed from you

| ID | Decision | Options | My recommendation |
|---|---|---|---|
| D1 | Platform | **Superseded:** see decision Z1 in `HOSTING_AND_COST_PLAN.md` (Cloudflare Workers + D1, ₹0, no cards) | — |
| D2 | How friends sign in | **Superseded:** Google sign-in built into the Worker (free). Firebase email links as a free fallback (decision Z2). | — |
| D3 | Client-side encryption | Keep the end-to-end encryption (the server can't validate or compute) · drop it for TLS, encryption at rest and server-side access control | **Drop it.** Server-side rules give real integrity. End-to-end encryption blocks validation and server-side settlement. |
| D4 | Adjustment semantics | Apply "owes"/bets before settlement (current) · apply after, like the Excel | Keep current (more general), with your explicit sign-off. |
| D5 | Existing artifact after launch | Keep read-only as an archive · delete after migration is verified | Keep read-only until the new app has run for a month. |

## 9. Status of claims in this document

| Claim | Basis |
|---|---|
| Settlement matches Excel | **Tested:** browser run on the seeded data, plus an independent Python recomputation earlier in this session |
| Lock / unlock, remember, add expense, top button, phone layout, themes | **Tested** manually on localhost in browser-only mode |
| Shared-mode behaviour (F4, F18) | **Not tested:** never run in a real claude.ai session |
| Bugs F3, F7, F8, F10, F12, F20 | **Confirmed by code reading** (line references given). Not yet reproduced by automated tests. |
| Azure service fit and free allowances | **Based on my knowledge, not checked against current pricing.** To be verified before any provisioning. |
