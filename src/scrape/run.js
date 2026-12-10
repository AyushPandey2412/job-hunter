require('dotenv').config();
const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const config = require('../../config/scrape.json');
const filter = require('../services/filterService');
const citySettings = require('../services/citySettings');
const companies = require('../../config/companies.json');
const { openBrowser } = require('./browser');
const { createBrowserAdapter, normalizeSearchQuery } = require('./adapters/browserAdapter');
const publicFeeds = require('./adapters/publicFeeds');
const freshness = require('../services/freshness');
const axios = require('axios');

const isBrowserClosedError = error => /target page, context or browser has been closed/i.test(
  typeof error === 'string' ? error : error?.message || ''
);
const outputDir = path.resolve(process.env.SCRAPE_OUTPUT_DIR || 'scrape-output');
const statePath = path.join(outputDir, 'state.json');
const lockPath = path.join(outputDir, 'scrape.lock');
let stateWriteQueue = Promise.resolve();
const atsTypes = new Set(['greenhouse', 'lever', 'ashby', 'workday']);
const browserSiteIds = [
  'naukri', 'foundit', 'instahyre', 'wellfound', 'cutshort', 'hirist',
  'internshala', 'glassdoor', 'indeed', 'linkedin', 'workatastartup', 'yc_jobs'
];
const apiSiteIds = ['hn', 'remotive', 'himalayas', 'remoteok', 'weworkremotely', 'jobicy'];
let stopRequested = false;
process.on('SIGINT', () => { stopRequested = true; });
process.on('message', message => { if (message?.type === 'stop-scan') stopRequested = true; });

function parseArgs(argv) {
  const options = { passes: null, tiers: null, sites: null, pages: null, workers: 1, dryRun: false, resume: false };
  for (const arg of argv) {
    if (arg === '--dry-run') options.dryRun = true;
    else if (arg === '--resume') options.resume = true;
    else if (arg.startsWith('--pass=')) {
      const selected = arg.slice(7).split(',').map(Number);
      if (selected.some(value => !Number.isInteger(value) || value < 1 || value > config.passes.length)) {
        throw new Error(`--pass must be an integer from 1 to ${config.passes.length}`);
      }
      options.passes = [...new Set(selected)];
    } else if (arg.startsWith('--tier=') || arg.startsWith('--tiers=')) {
      const selected = arg.slice(arg.indexOf('=') + 1).split(',').map(value => value.trim());
      const allowed = config.tiers.map(tier => tier.name);
      if (!selected.length || selected.some(value => !allowed.includes(value))) {
        throw new Error(`--tier/--tiers must contain ${allowed.join(', ')}`);
      }
      options.tiers = [...new Set(selected)];
    } else if (arg.startsWith('--site=')) {
      options.sites = arg.slice(7).split(',').map(value => value.trim().toLowerCase()).filter(Boolean);
    } else if (arg.startsWith('--pages=')) {
      const pages = Number(arg.slice(8));
      if (!Number.isInteger(pages) || pages < 1 || pages > 20) throw new Error('--pages must be an integer from 1 to 20');
      options.pages = pages;
    } else if (arg.startsWith('--workers=')) {
      const workers = Number(arg.slice(10));
      if (!Number.isInteger(workers) || workers < 1 || workers > 3) throw new Error('--workers must be an integer from 1 to 3');
      options.workers = workers;
    } else if (arg.startsWith('--')) throw new Error(`Unknown option: ${arg}`);
  }
  return options;
}

async function runWithConcurrency(items, concurrency, task) {
  let nextIndex = 0;
  let failure;
  const workerCount = Math.min(concurrency, items.length);
  await Promise.all(Array.from({ length: workerCount }, async () => {
    while (!failure) {
      const index = nextIndex++;
      if (index >= items.length) return;
      try {
        await task(items[index], index);
      } catch (error) {
        failure = failure || error;
      }
    }
  }));
  if (failure) throw failure;
}

function randomBetween(min, max) {
  return min + Math.floor(Math.random() * (max - min + 1));
}

async function pause(min, max) {
  await new Promise(resolve => setTimeout(resolve, randomBetween(min, max)));
}

function saveState(state) {
  const write = stateWriteQueue.then(async () => {
    await fs.mkdir(outputDir, { recursive: true });
    const temporary = `${statePath}.${process.pid}.tmp`;
    await fs.writeFile(temporary, JSON.stringify(state, null, 2), 'utf8');
    await fs.rename(temporary, statePath);
  });
  stateWriteQueue = write.catch(() => {});
  return write;
}

async function acquireLock() {
  await fs.mkdir(outputDir, { recursive: true });
  try {
    const handle = await fs.open(lockPath, 'wx');
    await handle.writeFile(JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString() }));
    return handle;
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
    let active = true;
    try {
      const lock = JSON.parse(await fs.readFile(lockPath, 'utf8'));
      process.kill(Number(lock.pid), 0);
    } catch (readError) {
      if (readError.code === 'ESRCH' || readError.code === 'ENOENT' || readError instanceof SyntaxError) active = false;
      else if (readError.code !== 'EPERM') throw readError;
    }
    if (active) throw new Error('Another scrape run holds scrape-output/scrape.lock');
    await fs.unlink(lockPath);
    return acquireLock();
  }
}

function normalizeText(value) {
  return String(value || '').toLowerCase().replace(/\b(navi mumbai|greater mumbai)\b/g, 'mumbai').replace(/[^a-z0-9]+/g, ' ').trim();
}

function fingerprint(job) {
  return crypto.createHash('sha256')
    .update(`${normalizeText(job.company)}:${normalizeText(job.title)}:${normalizeText(job.location)}`)
    .digest('hex');
}

function parsePosted(value) {
  return freshness.parsePostedDate(value);
}

function rejectionCategory(reason) {
  if (/foreign-only|remote role does not explicitly allow/i.test(reason)) return 'foreign-only remote';
  if (/experience|senior/i.test(reason)) return 'experience';
  if (/stack|blocked/i.test(reason)) return 'stack';
  if (/salary|unpaid|fee-charging/i.test(reason)) return 'salary';
  if (/older than|stale/i.test(reason)) return 'stale';
  if (/location/i.test(reason)) return 'location';
  return 'role or other';
}

function locationQueries(siteId, siteConfig) {
  const result = citySettings.getEnabled().map(city => city.name);
  if (siteConfig.remoteIndiaQuery !== false && siteConfig.type === 'browser') result.push(config.remoteLocation);
  return result;
}

function csvEscape(value) {
  const text = String(value ?? '');
  return `"${text.replace(/"/g, '""')}"`;
}

function buildCsv(jobs) {
  const columns = ['Found date', 'Scrape run ID', 'Source', 'Other sources', 'Company', 'Title', 'Location',
    'Work type', 'Experience', 'Salary', 'Posted date', 'Estimated posted date', 'Freshness', 'Track', 'Fit label',
    'Skill gaps', 'Score', 'Why it fits', 'Job URL'];
  return [columns.join(','), ...jobs.map(job => [
    new Date().toISOString(), job.runId || '', job.source, (job.otherSources || []).join('; '), job.company, job.title,
    job.location, job.workType, job.experience, job.salary, job.postedDate, job.postedEstimated ? 'yes' : 'no',
    job.freshnessBucket, job.track, job.label, (job.skillGaps || []).join('; '), job.score,
    (job.reasons || []).join('; '), job.url
  ].map(csvEscape).join(','))].join('\r\n');
}

function markdownReport(report) {
  const lines = [
    `# Job scrape report — ${report.startedAt}`,
    '',
    `- Run ID: \`${report.runId}\``,
    `- Duration: ${report.durationSeconds}s`,
    `- Site workers: ${report.options.workers || 1} (same-site searches remain sequential)`,
    `- Live log: \`${report.liveLogPath || 'not recorded'}\``,
    `- Mode: ${report.options.dryRun ? 'dry run (no database writes)' : 'database saved'}`,
    `- Found: ${report.totalFound}; passed filter: ${report.totalPassed}; new: ${report.totalNew}`,
    '',
    '## Jobs by site and pass',
    '',
    '| Pass | Site | Found | Passed | New | Empty | Errors |',
    '|---|---|---:|---:|---:|---:|---:|',
    ...Object.entries(report.passes).flatMap(([passId, pass]) => Object.entries(pass.sites)
      .map(([siteId, stats]) => `| ${passId} | ${siteId} | ${stats.found} | ${stats.passed} | ${stats.new} | ${stats.empty ? 'yes' : 'no'} | ${stats.errors.length} |`)),
    '',
    '## Rejections by reason',
    '',
    ...Object.entries(report.rejections).sort((a, b) => b[1] - a[1]).map(([reason, count]) => `- ${reason}: ${count}`),
    '',
    '## Top 20 matches',
    ''
  ];
  if (!report.topJobs.length) lines.push('No jobs passed the strict profile in this run.');
  else {
    for (const [index, job] of report.topJobs.entries()) {
      lines.push(`${index + 1}. **[${job.title}](${job.url})** — ${job.company}; ${job.location}; ${job.salary || 'salary not reported'}; ${job.freshnessBucket || 'date unknown'}; ${job.track || 'fullstack'} / ${job.label || 'good fit'}; score ${job.score}/100. ${job.reasons.join('; ')}${job.skillGaps?.length ? `; learning gaps: ${job.skillGaps.join(', ')}` : ''}`);
    }
  }
  lines.push('', '## Skipped sites', '');
  if (!report.skipped.length) lines.push('None.');
  else for (const item of report.skipped) {
    lines.push(`- **${item.site}** (${item.pass || 'company careers'}): ${item.reason}. ${item.action}`);
  }
  const locationSafety = report.topJobsLocationSafe === undefined
    ? 'NOT CHECKED (legacy report)'
    : report.topJobsLocationSafe ? 'PASS' : 'FAIL — inspect and fix the location filter before using this report.';
  lines.push('', `Top-20 location safety check: ${locationSafety}`);
  return lines.join('\n');
}

function topJobsLocationSafety(jobs) {
  return jobs.every(job => {
    const location = job.normalizedLocation || '';
    if (location === 'India-remote' || citySettings.match(job.location, true)) return true;
    const assessment = filter.assess({ ...job, postedAt: job.postedDate || job.postedAt });
    return assessment.matched && assessment.normalizedLocation === 'India-remote';
  });
}

function newStats() {
  return { found: 0, passed: 0, new: 0, duplicates: 0, empty: false, errors: [] };
}

function ensureStats(state, passId, siteId) {
  if (!state.passes[passId]) state.passes[passId] = { sites: {} };
  if (!state.passes[passId].sites[siteId]) state.passes[passId].sites[siteId] = newStats();
  return state.passes[passId].sites[siteId];
}

function makeTaskKey(passId, siteId, keyword, location, page) {
  return [passId, siteId, keyword, location, page].map(value => encodeURIComponent(value || '')).join('|');
}

function normalizeJob(raw, siteId) {
  const firstSeenAt = raw.firstSeenAt || new Date().toISOString();
  const parsedPostedDate = parsePosted(raw.postedDate || raw.postedAt || raw.datePosted);
  const postedEstimated = raw.postedEstimated === true || !parsedPostedDate;
  const postedDate = parsedPostedDate || firstSeenAt;
  return {
    source: raw.source || siteId,
    company: String(raw.company || '').trim(),
    title: String(raw.title || '').trim(),
    location: String(raw.location || raw.candidate_required_location || raw.jobGeo || '').trim(),
    workType: String(raw.workType || raw.workplaceType || (raw.isRemote ? 'remote' : '')).trim(),
    experience: String(raw.experience || raw.requiredQualifications || '').trim(),
    salary: String(raw.salary || '').trim(),
    postedDate,
    postedEstimated,
    firstSeenAt,
    freshnessBucket: freshness.freshnessBucket(postedDate),
    track: raw.track,
    url: String(raw.url || raw.link || '').trim(),
    snippet: String(raw.snippet || raw.description || '').replace(/\s+/g, ' ').slice(0, 600)
  };
}

function filterScrapedJob(job) {
  return filter.assess({
    ...job,
    postedAt: job.postedDate,
    isRemote: job.workType.toLowerCase().includes('remote'),
    snippet: [job.snippet, job.experience && `Requires ${job.experience} experience`].filter(Boolean).join(' ')
  });
}

async function findStored(db, job, key) {
  const exact = await db.db.prepare(`SELECT id, fingerprint, job_url, posted_at, first_seen_at,
    posted_estimated, freshness_bucket FROM jobs WHERE fingerprint = ? OR job_url = ? LIMIT 1`)
    .get(key, job.url);
  if (exact) return exact;
  const rows = await db.db.prepare(`SELECT id, fingerprint, job_url, company_name, title, location,
    posted_at, first_seen_at, posted_estimated, freshness_bucket FROM jobs WHERE LOWER(company_name) = LOWER(?) AND LOWER(title) = LOWER(?)`)
    .all(job.company, job.title);
  return rows.find(row => normalizeText(row.location) === normalizeText(job.location)) || null;
}

function scoreJob(candidate, raw, evalResult) {
  const result = {
    ...candidate,
    score: evalResult.score || 0,
    reasons: evalResult.matchReasons || [],
    track: evalResult.track || candidate.track || 'fullstack',
    label: evalResult.label || candidate.label || 'good fit',
    skillGaps: evalResult.skillGaps || [],
    otherSources: [candidate.source],
    sourceLinks: [{ source: candidate.source, url: candidate.url }],
    isRemote: evalResult.isRemote,
    normalizedLocation: evalResult.normalizedLocation || '',
    experienceLevel: evalResult.experienceLevel
  };
  if (raw.otherSources) result.otherSources = [...new Set([candidate.source, ...raw.otherSources])];
  return result;
}

async function postDiscordDigest(jobs) {
  const webhook = process.env.DISCORD_WEBHOOK_URL;
  if (!webhook) return;
  const eligible = jobs.filter(job => job.score >= 60);
  for (let offset = 0; offset < eligible.length; offset += 10) {
    const chunk = eligible.slice(offset, offset + 10);
    const embeds = chunk.map(job => ({
      title: `${job.title} — ${job.company}`.slice(0, 256),
      url: job.url,
      description: `${job.location} · ${job.salary || 'Salary not reported'} · ${job.score}/100`.slice(0, 256),
      fields: [
        { name: 'Why it fits', value: (job.reasons || []).join('; ').slice(0, 1024) || 'Matches the search profile' },
        { name: 'Source', value: String(job.source).slice(0, 256) }
      ]
    }));
    try { await axios.post(webhook, { embeds }, { timeout: 10000 }); }
    catch (error) {
      console.error(`[discord] Digest delivery failed: ${error.message}`);
      return;
    }
    await pause(config.delaysMs.actionMin, config.delaysMs.actionMax);
  }
}

async function persistJob(db, runId, job) {
  const old = await findStored(db, job, job.fingerprint);
  let jobId;
  if (old) {
    jobId = old.id;
    await db.db.prepare(`UPDATE jobs SET scrape_run_id=?, posted_at=COALESCE(?,posted_at),
        freshness_bucket=?, posted_estimated=?, first_seen_at=COALESCE(first_seen_at,?),
        track=?, fit_label=?, skill_gaps=?, match_score=?, match_quality=?, match_reasons=?
        WHERE id=?`).run(
      runId, job.postedDate, job.freshnessBucket, job.postedEstimated ? 1 : 0,
      job.firstSeenAt, job.track || 'fullstack', job.label || 'good fit',
      JSON.stringify(job.skillGaps || []), job.score, job.score >= 70 ? 'strong' : 'possible',
      JSON.stringify(job.reasons || []), jobId);
  } else {
    const added = await db.insertJob({
      fingerprint: job.fingerprint, company: job.company, title: job.title, location: job.location,
      isRemote: job.isRemote, url: job.url, source: job.source, tier: 'startup',
      cityId: job.cityId, cityPriority: job.cityPriority,
      techStack: job.skills, experienceLevel: job.experienceLevel || job.experience || 'Experience not specified',
      salary: job.salary, snippet: job.snippet, matchScore: job.score, status: 'new',
      postedAt: job.postedDate, matchQuality: job.score >= 70 ? 'strong' : 'possible',
      matchReasons: job.reasons, detailsComplete: !!job.snippet,
      postedEstimated: job.postedEstimated, freshnessBucket: job.freshnessBucket,
      firstSeenAt: job.firstSeenAt, track: job.track, label: job.label, skillGaps: job.skillGaps
    });
    const stored = await db.db.prepare('SELECT id, job_url FROM jobs WHERE fingerprint = ? OR job_url = ? LIMIT 1')
      .get(job.fingerprint, job.url);
    if (!stored) throw new Error(`Could not persist scraped job: ${job.title}`);
    jobId = stored.id;
    await db.db.prepare('UPDATE jobs SET scrape_run_id = ? WHERE id = ?').run(runId, jobId);
    if (added) job.isNew = true;
  }
  for (const sourceLink of job.sourceLinks || [{ source: job.source, url: job.url }]) {
    await db.db.prepare(`INSERT OR IGNORE INTO scrape_job_sources (run_id, job_id, source, source_url)
      VALUES (?, ?, ?, ?)`).run(runId, jobId, sourceLink.source, sourceLink.url);
  }
}

async function persistJobs(db, state) {
  await db.ready;
  for (const job of Object.values(state.jobs)) {
    await persistJob(db, state.runId, job);
  }
}

function siteSelection(options) {
  const all = [...browserSiteIds, ...apiSiteIds, 'jsearch', 'company_careers'];
  if (options.sites) {
    const unknown = options.sites.filter(site => !all.includes(site));
    if (unknown.length) throw new Error(`Unknown site(s): ${unknown.join(', ')}`);
    const selected = new Set(options.sites);
    if (process.env.RAPIDAPI_KEY && [...selected].some(site => ['linkedin', 'indeed'].includes(site))) selected.add('jsearch');
    return selected;
  }
  return new Set(all.filter(id => config.sites[id]?.enabled));
}

async function main(argv = process.argv.slice(2)) {
  stopRequested = false;
  const options = parseArgs(argv);
  let selectedSites = siteSelection(options);
  let selectedPasses = options.passes || config.passes.map((_pass, index) => index + 1);
  let selectedTiers = options.tiers || config.tiers.map(tier => tier.name);
  await fs.mkdir(outputDir, { recursive: true });
  const lock = await acquireLock();
  let context;
  let db;
  const started = Date.now();
  try {
    let state;
    if (options.resume) {
      try { state = JSON.parse(await fs.readFile(statePath, 'utf8')); }
      catch (error) {
        if (error.code === 'ENOENT' || error instanceof SyntaxError) {
          throw new Error('No valid resumable scrape-output/state.json is available');
        }
        throw error;
      }
      if (state.completedAt) throw new Error('The saved scrape run is complete; start a new run without --resume');
      const savedOptions = state.options || {};
      if (!argv.some(arg => arg.startsWith('--site='))) selectedSites = siteSelection({ ...options, sites: savedOptions.sites || null });
      if (!argv.some(arg => arg.startsWith('--pass='))) selectedPasses = savedOptions.passes || config.passes.map((_pass, index) => index + 1);
      if (!argv.some(arg => arg.startsWith('--tier=') || arg.startsWith('--tiers='))) selectedTiers = savedOptions.tiers || config.tiers.map(tier => tier.name);
      if (!argv.some(arg => arg.startsWith('--pages='))) options.pages = savedOptions.pages || null;
      if (!argv.some(arg => arg.startsWith('--workers='))) options.workers = savedOptions.workers || options.workers;
      options.dryRun = savedOptions.dryRun === true || options.dryRun;
      options.tiers = selectedTiers;
      options.passes = selectedPasses;
      state.options = { ...savedOptions, ...options, sites: options.sites || savedOptions.sites || null, passes: selectedPasses };
    } else {
      state = {
        runId: `scrape-${new Date().toISOString().replace(/[:.]/g, '-')}-${crypto.randomBytes(3).toString('hex')}`,
        startedAt: new Date().toISOString(),
        options,
        passes: {},
        completed: [],
        skipped: [],
        rejections: {},
        jobs: {},
        totalFound: 0,
        totalPassed: 0,
        totalNew: 0
      };
    }
    options.passes = selectedPasses;
    options.tiers = selectedTiers;
    state.options = { ...state.options, ...options, passes: selectedPasses, tiers: selectedTiers };
    const safeRunId = state.runId.replace(/[^a-zA-Z0-9_-]/g, '-');
    const liveLogPath = path.join(outputDir, `live-${safeRunId}.log`);
    if (options.resume) {
      await fs.appendFile(liveLogPath, `\n${new Date().toISOString()} Resuming ${state.runId}\n`, 'utf8');
    } else {
      await fs.writeFile(liveLogPath, `${new Date().toISOString()} Started ${state.runId}\n`, 'utf8');
    }
    let liveLogQueue = Promise.resolve();
    const logProgress = message => {
      const line = `${new Date().toISOString()} ${message}\n`;
      console.log(line.trimEnd());
      const write = liveLogQueue.then(() => fs.appendFile(liveLogPath, line, 'utf8'));
      liveLogQueue = write.catch(error => {
        process.stderr.write(`[scrape-log] Unable to write live log: ${error.message}\n`);
      });
      return write;
    };
    console.log(`Live log: ${path.relative(process.cwd(), liveLogPath)}`);
    await logProgress(`[run] started; workers=${options.workers}; tiers=${selectedTiers.join(',')}; passes=${selectedPasses.join(',')}; sites=${[...selectedSites].join(',')}`);
    const completed = new Set(state.completed);

    if (!options.dryRun) {
      db = require('../db/database');
      await db.ready;
      await citySettings.ready();
      await db.recomputeFreshness();
      await db.db.prepare('INSERT OR IGNORE INTO scrape_runs (id, started_at, options_json) VALUES (?, ?, ?)')
        .run(state.runId, state.startedAt, JSON.stringify(options));
    }

    const needsBrowser = [...selectedSites].some(siteId => browserSiteIds.includes(siteId) ||
      siteId === 'company_careers' || (siteId === 'linkedin' || siteId === 'indeed') && !process.env.RAPIDAPI_KEY);
    if (needsBrowser) {
      try { context = await openBrowser(); }
      catch (error) { state.browserError = error.message; console.error(`[browser] Unable to launch Chrome: ${error.message}`); }
    }

    let candidateQueue = Promise.resolve();
    const attemptAutoApply = async (candidate, siteId) => {
      if (!db || options.dryRun || !context || config.autoApplyEnabled === false ||
          String(process.env.AUTO_APPLY_ENABLED || '').toLowerCase() === 'false') return;
      try {
        const stored = await db.db.prepare('SELECT id FROM jobs WHERE fingerprint = ? OR job_url = ? LIMIT 1')
          .get(candidate.fingerprint, candidate.url);
        if (!stored) throw new Error('Saved job row was not found.');
        const result = await require('../services/portalApplyService').attempt(stored.id, { browserContext: context });
        await logProgress(`[auto-apply/${siteId}] ${result.status}: "${candidate.title}" @ ${candidate.company} — ${result.message}`);
      } catch (error) {
        await logProgress(`[auto-apply/${siteId}] failed: "${candidate.title}" @ ${candidate.company} — ${error.message}`);
      }
    };
    const processCandidate = async (raw, siteId, passId, stats) => {
      if (stopRequested) return;
      stats.found++;
      state.totalFound++;
      const passTrack = String(passId).endsWith('-ai_python') ? 'ai_python' : undefined;
      const job = normalizeJob({ ...raw, track: raw.track || passTrack }, siteId);
      if (!job.company || !job.title || !job.url) {
        const reason = 'Missing company, title or URL';
        state.rejections[reason] = (state.rejections[reason] || 0) + 1;
        if (db) await db.recordJobRejection({ runId: state.runId, source: siteId, ...job, reason });
        return;
      }
      const key = fingerprint(job);
      const stored = db ? await findStored(db, job, key) : null;
      if (job.postedEstimated && stored) {
        job.postedDate = stored.posted_at || stored.first_seen_at || job.firstSeenAt;
        job.firstSeenAt = stored.first_seen_at || job.firstSeenAt;
        job.postedEstimated = !!stored.posted_estimated;
        job.freshnessBucket = freshness.freshnessBucket(job.postedDate) || stored.freshness_bucket || 'expired';
      }
      const evaluation = filterScrapedJob(job);
      if (!evaluation.matched) {
        const category = rejectionCategory(evaluation.reason || 'Other');
        state.rejections[category] = (state.rejections[category] || 0) + 1;
        if (db) await db.recordJobRejection({
          runId: state.runId, source: siteId, ...job,
          reason: evaluation.reason || 'Other'
        });
        if (db && stored && (stored.fingerprint === key || stored.job_url === job.url)) {
          await db.db.prepare(`UPDATE jobs SET match_quality='excluded', match_reasons=?
            WHERE id=? AND status='new' AND saved=0`).run(
            JSON.stringify([evaluation.reason || 'Rejected by profile filters']), stored.id);
        }
        return;
      }
      job.cityId = evaluation.cityId;
      job.cityPriority = evaluation.cityPriority;
      job.normalizedLocation = evaluation.normalizedLocation;
      stats.passed++;
      state.totalPassed++;
      const previous = state.jobs[key];
      if (previous) {
        stats.duplicates++;
        previous.otherSources = [...new Set([...(previous.otherSources || [previous.source]), job.source])];
        previous.sourceLinks = [...(previous.sourceLinks || [{ source: previous.source, url: previous.url }])];
        if (!previous.sourceLinks.some(link => link.source === job.source && link.url === job.url)) {
          previous.sourceLinks.push({ source: job.source, url: job.url });
        }
        if (previous.source === 'jsearch' && !job.source.startsWith('jsearch')) previous.url = job.url;
        if (db) await persistJob(db, state.runId, previous);
        return;
      }
      const candidate = scoreJob({ ...job, fingerprint: key }, raw, evaluation);
      candidate.pass = passId;
      candidate.isNew = !stored;
      candidate.skills = evaluation.matchedSkills || [];
      state.jobs[key] = candidate;
      if (db) await persistJob(db, state.runId, candidate);
      await attemptAutoApply(candidate, siteId);
      if (!stored) {
        stats.new++;
        state.totalNew++;
      }
    };
    const runCandidate = (raw, siteId, passId, stats) => {
      const task = candidateQueue.then(() => processCandidate(raw, siteId, passId, stats));
      candidateQueue = task.catch(() => {});
      return task;
    };

    const addSkipped = (site, pass, reason) => {
      const action = /google sign-in rejected/i.test(reason)
        ? "Use the site's own sign-in option if offered; otherwise skip this site. Google verification is not bypassed."
        : /chrome unavailable|profile is already in use/i.test(reason)
          ? 'Close any other Chrome window using .browser-profile, confirm Chrome is installed, then rerun.'
          : /login/i.test(reason)
        ? 'Log in manually with `npm run login`, then rerun this site.'
        : /captcha|human|otp/i.test(reason)
          ? 'Complete verification manually in Chrome, then rerun this site.'
          : /broken selector/i.test(reason)
            ? 'Inspect scrape-output/debug, update config/scrape.json selectors, then rerun this site.'
            : isBrowserClosedError(reason)
              ? 'Keep the scraper Chrome window open until the scan finishes, and ensure its profile is not in use by another process.'
            : 'Check network/API credentials and rerun this site.';
      state.skipped.push({ site, pass, reason, action });
    };

    const siteBlocked = new Map();
    const skippedRetry = new Map();
    let browserUnavailableReason = '';
    const detailBudgets = new Map();
    const getDetailBudget = (passId, siteId, keyword, location, pageNumber) => {
      const site = config.sites[siteId];
      const perSearch = site?.maxDetailPagesPerQuery;
      const key = perSearch
        ? `${passId}:${siteId}:${normalizeSearchQuery(keyword)}:${location}:${pageNumber}`
        : `${passId}:${siteId}`;
      if (!detailBudgets.has(key)) detailBudgets.set(key, { remaining: perSearch || config.maxDetailPagesPerSitePerPass });
      return detailBudgets.get(key);
    };
    let lastBrowserSite = '';
    let browserStartQueue = Promise.resolve();
    const apiResultCache = new Map();
    const waitForBrowserStart = siteId => {
      const scheduled = browserStartQueue.then(async () => {
        if (lastBrowserSite && lastBrowserSite !== siteId) {
          await pause(config.delaysMs.siteMin, config.delaysMs.siteMax);
        }
        lastBrowserSite = siteId;
      });
      browserStartQueue = scheduled.catch(() => {});
      return scheduled;
    };

    const processBrowserTask = async ({ siteId, pass, keyword, location, pageNumber, adapter, company, force = false }) => {
      const passId = pass.id;
      const query = normalizeSearchQuery(keyword);
      const key = makeTaskKey(passId, siteId, query, location, pageNumber);
      const stats = ensureStats(state, passId, siteId);
      if (completed.has(key) && force) {
        completed.delete(key);
        state.completed = state.completed.filter(value => value !== key);
      }
      if (completed.has(key) && !force) return;
      if (browserUnavailableReason) {
        const reason = `Browser session closed; remaining portal searches were skipped. ${browserUnavailableReason}`;
        if (!stats.errors.includes(reason)) stats.errors.push(reason);
        if (!state.skipped.some(item => item.site === siteId && item.pass === passId && item.reason === reason)) {
          addSkipped(siteId, passId, reason);
        }
        completed.add(key);
        if (!state.completed.includes(key)) state.completed.push(key);
        await saveState(state);
        await logProgress(`[${passId}/${siteId}] skipped: ${reason}`);
        return;
      }
      if (siteBlocked.has(siteId)) {
        const reason = siteBlocked.get(siteId);
        if (!stats.errors.includes(reason)) stats.errors.push(reason);
        if (!state.skipped.some(item => item.site === siteId && item.pass === passId && item.reason === reason)) {
          addSkipped(siteId, passId, reason);
        }
        completed.add(key);
        if (!state.completed.includes(key)) state.completed.push(key);
        await saveState(state);
        return;
      }
      if (!context) {
        const reason = `Chrome unavailable: ${state.browserError || 'launch failed'}`;
        stats.errors.push(reason);
        addSkipped(siteId, passId, reason);
        completed.add(key);
        state.completed.push(key);
        await saveState(state);
        await logProgress(`[${passId}/${siteId}] skipped: ${reason}`);
        return;
      }
      const before = { found: stats.found, passed: stats.passed, new: stats.new };
      const searchStarted = Date.now();
      await logProgress(`[${passId}/${siteId}] search started: "${query}" | ${location} | page ${pageNumber}`);
      await waitForBrowserStart(siteId);
      let page;
      try {
        page = await context.newPage();
        const result = company
          ? await adapter.fetchCompany(page, company, getDetailBudget(passId, siteId))
          : await adapter.fetch(page, query, location, pageNumber,
            getDetailBudget(passId, siteId, query, location, pageNumber), pass.freshnessDays);
        if (result.skipped) {
          console.warn(`[${company?.name || siteId}] ${result.skipped}`);
          stats.errors.push(result.skipped);
          addSkipped(company?.name || siteId, passId, result.skipped);
          siteBlocked.set(siteId, result.skipped);
          if (!/Broken selector:|Cloudflare verification challenge|CAPTCHA or human verification|Google sign-in rejected|Login wall|Paywall or access denied/i.test(result.skipped)) {
            skippedRetry.set(siteId, { siteId, pass, keyword: query, location, pageNumber, adapter, company });
          }
        } else {
          if (!result.jobs.length) stats.empty = true;
          for (const raw of result.jobs) {
            if (stopRequested) break;
            await runCandidate(raw, siteId, passId, stats);
          }
        }
      } catch (error) {
        const status = error.response?.status || error.status;
        if (status === 429) {
          console.warn(`[${siteId}] Rate limited; pausing before retry.`);
          await pause(config.delaysMs.rateLimitBackoff, config.delaysMs.rateLimitBackoff);
          stats.errors.push('HTTP 429 after backoff');
          addSkipped(siteId, passId, 'HTTP 429 after backoff');
          siteBlocked.set(siteId, 'HTTP 429 after backoff');
          skippedRetry.set(siteId, { siteId, pass, keyword: query, location, pageNumber, adapter, company });
        } else {
          stats.errors.push(error.message);
          addSkipped(company?.name || siteId, passId, error.message);
          if (isBrowserClosedError(error)) browserUnavailableReason = error.message;
          else skippedRetry.set(siteId, { siteId, pass, keyword: query, location, pageNumber, adapter, company });
        }
      } finally {
        if (page && !page.isClosed()) {
          try { await page.close(); }
          catch (error) {
            if (!isBrowserClosedError(error)) throw error;
            browserUnavailableReason = error.message;
            if (!stats.errors.includes(error.message)) {
              stats.errors.push(error.message);
              addSkipped(company?.name || siteId, passId, error.message);
            }
          }
        }
      }
      completed.add(key);
      state.completed.push(key);
      await saveState(state);
      await logProgress(`[${passId}/${siteId}] search finished: "${query}" | ${location} | page ${pageNumber} | found ${stats.found - before.found}, passed ${stats.passed - before.passed}, new ${stats.new - before.new}, errors ${stats.errors.length} | ${Math.round((Date.now() - searchStarted) / 1000)}s`);
      await pause(config.delaysMs.actionMin, config.delaysMs.actionMax);
    };

    for (const tierName of selectedTiers) {
      if (stopRequested) break;
      const tier = config.tiers.find(item => item.name === tierName);
      await logProgress(`\n=== Freshness tier ${tier.name}: last ${tier.hours}h ===`);
      for (const passNumber of selectedPasses) {
      if (stopRequested) break;
      const configuredPass = config.passes[passNumber - 1];
      const pass = {
        ...configuredPass,
        id: `${tier.name}-${configuredPass.id}`,
        freshnessDays: tier.name === '7d' ? configuredPass.searchDays || tier.days : tier.days,
        tier: tier.name
      };
      await logProgress(`\n=== Pass ${passNumber}: ${pass.name} (${tier.days}d search window) ===`);
      const processSite = async siteId => {
        if (stopRequested) return;
        const siteConfig = config.sites[siteId];
        if (!siteConfig?.enabled || siteId === 'company_careers') return;
        if ((browserSiteIds.includes(siteId) || siteId === 'company_careers') && !context) {
          const stats = ensureStats(state, pass.id, siteId);
          const reason = `Chrome unavailable: ${state.browserError || 'launch failed'}`;
          if (!stats.errors.includes(reason)) stats.errors.push(reason);
          if (!state.skipped.some(item => item.site === siteId && item.reason === reason)) addSkipped(siteId, pass.id, reason);
          stats.empty = stats.found === 0;
          await logProgress(`[${pass.id}/${siteId}] skipped: ${reason}`);
          return;
        }
        if (['linkedin', 'indeed'].includes(siteId) && process.env.RAPIDAPI_KEY) return;
        if (siteId === 'jsearch' && !process.env.RAPIDAPI_KEY) {
          const stats = ensureStats(state, pass.id, siteId);
          stats.errors.push('RAPIDAPI_KEY not configured');
          addSkipped(siteId, pass.id, 'RAPIDAPI_KEY not configured');
          await logProgress(`[${pass.id}/${siteId}] skipped: RAPIDAPI_KEY not configured`);
          return;
        }

        if (browserSiteIds.includes(siteId)) {
          const adapter = require(`./adapters/${siteId === 'yc_jobs' ? 'ycJobs' : siteId}`);
          const locations = locationQueries(siteId, siteConfig);
          let processed = 0;
          const configuredRequestBudget = siteConfig.maxRequestsPerPass || config.maxRequestsPerSitePerPass;
          const maxRequests = Math.max(configuredRequestBudget, pass.keywords.length * locations.length);
          const maxPages = Math.min(options.pages || siteConfig.maxPagesPerQuery || config.maxPagesPerQuery, 20);
          // Search breadth first: query page 1 for every keyword/location before spending
          // the remaining request budget on deeper pages. A broad first query must not
          // starve all later keywords or cities.
          for (let pageNumber = 1; pageNumber <= maxPages && processed < maxRequests; pageNumber++) {
            for (const keyword of pass.keywords) {
              if (stopRequested) break;
              for (const location of locations) {
                if (processed >= maxRequests || stopRequested) break;
                const taskKey = makeTaskKey(pass.id, siteId, normalizeSearchQuery(keyword), location, pageNumber);
                const alreadyCompleted = completed.has(taskKey);
                await processBrowserTask({ siteId, pass, keyword, location, pageNumber, adapter });
                if (!alreadyCompleted) processed++;
              }
              if (processed >= maxRequests) break;
            }
          }
          const stats = ensureStats(state, pass.id, siteId);
          stats.empty = stats.found === 0;
          await logProgress(`[${pass.id}/${siteId}] site summary: ${stats.found} found, ${stats.passed} passed, ${stats.new} new${stats.empty ? ', no results' : ''}`);
          return;
        }

        if (siteConfig.type === 'api') {
          const stats = ensureStats(state, pass.id, siteId);
          for (const configuredKeyword of pass.keywords) {
            if (stopRequested) break;
            const keyword = normalizeSearchQuery(configuredKeyword);
            const locationSet = siteId === 'jsearch'
              ? [...citySettings.getEnabled().map(city => city.name), config.remoteLocation]
              : ['Worldwide'];
            for (const location of locationSet) {
              if (stopRequested) break;
              const key = makeTaskKey(pass.id, siteId, keyword, location, 1);
              if (completed.has(key)) continue;
              const before = { found: stats.found, passed: stats.passed, new: stats.new };
              const searchStarted = Date.now();
              let fetched = 0;
              let fetchedFromNetwork = false;
              await logProgress(`[${pass.id}/${siteId}] search started: "${keyword}" | ${location}`);
              try {
                const searchWindow = siteId === 'jsearch'
                  ? pass.freshnessDays > 7 ? 'month' : 'week'
                  : 'all';
                const cacheKey = [siteId, searchWindow, keyword, location].join('|');
                if (!apiResultCache.has(cacheKey)) {
                  fetchedFromNetwork = true;
                  apiResultCache.set(cacheKey, await publicFeeds.fetch(siteId, keyword, location, { searchDays: pass.freshnessDays }));
                }
                const results = apiResultCache.get(cacheKey);
                const tierResults = results.filter(job => {
                  const bucket = normalizeJob(job, siteId).freshnessBucket;
                  return bucket === tier.name || tier.name === '7d' && bucket === 'expired';
                });
                fetched = tierResults.length;
                for (const job of tierResults) {
                  if (siteId === 'jsearch' && options.sites?.some(site => ['linkedin', 'indeed'].includes(site)) &&
                      !options.sites.includes(String(job.source || '').toLowerCase())) continue;
                  await runCandidate(job, siteId, pass.id, stats);
                }
                if (!tierResults.length) stats.empty = true;
              } catch (error) {
                stats.errors.push(error.response?.status === 429 ? 'HTTP 429' : error.message);
                const reason = error.response?.status === 429 ? 'HTTP 429' : error.message;
                addSkipped(siteId, pass.id, reason);
                if (!/credentials not configured/i.test(reason)) {
                  skippedRetry.set(`api:${siteId}:${pass.id}:${keyword}:${location}`, { kind: 'api', siteId, pass, keyword, location });
                }
                if (error.response?.status === 429) await pause(config.delaysMs.rateLimitBackoff, config.delaysMs.rateLimitBackoff);
              }
              completed.add(key);
              state.completed.push(key);
              await saveState(state);
              await logProgress(`[${pass.id}/${siteId}] search finished: "${keyword}" | ${location} | fetched ${fetched}, found ${stats.found - before.found}, passed ${stats.passed - before.passed}, new ${stats.new - before.new}, errors ${stats.errors.length} | ${Math.round((Date.now() - searchStarted) / 1000)}s`);
              if (fetchedFromNetwork && !['hn', 'remoteok', 'weworkremotely'].includes(siteId)) {
                await pause(config.delaysMs.actionMin, config.delaysMs.actionMax);
              }
            }
          }
          stats.empty = stats.found === 0;
          await logProgress(`[${pass.id}/${siteId}] site summary: ${stats.found} found, ${stats.passed} passed, ${stats.new} new${stats.empty ? ', no results' : ''}`);
        }
      };
      await runWithConcurrency([...selectedSites], options.workers, processSite);
      const passStats = state.passes[pass.id]?.sites || {};
      const empty = Object.entries(passStats).filter(([, stats]) => stats.empty).map(([site]) => site);
      await logProgress(`Pass ${passNumber} (${tier.name}) complete: ${Object.values(passStats).reduce((sum, stats) => sum + stats.new, 0)} new; sites returning nothing: ${empty.join(', ') || 'none'}`);
      await saveState(state);
      if (stopRequested) break;
      }
      const tierPasses = Object.entries(state.passes)
        .filter(([passId]) => passId.startsWith(`${tier.name}-`))
        .map(([, pass]) => pass);
      const tierNew = tierPasses.reduce((sum, pass) =>
        sum + Object.values(pass.sites).reduce((siteSum, stats) => siteSum + stats.new, 0), 0);
      await logProgress(`Freshness tier ${tier.name} complete: ${tierNew} new.`);
    }

    if (!stopRequested && selectedSites.has('company_careers')) {
      const companyTier = config.tiers.find(item => item.name === selectedTiers[selectedTiers.length - 1]);
      const configuredCompanyPass = config.passes[selectedPasses[0] - 1];
      const pass = {
        ...configuredCompanyPass,
        id: `${companyTier.name}-${configuredCompanyPass.id}`,
        freshnessDays: companyTier.name === '7d' ? configuredCompanyPass.searchDays || companyTier.days : companyTier.days,
        tier: companyTier.name
      };
      const siteId = 'company_careers';
      if (!context) {
        const stats = ensureStats(state, pass.id, siteId);
        const reason = `Chrome unavailable: ${state.browserError || 'launch failed'}`;
        stats.errors.push(reason);
        addSkipped(siteId, pass.id, reason);
        stats.empty = true;
        console.log(`${siteId}: skipped (${reason})`);
      } else {
      const adapter = require('./adapters/companyCareers');
      const seenCompanies = new Set();
      let pageCount = 0;
      for (const company of companies) {
        if (stopRequested) break;
        const key = makeTaskKey(pass.id, siteId, company.name, company.careersUrl, 1);
        if (completed.has(key) || seenCompanies.has(company.name)) continue;
        seenCompanies.add(company.name);
        if (atsTypes.has(String(company.atsType).toLowerCase()) && company.boardSlug) {
          completed.add(key);
          state.completed.push(key);
          await saveState(state);
          continue;
        }
        if (!company.careersUrl || pageCount >= config.maxCompanyPagesPerRun) continue;
        const stats = ensureStats(state, pass.id, siteId);
        await processBrowserTask({ siteId, pass, keyword: 'careers', location: 'India', pageNumber: 1, adapter, company });
        pageCount++;
        await saveState(state);
      }
      const stats = ensureStats(state, pass.id, siteId);
      stats.empty = stats.found === 0;
      await logProgress(`company_careers: ${pageCount} pages checked, ${stats.passed} passed`);
      }
    }

    for (const task of skippedRetry.values()) {
      if (stopRequested) break;
      console.log(`Retrying skipped site once: ${task.siteId}`);
      if (task.kind === 'api') {
        const stats = ensureStats(state, task.pass.id, task.siteId);
        try {
          const results = await publicFeeds.fetch(task.siteId, task.keyword, task.location);
          for (const job of results) await runCandidate(job, task.siteId, task.pass.id, stats);
        } catch (error) {
          stats.errors.push(error.response?.status === 429 ? 'HTTP 429 on retry' : error.message);
        }
      } else {
        siteBlocked.delete(task.siteId);
        await processBrowserTask({ ...task, force: true });
      }
    }

    const jobs = Object.values(state.jobs).sort(freshness.compareFreshnessAndScore);
    const topJobs = Object.values(state.jobs)
      .sort((left, right) => right.score - left.score || freshness.compareFreshnessAndScore(left, right))
      .slice(0, 20);
    for (const job of jobs) job.runId = state.runId;
    for (const job of topJobs) job.runId = state.runId;
    const report = {
      runId: state.runId,
      startedAt: state.startedAt,
      completedAt: new Date().toISOString(),
      status: stopRequested ? 'stopped' : 'complete',
      durationSeconds: Math.round((Date.now() - started) / 1000),
      liveLogPath: path.relative(process.cwd(), liveLogPath),
      options,
      passes: state.passes,
      rejections: state.rejections,
      skipped: state.skipped,
      totalFound: state.totalFound,
      totalPassed: state.totalPassed,
      totalNew: state.totalNew,
      topJobs,
      topJobsLocationSafe: topJobsLocationSafety(topJobs)
    };

    if (db && !options.dryRun) {
      await persistJobs(db, state);
      await db.db.prepare('UPDATE scrape_runs SET completed_at = ?, report_json = ? WHERE id = ?')
        .run(report.completedAt, JSON.stringify(report), state.runId);
    }
    if (!options.dryRun) await postDiscordDigest(jobs.filter(job => job.isNew));

    const stamp = new Date().toISOString().slice(0, 16).replace(/[-:T]/g, '');
    const csv = buildCsv(jobs);
    await fs.writeFile(path.join(outputDir, `jobs-${stamp}.csv`), csv, 'utf8');
    await fs.writeFile(path.join(outputDir, 'latest.csv'), csv, 'utf8');
    const markdown = markdownReport(report);
    await fs.writeFile(path.join(outputDir, `report-${new Date().toISOString().slice(0, 10)}.md`), markdown, 'utf8');
    await fs.writeFile(path.join(outputDir, 'last-report.json'), JSON.stringify(report, null, 2), 'utf8');
    state.completedAt = report.completedAt;
    await saveState(state);
    await logProgress(`Run complete: ${report.totalFound} found, ${report.totalPassed} passed, ${report.totalNew} new.`);
    console.log(`Report: ${path.relative(process.cwd(), path.join(outputDir, `report-${new Date().toISOString().slice(0, 10)}.md`))}`);
    console.log(`CSV: ${path.relative(process.cwd(), path.join(outputDir, `jobs-${stamp}.csv`))}`);
    console.log(`Live log: ${report.liveLogPath}`);
    return report;
  } finally {
    if (context) {
      try { await context.close(); }
      catch (error) {
        if (!isBrowserClosedError(error)) throw error;
      }
    }
    await lock.close();
    await fs.unlink(lockPath).catch(error => {
      if (error.code !== 'ENOENT') console.warn(`[lock] ${error.message}`);
    });
  }
}

if (require.main === module) {
  main().catch(error => {
    console.error(`[scrape] ${error.message}`);
    process.exitCode = 1;
  });
}

module.exports = { main, parseArgs, runWithConcurrency, normalizeJob, filterScrapedJob, fingerprint, parsePosted, rejectionCategory, topJobsLocationSafety, markdownReport };
