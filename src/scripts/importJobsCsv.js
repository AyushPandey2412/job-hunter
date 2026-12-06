const fs = require('fs');
const path = require('path');
const filter = require('../services/filterService');
const freshness = require('../services/freshness');

function rows(csv) {
  const lines = csv.split(/\r?\n/).filter(Boolean);
  if (!lines.length) return [];
  const headers = parse(lines.shift()).map(value => value.trim());
  return lines.map(line => {
    const values = parse(line);
    return Object.fromEntries(headers.map((header, index) => [header, values[index] || '']));
  });
}

function parse(line) {
  const values = [];
  let value = '', quoted = false;
  for (let i = 0; i < line.length; i++) {
    if (line[i] === '"' ) {
      if (quoted && line[i + 1] === '"') { value += '"'; i++; }
      else quoted = !quoted;
    } else if (line[i] === ',' && !quoted) { values.push(value.trim()); value = ''; }
    else value += line[i];
  }
  values.push(value.trim());
  return values;
}

async function run() {
  const db = require('../db/database');
  const dedup = require('../services/dedupService');
  await db.ready;
  const file = path.resolve(process.argv[2] || 'job-hunt/jobs_found.csv');
  if (!fs.existsSync(file)) throw new Error(`CSV not found: ${file}`);
  await dedup.preload(await db.getFingerprints());
  const imported = [], rejected = [];
  for (const row of rows(fs.readFileSync(file, 'utf8'))) {
    const job = {
      title: row.Role, company: row.Company, location: row.Location, salary: row.Salary,
      snippet: row['Why it fits'] || '', url: row['Job link'], source: row.Source,
      firstSeenAt: new Date().toISOString(),
      matchScore: Number(row['Fit score']) || 0
    };
    const postedAt = freshness.parsePostedDate(row['Posted date']);
    job.postedAt = postedAt || job.firstSeenAt;
    job.postedEstimated = !postedAt;
    job.freshnessBucket = freshness.freshnessBucket(job.postedAt) || 'expired';
    const evaluation = filter.assess(job);
    job.matchQuality = evaluation.matchQuality;
    job.matchReasons = evaluation.matchReasons;
    job.cityId = evaluation.cityId;
    job.cityPriority = evaluation.cityPriority;
    job.experienceLevel = row.Experience || evaluation.experienceLevel;
    job.matchScore = evaluation.score;
    job.isRemote = evaluation.isRemote;
    job.techStack = evaluation.matchedSkills;
    job.track = evaluation.track;
    job.label = evaluation.label;
    job.skillGaps = evaluation.skillGaps;
    const fingerprint = dedup.generateFingerprint(job.company, job.title, job.location, job.url);
    if (!evaluation.matched || await dedup.isDuplicate(fingerprint)) { rejected.push(job.title); continue; }
    job.fingerprint = fingerprint;
    if (await db.insertJob(job)) { dedup.markStored(fingerprint); imported.push(job.title); }
  }
  console.log(JSON.stringify({ imported: imported.length, rejected: rejected.length }, null, 2));
}

if (require.main === module) run().catch(error => { console.error(error.message); process.exit(1); });

module.exports = { rows, parse, run };
