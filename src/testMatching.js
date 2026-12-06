const { test } = require('node:test');
const assert = require('node:assert/strict');
const config = require('./config');
const filter = require('./services/filterService');

test('Workday reads subsequent pages without inventing publication dates', async () => {
  const axios = require('axios');
  const original = axios.post;
  const originalGet = axios.get;
  axios.get = async () => ({ data: { jobPostingInfo: { jobDescription: '<p>React and TypeScript</p>', location: 'Mumbai' } } });
  const offsets = [];
  axios.post = async (_url, body) => {
    offsets.push(body.offset);
    assert.equal(body.searchText, 'India OR Mumbai OR Bombay OR Navi Mumbai OR New Bombay OR Thane');
    return { data: { total: 21, jobPostings: Array.from({ length: body.offset === 0 ? 20 : 1 }, (_, i) => ({
      title: 'Software Engineer', locationsText: 'Mumbai', externalPath: `/job/${body.offset + i}`
    })) } };
  };
  try {
    const result = await require('./scrapers/workday').fetchJobs({
      name: 'Example', workdayConfig: { host: 'example.com', tenant: 'example', site: 'careers' }
    });
    assert.deepEqual(offsets, [0, 20]);
    assert.equal(result.jobs.length, 21);
    assert.equal(result.jobs[20].postedAt, null);
    assert.match(result.jobs[0].snippet, /React/);
    assert.equal(result.jobs[0].detailsComplete, true);
  } finally { axios.post = original; axios.get = originalGet; }
});

test('matching uses actual role, skills and experience evidence', () => {
  const job = { title: 'Software Engineer', location: 'Mumbai', snippet: 'React and TypeScript' };
  assert.equal(filter.evaluate(job).matched, true);
  assert.equal(filter.evaluate(job).experienceLevel, 'Experience not specified');
  assert.equal(filter.evaluate({ ...job, title: 'Software Engineering Manager' }).matched, false);
  assert.equal(filter.evaluate({ ...job, snippet: 'React; 5+ years of professional experience' }).matched, false);
  assert.equal(filter.evaluate({ ...job, snippet: 'React; 3+ years of professional experience' }).matched, true);
  assert.equal(filter.evaluate({ ...job, snippet: 'React; founded 10 years ago' }).matched, true);
  assert.equal(filter.evaluate({ ...job, title: 'Frontend C# Developer' }).matched, false);
  assert.equal(filter.evaluate({ ...job, title: 'Frontend .NET Developer' }).matched, false);
  assert.equal(filter.evaluate({ ...job, location: 'Remote USA', isRemote: true }).matched, false);
});
