const { test } = require('node:test');
const assert = require('node:assert/strict');
const scrape = require('../config/scrape.json');
const profile = require('../config/profile.json');
const { interpolate, interpolateSearchText } = require('./scrape/adapters/browserAdapter');
const { buildLoginUrls } = require('./scrape/login');
const { parseArgs, runWithConcurrency } = require('./scrape/run');

test('scrape config exposes four keyword passes and three freshness buckets', () => {
  assert.deepEqual(scrape.passes.map(pass => pass.id), ['core', 'domain', 'wide', 'ai_python']);
  assert.equal(scrape.passes.length, 4);
  assert.deepEqual(scrape.tiers.map(tier => tier.name), ['24h', '3d', '7d']);
  assert.equal(scrape.passes.find(pass => pass.id === 'wide').searchDays, 14);
  assert.equal(scrape.maxPagesPerQuery, 3);
});

test('browser site templates interpolate query, location and page', () => {
  const url = interpolate(scrape.sites.naukri.urlTemplate, 'node.js developer', 'Navi Mumbai', 2, 14);
  assert.match(url, /node\.js%20developer/);
  assert.match(url, /navi-mumbai/);
  assert.match(url, /pageNo=2/);
  assert.match(url, /jobAge=14/);
});

test('browser search boxes receive plain query and location text', () => {
  const instahyre = interpolateSearchText(scrape.sites.instahyre.searchQueryTemplate, 'nodejs developer', 'Mumbai', 1);
  const cutshort = interpolateSearchText(scrape.sites.cutshort.searchQueryTemplate, 'nodejs developer', 'Navi Mumbai', 1);
  assert.equal(instahyre, 'nodejs developer');
  assert.equal(cutshort, 'nodejs developer jobs in Navi Mumbai');
  assert.ok(!instahyre.includes('%20'));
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

test('scrape worker count is limited to one through three', () => {
  assert.equal(parseArgs([]).workers, 1);
  assert.equal(parseArgs(['--workers=2']).workers, 2);
  assert.equal(parseArgs(['--workers=3']).workers, 3);
  assert.throws(() => parseArgs(['--workers=0']), /from 1 to 3/);
  assert.throws(() => parseArgs(['--workers=4']), /from 1 to 3/);
});

test('tier and pass CLI options validate against configuration', () => {
  assert.deepEqual(parseArgs(['--tier=24h']).tiers, ['24h']);
  assert.deepEqual(parseArgs(['--tiers=24h,3d,7d']).tiers, ['24h', '3d', '7d']);
  assert.deepEqual(parseArgs(['--pass=4']).passes, [4]);
  assert.throws(() => parseArgs(['--tier=30d']), /must contain/);
  assert.throws(() => parseArgs(['--pass=5']), /from 1 to 4/);
});

test('site worker pool respects its concurrency limit and finishes each site once', async () => {
  let active = 0;
  let maximumActive = 0;
  const completed = [];
  await runWithConcurrency(['naukri', 'foundit', 'cutshort', 'instahyre'], 2, async site => {
    active++;
    maximumActive = Math.max(maximumActive, active);
    await new Promise(resolve => setTimeout(resolve, 5));
    completed.push(site);
    active--;
  });
  assert.equal(maximumActive, 2);
  assert.deepEqual(completed.sort(), ['cutshort', 'foundit', 'instahyre', 'naukri']);
});
