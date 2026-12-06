const crypto = require('node:crypto');
const dbService = require('../db/database');
const scrapeConfig = require('../../config/scrape.json');

const groups = {
  api_sources: { minInterval: 30, maxInterval: 120, defaultInterval: 30, defaultEnabled: true },
  browser_scraper: { minInterval: 30, maxInterval: 720, defaultInterval: 360, defaultEnabled: false }
};
const defaultDays = [0, 1, 2, 3, 4, 5, 6];
const defaultTiers = scrapeConfig.tiers.map(tier => tier.name);

function defaults(group) {
  const policy = groups[group];
  return {
    enabled: policy.defaultEnabled,
    intervalMinutes: policy.defaultInterval,
    activeHours: { start: '00:00', end: '23:59' },
    timezone: 'Asia/Kolkata',
    days: [...defaultDays],
    tiers: [...defaultTiers]
  };
}

function validate(group, input) {
  const policy = groups[group];
  if (!policy) throw new Error('Unknown schedule group');
  const intervalMinutes = Number(input.intervalMinutes);
  if (!Number.isInteger(intervalMinutes) || intervalMinutes < policy.minInterval || intervalMinutes > policy.maxInterval) {
    throw new Error(`${group} interval must be ${policy.minInterval}-${policy.maxInterval} minutes`);
  }
  const activeHours = input.activeHours || {};
  const timePattern = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
  if (!timePattern.test(activeHours.start || '') || !timePattern.test(activeHours.end || '') || activeHours.start === activeHours.end) {
    throw new Error('Choose a valid active-hours window');
  }
  const timezone = String(input.timezone || '');
  try { new Intl.DateTimeFormat('en-US', { timeZone: timezone }).format(); }
  catch { throw new Error('Choose a valid IANA timezone'); }
  if (!Array.isArray(input.days) || !input.days.length ||
      input.days.some(day => !Number.isInteger(Number(day)) || Number(day) < 0 || Number(day) > 6)) {
    throw new Error('Select at least one valid day');
  }
  const tiers = [...new Set(input.tiers || [])];
  if (!tiers.length || tiers.some(tier => !defaultTiers.includes(tier))) throw new Error('Select valid freshness tiers');
  return {
    enabled: input.enabled === true,
    intervalMinutes,
    activeHours: { start: activeHours.start, end: activeHours.end },
    timezone,
    days: [...new Set(input.days.map(Number))].sort(),
    tiers
  };
}

async function refreshGroup(group) {
  await dbService.ready;
  const row = await dbService.db.prepare('SELECT config_json FROM settings_schedule WHERE group_id = ?').get(group);
  return { group, ...defaults(group), ...(row ? JSON.parse(row.config_json) : {}) };
}

async function getAll() {
  await dbService.ready;
  const rows = await dbService.db.prepare(`SELECT group_id, config_json, last_started_at, last_completed_at,
    failure_count, backoff_until, lock_expires_at FROM settings_schedule ORDER BY group_id`).all();
  return rows.map(row => {
    const schedule = { group: row.group_id, ...defaults(row.group_id), ...JSON.parse(row.config_json) };
    const lastCompleted = Date.parse(row.last_completed_at || '');
    let next = Number.isFinite(lastCompleted)
      ? new Date(lastCompleted + schedule.intervalMinutes * 60000)
      : new Date();
    const backoff = Date.parse(row.backoff_until || '');
    if (Number.isFinite(backoff) && backoff > next.getTime()) next = new Date(backoff);
    if (schedule.enabled) {
      for (let i = 0; i < 8 * 24 * 60 && !isActive(schedule, next); i++) next = new Date(next.getTime() + 60000);
    } else next = null;
    return {
      ...schedule,
      lastStartedAt: row.last_started_at,
      lastCompletedAt: row.last_completed_at,
      failureCount: row.failure_count,
      backoffUntil: row.backoff_until,
      lockExpiresAt: row.lock_expires_at,
      previewNextRunAt: next?.toISOString() || null
    };
  });
}

async function save(group, input) {
  await dbService.ready;
  const next = validate(group, input);
  const previous = await refreshGroup(group);
  await dbService.db.prepare(`INSERT INTO settings_schedule (group_id, config_json, updated_at)
    VALUES (?, ?, datetime('now'))
    ON CONFLICT(group_id) DO UPDATE SET config_json=excluded.config_json, updated_at=datetime('now')`)
    .run(group, JSON.stringify(next));
  await dbService.db.prepare(`INSERT INTO settings_log (setting_key, old_value, new_value, created_at)
    VALUES (?, ?, ?, datetime('now'))`).run(`schedule:${group}`, JSON.stringify(previous), JSON.stringify(next));
  return refreshGroup(group);
}

function localTime(date, timezone) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: timezone, weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
  }).formatToParts(date);
  const values = Object.fromEntries(parts.map(part => [part.type, part.value]));
  const days = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
  return { day: days[values.weekday], minutes: Number(values.hour) * 60 + Number(values.minute) };
}

function isActive(schedule, date = new Date()) {
  const current = localTime(date, schedule.timezone);
  if (!schedule.days.includes(current.day)) return false;
  const start = Number(schedule.activeHours.start.slice(0, 2)) * 60 + Number(schedule.activeHours.start.slice(3));
  const end = Number(schedule.activeHours.end.slice(0, 2)) * 60 + Number(schedule.activeHours.end.slice(3));
  return start < end ? current.minutes >= start && current.minutes <= end : current.minutes >= start || current.minutes <= end;
}

async function isDue(group, { force = false, now = new Date() } = {}) {
  await dbService.ready;
  const row = await dbService.db.prepare(`SELECT config_json, last_completed_at, backoff_until, lock_expires_at
    FROM settings_schedule WHERE group_id = ?`).get(group);
  if (!row) return { due: false, reason: 'schedule_not_configured' };
  const schedule = { group, ...defaults(group), ...JSON.parse(row.config_json) };
  if (!force && !schedule.enabled) return { due: false, reason: 'paused' };
  if (!force && !isActive(schedule, now)) return { due: false, reason: 'outside_active_window' };
  if (!force && row.backoff_until && Date.parse(row.backoff_until) > now.getTime()) return { due: false, reason: 'backoff' };
  if (!force && row.lock_expires_at && Date.parse(row.lock_expires_at) > now.getTime()) return { due: false, reason: 'scan_locked' };
  const last = Date.parse(row.last_completed_at || '');
  if (!force && Number.isFinite(last) && now.getTime() - last < schedule.intervalMinutes * 60000) {
    return { due: false, reason: 'interval_not_elapsed' };
  }
  return { due: true, reason: force ? 'forced' : 'due', schedule };
}

async function acquire(group, force = false) {
  await dbService.ready;
  const token = crypto.randomUUID();
  const now = new Date();
  const due = await isDue(group, { force, now });
  if (!due.due) return { acquired: false, reason: due.reason };
  const ttl = group === 'browser_scraper' ? 2 * 60 * 60 * 1000 : 45 * 60 * 1000;
  const expires = new Date(now.getTime() + ttl).toISOString();
  const result = await dbService.db.prepare(`UPDATE settings_schedule
    SET lock_token = ?, lock_expires_at = ?, last_started_at = ?
    WHERE group_id = ? AND (lock_expires_at IS NULL OR lock_expires_at <= ?)`)
    .run(token, expires, now.toISOString(), group, now.toISOString());
  if (!result.changes) return { acquired: false, reason: 'scan_locked' };
  const inserted = await dbService.db.prepare(`INSERT INTO schedule_runs
    (group_id, started_at, status, lock_token) VALUES (?, ?, 'running', ?)`)
    .run(group, now.toISOString(), token);
  return { acquired: true, token, runId: Number(inserted.lastInsertRowid), schedule: due.schedule };
}

async function finish(group, runId, token, status, result, error) {
  const completed = new Date().toISOString();
  const failed = status === 'failed';
  const current = await dbService.db.prepare('SELECT failure_count FROM settings_schedule WHERE group_id = ? AND lock_token = ?').get(group, token);
  const failures = failed ? Number(current?.failure_count || 0) + 1 : 0;
  const backoffUntil = failed ? new Date(Date.now() + Math.min(60, 5 * failures) * 60000).toISOString() : null;
  await dbService.db.prepare(`UPDATE schedule_runs SET completed_at = ?, status = ?, jobs_found = ?,
    summary_json = ?, error = ? WHERE id = ? AND lock_token = ?`)
    .run(completed, status, Number(result?.newJobsFound || result?.jobsFound || 0),
      JSON.stringify(result ? { status: result.status, sources: result.sources?.length } : {}),
      error ? String(error.message || error).slice(0, 1000) : null, runId, token);
  await dbService.db.prepare(`UPDATE settings_schedule SET last_completed_at = ?,
    failure_count = ?, backoff_until = ?,
    lock_token = NULL, lock_expires_at = NULL WHERE group_id = ? AND lock_token = ?`)
    .run(completed, failures, backoffUntil, group, token);
}

async function run(group, worker, { force = false } = {}) {
  const lock = await acquire(group, force);
  if (!lock.acquired) return { status: 'skipped', reason: lock.reason };
  try {
    const result = await worker(lock.schedule);
    await finish(group, lock.runId, lock.token, 'complete', result, null);
    return result;
  } catch (error) {
    await finish(group, lock.runId, lock.token, 'failed', null, error);
    throw error;
  }
}

async function history(limit = 20) {
  await dbService.ready;
  const safeLimit = Math.min(100, Math.max(1, Number(limit) || 20));
  return dbService.db.prepare(`SELECT id, group_id, started_at, completed_at, status, jobs_found, error
    FROM schedule_runs ORDER BY started_at DESC LIMIT ?`).all(safeLimit);
}

module.exports = { groups, defaults, ready: dbService.ready, getAll, save, isActive, isDue, run, history };
