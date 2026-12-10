const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const config = require('../config/scrape.json');
const { inspectGate, isNoResultsPage, linkedInFallbackJobs, parseFixture, parseLinkedInCardText, selectorText, selectorLink } = require('./scrape/adapters/browserAdapter');
const feeds = require('./scrape/adapters/publicFeeds');

const browserSites = [
  'naukri', 'foundit', 'instahyre', 'wellfound', 'cutshort', 'hirist',
  'internshala', 'glassdoor', 'indeed', 'linkedin', 'workatastartup', 'yc_jobs'
];
const apiSites = ['hn', 'remotive', 'himalayas', 'remoteok', 'weworkremotely', 'jobicy', 'jsearch'];

for (const site of apiSites) {
  test(`${site} adapter exposes the shared read-only fetch interface`, () => {
    const adapter = require(`./scrape/adapters/${site}`);
    assert.equal(adapter.siteId, site);
    assert.equal(typeof adapter.fetch, 'function');
  });
}

for (const site of browserSites) {
  test(`${site} adapter extracts its saved HTML fixture`, () => {
    const adapterName = site === 'yc_jobs' ? 'ycJobs' : site;
    const adapter = require(`./scrape/adapters/${adapterName}`);
    assert.equal(adapter.siteId, site);
    assert.equal(typeof adapter.fetch, 'function');
    const file = path.join(__dirname, '../test-fixtures/scrape', `${site}.html`);
    const html = fs.readFileSync(file, 'utf8');
    const jobs = parseFixture(html, site);
    assert.ok(jobs.some(job => job.title === 'React Developer'), `No job extracted for ${site}`);
    assert.ok(jobs.some(job => job.company === 'Acme'), `No company extracted for ${site}`);
    assert.ok(jobs.every(job => job.url.startsWith('https://')));
    assert.ok(config.sites[site].selectors.card);
  });
}

test('company career pages use the generic schema and link adapter', () => {
  const html = '<article><a href="/careers/roles/1"><h2>Node.js Developer</h2></a><span class="company">Acme</span><span class="location">Mumbai</span></article>';
  const jobs = parseFixture(html, 'company_careers', 'https://acme.example/careers');
  assert.equal(jobs[0].title, 'Node.js Developer');
  assert.equal(jobs[0].company, 'Acme');
  assert.equal(jobs[0].url, 'https://acme.example/careers/roles/1');
  assert.equal(typeof require('./scrape/adapters/companyCareers').fetchCompany, 'function');
});

test('Remotive and Himalayas response fixtures normalize India eligibility', () => {
  const remotive = JSON.parse(fs.readFileSync(path.join(__dirname, '../test-fixtures/scrape/remotive.json'), 'utf8'));
  const himalayas = JSON.parse(fs.readFileSync(path.join(__dirname, '../test-fixtures/scrape/himalayas.json'), 'utf8'));
  assert.equal(feeds.normalize(remotive, 'remotive', {
    company: ['company_name'], title: ['title'], location: ['candidate_required_location'],
    workType: ['job_type'], experience: ['seniority'], salary: ['salary'], posted: ['publication_date'],
    url: ['url'], description: ['description']
  }).location, 'India');
  assert.match(feeds.normalize(himalayas, 'himalayas', {
    company: ['companyName'], title: ['title'], location: ['locationRestrictions', 'location'],
    workType: ['employmentType'], experience: ['experience'], salary: ['salary'], posted: ['pubDate'],
    url: ['applicationLink'], description: ['description']
  }).location, /India/);
});

test('RemoteOK, WWR, HN, Jobicy and JSearch fixtures are parsed', () => {
  const fixture = name => fs.readFileSync(path.join(__dirname, '../test-fixtures/scrape', name), 'utf8');
  const remoteOk = JSON.parse(fixture('remoteok.json'));
  const jobicy = JSON.parse(fixture('jobicy.json'));
  const jsearch = JSON.parse(fixture('jsearch.json'));
  const hn = JSON.parse(fixture('hn.json'));
  assert.equal(feeds.parseRemoteOk([remoteOk], 'node.js').length, 1);
  assert.equal(feeds.parseWeWorkRemotely(fixture('weworkremotely.xml'), 'react').length, 1);
  assert.equal(feeds.parseHnThread({ children: [hn] }, 'react').length, 1);
  assert.equal(feeds.normalize(jobicy, 'jobicy', {
    company: ['companyName'], title: ['jobTitle'], location: ['jobGeo'], workType: ['jobType'],
    experience: ['jobLevel'], salary: ['annualSalary'], posted: ['pubDate'], url: ['url'], description: ['jobDescription']
  }).title, 'Integration Engineer');
  assert.equal(feeds.normalize(jsearch, 'LinkedIn', {
    company: ['employer_name'], title: ['job_title'], location: ['job_city', 'job_state', 'job_country'],
    workType: ['job_is_remote'], experience: ['job_required_experience'], salary: ['job_salary'],
    posted: ['job_posted_at_datetime_utc'], url: ['job_apply_link'], description: ['job_description']
  }).location, 'Mumbai, Maharashtra, India');
});

test('schema.org JSON-LD fixture maps into normalized jobs', () => {
  const html = '<script type="application/ld+json">{"@type":"JobPosting","title":"Node.js Developer","hiringOrganization":{"name":"Acme"},"jobLocation":{"address":{"addressLocality":"Mumbai","addressCountry":"India"}},"datePosted":"2026-12-01","url":"https://example.com/job/1","description":"Node.js role"}</script>';
  const jobs = parseFixture(html, 'naukri');
  assert.equal(jobs[0].title, 'Node.js Developer');
  assert.equal(jobs[0].company, 'Acme');
  assert.match(jobs[0].location, /Mumbai/);
});

test('LinkedIn result card text maps to a distinct job URL and metadata', () => {
  const job = parseLinkedInCardText('Selected, Full Stack Engineer (Verified job)\nFull Stack Engineer\nDeloitte\nMumbai (Hybrid)\n8 hours ago\nBe an early applicant', '4498389844');
  assert.equal(job.title, 'Full Stack Engineer');
  assert.equal(job.company, 'Deloitte');
  assert.equal(job.location, 'Mumbai (Hybrid)');
  assert.equal(job.postedDate, '8 hours ago');
  assert.equal(job.url, 'https://www.linkedin.com/jobs/view/4498389844/');
});

test('LinkedIn result parser also accepts cards without a repeated title line', () => {
  const job = parseLinkedInCardText('Frontend Developer (Verified job)\nAcme\nMumbai (Hybrid)\nPosted 2 hours ago', '12345678');
  assert.equal(job.title, 'Frontend Developer');
  assert.equal(job.company, 'Acme');
  assert.equal(job.location, 'Mumbai (Hybrid)');
});

test('LinkedIn fallback reads job IDs from the React props used by search result cards', async () => {
  const button = {
    innerText: 'Python Full Stack Developer\nStefanini\nMumbai Metropolitan Region\n3 hours ago',
    __reactProps$fixture: { children: { JobCardFrameworkImplDismissedState_987654321: true } }
  };
  const main = { querySelectorAll: () => [button] };
  const body = { querySelector: () => main };
  const page = { locator: () => ({ evaluate: callback => callback(body) }) };
  const jobs = await linkedInFallbackJobs(page);
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].title, 'Python Full Stack Developer');
  assert.equal(jobs[0].company, 'Stefanini');
  assert.equal(jobs[0].url, 'https://www.linkedin.com/jobs/view/987654321/');
});

test('LinkedIn fallback reads job IDs from current SDUI component keys', async () => {
  const card = {
    innerText: 'Module Lead (Verified job)\nModule Lead\nIDfy\nMumbai Metropolitan Region (On-site)\nPosted 20 hours ago',
    getAttribute: name => name === 'componentkey' ? 'job-card-component-ref-4480341386' : null
  };
  const main = { querySelectorAll: () => [card] };
  const body = { querySelector: () => main };
  const page = { locator: () => ({ evaluate: callback => callback(body) }) };
  const jobs = await linkedInFallbackJobs(page);
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].url, 'https://www.linkedin.com/jobs/view/4480341386/');
});

test('Google sign-in blocks are identified and are not bypassed', async () => {
  const page = {
    url: () => 'https://accounts.google.com/v3/signin/identifier',
    locator: () => ({ innerText: async () => 'This browser or app may not be secure' })
  };
  assert.equal(await inspectGate(page), 'Google sign-in rejected this automated browser');
});

test('Indeed Cloudflare verification is identified as a manual gate, not a broken selector', async () => {
  const page = {
    url: () => 'https://www.indeed.com/jobs?q=node.js+developer',
    locator: () => ({ innerText: async () => 'Additional Verification Required Your Ray ID for this request is abc123 Troubleshooting Cloudflare Errors' })
  };
  assert.match(await inspectGate(page), /^Cloudflare verification challenge/);
});

test('explicit empty search results are not reported as broken selectors', async () => {
  const page = text => ({ locator: () => ({ innerText: async () => text }) });
  assert.equal(await isNoResultsPage(page('Sorry no result found for node.js developer')), true);
  assert.equal(await isNoResultsPage(page('Search Results 0')), true);
  assert.equal(await isNoResultsPage(page('')), false);
});

test('browser selector helpers support both Page and Locator roots', async () => {
  const node = (text, href) => ({
    count: async () => 1,
    innerText: async () => text,
    getAttribute: async name => name === 'href' ? href : null
  });
  const pageResult = node('Page title', '/jobs/1');
  const page = {
    evaluate: async () => { throw new Error('Page.evaluate must not be used for selector matching'); },
    locator: selector => {
      assert.equal(selector, '.job-title');
      return { first: () => pageResult };
    }
  };
  assert.equal(await selectorText(page, '.job-title'), 'Page title');
  assert.equal(await selectorLink(page, '.job-title', 'https://jobs.example/search'), 'https://jobs.example/jobs/1');

  const locatorResult = node('Root title', '/jobs/2');
  const locator = {
    elementHandle: async () => ({}),
    evaluate: async (callback, selector) => callback({ matches: value => value === selector }, selector),
    locator: () => ({ first: () => node('Nested title', '/jobs/3') }),
    ...locatorResult
  };
  assert.equal(await selectorText(locator, '.job-title'), 'Root title');
  assert.equal(await selectorLink(locator, '.job-title', 'https://jobs.example/search'), 'https://jobs.example/jobs/2');

  const nestedLocator = {
    elementHandle: async () => ({}),
    evaluate: async () => false,
    locator: () => ({ first: () => node('Nested title', '/jobs/3') })
  };
  assert.equal(await selectorText(nestedLocator, '.job-title'), 'Nested title');
});
