const { test } = require('node:test');
const assert = require('node:assert/strict');
const scrape = require('../config/scrape.json');
const profile = require('../config/profile.json');
const { interpolate, interpolateSearchText, normalizeSearchQuery } = require('./scrape/adapters/browserAdapter');
const { buildLoginUrls } = require('./scrape/login');
const { parseArgs, runWithConcurrency } = require('./scrape/run');

test('scrape config exposes configured keyword passes and three freshness buckets', () => {
  assert.deepEqual(scrape.passes.map(pass => pass.id), ['core', 'domain', 'wide', 'ai_python', 'expanded']);
  assert.equal(scrape.passes.length, 5);
  assert.deepEqual(scrape.tiers.map(tier => tier.name), ['24h', '3d', '7d']);
  assert.equal(scrape.passes.find(pass => pass.id === 'wide').searchDays, 14);
  assert.equal(scrape.maxPagesPerQuery, 3);
});

test('browser site templates interpolate query, location and page', () => {
  const query = 'node js developer';
  const url = interpolate(scrape.sites.naukri.urlTemplate, query, 'Navi Mumbai', 2, 14);
  assert.match(url, /node%20js%20developer/);
  assert.doesNotMatch(url, /%2520/);
  assert.match(url, /navi-mumbai/);
  assert.match(url, /pageNo=2/);
  assert.match(url, /jobAge=14/);
  assert.equal(new URL(url).searchParams.get('k'), query);
});

test('browser search boxes receive plain query and location text', () => {
  const query = scrape.passes[0].keywords.find(keyword => keyword === 'node js developer');
  const instahyre = interpolateSearchText(scrape.sites.instahyre.searchQueryTemplate, query, 'Mumbai', 1);
  const cutshort = interpolateSearchText(scrape.sites.cutshort.searchQueryTemplate, query, 'Navi Mumbai', 1);
  assert.equal(instahyre, query);
  assert.equal(cutshort, 'node js developer jobs in Navi Mumbai');
  assert.ok(!instahyre.includes('%20'));
});

test('all query paths normalize whitespace, URL encoding and trailing delimiters', () => {
  const query = '  React%2520developer   jobs, ';
  assert.equal(normalizeSearchQuery(query), 'React developer jobs');
  assert.equal(normalizeSearchQuery('React%20developer'), 'React developer');
  assert.equal(normalizeSearchQuery('product, engineer;'), 'product, engineer');
  assert.match(interpolate(scrape.sites.naukri.urlTemplate, query, 'Mumbai', 1), /react%20developer%20jobs(?:&|$)/i);
  assert.doesNotMatch(interpolate(scrape.sites.naukri.urlTemplate, query, 'Mumbai', 1), /%25/i);
  assert.equal(interpolateSearchText('{query}', query, 'Mumbai', 1), 'React developer jobs');
  const founditUrl = interpolate(scrape.sites.foundit.urlTemplate, 'node.js developer,', 'Navi Mumbai', 1);
  assert.equal(new URL(founditUrl).searchParams.get('query'), 'node.js developer');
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
  assert.ok(buildLoginUrls('Bengaluru').some(url => decodeURIComponent(url).toLowerCase().includes('bengaluru')));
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
  assert.deepEqual(parseArgs(['--pass=5']).passes, [5]);
  assert.throws(() => parseArgs(['--pass=6']), /from 1 to 5/);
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
