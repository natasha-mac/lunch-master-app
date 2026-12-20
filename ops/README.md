# Operations workflows

The live app is deployed, backed up and administered from a private copy of this repository, so that
workflow logs and the (encrypted) database backups are never public. These are those workflows:

| File | What it does | Needs |
|---|---|---|
| `deploy.yml` | Runs the tests, applies new database migrations, deploys the Worker, then smoke-tests it. Manual, with a typed confirmation. | `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`, variable `APP_URL` |
| `backup.yml` | Weekly `wrangler d1 export`, encrypted with AES-256 (PBKDF2, 600k iterations), kept as a 90-day workflow artifact. | the two above, plus `BACKUP_PASSPHRASE` |
| `reset-pin.yml` | Clears one person's forgotten PIN and signs them out everywhere. Manual. | the first two |

To use them in your own deployment, copy them into `.github/workflows/` of a **private** repository and add the
secrets (see `DEPLOYMENT.md` and `ENVIRONMENT_VARIABLES.md`). Only `ci.yml` runs in this repository.
