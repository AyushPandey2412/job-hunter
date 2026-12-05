const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const path = require('node:path');

test('environment check reports statuses but never prints configured values', () => {
  const secret = 'never-print-this-test-secret';
  const result = spawnSync(process.execPath, [path.join(__dirname, 'checkEnv.js')], {
    cwd: path.join(__dirname, '..'),
    encoding: 'utf8',
    env: {
      ...process.env,
      RAPIDAPI_KEY: '',
      ADZUNA_APP_ID: '',
      ADZUNA_APP_KEY: '',
      TURSO_DATABASE_URL: '',
      TURSO_AUTH_TOKEN: '',
      GMAIL_CLIENT_ID: '',
      GMAIL_CLIENT_SECRET: '',
      GMAIL_REFRESH_TOKEN: '',
      DISCORD_WEBHOOK_URL: '',
      DASHBOARD_USER: '',
      DASHBOARD_PASSWORD: secret
    }
  });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /DASHBOARD_PASSWORD: SET/);
  assert.match(result.stdout, /JSearch skipped: RAPIDAPI_KEY missing|JSearch skipped: RAPIDAPI_KEY/);
  assert.ok(!result.stdout.includes(secret));
});
