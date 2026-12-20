# Lunch Master: Environment Variables

No credentials are in the code or in `wrangler.jsonc`.

- **Local development:** copy `.env.example` to `.dev.vars` (or `.env`). Both are git-ignored.
- **Production:** values are **Cloudflare Worker secrets** (`npx wrangler secret put NAME`). They are encrypted at rest, never shown again, and kept across deploys.
- **GitHub Actions:** needs its own repository secrets (bottom table).

## Worker settings

| Name | Kind | Production value | Local value | Purpose |
|---|---|---|---|---|
| `APP_ENV` | var (in `wrangler.jsonc`) | `production` (the default) | `development` | In development the cookie drops its `__Host-` prefix (plain http) and the wrong-code limit is per test server. Unknown or missing values count as production. |
| `ACCESS_CODE_HASH` | **secret** | SHA-256 fingerprint of the group code | written by `--local` | The only thing the server knows about the code. The code itself is never stored anywhere. **Empty = nobody can sign in (503).** |
| `DB` | binding | D1 database `lunch_master` | local D1 under `.wrangler/state` | Database |
| `ASSETS` | binding | `public/` | `public/` | Static files |

### The group code

Make or change it with the script, never by hand:

```powershell
node scripts/access-code.mjs --production
```

- It makes a random 20-character code (letters, digits and symbols, no look-alikes such as `O`/`0` or `l`/`1`): about 121 bits, far beyond guessing.
- It sends only the fingerprint to Cloudflare (`wrangler secret put ACCESS_CODE_HASH`) and prints the code **once**, in your terminal. Save it in your password manager and share it with the group privately (not in a public group chat).
- Wrong codes are limited to 10 per network per 15 minutes.
- **Changing the code doesn't sign anyone out by itself.** To also end every session (for example if the code leaked), add `--sign-out-everyone`. Everyone then types the new code once.

If wrangler says it needs `CLOUDFLARE_API_TOKEN` "in a non-interactive environment" (it can't use your login from that terminal), split it in two: `--prepare` makes and shows the code and saves only its fingerprint in `.access-code-hash` (git-ignored); `--upload` (add `--sign-out-everyone` if wanted), run wherever wrangler works, sends that fingerprint and deletes the file. The fingerprint can't be turned back into the code.

For local development `node scripts/access-code.mjs --local` writes `ACCESS_CODE_HASH` into `.dev.vars` instead.

**Adding someone to the group:** give them the code. They type it once and pick or type their name. There is no list to maintain.

## GitHub repository secrets (Settings → Secrets and variables → Actions)

| Name | Used by | Value |
|---|---|---|
| `CLOUDFLARE_API_TOKEN` | deploy, backup | API token with **Workers Scripts: Edit** and **D1: Edit** on your account only |
| `CLOUDFLARE_ACCOUNT_ID` | deploy, backup | From the Cloudflare dashboard sidebar |
| `BACKUP_PASSPHRASE` | backup | Made and stored by `node scripts/backup-passphrase.mjs` (shown once). **Store it in your password manager too:** without it, backups can't be decrypted. |
| `APP_URL` (a *variable*, not a secret) | deploy smoke test | e.g. `https://lunch-master.<account>.workers.dev` |

## One-time migration

| Name | Where | Purpose |
|---|---|---|
| `LM_OLD_PASSWORD` | your terminal only, for one command | The old artifact's group password, read by `scripts/migrate-from-artifact.mjs`. Never put it on the command line or in a file. Clear it afterwards with `Remove-Item Env:LM_OLD_PASSWORD`. |
