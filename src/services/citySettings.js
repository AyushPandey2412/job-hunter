const profile = require('../../config/profile.json');
let dbService;
let loading;

const slug = value => String(value).trim().toLowerCase()
  .replace(/&/g, 'and').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const normalize = value => String(value || '').trim().toLowerCase();
const escaped = value => String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const defaultAliases = { Mumbai: ['Bombay'], 'Navi Mumbai': ['New Bombay'], Thane: [] };
let cities = profile.locations.allowedOnsiteCities.map((name, index) => ({
  id: slug(name),
  name,
  aliases: [name, ...(defaultAliases[name] || [])],
  priority: (index + 1) * 10,
  enabled: true
}));

function database() {
  if (!dbService) dbService = require('../db/database');
  return dbService;
}

function ensureReady() {
  if (!loading) loading = database().ready.then(refresh);
  return loading;
}

function getAll() {
  return cities.map(city => ({ ...city, aliases: [...city.aliases] }));
}

function getEnabled() {
  return getAll().filter(city => city.enabled).sort((a, b) => a.priority - b.priority || a.name.localeCompare(b.name));
}

function match(value, enabledOnly = false) {
  const text = normalize(value);
  const matches = (enabledOnly ? getEnabled() : getAll())
    .flatMap(city => [city.name, ...city.aliases].map(alias => ({ city, alias })))
    .filter(item => item.alias && new RegExp(`(?:^|[^a-z0-9])${escaped(item.alias)}(?:$|[^a-z0-9])`, 'i').test(text))
    .sort((a, b) => normalize(b.alias).length - normalize(a.alias).length || a.city.priority - b.city.priority);
  return matches[0]?.city || null;
}

async function refresh() {
  await database().ready;
  const rows = await database().db.prepare(
    'SELECT id, name, aliases, priority, enabled FROM settings_cities ORDER BY priority, name'
  ).all();
  cities = rows.map(row => ({
    id: row.id,
    name: row.name,
    aliases: JSON.parse(row.aliases || '[]'),
    priority: row.priority,
    enabled: !!row.enabled
  }));
  return getAll();
}

function validate(input) {
  if (!Array.isArray(input) || input.length > 100) throw new Error('Provide no more than 100 cities');
  const ids = new Set();
  const allAliases = new Set();
  return input.map((item, index) => {
    const name = String(item?.name || '').trim();
    const id = slug(item?.id || name);
    if (name.length < 2 || name.length > 60 || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(id)) {
      throw new Error(`City ${index + 1} needs a name between 2 and 60 characters`);
    }
    if (ids.has(id)) throw new Error(`Duplicate city: ${name}`);
    ids.add(id);
    if (!Array.isArray(item.aliases) || item.aliases.length > 20 ||
        item.aliases.some(alias => typeof alias !== 'string' || alias.trim().length < 2 || alias.trim().length > 60)) {
      throw new Error(`Invalid aliases for ${name}`);
    }
    const priority = Number(item.priority);
    if (!Number.isInteger(priority) || priority < 1 || priority > 1000) throw new Error(`Invalid priority for ${name}`);
    const aliases = [...new Set([name, ...item.aliases.map(alias => alias.trim())])];
    for (const alias of aliases) {
      const key = normalize(alias);
      if (allAliases.has(key)) throw new Error(`Alias "${alias}" is assigned to multiple cities`);
      allAliases.add(key);
    }
    return {
      id, name,
      aliases,
      priority,
      enabled: item.enabled === true
    };
  });
}

async function save(input) {
  await ensureReady();
  const next = validate(input);
  const before = getAll();
  for (const city of next) {
    await database().db.prepare(`INSERT INTO settings_cities (id, name, aliases, priority, enabled, updated_at)
      VALUES (?, ?, ?, ?, ?, datetime('now'))
      ON CONFLICT(id) DO UPDATE SET name=excluded.name, aliases=excluded.aliases,
        priority=excluded.priority, enabled=excluded.enabled, updated_at=datetime('now')`)
      .run(city.id, city.name, JSON.stringify(city.aliases), city.priority, city.enabled ? 1 : 0);
    const old = before.find(value => value.id === city.id);
    if (JSON.stringify(old || null) !== JSON.stringify(city)) {
      await database().db.prepare(`INSERT INTO settings_log (setting_key, old_value, new_value, created_at)
        VALUES (?, ?, ?, datetime('now'))`).run(`city:${city.id}`, JSON.stringify(old || null), JSON.stringify(city));
    }
  }
  for (const city of before.filter(value => !next.some(item => item.id === value.id))) {
    await database().db.prepare('DELETE FROM settings_cities WHERE id = ?').run(city.id);
    await database().db.prepare(`INSERT INTO settings_log (setting_key, old_value, new_value, created_at)
      VALUES (?, ?, ?, datetime('now'))`).run(`city:${city.id}`, JSON.stringify(city), null);
  }
  await refresh();
  return getAll();
}

async function recheck() {
  await ensureReady();
  const jobs = await database().db.prepare('SELECT id, location, is_remote FROM jobs').all();
  const update = database().db.prepare('UPDATE jobs SET city_id = ?, city_priority = ? WHERE id = ?');
  let assigned = 0;
  for (const job of jobs) {
    const city = job.is_remote ? null : match(job.location);
    const id = job.is_remote ? 'remote' : city?.id || null;
    await update.run(id, city?.priority || 0, job.id);
    if (id) assigned++;
  }
  const rejections = await database().db.prepare(`SELECT id, location FROM job_rejections
    WHERE lower(reason) LIKE '%location%'`).all();
  const updateRejection = database().db.prepare('UPDATE job_rejections SET location_eligible = ? WHERE id = ?');
  let newlyEligible = 0;
  for (const item of rejections) {
    const eligible = !!match(item.location, true);
    await updateRejection.run(eligible ? 1 : 0, item.id);
    if (eligible) newlyEligible++;
  }
  return { jobsChecked: jobs.length, jobsAssigned: assigned, locationRejectionsChecked: rejections.length, newlyEligibleRejections: newlyEligible };
}

module.exports = { ready: ensureReady, refresh, getAll, getEnabled, match, save, recheck, slug };
