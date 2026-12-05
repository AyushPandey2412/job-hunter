const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const config = require('./config');
config.dbPath = ':memory:';
const db = require('./db/database');
const { parsePostedDate, freshnessBucket, compareFreshnessAndScore } = require('./services/freshness');

const now = Date.parse('2026-12-05T12:00:00.000Z');

test('posted-date parser recognizes current, relative, stale and ISO dates', () => {
  const cases = [
    ['just now', 0],
    ['5 hours ago', 5],
    ['yesterday', 24],
    ['2 days ago', 48],
    ['5 days ago', 120],
    ['30+ days ago', 720],
    ['2026-12-04T12:00:00.000Z', 24]
  ];
  for (const [input, expectedHours] of cases) {
    const parsed = parsePostedDate(input, now);
    assert.ok(parsed, `Expected a date for ${input}`);
    assert.ok(Math.abs((now - Date.parse(parsed)) / 3600000 - expectedHours) < 0.01, input);
  }
  assert.equal(parsePostedDate('', now), null);
  assert.equal(parsePostedDate('date not supplied', now), null);
});

test('freshness boundaries are exclusive to configured 24h, 3d and 7d buckets', () => {
  assert.equal(freshnessBucket(new Date(now - 24 * 3600000).toISOString(), now), '24h');
  assert.equal(freshnessBucket(new Date(now - 72 * 3600000).toISOString(), now), '3d');
  assert.equal(freshnessBucket(new Date(now - 168 * 3600000).toISOString(), now), '7d');
  assert.equal(freshnessBucket(new Date(now - 169 * 3600000).toISOString(), now), 'expired');
  assert.equal(freshnessBucket(null, now), null);
});

test('freshness comparator ranks the newest bucket before a higher-scoring older job', () => {
  const ordered = [
    { freshnessBucket: '7d', score: 99 },
    { freshnessBucket: '3d', score: 50 },
    { freshnessBucket: '24h', score: 60 },
    { freshnessBucket: '24h', score: 80 }
  ].sort(compareFreshnessAndScore);
  assert.deepEqual(ordered.map(job => job.score), [80, 60, 50, 99]);
});

test('database stores freshness and track metadata and filters by bucket/track', async () => {
  await db.ready;
  const jobs = [
    { fingerprint: 'freshness-24', company: 'Fresh 24', title: 'Python Developer', location: 'Mumbai',
      url: 'https://freshness.example/24', source: 'test', postedAt: new Date().toISOString(),
      freshnessBucket: '24h', track: 'ai_python', label: 'stretch', skillGaps: ['Python'], matchScore: 60 },
    { fingerprint: 'freshness-7d', company: 'Fresh 7d', title: 'React Developer', location: 'Mumbai',
      url: 'https://freshness.example/7d', source: 'test', postedAt: new Date(now - 120 * 3600000).toISOString(),
      freshnessBucket: '7d', track: 'fullstack', label: 'good fit', matchScore: 99 },
    { fingerprint: 'freshness-estimated', company: 'Estimated date', title: 'Node Developer', location: 'Mumbai',
      url: 'https://freshness.example/estimated', source: 'test', postedEstimated: true,
      firstSeenAt: new Date().toISOString(), freshnessBucket: '24h', track: 'fullstack' }
  ];
  for (const job of jobs) await db.insertJob(job);
  const all = await db.getJobs({ limit: 10 });
  assert.deepEqual(all.map(job => job.company_name), ['Fresh 24', 'Estimated date', 'Fresh 7d']);
  assert.equal(all[1].posted_estimated, 1);
  assert.ok(all[1].first_seen_at);
  const filtered = await db.getJobs({ limit: 10, freshnessBucket: '24h', track: 'ai_python' });
  assert.equal(filtered.length, 1);
  assert.equal(filtered[0].skill_gaps[0], 'Python');
  await db.db.prepare('UPDATE jobs SET posted_at=? WHERE company_name=?')
    .run(new Date(Date.now() - 169 * 3600000).toISOString(), 'Fresh 24');
  await db.recomputeFreshness();
  const expired = await db.getJobs({ limit: 10, freshnessBucket: 'expired' });
  assert.deepEqual(expired.map(job => job.company_name), ['Fresh 24']);
  const recent = await db.getJobs({ limit: 10, freshnessBucket: 'all7d' });
  assert.equal(recent.some(job => job.company_name === 'Fresh 24'), false);
  await db.db.prepare('INSERT INTO scrape_runs (id, started_at) VALUES (?, ?)')
    .run('freshness-test-run', new Date().toISOString());
  const rejection = { runId: 'freshness-test-run', source: 'test', company: 'Excluded Co',
    title: 'Senior Java Lead', location: 'Mumbai', url: 'https://freshness.example/rejected',
    reason: 'Excluded by experience: Requires 8 years', track: 'fullstack' };
  await db.recordJobRejection(rejection);
  await db.recordJobRejection(rejection);
  const rejections = await db.getJobRejections({ runId: 'freshness-test-run' });
  assert.equal(rejections.length, 1);
  assert.match(rejections[0].reason, /8 years/);
});

after(() => db.db.close());
