const { test } = require('node:test');
const assert = require('node:assert/strict');
const scrape = require('../config/scrape.json');
const profile = require('../config/profile.json');
const { interpolate } = require('./scrape/adapters/browserAdapter');
const { buildLoginUrls } = require('./scrape/login');

test('scrape config exposes the three configured keyword passes', () => {
  assert.deepEqual(scrape.passes.map(pass => pass.id), ['core', 'domain', 'wide']);
  assert.equal(scrape.passes.length, 3);
  assert.equal(scrape.maxPagesPerQuery, 3);
});

test('browser site templates interpolate query, location and page', () => {
  const url = interpolate(scrape.sites.naukri.urlTemplate, 'node.js developer', 'Navi Mumbai', 2, 14);
  assert.match(url, /node\.js%20developer/);
  assert.match(url, /navi-mumbai/);
  assert.match(url, /pageNo=2/);
  assert.match(url, /jobAge=14/);
});

test('browser page offsets use per-site results-per-page', () => {
  const url = interpolate('https://example.test?start={offset}', 'react', 'Mumbai', 2, 7, 25);
  assert.equal(url, 'https://example.test?start=25');
});

test('scrape reuses strict profile location rules', () => {
  assert.deepEqual(profile.locations.allowedOnsiteCities, ['Mumbai', 'Navi Mumbai', 'Thane']);
  assert.equal(profile.freshnessDays, 7);
});

test('manual login opens configured sites in regular Chrome', () => {
  const urls = buildLoginUrls();
  assert.equal(urls.length, 10);
  assert.ok(urls.some(url => url.startsWith('https://www.linkedin.com/jobs/')));
  assert.ok(urls.some(url => url.startsWith('https://www.naukri.com/')));
});
