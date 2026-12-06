# Job Hunter

Personal job discovery dashboard with AG Grid, company views, configurable keywords and city filters, work mode and salary filters, saved jobs, notes and application tracking. Listings are grouped into 24-hour, 3-day and 7-day freshness buckets, then sorted by score within each bucket. A separate AI/Python track records learning-skill gaps without representing them as professional experience.

Salary and work mode appear only when reported by the source. Salary filters compare ranges in the same currency and pay period; unknown salary is optional. Remote eligibility is inferred from source locations and may need confirmation on the employer page.

## Run locally

Use Node.js 24 or newer. Run `npm ci`, copy `.env.example` to `.env`, configure integrations as needed, then run `npm start`. Open http://localhost:3000. City targets and scan schedules are persisted in the database and configured in the dashboard.

## Free hosted setup

See [deployment instructions](DEPLOYMENT.md). Vercel hosts the dashboard, Turso stores persistent data, and GitHub Actions runs discovery independently. Scheduled Actions may run late; this is not a guaranteed real-time service. Keep all credentials in service secrets and never commit `.env` or `data/`.

## Commands

- `npm test`: dashboard queries, preferences and HTTP behavior using isolated databases.
- `npm run poll`: one scan with the current saved settings.
- `npm run schedule:tick`: check saved due times and run any enabled local schedule once.
- `npm run schedule:gate`: check the API schedule for a hosted workflow; it does not start a scan.
- `npm run login`: open persistent headed Chrome tabs and sign into job sites manually.
- `npm run scrape`: run the configured four keyword passes across 24-hour, 3-day and 7-day freshness tiers.
- `npm run scrape:logs`: follow the latest scrape's live log from another terminal; press Ctrl+C to stop following.
- `npm run scrape:report`: print the latest scrape report.
- `npm run import:jobs -- <csv-path>`: filter, deduplicate and import a CSV of job listings.
- `npm run check:env`: report configured integration variables without printing their values.
- `npm run test:discord`: send a Discord test alert.
- `npm run dev`: local development with automatic restart.

The dashboard is search-only. It does not submit applications automatically or send outreach from scans.

## City and scan settings

Use **Target cities** to enable, disable, prioritize, and add city aliases. Existing job records are retained; disabled-city listings are hidden by default and can be shown with the table filter. Re-evaluation updates city metadata and marks eligible historical location rejections without deleting records. Initial cities are seeded from `config/profile.json`.

Use **Scan schedule** to configure API/career-feed and local browser scans separately. API scans allow 30–120 minute intervals; browser scans allow 30–720 minutes. Each schedule has active hours, IANA timezone, weekdays, freshness tiers, pause/resume, a next-run preview, and run history. The browser schedule is disabled by default because it needs the local Chrome profile and a visible headed browser.

**Scan ATS Now** lets you choose an API/career-feed scan or a headed browser-portal scan. Both save accepted matches to the same database used by the dashboard table. The dashboard refreshes on scan completion; jobs from `npm run scrape` appear after that run finishes and the table refreshes. Use **All (7d)** to include matching jobs older than 24 hours.

The GitHub Actions workflow checks the database schedule every 30 minutes and only starts a scan when due. **Run workflow** defaults to a forced manual scan. Local Windows Task Scheduler setup is print-only in the dashboard; no task is installed automatically. See [docs/SETTINGS.md](docs/SETTINGS.md) for details.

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
npm run scrape -- --pass=4 --tier=24h
npm run scrape -- --tiers=24h,3d,7d --site=remotive,himalayas
npm run scrape -- --site=naukri,foundit
npm run scrape -- --pages=5
npm run scrape -- --workers=2
npm run scrape -- --dry-run
npm run scrape -- --resume
```

`--workers=2` runs searches for up to two different sites at once (maximum 3). Searches for the same site remain sequential, and keyword passes remain ordered within each freshness tier. Keep in mind that higher concurrency may increase account-restriction or rate-limit risk. The single-run lock still prevents starting a second scraper process against the same profile/state.

The terminal shows timestamped per-search progress as it runs. A per-run live log is also written to `scrape-output/live-<run-id>.log`. In another terminal, run `npm run scrape:logs` to show the latest 40 log lines and follow new progress as it happens; press Ctrl+C to stop following without stopping the scraper. When finished, `npm run scrape:report` prints the saved report.

Each keyword pass searches its configured terms and local/India-remote locations within the selected freshness tiers, reads browser listings or public feeds, normalizes job details, applies the strict profile filters, scores eligible jobs, and deduplicates matching roles across sites and passes. The wide pass searches up to 14 days; listings older than the strict seven-day profile limit are rejected. Unknown posting dates use first-seen time and are marked estimated. Accepted jobs are saved to Turso when configured or local SQLite otherwise, with CSV and Markdown/JSON report backups. A Discord digest is sent only when configured and includes new jobs scoring 60 or higher. `--dry-run` writes CSV/report/state output but does not touch the database or send Discord alerts.

Set `SCRAPE_OUTPUT_DIR` to write a run's state, report, CSV and lock into a separate directory (for example, `scrape-output/validation`) without replacing the default run artifacts.

CSV backups, selector screenshots, progress state and Markdown reports are written under ignored `scrape-output/`.

The dashboard offers freshness, best-fit, AI/Python and rejected-listing views. Rejected listings from the latest browser scrape are also available at `/api/rejections`; rejection records include the reason and source URL. Site URL templates and card selectors live in `config/scrape.json`. If a site reports `adapter broken`, inspect its screenshot in `scrape-output/debug/`, update that site's selector entries, then rerun it with `npm run scrape -- --site=<site-id>`. Fixture tests live in `src/testScrapeAdapters.js` and `test-fixtures/scrape/`.

The CSV importer expects headers such as `Role`, `Company`, `Location`, `Salary`, `Why it fits`, `Job link`, `Source`, `Posted date`, `Fit score`, and `Experience`. It applies the same profile filters, scores, freshness metadata and deduplication before inserting; rejected rows are counted and not imported.

### Optional manual Chrome export

For a listing the scraper does not cover, open its job detail page, enable Developer mode on Chrome's Extensions page, and choose **Load unpacked** with the `browser-extension/` folder. Click the extension action on the visible listing to download a one-row CSV, review it, then import it with `npm run import:jobs -- <csv-path>`. The extension uses only `activeTab` and `scripting` permissions, reads the current page on demand, and makes no network requests or portal actions.

### Limits and risks

- Search is read-only. The scraper never clicks apply/save/follow/connect/message controls and does not send email.
- Respect each site's terms of service and rate limits. Public sites can block or restrict scraping accounts; LinkedIn and Indeed browser fallback carry account-restriction risk. JSearch is preferred when `RAPIDAPI_KEY` is configured.
- The browser is headed so the user can see what is being read and manually complete login. CAPTCHA, OTP, login walls and paywalls are not bypassed; blocked sites are skipped and reported.
- Close the manual-login Chrome window before running the scraper; only one Chrome process can use `.browser-profile/` at a time.
- Selectors and public career feeds change. Reported counts may be zero when sites require login, block automated browsing, change markup, or return no matching listings. Unknown dates and salaries cannot be confidently verified.
- The initial city seed allows only Mumbai/Navi Mumbai/Thane onsite or hybrid listings and remote listings that explicitly name India/APAC/Asia/Worldwide/Anywhere/Global. The database-backed city manager controls onsite targets after migration. Pass 3 searches a 14-day window, but the shared strict filter still rejects listings older than the profile's 7-day maximum.

IBM and Amazon are scanned directly through their public career search feeds for India, with full descriptions and pagination (up to 5,000 listings per company per scan). Common titles such as Application Developer and Software Development Engineer map to the corresponding software role preferences. A source mentioning Java alongside React, Node or Python remains eligible unless the title specifically targets an excluded language. Jobs without stated experience are labeled as unknown.

Expand the source coverage panel above the dashboard metrics to see each source's checked, new, duplicate and rejected counts, common rejection reasons, failures and scan limits. The same persisted report is available at `/api/discovery-report`. Company feeds can change during pagination. Other enterprise companies using the LinkedIn guest adapter still have limited coverage; listing a company does not guarantee all of its openings are discovered. Saving preferences clears cached board validators so unchanged jobs can be reconsidered with the new filters.
