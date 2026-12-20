# Lunch Master — Zero-Cost Hosting and Cost Plan

> **Update, 8 Dec 2026:** sign-in now uses one shared group code instead of Google (your choice). This removes Google Cloud from the stack entirely. Costs and limits are unchanged (₹0). Sections below that mention Google sign-in record the original decision.

Prepared 6 Dec 2026 for review. **Nothing has been created, purchased or deployed.** This replaces the Azure recommendation in `PRODUCTION_READINESS_AUDIT.md` §6, because Azure can't meet a strict ₹0/month, no-card requirement with acceptable risk.

Free-tier terms change often. Figures below were checked on 6 Dec 2026 against official pages where possible. Figures from third-party sites only are marked *(secondary)*. Sources are listed at the end. I will re-check every limit on the day each account is set up.

---

## 1. What Lunch Master actually needs

Sizing assumption: **one friend group of up to ~20 people.**

| Need | Realistic volume | Notes |
|---|---|---|
| Users | 5–20 | Sign in with their own identity |
| Writes | ~50–300 expenses a month | Tiny |
| Reads | A few thousand API calls a day at most | Mostly "has anything changed?" checks |
| Data size | Under 5 MB after years of use | Text rows only |
| File storage | **None today** | Receipt photos are an optional P3 idea |
| Live updates | Changes from friends should appear within seconds to a minute | Polling is enough. No WebSockets needed. |
| Availability | Must work on a random Tuesday after weeks of no use | **Inactivity pausing is the key risk to avoid** |
| Background jobs | One weekly backup | No other workers |

This means **every free tier evaluated has ample capacity**. The real decision criteria are inactivity behaviour, credit-card requirements and what happens at the limit, not size.

---

## 2. Evaluation by category

Legend: ✅ recommended · ⚠️ usable with caveats · ❌ rejected for this app.

### 2.1 Frontend hosting

| Service | Free allowance | Sleep? | Card? | At the limit | Verdict |
|---|---|---|---|---|---|
| **Cloudflare Workers (static assets)** | Static asset requests **free and unlimited** when they don't invoke the Worker script | No | No | Static files keep serving | ✅ Same deployment as the API: one project, one URL. Cloudflare now recommends this over Pages for new projects. |
| Cloudflare Pages | 500 builds a month, 20,000 files a site, 100 custom domains | No | No | Builds blocked until next month | ⚠️ Fine, but Cloudflare is steering new projects to Workers. It would add a second project for no benefit. |
| Vercel Hobby | ~100 GB transfer a month *(secondary)*. **Non-commercial use only.** | No | No | Feature paused for up to **30 days** | ⚠️ Works, but a 30-day lockout on overuse is harsh, and the backend would still live elsewhere. |
| Netlify Free | 300 credits a month. A production deploy costs 15 credits, so **~20 deploys a month**. Bandwidth costs 20 credits per GB. | No | No | **All projects on the account pause** until next cycle | ❌ 20 deploys a month is too tight while we're actively building. |

### 2.2 Backend hosting

| Service | Free allowance | Sleep? | Card? | At the limit | Verdict |
|---|---|---|---|---|---|
| **Cloudflare Workers Free** | **100,000 requests a day** (reset 00:00 UTC = 05:30 IST). **10 ms CPU per request** (waiting on the database doesn't count). | **No cold-sleep pausing** | No | API requests fail (error 1027 / 429) until reset. **No charges possible on the Free plan.** | ✅ |
| Render Free | 750 instance hours a month | **Spins down after 15 min idle. ~1 min to wake.** | No | Service suspended | ❌ A one-minute first load after every break is poor UX. Its free Postgres **expires after 30 days and is deleted 14 days later.** |
| Vercel Functions (Hobby) | Disputed: 100k vs 1M invocations a month *(secondary)* | No | No | Paused up to 30 days | ⚠️ Not needed if Workers is chosen. |

The 10 ms CPU limit is the one real constraint. It rules out hashing passwords on the server (bcrypt or argon2 would exceed it). That is one more reason to use Google sign-in instead of our own passwords (§2.4). JSON handling, database calls and the settle-up calculation take well under 1 ms at our size.

### 2.3 Database

| Service | Free allowance | Sleep? | Card? | At the limit | Backups | Verdict |
|---|---|---|---|---|---|---|
| **Cloudflare D1** (SQLite) | **5 M rows read a day, 100 k rows written a day, 5 GB total** (500 MB per database, 10 databases *(secondary)*) | **No** | No | Queries error until 00:00 UTC. No charges. | Time Travel point-in-time restore: **7 days on Free** (per a Cloudflare preview doc, to verify), plus `wrangler d1 export` | ✅ Lives next to the Worker (no connection strings, no pooling problems). Never pauses. |
| Turso Free (libSQL/SQLite) | 100 databases, 5 GB, **500 M rows read and 10 M written a month** | No | No | Paid plans have overage *off* by default. Free is capped. | 1-day point-in-time restore | ⚠️ Best **fallback**: same SQL dialect as D1, so moving is near drop-in. It's a second vendor, though. |
| Neon Free (Postgres) | 1 GB a project (some guides say 0.5 GB), 100 compute-unit hours a month, 5 GB transfer | **Compute suspends after 5 min idle** (sub-second wake, data stays) | No | **Compute suspended until next month** if hours run out | 6-hour restore window | ⚠️ Good Postgres option if we ever need Postgres. More moving parts than D1. |
| Supabase Free (Postgres) | 500 MB database, 2 active projects, 50 k auth users, 1 GB files, 5 GB egress *(secondary)* | **Project pauses after ~1 week of low activity. Stays down until restored by hand.** | No | Restricted | **No automatic backups on Free** *(secondary)* | ❌ A lunch app that's quiet for a week between outings would regularly be found "paused". Keep-alive pings are a workaround I don't recommend relying on. |

### 2.4 Authentication

| Option | Cost | Card? | Fit |
|---|---|---|---|
| **Google sign-in, implemented in our Worker** (standard OAuth 2.0 / OpenID Connect, sessions stored in D1) | Free. Google doesn't bill for basic sign-in scopes. | No (Google Cloud project for the OAuth client needs no billing account) | ✅ No extra vendor, all data in our database, nothing to pause. About 200 lines of well-tested code. |
| Better Auth (MIT open-source library) on Workers + D1 | Free | No | ⚠️ Good if we later want email/password or more providers. It's a sizeable dependency for one Google button. |
| Firebase Authentication (Spark plan) | Free up to 50 k monthly users for email, Google and email-link *(secondary)*. Phone/SMS not available on Spark. | No | ⚠️ The best choice **if some friends don't have Google accounts**, since it sends email sign-in links for free. It adds a second vendor and token verification code. |
| Supabase Auth | Free up to 50 k monthly users | No | ❌ Tied to a Supabase project, which pauses when idle. |
| Cloudflare Access (Zero Trust) | — | — | Not evaluated in depth. It gates the whole app rather than identifying users inside it. |

### 2.5 File storage (not needed now)

| Service | Free allowance | Card? | Verdict |
|---|---|---|---|
| Cloudflare R2 | 10 GB-month, 1 M writes, 10 M reads a month, free egress | **Yes: a payment method is required to enable R2, and usage over the allowance is billed** *(community and secondary sources, consistent)* | ❌ for now. It breaks the no-card rule and its billing is uncapped. |
| Supabase Storage | 1 GB | No | ❌ Pausing risk (above) |
| Storing images in D1 | Inside the 500 MB database | No | ⚠️ Only for small, compressed thumbnails, if receipts are ever added |

**Decision:** no file storage in the first production release. Receipt photos stay in P3 and will need a fresh cost decision.

### 2.6 CI/CD

| Service | Free allowance | Card? | At the limit | Verdict |
|---|---|---|---|---|
| **GitHub Actions** | **Unlimited** for public repos. **2,000 min a month** for private repos on GitHub Free. (One unconfirmed report says this is now stated as a $12 credit.) | No | Jobs stop. Overage is billed only if a payment method is added. | ✅ A test + deploy run is ~3–5 min, so ~60 runs a month ≈ 300 min. |
| Cloudflare Workers Builds | 3,000 build minutes a month, 1 concurrent build | No | Builds stop | ⚠️ Fine, but tests need to run anyway, so GitHub Actions does both. |

### 2.7 Monitoring and error tracking

| Service | Free allowance | Card? | Verdict |
|---|---|---|---|
| **Cloudflare Workers Logs** | **200,000 log events a day, 3-day retention** | No | ✅ Request and error logs with CPU time. Our own `/api/health` endpoint. |
| Sentry Developer plan | ~5,000 errors a month, **1 user** *(secondary; one source claims more)* | No | ✅ Optional, for frontend error tracking with alerts. Events are dropped, not billed, past the quota. |
| Uptime check | GitHub Actions scheduled job, or UptimeRobot free | No | ⚠️ GitHub **disables scheduled workflows after 60 days without repo activity**, so we'd add a reminder or use UptimeRobot. |

---

## 3. Recommended architecture

```
                    ┌──────────────────────── Cloudflare (Free plan, no card) ───────────────────────┐
Browser ──HTTPS──►  │  One Worker: lunch-master.<you>.workers.dev                                    │
 (existing UI,      │   ├─ /            static assets (HTML/CSS/JS, self-hosted fonts) — free, uncounted │
  unchanged look)   │   ├─ /auth/*      Google sign-in (OIDC code flow) → session cookie              │
                    │   ├─ /api/*       JSON API: validation, authorization, settle-up                │
                    │   └─ D1 binding ─► D1 database (SQLite): users, groups, members, expenses, …   │
                    └─────────────────────────────────────────────────────────────────────────────────┘
GitHub (private repo) ── Actions: test → migrate → deploy (wrangler) · weekly encrypted D1 export
Google Cloud ── OAuth client only (no billing account)
```

- **One deployable unit.** No separate frontend host, no servers to keep awake, no connection pool (D1 is a binding, not a TCP connection).
- **Live updates by polling.** While the page is visible, it asks every 20 s "has this outing changed?" against a cheap version stamp (1 row read). It reloads data only when something changed, and also when the tab regains focus. No WebSockets or Durable Objects needed.
- **Caching.** Static files are fingerprinted and cached at the edge. API responses carry `ETag`s, so unchanged polls return `304` with no body.
- **Security baseline.** HTTPS by default on `workers.dev`. Session cookie is `HttpOnly; Secure; SameSite=Lax`. `Origin` is checked on every state-changing request. Strict CSP, HSTS and the other security headers are set by the Worker. All inputs are validated server-side. Every query is parameterised. Each user can only touch groups they are a member of. Per-user write limits stop one account from burning the daily quota.
- **Money.** Stored as integer paise with `CHECK (amount > 0)`, foreign keys enforced, and multi-row changes done in one D1 `batch` (atomic).

### Capacity check (worst realistic case: 20 people, all active daily)

| Resource | Estimated use a day | Free limit a day | Headroom |
|---|---|---|---|
| Worker requests (API + auth) | 20 users × 2 h open × 180 polls/h ≈ **7,200** + ~500 actions | 100,000 | ~13× |
| D1 rows read | polls 7,200 + full reloads ~200 × 300 rows = 60,000 → **~70 k** | 5,000,000 | ~70× |
| D1 rows written | ~50 actions × ~10 rows = **~500** | 100,000 | ~200× |
| D1 storage | **<5 MB** after years | 500 MB per database | ~100× |
| Logs | ~8,000 events | 200,000 | ~25× |

---

## 4. Cost comparison of the full stacks

| Stack | Monthly cost | Cards needed | Inactivity risk | Over-limit behaviour | Financial risk |
|---|---|---|---|---|---|
| **A. Cloudflare Workers + D1 + Google sign-in + GitHub Actions** (recommended) | **₹0** | **0** | None | Errors until 05:30 IST next day | **None on the Free plan.** Charges are only possible if someone deliberately upgrades to Workers Paid (US$5/month). |
| B. Cloudflare Workers + Turso + Google sign-in | ₹0 | 0 | None | Capped monthly | None. Two vendors to manage. |
| C. Vercel Hobby + Neon + Better Auth | ₹0 | 0 | Neon compute sleeps 5 min (fast wake) | Vercel: **30-day lockout**. Neon: suspended until next month. | None, but longer outages possible. Vercel Hobby is non-commercial only. |
| D. Supabase all-in-one (DB + auth + storage) + Cloudflare static | ₹0 | 0 | **Project pauses after ~7 quiet days** | Restricted | None financially, but **frequent manual restores** |
| E. Render Free (web + Postgres) | ₹0 at first | 0 | 15-min spin-down | **Database deleted ~44 days after creation** | Data loss. Rejected. |
| F. Azure (previous recommendation) | ~₹0 only within free offers | **Yes** (Azure subscription) | Serverless SQL auto-pause | Some services bill on overage | Real risk of unexpected charges. Rejected under the new brief. |

### Financial risks and how they're closed

| Risk | Where | Mitigation |
|---|---|---|
| Accidental upgrade to a paid plan | Cloudflare dashboard | Never add a payment method to the Cloudflare account. With no card, an upgrade can't complete. |
| R2 billing (card required, uncapped) | Only if receipts are added | Not used. Re-decide later with you. |
| GitHub Actions overage | Private repo over 2,000 min | No payment method on GitHub, so jobs simply stop. Monthly use is ~300 min. |
| Google Cloud charges | OAuth client | No billing account on that Google Cloud project, so nothing billable can be enabled. |
| Custom domain | Optional | A domain costs ~₹700–1,200 a year at a registrar. **Not included.** The free `*.workers.dev` URL is used. If you want a domain later, it's a one-line config change. |
| "Free forever" changes | All vendors | Data portability (§5) plus a monthly export means a forced move is an afternoon's work, not a rewrite. |

### Non-financial risks (to be transparent)

1. **Daily quota exhaustion by abuse.** Someone hammering the API could use up the 100,000 requests and take the app offline until 05:30 IST. Per-user rate limits and refusing unauthenticated API calls early reduce this. Whether Cloudflare's built-in rate-limiting binding is available on Free still needs verifying.
2. **Restore window is short.** D1 Time Travel is 7 days on Free (to verify). It's backed up by a weekly encrypted export via GitHub Actions and an in-app CSV/JSON export.
3. **Google-only sign-in** excludes anyone without a Google account. Firebase email-link sign-in is the free fallback if needed (decision Z2).
4. **Google OAuth "unverified app" screen.** With only basic scopes (name, email), publishing the OAuth app to production normally needs no Google review, but users may see your project name and a consent screen. This will be checked during setup.
5. **Single-vendor dependency** on Cloudflare for hosting and data. Accepted for simplicity and mitigated by portability.

---

## 5. Designed for a later move to paid infrastructure

| Concern | How it stays swappable |
|---|---|
| Database | All SQL lives in one `db/` module behind a small interface (`getGroup`, `addExpense`, …). Plain parameterised SQL in the common SQLite/Postgres subset. Migrations are numbered `.sql` files. **D1 → Turso** is near drop-in. **D1 → Postgres (Neon or Azure)** means changing one module plus migration syntax. |
| Settle-up logic | Pure TypeScript module with no platform imports. It's what the golden tests target. |
| Auth | One `auth/` module: providers behind an interface, sessions in our own table. Adding Firebase email links or switching to Better Auth doesn't touch the rest. |
| Config | All configuration via environment bindings documented in `ENVIRONMENT_VARIABLES.md`. Secrets via `wrangler secret`, never in code. `.env.example` for local development. |
| Hosting | The API is standard `fetch(Request) → Response` (Web standard). It runs on Workers today and on Node, Deno or Bun later with a thin adapter. |
| Storage (future) | A `storage/` interface defined only when receipts are approved |

---

## 6. Changes to the audit roadmap

| Audit item | Was (Azure) | Now |
|---|---|---|
| P0-2 Server data layer | Azure SQL | **D1**, SQL migrations via `wrangler d1 migrations` |
| P0-3 Authentication | Static Web Apps auth | **Google OIDC in the Worker**, sessions in D1 |
| P0-4 API | Azure Functions | **Same Worker** serving `/api/*` |
| P1-3 Security headers | `staticwebapp.config.json` | Set in Worker responses |
| P1-5 Backups | Azure SQL automated backups | **D1 Time Travel + weekly encrypted export + in-app export** |
| P2-1 CI/CD | GitHub Actions → Azure | **GitHub Actions → `wrangler deploy`**, with a preview Worker for testing before production |
| P2-2 Monitoring | Application Insights | **Workers Logs + `/api/health` + optional Sentry Developer** |
| M5 Infrastructure | Azure resources (cost approval) | Cloudflare + Google OAuth client + GitHub repo, **all free, no cards**. Still needs your go-ahead before I create anything. |

---

## 7. Decisions needed

| ID | Decision | Recommendation |
|---|---|---|
| Z1 | Approve the stack: **Cloudflare Workers + D1 + Google sign-in + GitHub Actions** | Approve |
| Z2 | Does everyone in the group have a Google account? | If yes: Google only. If not: add Firebase email-link sign-in (free) as a second option. |
| Z3 | Public or private GitHub repo | **Private.** About 300 of 2,000 free minutes used. No secrets in code either way. |
| Z4 | Optional Sentry Developer (free, 1 user) for error alerts | Yes. It has no card requirement and drops events past the quota rather than billing. |
| Z5 | Custom domain | No for now (₹0 target). The `workers.dev` URL is used. |
| — | Still open from the audit: D3 (drop in-browser encryption), D4 (bet semantics), D5 (old artifact) | D3: drop. D4: keep current. D5: keep read-only for a month. |

Who creates the accounts: **you** create the Cloudflare, GitHub and Google Cloud accounts and the OAuth client (I'll give exact click-by-click steps), so no credentials pass through me. I write the code, tests, migrations and pipeline, and run everything locally first.

---

## Sources

- Cloudflare Workers pricing (free requests, D1 free limits, Workers Logs on Free): https://developers.cloudflare.com/workers/platform/pricing/
- Cloudflare Workers limits (100 k/day, error 1027, 10 ms CPU): https://developers.cloudflare.com/workers/platform/limits/
- Workers static assets billing (static requests free and unlimited): https://developers.cloudflare.com/workers/static-assets/billing-and-limitations
- Cloudflare Pages limits (500 builds/month): https://developers.cloudflare.com/pages/platform/limits
- Pages → Workers migration guidance: https://developers.cloudflare.com/workers/static-assets/migrate-from-pages/
- D1 Time Travel: https://developers.cloudflare.com/d1/reference/time-travel/
- D1 export to R2 example: https://developers.cloudflare.com/workflows/examples/backup-d1/
- D1 free-tier details *(secondary)*: https://freetier.co/articles/cloudflare-d1-free-tier-limits-pricing-and-alternatives
- R2 pricing: https://developers.cloudflare.com/r2/pricing
- R2 needs a payment method *(community)*: https://community.cloudflare.com/t/why-using-r2-free-tier-involves-giving-card-info/945179
- Neon Free plan limits: https://neon.com/faqs/free-plan-limits-and-quotas
- Turso pricing: https://turso.tech/pricing.md
- Supabase free tier and pausing *(secondary)*: https://mykavo.app/blog/supabase-free-tier-limits
- Render free tier: https://render.com/docs/free
- Render free Postgres 30-day expiry: https://render.com/changelog/free-postgresql-instances-now-expire-after-30-days-previously-90
- Netlify free vs personal (credits, pausing): https://www.netlify.com/pricing/personal-vs-free/
- Netlify free plan details *(secondary)*: https://netli.fyi/blog/netlify-free-plan-limits-2026
- Vercel Hobby limits *(secondary)*: https://deploywise.dev/blog/vercel-free-tier-limits-2026
- Firebase Authentication pricing *(secondary)*: https://blog.logto.io/firebase-authentication-pricing
- Better Auth + Cloudflare: https://app.unpkg.com/better-auth-cloudflare@0.2.4/files/README.md
- GitHub Actions billing: https://docs.github.com/en/billing/managing-billing-for-github-actions/about-billing-for-github-actions
- Sentry pricing: https://sentry.io/pricing
