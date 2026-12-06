const { DatabaseSync } = require('node:sqlite');
const fs = require('fs');
const path = require('path');
const config = require('../config');
const freshness = require('../services/freshness');

const remote = !!process.env.TURSO_DATABASE_URL;
let db;
if (remote) {
  const client = require('@libsql/client').createClient({ url: process.env.TURSO_DATABASE_URL, authToken: process.env.TURSO_AUTH_TOKEN });
  db = {
    exec: sql => client.executeMultiple(sql),
    prepare: sql => ({
      all: async (...args) => (await client.execute({ sql, args })).rows,
      get: async (...args) => (await client.execute({ sql, args })).rows[0],
      run: async (...args) => { const r = await client.execute({ sql, args }); return { changes: r.rowsAffected, lastInsertRowid: r.lastInsertRowid }; }
    }),
    close: () => client.close()
  };
} else {
  if (process.env.VERCEL) throw new Error('Hosted database is required on Vercel');
  fs.mkdirSync(path.dirname(config.dbPath), { recursive: true });
  db = new DatabaseSync(config.dbPath);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
}
const jobDetails = require('../services/jobDetails');

// Initialize Schemas
async function initSchema() {
  await db.exec(`
    CREATE TABLE IF NOT EXISTS companies (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL UNIQUE,
      token TEXT NOT NULL,
      ats_type TEXT NOT NULL, -- 'greenhouse', 'lever', 'ashby'
      tier TEXT DEFAULT 'startup', -- 'startup', 'mnc'
      career_url TEXT,
      last_etag TEXT,
      last_polled_at TEXT,
      created_at TEXT DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS jobs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      fingerprint TEXT NOT NULL UNIQUE,
      company_name TEXT NOT NULL,
      title TEXT NOT NULL,
      location TEXT,
      is_remote INTEGER DEFAULT 0,
      job_url TEXT NOT NULL UNIQUE,
      source TEXT NOT NULL, -- 'greenhouse', 'lever', 'ashby'
      tier TEXT DEFAULT 'startup',
      tech_stack TEXT, -- JSON array of matched skills
      experience_level TEXT,
      salary_range TEXT,
      description_snippet TEXT,
      match_score INTEGER DEFAULT 0,
      status TEXT DEFAULT 'new', -- 'new', 'applied', 'interview', 'rejected', 'ignored'
      posted_at TEXT,
      discovered_at TEXT DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS applications (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      job_id INTEGER,
      apply_type TEXT DEFAULT 'manual', -- 'auto_ats', 'manual', 'cold_email', 'referral'
      status TEXT DEFAULT 'submitted', -- 'submitted', 'viewed', 'interview', 'rejected'
      ats_match_score INTEGER,
      views_count INTEGER DEFAULT 0,
      last_viewed_at TEXT,
      notes TEXT,
      applied_at TEXT DEFAULT (datetime('now')),
      FOREIGN KEY (job_id) REFERENCES jobs(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS tracking_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      application_id INTEGER,
      event_type TEXT NOT NULL, -- 'email_open', 'link_click', 'portal_status_sync'
      target_url TEXT,
      user_agent TEXT,
      ip_address TEXT,
      created_at TEXT DEFAULT (datetime('now')),
      FOREIGN KEY (application_id) REFERENCES applications(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS apply_queue (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      job_id INTEGER NOT NULL,
      status TEXT NOT NULL DEFAULT 'queued',
      screening_answers TEXT DEFAULT '{}',
      notes TEXT DEFAULT '',
      created_at TEXT DEFAULT (datetime('now')),
      updated_at TEXT DEFAULT (datetime('now')),
      FOREIGN KEY (job_id) REFERENCES jobs(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS scrape_runs (
      id TEXT PRIMARY KEY,
      started_at TEXT NOT NULL,
      completed_at TEXT,
      options_json TEXT NOT NULL DEFAULT '{}',
      report_json TEXT NOT NULL DEFAULT '{}'
    );

    CREATE TABLE IF NOT EXISTS job_rejections (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      run_id TEXT NOT NULL,
      source TEXT NOT NULL,
      company_name TEXT,
      title TEXT,
      location TEXT,
      job_url TEXT,
      reason TEXT NOT NULL,
      track TEXT,
      posted_at TEXT,
      location_eligible INTEGER NOT NULL DEFAULT 0,
      recorded_at TEXT DEFAULT (datetime('now')),
      UNIQUE(run_id, source, job_url, reason),
      FOREIGN KEY (run_id) REFERENCES scrape_runs(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS scrape_job_sources (
      run_id TEXT NOT NULL,
      job_id INTEGER NOT NULL,
      source TEXT NOT NULL,
      source_url TEXT NOT NULL,
      PRIMARY KEY (run_id, job_id, source),
      FOREIGN KEY (run_id) REFERENCES scrape_runs(id) ON DELETE CASCADE,
      FOREIGN KEY (job_id) REFERENCES jobs(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS settings_cities (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      aliases TEXT NOT NULL DEFAULT '[]',
      priority INTEGER NOT NULL DEFAULT 100,
      enabled INTEGER NOT NULL DEFAULT 1,
      created_at TEXT DEFAULT (datetime('now')),
      updated_at TEXT DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS settings_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      setting_key TEXT NOT NULL,
      old_value TEXT,
      new_value TEXT,
      created_at TEXT DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS settings_schedule (
      group_id TEXT PRIMARY KEY,
      config_json TEXT NOT NULL,
      updated_at TEXT DEFAULT (datetime('now')),
      last_started_at TEXT,
      last_completed_at TEXT,
      failure_count INTEGER NOT NULL DEFAULT 0,
      backoff_until TEXT,
      lock_token TEXT,
      lock_expires_at TEXT
    );

    CREATE TABLE IF NOT EXISTS schedule_runs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      group_id TEXT NOT NULL,
      started_at TEXT NOT NULL,
      completed_at TEXT,
      status TEXT NOT NULL,
      jobs_found INTEGER NOT NULL DEFAULT 0,
      summary_json TEXT NOT NULL DEFAULT '{}',
      error TEXT,
      lock_token TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_jobs_fingerprint ON jobs(fingerprint);
    CREATE INDEX IF NOT EXISTS idx_jobs_status ON jobs(status);
    CREATE INDEX IF NOT EXISTS idx_jobs_discovered_at ON jobs(discovered_at);
    CREATE INDEX IF NOT EXISTS idx_job_rejections_run_reason ON job_rejections(run_id, reason);
  `);

  // Seed default companies
  const insertComp = db.prepare(`
    INSERT INTO companies (name, token, ats_type, tier, career_url)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(name) DO UPDATE SET
      token = excluded.token,
      ats_type = excluded.ats_type,
      tier = excluded.tier
  `);

  for (const comp of config.companies) {
    await insertComp.run(comp.name, comp.token, comp.ats, comp.tier, null);
  }

  const cityAliases = { Mumbai: ['Bombay'], 'Navi Mumbai': ['New Bombay'], Thane: [] };
  const insertCity = db.prepare(`INSERT INTO settings_cities (id, name, aliases, priority, enabled)
    VALUES (?, ?, ?, ?, 1) ON CONFLICT(id) DO NOTHING`);
  for (const [index, name] of config.profile.locations.allowedOnsiteCities.entries()) {
    const id = name.toLowerCase().replace(/&/g, 'and').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
    await insertCity.run(id, name, JSON.stringify([name, ...(cityAliases[name] || [])]), (index + 1) * 10);
  }
  const defaultSchedule = {
    api_sources: { enabled: true, intervalMinutes: 30, activeHours: { start: '00:00', end: '23:59' }, timezone: 'Asia/Kolkata', days: [0, 1, 2, 3, 4, 5, 6], tiers: ['24h', '3d', '7d'] },
    browser_scraper: { enabled: false, intervalMinutes: 360, activeHours: { start: '09:00', end: '21:00' }, timezone: 'Asia/Kolkata', days: [1, 2, 3, 4, 5, 6], tiers: ['24h', '3d', '7d'] }
  };
  const insertSchedule = db.prepare(`INSERT INTO settings_schedule (group_id, config_json)
    VALUES (?, ?) ON CONFLICT(group_id) DO NOTHING`);
  for (const [group, schedule] of Object.entries(defaultSchedule)) {
    await insertSchedule.run(group, JSON.stringify(schedule));
  }
}

// Seed on startup
const ready = (async () => {
await initSchema();
const additions = {
  work_mode: "TEXT DEFAULT 'unknown'", salary_min: 'REAL', salary_max: 'REAL',
  salary_currency: "TEXT DEFAULT ''", salary_period: "TEXT DEFAULT ''",
  saved: 'INTEGER DEFAULT 0', notes: "TEXT DEFAULT ''", scrape_run_id: 'TEXT',
  source_job_id: "TEXT DEFAULT ''", source_job_key: 'TEXT',
  match_quality: "TEXT DEFAULT 'possible'", match_reasons: "TEXT DEFAULT '[]'",
  required_qualifications: "TEXT DEFAULT ''", preferred_qualifications: "TEXT DEFAULT ''",
  availability: "TEXT DEFAULT 'unknown'", verified_at: 'TEXT',
  freshness_bucket: "TEXT NOT NULL DEFAULT '7d'", posted_estimated: 'INTEGER NOT NULL DEFAULT 0',
  first_seen_at: 'TEXT', track: "TEXT NOT NULL DEFAULT 'fullstack'",
  fit_label: "TEXT NOT NULL DEFAULT 'good fit'", skill_gaps: "TEXT NOT NULL DEFAULT '[]'",
  city_id: 'TEXT', city_priority: 'INTEGER NOT NULL DEFAULT 0'
};
const existing = new Set((await db.prepare('PRAGMA table_info(jobs)').all()).map(c => c.name));
for (const [name, type] of Object.entries(additions)) if (!existing.has(name)) await db.exec(`ALTER TABLE jobs ADD COLUMN ${name} ${type}`);
const rejectionColumns = new Set((await db.prepare('PRAGMA table_info(job_rejections)').all()).map(c => c.name));
if (!rejectionColumns.has('location_eligible')) await db.exec('ALTER TABLE job_rejections ADD COLUMN location_eligible INTEGER NOT NULL DEFAULT 0');
await db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_jobs_source_key ON jobs(source_job_key) WHERE source_job_key IS NOT NULL');
await db.exec('CREATE INDEX IF NOT EXISTS idx_jobs_city ON jobs(city_id, city_priority)');
await db.exec('CREATE INDEX IF NOT EXISTS idx_schedule_runs_started ON schedule_runs(started_at DESC)');
const cityMigration = await db.prepare("SELECT id FROM settings_log WHERE setting_key = 'migration:city-settings-v1' LIMIT 1").get();
if (!cityMigration) {
  const configuredCities = (await db.prepare('SELECT id, name, aliases, priority FROM settings_cities').all())
    .flatMap(city => [city.name, ...JSON.parse(city.aliases || '[]')].map(alias => ({ ...city, alias })))
    .sort((a, b) => b.alias.length - a.alias.length || a.priority - b.priority);
  const updateJobCity = db.prepare('UPDATE jobs SET city_id = ?, city_priority = ? WHERE id = ?');
  const existingJobs = await db.prepare('SELECT id, location, is_remote FROM jobs').all();
  for (const job of existingJobs) {
    const text = String(job.location || '').toLowerCase();
    const city = configuredCities.find(item => text.includes(item.alias.toLowerCase()));
    await updateJobCity.run(job.is_remote ? 'remote' : city?.id || null, city?.priority || 0, job.id);
  }
  const updateRejectedCity = db.prepare('UPDATE job_rejections SET location_eligible = ? WHERE id = ?');
  const rejectedJobs = await db.prepare("SELECT id, location FROM job_rejections WHERE lower(reason) LIKE '%location%'").all();
  for (const rejection of rejectedJobs) {
    const text = String(rejection.location || '').toLowerCase();
    const city = configuredCities.find(item => text.includes(item.alias.toLowerCase()));
    await updateRejectedCity.run(city ? 1 : 0, rejection.id);
  }
  await db.prepare(`INSERT INTO settings_log (setting_key, old_value, new_value, created_at)
    VALUES ('migration:city-settings-v1', NULL, ?, datetime('now'))`)
    .run(JSON.stringify({ jobsChecked: existingJobs.length, locationRejectionsChecked: rejectedJobs.length }));
}
await db.exec(`
  UPDATE jobs SET
    first_seen_at = COALESCE(first_seen_at, discovered_at),
    posted_estimated = CASE WHEN posted_at IS NULL OR posted_at = '' THEN 1 ELSE posted_estimated END,
    freshness_bucket = CASE
      WHEN (julianday('now') - julianday(COALESCE(posted_at, first_seen_at, discovered_at))) * 24 <= 24 THEN '24h'
      WHEN (julianday('now') - julianday(COALESCE(posted_at, first_seen_at, discovered_at))) * 24 <= 72 THEN '3d'
      WHEN (julianday('now') - julianday(COALESCE(posted_at, first_seen_at, discovered_at))) * 24 <= 168 THEN '7d'
      ELSE 'expired'
    END
`);
await db.exec('CREATE INDEX IF NOT EXISTS idx_jobs_freshness_score ON jobs(freshness_bucket, match_score DESC, posted_at DESC)');
if (!existing.has('work_mode')) {
  for (const row of await db.prepare('SELECT * FROM jobs').all()) {
    const info = jobDetails({ location: row.location, title: row.title, snippet: row.description_snippet, isRemote: !!row.is_remote, salary: row.salary_range === 'Competitive' ? '' : row.salary_range });
    await db.prepare('UPDATE jobs SET work_mode=?, salary_min=?, salary_max=?, salary_currency=?, salary_period=? WHERE id=?').run(info.workMode, info.salaryMin, info.salaryMax, info.salaryCurrency, info.salaryPeriod, row.id);
  }
  await db.exec('UPDATE companies SET last_etag = NULL');
}

})();

// Helper database functions
const dbService = {
  db, ready,
  async recomputeFreshness() {
    await ready;
    await db.exec(`UPDATE jobs SET
      first_seen_at=COALESCE(first_seen_at,discovered_at),
      posted_estimated=CASE WHEN posted_at IS NULL OR posted_at='' THEN 1 ELSE posted_estimated END,
      freshness_bucket=CASE
        WHEN (julianday('now') - julianday(COALESCE(posted_at,first_seen_at,discovered_at))) * 24 <= 24 THEN '24h'
        WHEN (julianday('now') - julianday(COALESCE(posted_at,first_seen_at,discovered_at))) * 24 <= 72 THEN '3d'
        WHEN (julianday('now') - julianday(COALESCE(posted_at,first_seen_at,discovered_at))) * 24 <= 168 THEN '7d'
        ELSE 'expired'
      END`);
  },
  async recordJobRejection(rejection) {
    await ready;
    await db.prepare(`INSERT OR IGNORE INTO job_rejections
      (run_id, source, company_name, title, location, job_url, reason, track, posted_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
      rejection.runId, rejection.source || 'unknown', rejection.company || null,
      rejection.title || null, rejection.location || null, rejection.url || null,
      rejection.reason, rejection.track || null, rejection.postedAt || null);
  },
  async getJobRejections({ runId, reason, limit = 100 } = {}) {
    await ready;
    return db.prepare(`SELECT id, run_id, source, company_name, title, location, job_url,
      reason, track, posted_at, location_eligible, recorded_at FROM job_rejections
      WHERE (? IS NULL OR run_id = ?) AND (? IS NULL OR reason LIKE ?)
      ORDER BY recorded_at DESC, id DESC LIMIT ?`).all(
      runId || null, runId || null, reason || null, reason ? `%${reason}%` : null, limit);
  },
  async enrichJob(jobData) {
    const info = jobDetails(jobData);
    await db.prepare(`UPDATE jobs SET
      work_mode = CASE WHEN ? != 'unknown' THEN ? ELSE work_mode END,
      salary_min = COALESCE(?, salary_min), salary_max = COALESCE(?, salary_max),
      salary_currency = CASE WHEN ? != '' THEN ? ELSE salary_currency END,
      salary_period = CASE WHEN ? != '' THEN ? ELSE salary_period END,
      salary_range = CASE WHEN ? != 'Not specified' AND ? != 'Competitive' THEN ? ELSE salary_range END
      WHERE fingerprint = ?`).run(info.workMode, info.workMode, info.salaryMin, info.salaryMax, info.salaryCurrency, info.salaryCurrency, info.salaryPeriod, info.salaryPeriod, info.salary, info.salary, info.salary, jobData.fingerprint);
  },

  async updateDiscoveryDetails(id, job, key = require('../services/jobIdentity').identity(job)) {
    await db.prepare(`UPDATE jobs SET source_job_id=?, source_job_key=?, match_quality=?, match_reasons=?,
      required_qualifications=?, preferred_qualifications=?, availability=?, verified_at=COALESCE(?,verified_at),
      description_snippet=CASE WHEN ? != '' THEN ? ELSE description_snippet END,
      experience_level=COALESCE(?,experience_level), match_score=COALESCE(?,match_score),
      city_id=COALESCE(?,city_id), city_priority=CASE WHEN ? > 0 THEN ? ELSE city_priority END WHERE id=?`).run(
      key.sourceJobId, key.sourceJobKey, job.matchQuality || 'possible', JSON.stringify(job.matchReasons || []),
      job.requiredQualifications || '', job.preferredQualifications || '', job.availability || 'unknown', job.verifiedAt || null,
      job.snippet || '', job.snippet || '', job.experienceLevel || null, job.matchScore ?? null,
      job.cityId || job.normalizedCityId || null, Number(job.cityPriority) || 0, Number(job.cityPriority) || 0, id);
    const postedAt = job.postedAt || job.postedDate || null;
    const firstSeenAt = job.firstSeenAt || new Date().toISOString();
    const bucket = job.freshnessBucket || (postedAt ? freshness.freshnessBucket(postedAt) : '');
    const estimated = job.postedEstimated === undefined ? null : job.postedEstimated ? 1 : 0;
    const track = job.track || '';
    const label = job.label || job.fitLabel || '';
    const skillGaps = Array.isArray(job.skillGaps) ? JSON.stringify(job.skillGaps) : '';
    await db.prepare(`UPDATE jobs SET posted_at=COALESCE(?,posted_at),
      freshness_bucket=CASE WHEN ? != '' THEN ? ELSE freshness_bucket END,
      posted_estimated=CASE WHEN ? IS NULL THEN posted_estimated ELSE ? END,
      first_seen_at=COALESCE(first_seen_at,?), track=CASE WHEN ? != '' THEN ? ELSE track END,
      fit_label=CASE WHEN ? != '' THEN ? ELSE fit_label END,
      skill_gaps=CASE WHEN ? != '' THEN ? ELSE skill_gaps END WHERE id=?`).run(
      postedAt, bucket || '', bucket || '', estimated, estimated, firstSeenAt,
      track, track, label, label, skillGaps, skillGaps, id);
  },

  // Jobs
  async insertJob(jobData) {
    try {
      const key = require('../services/jobIdentity').identity(jobData);
      jobData.url = key.url;
      const existingJob = await db.prepare('SELECT id FROM jobs WHERE source_job_key = ? OR job_url = ? LIMIT 1').get(key.sourceJobKey, key.url);
      if (existingJob) { await this.updateDiscoveryDetails(existingJob.id, jobData, key); return false; }
      const stmt = db.prepare(`
        INSERT INTO jobs (
          fingerprint, company_name, title, location, is_remote,
          job_url, source, tier, tech_stack, experience_level,
          salary_range, description_snippet, match_score, status, posted_at,
          freshness_bucket, posted_estimated, first_seen_at, track, fit_label, skill_gaps,
          city_id, city_priority
        ) VALUES (
          ?, ?, ?, ?, ?,
          ?, ?, ?, ?, ?,
          ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
        )
      `);

      const firstSeenAt = jobData.firstSeenAt || new Date().toISOString();
      const postedEstimated = jobData.postedEstimated === true || !jobData.postedAt;
      await stmt.run(
        jobData.fingerprint,
        jobData.company,
        jobData.title,
        jobData.location || 'Not Specified',
        jobData.isRemote ? 1 : 0,
        jobData.url,
        jobData.source,
        jobData.tier || 'startup',
        JSON.stringify(jobData.techStack || []),
        jobData.experienceLevel || 'Experience not specified',
        jobData.salary || 'Competitive',
        jobData.snippet || '',
        jobData.matchScore || 0,
        'new',
        jobData.postedAt || firstSeenAt,
        jobData.freshnessBucket || freshness.freshnessBucket(jobData.postedAt || firstSeenAt) || 'expired',
        postedEstimated ? 1 : 0,
        firstSeenAt,
        jobData.track || 'fullstack',
        jobData.label || jobData.fitLabel || 'good fit',
        JSON.stringify(jobData.skillGaps || []),
        jobData.cityId || jobData.normalizedCityId || null,
        Number(jobData.cityPriority) || 0
      );

      const info = jobDetails(jobData);
      await db.prepare('UPDATE jobs SET work_mode=?, salary_min=?, salary_max=?, salary_currency=?, salary_period=?, salary_range=? WHERE fingerprint=?').run(info.workMode, info.salaryMin, info.salaryMax, info.salaryCurrency, info.salaryPeriod, info.salary, jobData.fingerprint);
      const stored = await db.prepare('SELECT id FROM jobs WHERE fingerprint = ?').get(jobData.fingerprint);
      await this.updateDiscoveryDetails(stored.id, jobData, key);
      return true;
    } catch (err) {
      if (err.message.includes('UNIQUE constraint failed')) {
        return false; // Already exists
      }
      console.error('âŒ Insert Job DB Error:', err.message);
      return false;
    }
  },

  async getFingerprints() { return (await db.prepare('SELECT fingerprint FROM jobs').all()).map(row => row.fingerprint); },

  async hasJob(fingerprint) {
    const stmt = db.prepare('SELECT id FROM jobs WHERE fingerprint = ? LIMIT 1');
    const row = await stmt.get(fingerprint);
    return !!row;
  },

  async getJobs({ limit = 50, offset = 0, status, search, remoteOnly, tier, location, stack, role, sortBy = 'freshness', order, minScore, age, freshDays = 3, freshnessBucket, track, fitLabel, company, cities = [], workModes = [], salaryMin, salaryMax, salaryCurrency, salaryPeriod, includeUnknownSalary = true, savedOnly, matchQuality, source, includeDisabledCities = false } = {}) {
    let query = "SELECT * FROM jobs WHERE (match_quality != 'excluded' OR saved = 1 OR status != 'new') AND (availability != 'closed' OR saved = 1 OR status != 'new')";
    const params = [];
    if (!includeDisabledCities) {
      query += " AND (city_id IS NULL OR city_id = 'remote' OR EXISTS (SELECT 1 FROM settings_cities c WHERE c.id = jobs.city_id AND c.enabled = 1))";
    }

    if (age === 'recent' || age === 'older') {
      query += ` AND COALESCE(datetime(posted_at), datetime(discovered_at)) ${age === 'recent' ? '>=' : '<'} datetime('now', ?)`;
      params.push(`-${freshDays} days`);
    }
    if (freshnessBucket === 'all7d') {
      query += " AND freshness_bucket IN ('24h','3d','7d')";
    } else if (freshnessBucket && ['24h', '3d', '7d', 'expired'].includes(freshnessBucket)) {
      query += ' AND freshness_bucket = ?';
      params.push(freshnessBucket);
    }
    if (track && ['fullstack', 'ai_python'].includes(track)) {
      query += ' AND track = ?';
      params.push(track);
    }
    if (fitLabel && ['best fit', 'good fit', 'stretch'].includes(fitLabel)) {
      query += ' AND fit_label = ?';
      params.push(fitLabel);
    }

    if (matchQuality && ['strong','possible','insufficient-details'].includes(matchQuality)) { query += ' AND match_quality = ?'; params.push(matchQuality); }
    if (company) { query += ' AND company_name = ?'; params.push(company); }
    if (savedOnly) query += ' AND saved = 1';
    if (cities.length) {
      const configured = await db.prepare('SELECT id, name, aliases FROM settings_cities').all();
      const values = [];
      const ids = [];
      for (const requested of cities) {
        const key = String(requested).toLowerCase();
        const city = configured.find(item => item.id.toLowerCase() === key || item.name.toLowerCase() === key ||
          JSON.parse(item.aliases || '[]').some(alias => alias.toLowerCase() === key));
        if (city) {
          ids.push(city.id);
          values.push(city.name, ...JSON.parse(city.aliases || '[]'));
        } else values.push(requested);
      }
      const clauses = values.map(() => 'instr(LOWER(location), LOWER(?)) > 0');
      params.push(...values.map(value => String(value).toLowerCase()));
      for (const id of [...new Set(ids)]) { clauses.push('city_id = ?'); params.push(id); }
      query += ' AND (' + clauses.join(' OR ') + ')';
    }
    if (workModes.length) { query += ' AND work_mode IN (' + workModes.map(() => '?').join(',') + ')'; params.push(...workModes); }
    if (salaryMin != null || salaryMax != null) {
      const checks = ['salary_min IS NOT NULL', 'salary_max IS NOT NULL', 'salary_currency = ?', 'salary_period = ?'];
      const salaryParams = [salaryCurrency, salaryPeriod];
      if (salaryMin != null) { checks.push('salary_max >= ?'); salaryParams.push(salaryMin); }
      if (salaryMax != null) { checks.push('salary_min <= ?'); salaryParams.push(salaryMax); }
      query += ' AND (' + checks.join(' AND ') + (includeUnknownSalary ? ' OR salary_min IS NULL OR salary_max IS NULL' : '') + ')'; params.push(...salaryParams);
    } else if (!includeUnknownSalary) query += ' AND salary_min IS NOT NULL AND salary_max IS NOT NULL';
    if (status && status !== 'all') {
      query += ' AND status = ?';
      params.push(status);
    }
    if (source && source !== 'all') {
      query += ' AND LOWER(source) = LOWER(?)';
      params.push(source);
    }
    if (remoteOnly) {
      query += ' AND is_remote = 1';
    }
    if (tier && tier !== 'all') {
      query += ' AND tier = ?';
      params.push(tier);
    }
    if (location && location !== 'all') {
      if (location === 'remote') {
        query += ' AND is_remote = 1';
      } else {
        const configured = await db.prepare('SELECT id, name, aliases FROM settings_cities').all();
        const key = String(location).toLowerCase();
        const city = configured.find(item => item.id.toLowerCase() === key || item.name.toLowerCase() === key ||
          JSON.parse(item.aliases || '[]').some(alias => alias.toLowerCase() === key));
        if (city) {
          const aliases = [...new Set([city.name, ...JSON.parse(city.aliases || '[]')])];
          query += ' AND (' + aliases.map(() => 'instr(LOWER(location), LOWER(?)) > 0').join(' OR ') + ' OR city_id = ?)';
          params.push(...aliases.map(value => value.toLowerCase()), city.id);
        } else {
          query += ' AND instr(LOWER(location), LOWER(?)) > 0';
          params.push(String(location).toLowerCase());
        }
      }
    }
    if (stack && stack !== 'all') {
      query += " AND (tech_stack LIKE ? OR LOWER(title) LIKE ?)";
      params.push(`%${stack}%`, `%${stack}%`);
    }
    if (role && role !== 'all') {
      query += " AND LOWER(title) LIKE ?";
      params.push(`%${role}%`);
    }
    if (minScore) {
      query += " AND match_score >= ?";
      params.push(parseInt(minScore, 10));
    }
    if (search) {
      query += ' AND (title LIKE ? OR company_name LIKE ? OR tech_stack LIKE ?)';
      const s = `%${search}%`;
      params.push(s, s, s);
    }

    // Flexible Sorting: Newest (DESC), Oldest (ASC), Score (DESC/ASC), Company (ASC/DESC)
    const normalizedSort = (sortBy || 'freshness').toLowerCase();
    const normalizedOrder = (order || '').toLowerCase();

    if (normalizedSort === 'freshness' || normalizedSort === 'bucket') {
      query += ` ORDER BY CASE freshness_bucket WHEN '24h' THEN 0 WHEN '3d' THEN 1 WHEN '7d' THEN 2 ELSE 3 END,
        match_score DESC, COALESCE(datetime(posted_at), datetime(first_seen_at), datetime(discovered_at)) DESC, id DESC LIMIT ? OFFSET ?`;
    } else if (
      normalizedSort === 'oldest' ||
      normalizedSort === 'date_asc' ||
      normalizedSort === 'asc' ||
      ((normalizedSort === 'date' || normalizedSort === 'newest') && normalizedOrder === 'asc')
    ) {
      query += ' ORDER BY COALESCE(datetime(posted_at), datetime(discovered_at)) ASC, id ASC LIMIT ? OFFSET ?';
    } else if (
      normalizedSort === 'score_asc' ||
      (normalizedSort === 'score' && normalizedOrder === 'asc')
    ) {
      query += ' ORDER BY match_score ASC, COALESCE(datetime(posted_at), datetime(discovered_at)) ASC, id ASC LIMIT ? OFFSET ?';
    } else if (normalizedSort === 'score' || normalizedSort === 'score_desc') {
      query += ' ORDER BY match_score DESC, COALESCE(datetime(posted_at), datetime(discovered_at)) DESC, id DESC LIMIT ? OFFSET ?';
    } else if (normalizedSort === 'company_asc' || (normalizedSort === 'company' && normalizedOrder === 'asc')) {
      query += ' ORDER BY company_name ASC, id DESC LIMIT ? OFFSET ?';
    } else if (normalizedSort === 'company_desc' || (normalizedSort === 'company' && normalizedOrder === 'desc')) {
      query += ' ORDER BY company_name DESC, id DESC LIMIT ? OFFSET ?';
    } else {
      // Default: 'newest', 'date_desc', 'desc' -> Latest Posted First
      query += ' ORDER BY COALESCE(datetime(posted_at), datetime(discovered_at)) DESC, id DESC LIMIT ? OFFSET ?';
    }
    params.push(limit, offset);

    const stmt = db.prepare(query);
    const rows = await stmt.all(...params);

    return rows.map(r => ({
      ...r,
      remote_eligibility: jobDetails({ location: r.location, title: r.title, workplaceType: r.work_mode, isRemote: !!r.is_remote }).remoteEligibility,
      tech_stack: r.tech_stack ? JSON.parse(r.tech_stack) : [],
      skill_gaps: r.skill_gaps ? JSON.parse(r.skill_gaps) : [],
      is_remote: !!r.is_remote
    }));
  },

  async updateJobStatus(jobId, status) {
    const stmt = db.prepare('UPDATE jobs SET status = ? WHERE id = ?');
    const result = await stmt.run(status, jobId);
    if (!result.changes) return false;

    // If status is applied, create or update application record
    if (status === 'applied') {
      const appStmt = db.prepare(`
        INSERT INTO applications (job_id, apply_type, status)
        SELECT ?, 'manual', 'submitted' WHERE NOT EXISTS (SELECT 1 FROM applications WHERE job_id = ?)
      `);
      try {
        await appStmt.run(jobId, jobId);
      } catch (e) {
        // Already recorded
      }
    }
    return true;
  },

  async getStats() {
    const totalJobs = (await db.prepare('SELECT COUNT(*) as count FROM jobs').get()).count;
    const newJobs = (await db.prepare("SELECT COUNT(*) as count FROM jobs WHERE status = 'new'").get()).count;
    const appliedJobs = (await db.prepare("SELECT COUNT(*) as count FROM jobs WHERE status = 'applied'").get()).count;
    const interviewJobs = (await db.prepare("SELECT COUNT(*) as count FROM jobs WHERE status = 'interview'").get()).count;
    const rejectedJobs = (await db.prepare("SELECT COUNT(*) as count FROM jobs WHERE status = 'rejected'").get()).count;
    const remoteJobs = (await db.prepare('SELECT COUNT(*) as count FROM jobs WHERE is_remote = 1').get()).count;

    return {
      total: totalJobs,
      new: newJobs,
      applied: appliedJobs,
      interview: interviewJobs,
      rejected: rejectedJobs,
      remote: remoteJobs,
      shortlistRate: appliedJobs > 0 ? ((interviewJobs / appliedJobs) * 100).toFixed(1) : 0
    };
  },

  async updateCompanyEtag(name, etag) {
    const stmt = db.prepare('UPDATE companies SET last_etag = ?, last_polled_at = datetime(\'now\') WHERE name = ?');
    await stmt.run(etag, name);
  },

  async getCompanies() {
    return db.prepare('SELECT * FROM companies ORDER BY name ASC').all();
  }
};

module.exports = dbService;

