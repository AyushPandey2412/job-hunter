const { test } = require('node:test');
const assert = require('node:assert/strict');
const { filterScrapedJob, normalizeJob, topJobsLocationSafety } = require('./scrape/run');

const recentJob = {
  source: 'naukri',
  company: 'Acme',
  title: 'Full Stack Developer',
  location: 'Mumbai',
  workType: 'onsite',
  experience: '',
  salary: '',
  postedDate: new Date().toISOString(),
  url: 'https://example.com/job/1',
  snippet: 'Node.js React TypeScript'
};

test('scraped posting dates are passed to strict freshness filtering', () => {
  const stale = normalizeJob({ ...recentJob, postedDate: '2020-01-01' }, 'naukri');
  const result = filterScrapedJob(stale);
  assert.equal(result.matched, false);
  assert.match(result.reason, /Older than/);
});

test('card experience is included in strict experience filtering', () => {
  const senior = normalizeJob({ ...recentJob, experience: '5-7 Yrs' }, 'naukri');
  assert.match(filterScrapedJob(senior).reason, /experience/i);

  const eligible = normalizeJob({ ...recentJob, experience: '0-3 Yrs' }, 'naukri');
  assert.equal(filterScrapedJob(eligible).matched, true);
});

test('unknown posted dates use first-seen time and are marked estimated', () => {
  const job = normalizeJob({ ...recentJob, postedDate: null }, 'naukri');
  assert.equal(job.postedEstimated, true);
  assert.ok(job.firstSeenAt);
  assert.equal(job.postedDate, job.firstSeenAt);
  assert.equal(job.freshnessBucket, '24h');
  assert.equal(filterScrapedJob(job).matched, true);
});

test('scraped AI jobs retain track, freshness and learning gaps in normalization', () => {
  const job = normalizeJob({
    ...recentJob,
    title: 'Junior Python Developer',
    track: 'ai_python',
    postedDate: '2 days ago'
  }, 'instahyre');
  assert.equal(job.track, 'ai_python');
  assert.equal(job.freshnessBucket, '3d');
  assert.equal(job.postedEstimated, false);
});

test('top-job safety check rejects foreign-only remote locations', () => {
  assert.equal(topJobsLocationSafety([{ normalizedLocation: 'Mumbai', location: 'Mumbai' }, { normalizedLocation: 'India-remote', location: 'Remote India', isRemote: true }]), true);
  assert.equal(topJobsLocationSafety([{ normalizedLocation: 'United States remote' }]), false);
});
