const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const gmail = require('./scrapers/gmailAlerts');

test('Naukri fixture parses title company location and direct link', () => {
  const body = fs.readFileSync(path.join(__dirname, '../test-fixtures/gmail/naukri.html'), 'utf8');
  const job = gmail.parseMessage('Naukri - Job Alert', body, 'Naukri');
  assert.equal(job.title, 'Full Stack Developer');
  assert.equal(job.company, 'Razorpay');
  assert.equal(job.location, 'Mumbai');
  assert.match(job.url, /^https:\/\/www\.naukri\.com\//);
});

test('LinkedIn fixture parses India-remote alert', () => {
  const body = fs.readFileSync(path.join(__dirname, '../test-fixtures/gmail/linkedin.html'), 'utf8');
  const job = gmail.parseMessage('LinkedIn - React Developer', body, 'LinkedIn');
  assert.equal(job.title, 'React Developer');
  assert.equal(job.company, 'Shiprocket');
  assert.equal(job.location, 'Remote - India');
  assert.equal(job.source, 'LinkedIn');
});

test('Unknown format returns null instead of crashing', () => {
  assert.equal(gmail.parseMessage('Newsletter', '<p>No job details</p>', 'Unknown'), null);
});
