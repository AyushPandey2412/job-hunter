const { test } = require('node:test');
const assert = require('node:assert/strict');
const { filterScrapedJob, normalizeJob } = require('./scrape/run');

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
