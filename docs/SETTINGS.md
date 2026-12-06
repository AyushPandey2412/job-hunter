# City and scan settings

City targets and schedules are stored in the same SQLite-compatible database as jobs. Existing local databases are migrated additively on startup. The city table is initially seeded from `config/profile.json`; later dashboard changes are authoritative and do not rewrite that file.

## Target cities

The dashboard's **Target cities** dialog supports:

- enabled/disabled state;
- comma-separated portal aliases;
- priority order (lower number is searched first);
- a re-evaluation pass that assigns city IDs to stored jobs and updates the location eligibility marker on historical location rejections.

Disabling a city hides matching jobs from the default dashboard view without deleting them. Enable **Show jobs from disabled cities** to include them. Remote eligibility remains governed by the existing remote-region checks. Re-evaluated rejected listings are marked as location-eligible for review; they are not automatically promoted because rejection records do not contain the full listing description needed to re-run every filter.

The `settings_log` table keeps old and new values for city and schedule updates. The database also records `schedule_runs` for success, failure, backoff, and run history.

## Schedules

The `settings_schedule` table stores:

| Group | Interval | Default | Execution |
|---|---:|---|---|
| `api_sources` | 30–120 minutes | Enabled, 30 minutes | Local coordinator or gated GitHub Actions |
| `browser_scraper` | 30–720 minutes | Paused, 360 minutes | Local headed browser and saved Chrome profile |

Both groups support active start/end time, an IANA timezone, selected weekdays, and freshness tiers (`24h`, `3d`, `7d`). Failed jobs use bounded backoff (5–60 minutes). A database lock prevents duplicate runs of the same group; the browser scraper also retains its existing profile/run lock.

GitHub Actions wakes every 30 minutes and runs `npm run schedule:gate` against Turso. The gate writes `run=true|false` and a reason to `GITHUB_OUTPUT`; it never starts a scan itself. `manualPoll.js` rechecks and acquires the database lock before scanning. `workflow_dispatch` has a `force` input, enabled by default.

For local operation, `npm start` checks enabled schedules every 30 seconds. `npm run schedule:tick` performs a single due check and is suitable for Windows Task Scheduler. The dashboard prints a `schtasks` command but does not execute or install it. Browser scans should run only on a machine with the user's own headed Chrome profile available.

## HTTP endpoints

- `GET /api/cities`, `PUT /api/cities`, `POST /api/cities/recheck`
- `GET /api/settings/log`
- `GET /api/schedule`, `PUT /api/schedule/:group`, `POST /api/schedule/run`

Schedule updates validate intervals, timezone names, weekdays, active hours, and freshness tiers before saving.
