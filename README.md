# Lunch Master

Split shared bills with friends and settle up, with the same maths as the group's Excel workbook (`Krishnagiri_Split.xlsm`). The group shares one long code: each person types it once on their device, picks their name and enters their own PIN (chosen the first time). Each outing is visible only to the people listed on it. The app runs on Cloudflare's free tier, works on phones, and can be added to a phone's home screen like an app.

## Quick start (local)

```powershell
npm ci
```
```powershell
node scripts/access-code.mjs --local
```
```powershell
npm run dev
```
The first command makes a local group code, saves its fingerprint in `.dev.vars` and prints the code. Open http://127.0.0.1:8787, enter that code, then type your name. Optional sample data: `npm run seed:local` (Krishnagiri trip).

## Tests

```powershell
npm run test:all
```
This runs the typecheck, unit tests, API tests against a real local Worker and database, and browser tests in Chrome.

## Documents

| File | Contents |
|---|---|
| `ARCHITECTURE.md` | How it fits together, and the design decisions |
| `DATABASE_SCHEMA.md` | Tables, integrity rules, migrations, backups |
| `API_DOCUMENTATION.md` | Every endpoint |
| `ENVIRONMENT_VARIABLES.md` | Settings and secrets |
| `DEPLOYMENT.md` | Accounts, deploy, rollback, data migration |
| `PRODUCTION_READINESS_AUDIT.md` | The audit of the prototype |
| `HOSTING_AND_COST_PLAN.md` | Why this stack; free-tier limits; cost risks |
| `ops/` | The deploy, backup and PIN-reset workflows (run from a private copy, so logs and backups stay private) |
| `prototype/index.html` | The approved prototype, kept as the UI reference (its old password salt and check are redacted, so its lock screen no longer opens) |
