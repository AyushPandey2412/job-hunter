const { test } = require('node:test');
const assert = require('node:assert/strict');
const config = require('./config');
config.dbPath = ':memory:';
const db = require('./db/database');
const cities = require('./services/citySettings');
const schedules = require('./services/scheduleService');
const scheduler = require('./services/scheduler');
const coordinator = require('./scrapers');
const app = require('./server/app');

test('city aliases, disabled-city visibility, schedule gates, history and HTTP validation', async () => {
  await db.ready;
  await cities.ready();
  const configured = [
    ...cities.getAll().map(city => ({ ...city, enabled: city.id !== 'thane' })),
    { id: 'bengaluru', name: 'Bengaluru', aliases: ['Bangalore'], priority: 40, enabled: true }
  ];
  await cities.save(configured);
  assert.equal(cities.match('Bangalore, India', true).id, 'bengaluru');
  await assert.rejects(() => schedules.save('api_sources', { ...schedules.defaults('api_sources'), intervalMinutes: 29 }), /30-120/);
  const freshnessStats = { totalChecked: 0 };
  await coordinator.processJobBatch([{
    company: 'Example', title: 'Unrelated title', location: 'Mumbai',
    url: 'https://example.com/expired', postedAt: '2020-01-01T00:00:00.000Z'
  }], freshnessStats, [], ['24h']);
  assert.equal(freshnessStats.rejected, 0);

  await db.insertJob({
    fingerprint: 'city-enabled', company: 'Example', title: 'React Developer', location: 'Bangalore',
    cityId: 'bengaluru', cityPriority: 40, url: 'https://example.com/bangalore', source: 'test'
  });
  await db.insertJob({
    fingerprint: 'city-disabled', company: 'Example', title: 'React Developer', location: 'Thane',
    cityId: 'thane', cityPriority: 30, url: 'https://example.com/thane', source: 'test'
  });
  assert.deepEqual((await db.getJobs()).map(job => job.city_id), ['bengaluru']);
  assert.equal((await db.getJobs({ includeDisabledCities: true })).length, 2);

  await db.db.prepare("INSERT INTO scrape_runs (id, started_at) VALUES ('city-test', datetime('now'))").run();
  await db.recordJobRejection({
    runId: 'city-test', source: 'test', title: 'React Developer', location: 'Bangalore',
    url: 'https://example.com/rejected', reason: 'Location outside enabled target cities'
  });
  const rechecked = await cities.recheck();
  assert.equal(rechecked.jobsChecked, 2);
  assert.equal(rechecked.newlyEligibleRejections, 1);
  assert.equal((await db.getJobRejections({ runId: 'city-test' }))[0].location_eligible, 1);

  const apiSchedule = (await schedules.getAll()).find(item => item.group === 'api_sources');
  const saved = await schedules.save('api_sources', {
    ...apiSchedule, enabled: true, intervalMinutes: 45,
    activeHours: { start: '09:00', end: '17:00' },
    timezone: 'Asia/Kolkata', days: [1, 2, 3, 4, 5], tiers: ['24h', '3d']
  });
  assert.equal(saved.intervalMinutes, 45);
  assert.equal(schedules.isActive(saved, new Date('2026-06-08T05:30:00.000Z')), true);
  assert.equal(schedules.isActive(saved, new Date('2026-06-07T05:30:00.000Z')), false);
  await schedules.save('api_sources', {
    ...saved, activeHours: { start: '00:00', end: '23:59' }, days: [0, 1, 2, 3, 4, 5, 6]
  });
  const run = await schedules.run('api_sources', async () => ({ status: 'complete', newJobsFound: 2 }), { force: true });
  assert.equal(run.newJobsFound, 2);
  assert.equal((await schedules.history(1))[0].status, 'complete');
  assert.equal((await schedules.isDue('api_sources')).reason, 'interval_not_elapsed');

  const server = app.listen(0);
  try {
    await new Promise(resolve => server.once('listening', resolve));
    const base = `http://127.0.0.1:${server.address().port}/api`;
    const cityResponse = await fetch(`${base}/cities`);
    assert.equal(cityResponse.status, 200);
    assert.equal((await cityResponse.json()).cities.some(city => city.id === 'bengaluru'), true);
    const auditResponse = await fetch(`${base}/settings/log?limit=20`);
    assert.equal(auditResponse.status, 200);
    assert.equal((await auditResponse.json()).log.some(entry => entry.setting_key === 'city:bengaluru'), true);
    const invalidSchedule = await fetch(`${base}/schedule/api_sources`, {
      method: 'PUT', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...saved, intervalMinutes: 4 })
    });
    assert.equal(invalidSchedule.status, 400);
    assert.match((await invalidSchedule.json()).error, /interval/);

    const originalRun = scheduler.run;
    const originalRunBrowser = scheduler.runBrowser;
    const originalOnComplete = scheduler.onComplete;
    const startedGroups = [];
    const streamResponse = await fetch(`${base}/stream`);
    const streamReader = streamResponse.body.getReader();
    scheduler.run = async force => {
      startedGroups.push(['api_sources', force]);
      const result = { status: 'complete', newJobsFound: 1 };
      scheduler.onComplete(result);
      return result;
    };
    scheduler.runBrowser = async force => { startedGroups.push(['browser_scraper', force]); return { status: 'complete' }; };
    try {
      for (const group of ['api_sources', 'browser_scraper']) {
        const response = await fetch(`${base}/schedule/run`, {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ group })
        });
        assert.equal(response.status, 202);
      }
      await new Promise(resolve => setImmediate(resolve));
      assert.deepEqual(startedGroups, [['api_sources', true], ['browser_scraper', true]]);
      const decoder = new TextDecoder();
      let events = '';
      while (!/event: scan_completed\r?\ndata: \{"group":"browser_scraper"/.test(events)) {
        const { value, done } = await streamReader.read();
        if (done) break;
        events += decoder.decode(value);
      }
      assert.equal((events.match(/event: scan_completed/g) || []).length, 2);
    } finally {
      scheduler.run = originalRun;
      scheduler.runBrowser = originalRunBrowser;
      scheduler.onComplete = originalOnComplete;
      await streamReader.cancel();
    }
  } finally {
    scheduler.stop();
    await new Promise(resolve => server.close(resolve));
    db.db.close();
  }
});
