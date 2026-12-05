# Job Hunter

Personal job discovery dashboard with AG Grid, company views, configurable keywords and city filters, work mode and salary filters, saved jobs, notes and application tracking. Jobs move between Fresh and Older views based on the configured age, defaulting to three days.

Salary and work mode appear only when reported by the source. Salary filters compare ranges in the same currency and pay period; unknown salary is optional. Remote eligibility is inferred from source locations and may need confirmation on the employer page.

## Run locally

Use Node.js 24 or newer. Run `npm ci`, copy `.env.example` to `.env`, configure the Discord webhook, then run `npm start`. Open http://localhost:3000. Local scans run at the saved five- or ten-minute interval.

## Free hosted setup

See [deployment instructions](DEPLOYMENT.md). Vercel hosts the dashboard, Turso stores persistent data, and GitHub Actions runs discovery independently. Scheduled Actions may run late; this is not a guaranteed real-time service. Keep all credentials in service secrets and never commit `.env` or `data/`.

## Commands

- `npm test`: dashboard queries, preferences and HTTP behavior using isolated databases.
- `npm run poll`: one scan with the current saved settings.
- `npm run login`: open persistent headed Chrome tabs and sign into job sites manually.
- `npm run scrape`: run the configured three-pass, search-only browser/feed scrape.
- `npm run scrape:report`: print the latest scrape report.
- `npm run check:env`: report configured integration variables without printing their values.
- `npm run test:discord`: send a Discord test alert.
- `npm run dev`: local development with automatic restart.

The dashboard is search-only. It does not submit applications automatically or send outreach.

## Browser scraper

Use Node.js 24 or newer. After `npm ci`, run `npm run login`; it opens the installed Google Chrome directly, without Playwright controlling the login window, using the scraper's dedicated profile. Sign in manually in the tabs. If a site offers its own email sign-in, prefer that over Google OAuth; Google may reject sign-in from an automated browser. Do not retry or bypass Google's verification—skip that site if no supported sign-in is available. Close the login Chrome window before starting a scrape; the local `.browser-profile/` retains browser sessions and is ignored by Git. The scraper does not inspect passwords.

Configure optional API, database, alert, and dashboard authentication variables in `.env`; run `npm run check:env` to see which integrations are configured. See [docs/TOKENS.md](docs/TOKENS.md) for credential setup. Use `DASHBOARD_USER` and `DASHBOARD_PASSWORD` for public dashboard Basic Auth; the legacy `APP_PASSWORD` remains supported.

Run all configured passes:

```powershell
npm run scrape
```

Options are passed after `--`:

```powershell
npm run scrape -- --pass=1
npm run scrape -- --site=naukri,foundit
npm run scrape -- --pages=5
npm run scrape -- --workers=2
npm run scrape -- --dry-run
npm run scrape -- --resume
```

`--workers=2` runs searches for up to two different sites at once (maximum 3). Searches for the same site remain sequential, and the three passes remain in order. Keep in mind that higher concurrency may increase account-restriction or rate-limit risk. The single-run lock still prevents starting a second scraper process against the same profile/state.

The terminal shows timestamped per-search progress as it runs. A per-run live log is also written to `scrape-output/live-<run-id>.log`; while the scraper is running, follow it from another PowerShell window with `Get-Content .\scrape-output\live-<run-id>.log -Wait`. When finished, `npm run scrape:report` prints the saved report.

Each pass searches its configured keywords and local/India-remote locations, reads browser listings or public feeds, normalizes job details, applies the strict profile filters, scores eligible jobs, and deduplicates matching roles across sites and passes. Accepted jobs are saved to Turso when configured or local SQLite otherwise, with CSV and Markdown/JSON report backups. A Discord digest is sent only when configured and includes new jobs scoring 60 or higher. `--dry-run` writes CSV/report/state output but does not touch the database or send Discord alerts.

CSV backups, selector screenshots, progress state and Markdown reports are written under ignored `scrape-output/`.

Site URL templates and card selectors live in `config/scrape.json`. If a site reports `adapter broken`, inspect its screenshot in `scrape-output/debug/`, update that site's selector entries, then rerun it with `npm run scrape -- --site=<site-id>`. Fixture tests live in `src/testScrapeAdapters.js` and `test-fixtures/scrape/`.

### Limits and risks

- Search is read-only. The scraper never clicks apply/save/follow/connect/message controls and does not send email.
- Respect each site's terms of service and rate limits. Public sites can block or restrict scraping accounts; LinkedIn and Indeed browser fallback carry account-restriction risk. JSearch is preferred when `RAPIDAPI_KEY` is configured.
- The browser is headed so the user can see what is being read and manually complete login. CAPTCHA, OTP, login walls and paywalls are not bypassed; blocked sites are skipped and reported.
- Close the manual-login Chrome window before running the scraper; only one Chrome process can use `.browser-profile/` at a time.
- Selectors and public career feeds change. Reported counts may be zero when sites require login, block automated browsing, change markup, or return no matching listings. Unknown dates and salaries cannot be confidently verified.
- The strict profile allows only Mumbai/Navi Mumbai/Thane onsite or hybrid listings and remote listings that explicitly name India/APAC/Asia/Worldwide/Anywhere/Global. Pass 3 searches a 14-day window, but the shared strict filter still rejects listings older than the profile's 7-day maximum.

IBM and Amazon are scanned directly through their public career search feeds for India, with full descriptions and pagination (up to 5,000 listings per company per scan). Common titles such as Application Developer and Software Development Engineer map to the corresponding software role preferences. A source mentioning Java alongside React, Node or Python remains eligible unless the title specifically targets an excluded language. Jobs without stated experience are labeled as unknown.

Expand the source coverage panel above the dashboard metrics to see each source's checked, new, duplicate and rejected counts, common rejection reasons, failures and scan limits. The same persisted report is available at `/api/discovery-report`. Company feeds can change during pagination. Other enterprise companies using the LinkedIn guest adapter still have limited coverage; listing a company does not guarantee all of its openings are discovered. Saving preferences clears cached board validators so unchanged jobs can be reconsidered with the new filters.
