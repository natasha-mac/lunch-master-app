# Lunch Master: Deployment

Everything below is **free** and needs **no payment card**. Don't add a card to Cloudflare or GitHub: without one, nothing can be upgraded to a paid plan by accident. The limits are listed in `HOSTING_AND_COST_PLAN.md`.

The account steps are yours to do (sign-ups, tokens, the group code). Commands are PowerShell, run from the project folder.

## 0. Run it on your computer first

```powershell
npm ci
```
```powershell
node scripts/access-code.mjs --local
```
```powershell
npm run dev
```
Open http://127.0.0.1:8787, enter the code the first command printed, type your name, and try it. To load the Krishnagiri trip, run `npm run seed:local` in a second terminal.

If `npm run dev` fails with `SQLITE_CANTOPEN` on Windows, the folder path is too long for the local database. Move the project to a short path such as `C:\code\lunch-master`, or run:
```powershell
npx wrangler dev --persist-to C:/lm-data
```

## 1. Code on GitHub (private)

1. Create a **private** repository (free).
2. Push this folder. `.gitignore` already excludes `.dev.vars`, `.env`, `node_modules`, local data and exports.
3. The **CI** workflow runs on every push: typecheck, unit, API and browser tests.

## 2. Cloudflare account and database

1. Sign up at dash.cloudflare.com (Free plan, no card).
2. Log the CLI in and create the database:
   ```powershell
   npx wrangler login
   ```
   ```powershell
   npx wrangler d1 create lunch_master
   ```
3. Put the printed `database_id` into `wrangler.jsonc` and commit.
4. Create the tables:
   ```powershell
   npx wrangler d1 migrations apply lunch_master --remote
   ```

## 3. The group code

```powershell
node scripts/access-code.mjs --production
```
It stores only the code's fingerprint as the Worker secret `ACCESS_CODE_HASH` and prints the code once in your terminal. Save it in your password manager and share it with the group privately. Details and rotation: `ENVIRONMENT_VARIABLES.md`.

Until this is done the app refuses every sign-in (503).

### Personal PINs and forgotten PINs

After the code and their name, each person enters their own PIN (4–6 digits). The first time a name is used, whoever signs in with it chooses its PIN, so tell people to sign in soon after you share the code.

If someone forgets their PIN:
1. On GitHub, open the repository → **Actions** → **Reset a PIN** → **Run workflow**.
2. Type their sign-in name, type `reset` in the confirm box, and run it.
3. It clears their PIN and signs them out on every device. They choose a new PIN at their next sign-in.

The same works from a terminal with GitHub CLI: `gh workflow run reset-pin.yml -f name="Asha" -f confirm=reset`.

## 4. (no longer used)

Earlier versions used Google sign-in and needed `ALLOWED_EMAILS`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` and `SESSION_SECRET`. None are read any more. If they exist on your Worker, remove them with `npx wrangler secret delete NAME`.

## 5. Deploy

**From your computer** (first time):
```powershell
npm run deploy
```

**From GitHub** (afterwards):

1. Create a Cloudflare API token: My Profile → API Tokens → Create → Custom. Permissions: Account · Workers Scripts · Edit, and Account · D1 · Edit. Limit it to your account.
2. Add repository secrets `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`, and the repository variable `APP_URL`.
3. Actions → **Deploy** → Run workflow → type `deploy`.
   - It runs the tests, applies new migrations, deploys, then checks `/api/health` and that `/api/me` answers 401.
   - Nothing deploys automatically.

## 6. Check it

- Open the URL, enter the code, pick your name, create an outing, and add an expense from a second phone with the same code.
- `https://…/api/health` → `{"ok":true,"env":"production"}`.
- Cloudflare dashboard → Workers → lunch-master → **Logs** shows requests and errors (free, kept 3 days).

## 7. Backups

1. Run `node scripts/backup-passphrase.mjs`. It stores the repository secret `BACKUP_PASSPHRASE` and shows the passphrase once: save it in your password manager.
2. The **Backup** workflow then runs every Monday 03:00 IST. You can also run it from Actions.
3. Restoring is covered in `DATABASE_SCHEMA.md`.

## 8. The old artifact's data (not moved)

On 9 Dec 2026 you decided **not** to move the old artifact's Krishnagiri outing into the new app; the new app starts empty. The local copies of that data were deleted. The old artifact itself is unchanged.

`scripts/migrate-from-artifact.mjs` is kept in case that changes. It needs the old page's group password and an export of its records. It asks for the password (shown as dots, three tries), prints a reconciliation and refuses to write SQL unless every record decrypts and every total matches. Apply its output with `npx wrangler d1 execute lunch_master --remote --file migration.sql`, after a backup.

## Rollback

| What went wrong | Do this |
|---|---|
| Bad code deploy | Cloudflare dashboard → Workers → lunch-master → **Deployments** → pick the previous version → Rollback. Or `npx wrangler rollback`. |
| Bad data change | `npx wrangler d1 time-travel restore lunch_master --timestamp <before the change>` (last 7 days). Older than that: restore the weekly backup into a new database. |
| A migration failed | Wrangler stops at the failing file and records only the files that succeeded. Check the data with `npx wrangler d1 execute lunch_master --remote --command "…"`, restore with Time Travel if needed, fix the file, and re-run `migrations apply`. |

## Free-tier limits to keep in mind

- **100,000 Worker requests a day.** After that, requests fail until 05:30 IST. The app's own polling uses about 7,000 a day for 20 active people.
- **D1:** 5 M rows read and 100 k rows written a day, 500 MB storage. Time Travel 7 days.
- **GitHub Actions** (private repo): 2,000 minutes a month. CI uses about 4 minutes a run.
- None of these can charge you without a payment method on file.
