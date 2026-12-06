const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { findLatestLog, tailLines } = require('./scripts/tailScrapeLogs');

test('scrape log tail selects recent lines and finds the newest run log', async () => {
  assert.equal(tailLines('one\ntwo\nthree\n', 2), 'two\nthree');

  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'jobhunter-scrape-logs-'));
  try {
    const oldLog = path.join(directory, 'live-old.log');
    const latestLog = path.join(directory, 'live-latest.log');
    await fs.writeFile(oldLog, 'older run\n');
    await fs.writeFile(latestLog, 'latest run\n');
    const oldTime = new Date(Date.now() - 60000);
    await fs.utimes(oldLog, oldTime, oldTime);
    assert.equal(await findLatestLog(directory), latestLog);
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
});

test('scrape log tail reports when no run log exists', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'jobhunter-scrape-empty-'));
  try {
    await assert.rejects(() => findLatestLog(directory), /No live scrape log found/);
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
});
