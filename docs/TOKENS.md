# Environment credentials

Never paste credentials into chat, source code, screenshots, or commits. Store local values only in the ignored `.env` file. For GitHub Actions, add secrets in the repository's **Settings → Secrets and variables → Actions**. Do not use the GitHub CLI to create secrets without explicit approval.

## Local setup

1. Copy `.env.example` to `.env` if `.env` does not already exist. Keep existing values when updating an existing file.
2. Set only the services you intend to use. `npm run check:env` reports `SET` or `MISSING` without showing values.
3. Keep `.env` out of Git. `.env` is ignored by `.gitignore`.

## Variables and where to obtain them

| Variable(s) | Where to obtain / purpose |
|---|---|
| `RAPIDAPI_KEY` | RapidAPI dashboard; subscribe to JSearch by OpenWeb Ninja. Used for JSearch aggregation. |
| `ADZUNA_APP_ID`, `ADZUNA_APP_KEY` | Register an application at the Adzuna developer portal. Optional job feed. |
| `TURSO_DATABASE_URL`, `TURSO_AUTH_TOKEN` | Create a database in the Turso dashboard and copy its database URL and auth token. If both are not configured locally, the app uses SQLite. Hosted Vercel deployments require Turso. |
| `GMAIL_CLIENT_ID`, `GMAIL_CLIENT_SECRET`, `GMAIL_REFRESH_TOKEN` | Google Cloud Console: configure the Gmail API and OAuth client, then obtain a refresh token using the Gmail **read-only** scope `https://www.googleapis.com/auth/gmail.readonly`. The user must create a `job-alerts` label and route alert mail to it. Never grant modify/send scopes for alert ingestion. |
| `DISCORD_WEBHOOK_URL` | Discord channel settings → Integrations → Webhooks. Optional job digest destination. Keep the URL private. |
| `DASHBOARD_USER`, `DASHBOARD_PASSWORD` | Choose a strong username and unique password for dashboard Basic Auth. Set both in local `.env` or hosting environment settings before exposing the dashboard publicly. |
| `APP_PASSWORD` | Legacy password-only Basic Auth fallback. Prefer the `DASHBOARD_USER` / `DASHBOARD_PASSWORD` pair. |

## GitHub Actions secrets

For the scheduled feed workflow, configure only the secrets needed by enabled sources:

- `TURSO_DATABASE_URL` and `TURSO_AUTH_TOKEN` for hosted persistence.
- `RAPIDAPI_KEY` for JSearch.
- `ADZUNA_APP_ID` and `ADZUNA_APP_KEY` for Adzuna.
- `GMAIL_CLIENT_ID`, `GMAIL_CLIENT_SECRET`, and `GMAIL_REFRESH_TOKEN` for read-only job-alert ingestion.
- `DISCORD_WEBHOOK_URL` for optional digest notifications.

The headed browser scraper is local-only; do not put browser profile data or login cookies in GitHub Secrets. `npm run check:env` never prints values, and the workflow must not echo them.
