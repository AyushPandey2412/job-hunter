const express = require('express');
const router = express.Router();
const dbService = require('../../db/database');
const scheduler = require('../../services/scheduler');
const citySettings = require('../../services/citySettings');
const scheduleService = require('../../services/scheduleService');
const portalApply = require('../../services/portalApplyService');
async function getScanOptions() {
  const scrapeConfig = require('../../../config/scrape.json');
  const browser = Object.entries(scrapeConfig.sites)
    .filter(([id, site]) => site.enabled && ['naukri','foundit','instahyre','wellfound','cutshort','hirist','internshala','glassdoor','indeed','linkedin','workatastartup','yc_jobs'].includes(id))
    .map(([id]) => ({ id, name: id.replace(/_/g, ' ').replace(/\b\w/g, letter => letter.toUpperCase()) }));
  await dbService.ready;
  const companies = await dbService.getCompanies();
  const api = companies.filter(row => ['greenhouse','lever','ashby','workday'].includes(row.ats_type))
    .map(row => ({ id: `company:${row.token}`, name: row.name }));
  api.push({ id: 'api:instahyre', name: 'Instahyre' }, { id: 'api:startupHub', name: 'StartupHub' },
    { id: 'api:aggregators', name: 'Job aggregators' }, { id: 'api:gmailAlerts', name: 'Email job alerts' });
  return { browser, api };
}
scheduler.onComplete = result => broadcastEvent('scan_completed', {
  group: 'api_sources', status: result.status, newJobsFound: result.newJobsFound
});
router.get('/scheduler', async (req, res) => {
  const schedules = await scheduleService.getAll();
  const savedSchedule = schedules.find(item => item.group === 'api_sources');
  const lockedGroups = schedules.filter(item => Date.parse(item.lockExpiresAt || '') > Date.now()).map(item => item.group);
  const runningGroups = [...new Set([...scheduler.runningGroups(), ...lockedGroups])];
  if (!process.env.VERCEL) return res.json({
    success: true, ...scheduler.status(), intervalMinutes: savedSchedule.intervalMinutes, runningGroups
  });
  await preferences.ready;
  await preferences.refresh();
  const state = await require('../../services/cloudScanState').get();
  const started = Date.parse(state.lastStartedAt || '');
  const running = Number.isFinite(started) && started > Date.parse(state.lastCompletedAt || '1970-01-01') && Date.now() - started < 10 * 60000;
  res.json({
    success: true, ...state, running, intervalMinutes: savedSchedule.intervalMinutes,
    runningGroups: running ? [...new Set([...runningGroups, 'api_sources'])] : runningGroups,
    mode: 'github-actions', workflowUrl: 'https://github.com/AyushPandey2412/job-hunter/actions/workflows/job-cron.yml'
  });
});
router.get('/health', async (req, res) => res.json({ success: true }));
router.get('/scan-options', async (req, res) => res.json({ success: true, ...await getScanOptions() }));
const preferences = require('../../services/preferences');
router.use(async (req, res, next) => {
  try {
    await preferences.ready;
    await preferences.refresh();
    await citySettings.ready();
    await scheduleService.ready;
    next();
  } catch (error) { next(error); }
});
router.get('/view-counts', async (req, res) => {
  const days = preferences.get().freshDays;
  const counts = await dbService.db.prepare(`SELECT COUNT(*) AS companies,
    SUM(CASE WHEN COALESCE(datetime(posted_at), datetime(discovered_at)) >= datetime('now', ?) THEN 1 ELSE 0 END) AS recent,
    SUM(CASE WHEN COALESCE(datetime(posted_at), datetime(discovered_at)) < datetime('now', ?) THEN 1 ELSE 0 END) AS older,
    SUM(CASE WHEN freshness_bucket = '24h' THEN 1 ELSE 0 END) AS freshness24h,
    SUM(CASE WHEN freshness_bucket = '3d' THEN 1 ELSE 0 END) AS freshness3d,
    SUM(CASE WHEN freshness_bucket = '7d' THEN 1 ELSE 0 END) AS freshness7d,
    SUM(CASE WHEN freshness_bucket IN ('24h','3d','7d') THEN 1 ELSE 0 END) AS all7d,
    SUM(CASE WHEN fit_label = 'best fit' THEN 1 ELSE 0 END) AS bestFit,
    SUM(CASE WHEN track = 'ai_python' THEN 1 ELSE 0 END) AS aiPython,
    (SELECT COUNT(*) FROM job_rejections WHERE run_id =
      (SELECT id FROM scrape_runs ORDER BY started_at DESC LIMIT 1)) AS rejections,
    SUM(CASE WHEN status = 'applied' THEN 1 ELSE 0 END) AS applied,
    SUM(CASE WHEN saved = 1 THEN 1 ELSE 0 END) AS saved FROM jobs`).get(`-${days} days`, `-${days} days`);
  for (const key of Object.keys(counts)) counts[key] = counts[key] || 0;
  res.json({ success: true, freshDays: days, counts });
});
router.get('/settings', async (req, res) => res.json({ success: true, settings: preferences.get() }));
router.get('/cities', async (req, res) => res.json({ success: true, cities: citySettings.getAll() }));
router.put('/cities', async (req, res) => {
  try {
    const cities = await citySettings.save(req.body.cities);
    const recheck = await citySettings.recheck();
    broadcastEvent('cities_updated', { count: cities.length, recheck });
    res.json({ success: true, cities, recheck });
  } catch (error) { res.status(400).json({ success: false, error: error.message }); }
});
router.post('/cities/recheck', async (req, res) => {
  try { res.json({ success: true, result: await citySettings.recheck() }); }
  catch (error) { res.status(500).json({ success: false, error: error.message }); }
});
router.get('/settings/log', async (req, res) => {
  const limit = Math.min(200, Math.max(1, Number.parseInt(req.query.limit, 10) || 50));
  const log = await dbService.db.prepare(`SELECT id, setting_key, old_value, new_value, created_at
    FROM settings_log ORDER BY created_at DESC, id DESC LIMIT ?`).all(limit);
  res.json({ success: true, log });
});
router.get('/schedule', async (req, res) => res.json({
  success: true,
  schedules: await scheduleService.getAll(),
  history: await scheduleService.history(20),
  mode: process.env.VERCEL ? 'github-actions' : 'local',
  taskSchedulerCommand: process.env.VERCEL ? null : `schtasks /Create /SC MINUTE /MO 1 /TN "JobHunter schedule gate" /TR "\\"${process.execPath}\\" \\"${require('node:path').resolve(process.cwd(), 'src', 'scripts', 'scheduleTick.js')}\\""`,
  workflowUrl: 'https://github.com/AyushPandey2412/job-hunter/actions/workflows/job-cron.yml'
}));
router.put('/schedule/:group', async (req, res) => {
  try {
    const schedule = await scheduleService.save(req.params.group, req.body);
    if (!process.env.VERCEL) scheduler.reschedule();
    broadcastEvent('schedule_updated', { group: req.params.group });
    res.json({ success: true, schedule });
  } catch (error) { res.status(400).json({ success: false, error: error.message }); }
});
router.post('/schedule/run', async (req, res) => {
  const group = req.body.group;
  if (!['api_sources', 'browser_scraper'].includes(group)) return res.status(400).json({ success: false, error: 'Choose a valid scan group' });
  if (process.env.VERCEL) return res.status(409).json({ success: false, error: 'Cloud scans run through GitHub Actions. Use Run workflow to start one.' });
  if (scheduler.isRunning()) return res.status(409).json({ success: false, error: 'A scan is already running' });
  const selected = group === 'browser_scraper' ? req.body.sites : req.body.sources;
  if (selected != null && (!Array.isArray(selected) || !selected.length || selected.some(value => typeof value !== 'string'))) {
    return res.status(400).json({ success: false, error: 'Select at least one scraper to run' });
  }
  if (Array.isArray(selected)) {
    const valid = group === 'browser_scraper'
      ? new Set((await getScanOptions()).browser.map(item => item.id))
      : new Set((await getScanOptions()).api.map(item => item.id));
    if (selected.some(value => !valid.has(value))) return res.status(400).json({ success: false, error: 'One or more selected scrapers are not configured' });
  }
  res.status(202).json({ success: true, message: 'Scan started in the background.' });
  broadcastEvent('scan_started', { group });
  const task = group === 'api_sources' ? scheduler.run(true, { sources: selected }) : scheduler.runBrowser(true, { sites: selected });
  task.then(result => {
    if (group !== 'api_sources' || result.status !== 'complete') {
      broadcastEvent('scan_completed', {
        group, status: result.status, newJobsFound: result.newJobsFound, reason: result.reason
      });
    }
  })
    .catch(error => {
      broadcastEvent('scan_completed', { group, status: 'failed', error: error.message });
      console.error(`Manual ${group} scan failed:`, error.message);
    });
});
router.post('/schedule/stop', (req, res) => {
  const result = scheduler.stopScan();
  if (!result.requested) return res.status(409).json({ success: false, error: 'No local scan is currently running' });
  res.json({ success: true, ...result, message: 'Stop requested. The current request will finish safely before the scan exits.' });
});
router.use(require('./outreach'));
router.get('/discovery-report', async (req, res) => res.json({ success: true, report: await require('../../services/scanReport').get() }));
router.get('/rejections', async (req, res) => {
  const latestRun = await dbService.db.prepare('SELECT id FROM scrape_runs ORDER BY started_at DESC LIMIT 1').get();
  const runId = req.query.runId || latestRun?.id || null;
  const limit = Math.min(500, Math.max(1, Number.parseInt(req.query.limit, 10) || 100));
  const rejections = await dbService.getJobRejections({ runId, reason: req.query.reason, limit });
  res.json({ success: true, runId, count: rejections.length, rejections });
});
router.put('/settings', async (req, res) => {
  try {
    const settings = await preferences.save(req.body);
    require('../../services/dedupService').memoryCache.clear();
    if (!process.env.VERCEL) scheduler.reschedule();
    broadcastEvent('settings_updated', {});
    res.json({ success: true, settings });
  } catch (error) { res.status(400).json({ success: false, error: error.message }); }
});
router.patch('/jobs/:id/details', async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id) || id < 1 || typeof req.body.notes !== 'string' || req.body.notes.length > 5000 || typeof req.body.saved !== 'boolean') return res.status(400).json({ success: false, error: 'Invalid notes or saved flag' });
  const result = await dbService.db.prepare('UPDATE jobs SET notes = ?, saved = ? WHERE id = ?').run(req.body.notes, req.body.saved ? 1 : 0, id);
  if (!result.changes) return res.status(404).json({ success: false, error: 'Job not found' });
  broadcastEvent('job_status_updated', { id }); res.json({ success: true });
});
const discordService = require('../../services/discordService');

// In-memory SSE clients for real-time live push to the UI
const sseClients = new Set();

function broadcastEvent(eventName, data) {
  const payload = `event: ${eventName}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const client of sseClients) {
    try {
      client.write(payload);
    } catch (e) {
      sseClients.delete(client);
    }
  }
}

// ----------------------------------------------------------------------------
// 1. GET /api/jobs — List filtered & paginated jobs
// ----------------------------------------------------------------------------
router.get('/jobs', async (req, res) => {
  try {
    const { limit = 50, offset = 0, status, search, remoteOnly, tier, location, stack, role, sortBy, order, minScore, age, freshness, track, fitLabel } = req.query;
    const jobs = await dbService.getJobs({
      limit: Math.min(1000, Math.max(1, parseInt(limit, 10) || 50)),
      offset: Math.max(0, parseInt(offset, 10) || 0),
      status,
      search,
      remoteOnly: remoteOnly === 'true',
      tier,
      location,
      stack,
      role,
      sortBy,
      order,
      minScore, age, freshDays: preferences.get().freshDays,
      freshnessBucket: freshness, track, fitLabel,
      company: req.query.company, matchQuality: req.query.matchQuality,
      source: req.query.source,
      cities: String(req.query.cities || '').split(',').filter(Boolean),
      workModes: String(req.query.workModes || '').split(',').filter(Boolean),
      salaryMin: req.query.salaryMin === undefined ? null : Number(req.query.salaryMin),
      salaryMax: req.query.salaryMax === undefined ? null : Number(req.query.salaryMax),
      salaryCurrency: req.query.salaryCurrency || 'INR', salaryPeriod: req.query.salaryPeriod || 'year',
      includeUnknownSalary: req.query.includeUnknownSalary !== 'false', savedOnly: req.query.savedOnly === 'true',
      includeDisabledCities: req.query.includeDisabledCities === 'true'
    });
    res.json({ success: true, count: jobs.length, jobs });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// ----------------------------------------------------------------------------
// 2. PATCH /api/jobs/:id/status — Update job status (applied, interview, rejected)
// ----------------------------------------------------------------------------
router.post('/jobs/:id/easy-apply', async (req, res) => {
  const jobId = Number(req.params.id);
  if (!Number.isSafeInteger(jobId) || jobId < 1) return res.status(400).json({ success: false, error: 'Invalid job ID.' });
  if (scheduler.isRunning('browser_scraper') || scheduler.isRunning('api_sources')) {
    return res.status(409).json({ success: false, error: 'Wait for the current scan to finish before using the shared Chrome profile.' });
  }
  try {
    const result = await portalApply.attempt(jobId);
    if (result.status === 'submitted') broadcastEvent('job_status_updated', { id: jobId, status: 'applied' });
    res.json({ success: true, ...result });
  } catch (error) {
    res.status(400).json({ success: false, error: error.message });
  }
});

router.patch('/jobs/:id/status', async (req, res) => {
  try {
    const jobId = parseInt(req.params.id, 10);
    const { status } = req.body;
    if (!['new', 'applied', 'interview', 'rejected', 'ignored'].includes(status)) {
      return res.status(400).json({ success: false, error: 'Invalid status' });
    }

    if (!Number.isSafeInteger(jobId) || jobId < 1) return res.status(400).json({ success: false, error: 'Invalid job ID' });
    if (!(await dbService.updateJobStatus(jobId, status))) return res.status(404).json({ success: false, error: 'Job not found' });
    broadcastEvent('job_status_updated', { id: jobId, status });
    res.json({ success: true, id: jobId, status });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// ----------------------------------------------------------------------------
// 3. GET /api/stats — Funnel & Acceptance/Rejection Metrics
// ----------------------------------------------------------------------------
router.get('/stats', async (req, res) => {
  try {
    const stats = await dbService.getStats();
    res.json({ success: true, stats });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// ----------------------------------------------------------------------------
// 4. POST /api/poll — Trigger immediate discovery cycle
// ----------------------------------------------------------------------------
router.post('/poll', async (req, res) => {
  try {
    if (process.env.VERCEL) return res.status(409).json({ success: false, error: 'Cloud scans run through GitHub Actions. Use Run workflow to scan immediately.' });
    if (scheduler.isRunning()) return res.status(409).json({ success: false, error: 'A scan is already running' });
    res.json({ success: true, message: 'Discovery cycle triggered in background.' });
    broadcastEvent('scan_started', { group: 'api_sources' });
    const result = await scheduler.run();
    if (result.discoveredJobs && result.discoveredJobs.length > 0) {
      broadcastEvent('new_jobs_found', result.discoveredJobs);
    }
  } catch (err) {
    broadcastEvent('scan_completed', { group: 'api_sources', status: 'failed', error: err.message });
    console.error('Manual poll error:', err.message);
  }
});

// ----------------------------------------------------------------------------
// 5. POST /api/discord/test — Test Discord Webhook connection
// ----------------------------------------------------------------------------
router.post('/discord/test', async (req, res) => {
  try {
    const { webhookUrl, save } = req.body;
    if (typeof webhookUrl !== 'string' || !/^https:\/\/discord\.com\/api\/webhooks\/\d+\/[A-Za-z0-9_-]+$/.test(webhookUrl)) return res.status(400).json({ success: false, error: 'Enter a valid Discord webhook URL' });
    const ok = await discordService.sendTestNotification(webhookUrl);
    if (ok && save === true && !process.env.VERCEL) {
      const fs = require('fs');
      const envPath = require('path').resolve(__dirname, '../../../.env');
      const current = fs.existsSync(envPath) ? fs.readFileSync(envPath, 'utf8') : '';
      const entry = `DISCORD_WEBHOOK_URL=${webhookUrl}`;
      const updated = /^DISCORD_WEBHOOK_URL=.*$/m.test(current) ? current.replace(/^DISCORD_WEBHOOK_URL=.*$/m, entry) : `${current.trimEnd()}\n${entry}\n`;
      fs.writeFileSync(envPath, updated, { mode: 0o600 });
      const config = require('../../config');
      const previous = config.discord.default;
      for (const key of Object.keys(config.discord)) if (!config.discord[key] || config.discord[key] === previous) config.discord[key] = webhookUrl;
      config.discord.default = webhookUrl;
    }
    res.json({ success: ok, message: save === true && ok ? 'Webhook saved. Test alert sent.' : 'Test notification sent to Discord!' });
  } catch (err) {
    res.status(400).json({ success: false, error: 'Could not save or test the Discord webhook. Check channel permissions and connectivity.' });
  }
});

// ----------------------------------------------------------------------------
// 6. GET /api/companies — List tracked companies
// ----------------------------------------------------------------------------
router.get('/companies', async (req, res) => {
  try {
    const list = await dbService.getCompanies();
    res.json({ success: true, count: list.length, companies: list });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// ----------------------------------------------------------------------------
// 7. GET /api/stream — Real-time Server-Sent Events (SSE) for Dashboard
// ----------------------------------------------------------------------------
router.get('/stream', async (req, res) => {
  if (process.env.VERCEL) return res.status(204).end();
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders();

  sseClients.add(res);

  req.on('close', () => {
    sseClients.delete(res);
  });
});

module.exports = router;
