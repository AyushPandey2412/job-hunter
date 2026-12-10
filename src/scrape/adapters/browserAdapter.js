const fs = require('node:fs/promises');
const path = require('node:path');
const cheerio = require('cheerio');
const config = require('../../../config/scrape.json');

const stripHtml = value => String(value || '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();

function normalizeLocation(value) {
  if (!value) return '';
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) return value.map(normalizeLocation).filter(Boolean).join(', ');
  const address = value.address || value;
  return [address.addressLocality, address.addressRegion, address.addressCountry?.name || address.addressCountry]
    .filter(Boolean).join(', ');
}

function fromStructured(item, site, fallbackUrl) {
  const address = item.jobLocation || item.location || item.address || '';
  const organization = item.hiringOrganization || item.organization || {};
  const salary = item.baseSalary?.value || item.baseSalary || item.salary || '';
  return {
    source: site,
    company: organization.name || item.company || item.employer || '',
    title: item.title || item.name || '',
    location: normalizeLocation(address) || item.applicantLocationRequirements || item.jobLocationType || '',
    workType: /TELECOMMUTE|REMOTE/i.test(String(item.jobLocationType || item.workType || '')) ? 'remote' : '',
    experience: typeof item.experienceRequirements === 'string'
      ? item.experienceRequirements : JSON.stringify(item.experienceRequirements || ''),
    salary: typeof salary === 'object' ? JSON.stringify(salary) : String(salary),
    postedDate: item.datePosted || item.postedDate || '',
    url: item.url || item.applicationUrl || fallbackUrl || '',
    snippet: stripHtml(item.description || item.snippet || '').slice(0, 600)
  };
}

function collectStructured(root, site, pageUrl) {
  const found = [];
  const stack = [root];
  const seen = new Set();
  let visited = 0;
  while (stack.length && visited < 5000) {
    const item = stack.pop();
    if (!item || typeof item !== 'object' || seen.has(item)) continue;
    seen.add(item);
    visited++;
    const type = Array.isArray(item['@type']) ? item['@type'].join(' ') : String(item['@type'] || '');
    if (/JobPosting/i.test(type) || (item.title && item.hiringOrganization && item.datePosted)) {
      const job = fromStructured(item, site, pageUrl);
      if (job.title && job.company) found.push(job);
    }
    if (Array.isArray(item)) stack.push(...item);
    else stack.push(...Object.values(item));
  }
  return found;
}

async function structuredJobs(page, site) {
  const jobs = [];
  const scripts = await page.locator('script[type="application/ld+json"], script#__NEXT_DATA__, script[type="application/json"]').allTextContents();
  for (const text of scripts) {
    try { jobs.push(...collectStructured(JSON.parse(text), site, page.url())); }
    catch (error) {
      if (error instanceof SyntaxError) continue;
      throw error;
    }
  }
  return jobs;
}

function parseFixture(html, siteId, pageUrl = `https://fixture.invalid/${siteId}`) {
  const site = config.sites[siteId];
  const $ = cheerio.load(html);
  const jobs = [];
  $('script[type="application/ld+json"]').each((_index, element) => {
    try { jobs.push(...collectStructured(JSON.parse($(element).text()), siteId, pageUrl)); }
    catch (error) { if (!(error instanceof SyntaxError)) throw error; }
  });
  $(site.selectors.card).each((_index, element) => {
    const card = $(element);
    const text = selector => {
      if (!selector) return '';
      const match = card.is(selector) ? card : card.find(selector).first();
      return match.text().trim();
    };
    const anchor = card.is(site.selectors.link) ? card : card.find(site.selectors.link).first();
    const href = anchor.attr('href');
    let url = '';
    try { url = href ? new URL(href, pageUrl).href : ''; } catch {}
    const title = text(site.selectors.title) || anchor.text().trim();
    if (!title || !url) return;
    jobs.push({
      source: siteId,
      company: text(site.selectors.company),
      title,
      location: text(site.selectors.location),
      experience: text(site.selectors.experience),
      salary: text(site.selectors.salary),
      postedDate: text(site.selectors.posted),
      url,
      snippet: stripHtml(text(site.selectors.description)).slice(0, 600)
    });
  });
  return jobs;
}

function parseLinkedInCardText(value, id) {
  const lines = String(value || '').split(/\r?\n/).map(line => line.replace(/\s+/g, ' ').trim()).filter(Boolean);
  const cleanTitle = line => String(line || '').replace(/^selected,?\s*/i, '').replace(/\s*\(verified job\)$/i, '').trim();
  const title = cleanTitle(lines[0]);
  const repeatedTitle = lines[1] && cleanTitle(lines[1]).toLowerCase() === title.toLowerCase();
  const metadataStart = repeatedTitle ? 2 : 1;
  const company = lines[metadataStart] || '';
  const location = lines[metadataStart + 1] || '';
  const postedDate = lines.find(line => /\b(?:posted\s+)?(?:\d+\s+(?:minute|hour|day|week)s?\s+ago|yesterday|today|just now)\b/i.test(line)) || '';
  const url = id ? `https://www.linkedin.com/jobs/view/${encodeURIComponent(id)}/` : '';
  return { title, company, location, postedDate, url, snippet: lines.join(' ').slice(0, 600) };
}

async function selectorNode(root, selector) {
  if (!selector) return null;
  if (!root || typeof root.locator !== 'function') throw new TypeError('Expected a Playwright Page or Locator');
  if (typeof root.elementHandle === 'function') {
    const isRoot = await root.evaluate((element, value) => element.matches(value), selector);
    if (isRoot) return root;
  }
  return root.locator(selector).first();
}

async function selectorText(root, selector) {
  const node = await selectorNode(root, selector);
  if (!node) return '';
  if (!await node.count()) return '';
  return (await node.innerText().catch(() => '')).trim();
}

async function selectorLink(root, selector, pageUrl) {
  const node = await selectorNode(root, selector);
  if (!node) return '';
  if (!await node.count()) return '';
  const href = await node.getAttribute('href');
  try { return href ? new URL(href, pageUrl).href : ''; } catch { return ''; }
}

async function inspectGate(page) {
  const pageUrl = page.url().toLowerCase();
  const body = (await page.locator('body').innerText().catch(() => '')).slice(0, 12000).toLowerCase();
  if (/accounts\.google\.com/.test(pageUrl) ||
      /this browser or app may not be secure|browser or app may not be secure/.test(body)) {
    return 'Google sign-in rejected this automated browser';
  }
  if (/additional verification required|troubleshooting cloudflare errors|ray id for this request/.test(body)) {
    return 'Cloudflare verification challenge; complete it manually in Chrome before retrying';
  }
  if (/captcha|verify you are human|prove you are human|unusual traffic|security check/.test(body)) return 'CAPTCHA or human verification';
  if (/\/(login|signin|sign-in|auth)(\/|\?|$)/.test(pageUrl) ||
      /sign in to continue|log in to continue|login to view|create an account to continue/.test(body)) return 'Login wall';
  if (/subscribe to continue|subscription required|paywall|access denied/.test(body)) return 'Paywall or access denied';
  return '';
}

async function isNoResultsPage(page) {
  const body = (await page.locator('body').innerText().catch(() => '')).slice(0, 12000);
  return /(?:sorry[,!\s]*)?no results?(?:\s+(?:found|available|to show))?\b|no matching (?:jobs|results)\b|no jobs found|search results?\s*[:\-]?\s*0\b/i.test(body);
}

async function screenshotDebug(page, site) {
  const directory = path.resolve('scrape-output/debug');
  await fs.mkdir(directory, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const name = `${site}-${stamp}`;
  try {
    if (page.isClosed()) throw new Error('page already closed');
    await page.screenshot({ path: path.join(directory, `${name}.png`), fullPage: false });
  } catch (error) {
    console.warn(`[${site}] debug screenshot unavailable: ${error.message}`);
  }
  try {
    if (!page.isClosed()) {
      const diagnostic = await page.evaluate(() => ({
        url: location.href,
        title: document.title,
        body: (document.body?.innerText || '').slice(0, 5000),
        jobLinks: [...document.querySelectorAll('a[href*="/jobs/view/"]')].slice(0, 12).map(a => ({ text: a.innerText, href: a.href }))
      }));
      await fs.writeFile(path.join(directory, `${name}.json`), JSON.stringify(diagnostic, null, 2), 'utf8');
    }
  } catch (error) {
    await fs.writeFile(path.join(directory, `${name}.json`), JSON.stringify({ diagnosticError: error.message }), 'utf8');
  }
}

async function linkedInFallbackJobs(page) {
  const cards = await page.locator('body').evaluate(body => {
    const scope = body.querySelector('main') || body;
    const nodes = [...scope.querySelectorAll('button,[role="button"]')];
    const findReactJobId = root => {
      const stack = [root], seen = new Set();
      let visited = 0;
      while (stack.length && visited++ < 2500) {
        const value = stack.pop();
        if (!value || typeof value !== 'object' || seen.has(value)) continue;
        seen.add(value);
        for (const key of Object.keys(value)) {
          const match = key.match(/JobCardFrameworkImplDismissedState[_-](\d{5,})/);
          if (match) return match[1];
        }
        // React fibers contain circular links and large trees. Push unrelated
        // fields first, then fiber parents, then props/state so props are read
        // before traversing unrelated page state.
        const preferred = ['memoizedProps', 'pendingProps', 'memoizedState', 'stateNode', 'props', 'children'];
        for (const key of Object.keys(value)) {
          if (preferred.includes(key) || key === 'return' || key === 'child' || key === 'sibling') continue;
          const child = value[key];
          if (child && typeof child === 'object') stack.push(child);
        }
        for (const key of ['sibling', 'child', 'return']) {
          const child = value[key];
          if (child && typeof child === 'object') stack.push(child);
        }
        for (const key of [...preferred].reverse()) {
          const child = value[key];
          if (child && typeof child === 'object') stack.push(child);
        }
      }
      return '';
    };
    const jobIdFor = element => {
      let node = element;
      for (let depth = 0; node && depth < 8; depth++, node = node.parentElement) {
        const componentKey = node.getAttribute?.('componentkey') || '';
        const componentMatch = componentKey.match(/job-card-component-ref-(\d{5,})/i);
        if (componentMatch) return componentMatch[1];
        const roots = Object.keys(node).filter(key => key.startsWith('__reactFiber$') || key.startsWith('__reactProps$'))
          .map(key => node[key]).filter(Boolean);
        for (const root of roots) {
          const id = findReactJobId(root);
          if (id) return id;
        }
        const direct = node.getAttribute?.('data-job-id') || node.getAttribute?.('data-occludable-job-id');
        if (direct) return direct;
        const urn = node.getAttribute?.('data-entity-urn') || '';
        const match = urn.match(/(?:jobPosting|job)[:(](\d{5,})/i);
        if (match) return match[1];
      }
      return '';
    };
    const byId = new Map();
    for (const node of nodes) {
      const text = (node.innerText || '').trim();
      if (text.length < 24 || text.length > 1800) continue;
      const lines = text.split('\n').map(line => line.trim()).filter(Boolean);
      if (lines.length < 3 || /^(?:filter by|dismiss\b|next$|previous$)/i.test(lines[0])) continue;
      const id = jobIdFor(node);
      if (!id) continue;
      const previous = byId.get(id);
      if (!previous || text.length < previous.text.length) byId.set(id, { id, text });
    }
    return [...byId.values()];
  });
  return cards.map(card => parseLinkedInCardText(card.text, card.id)).filter(job => job.title && job.company && job.url);
}

async function randomDelay() {
  const { actionMin, actionMax } = config.delaysMs;
  const delay = actionMin + Math.floor(Math.random() * (actionMax - actionMin + 1));
  await new Promise(resolve => setTimeout(resolve, delay));
}

function normalizeSearchQuery(value) {
  let query = String(value || '').trim();
  for (let attempt = 0; attempt < 2 && /%[0-9a-f]{2}/i.test(query); attempt++) {
    try {
      query = decodeURIComponent(query);
    } catch {
      break;
    }
  }
  return query.replace(/\s+/g, ' ').replace(/^[,;]+|[,;]+$/g, '').trim();
}

function interpolate(template, keyword, location, pageNumber, freshnessDays = 7, pageSize = 1) {
  const slug = value => encodeURIComponent(value.toLowerCase().replace(/\s+/g, '-'));
  return template
    .replaceAll('{query}', encodeURIComponent(normalizeSearchQuery(keyword)))
    .replaceAll('{location}', slug(location))
    .replaceAll('{page}', String(pageNumber))
    .replaceAll('{offset}', String((pageNumber - 1) * pageSize))
    .replaceAll('{days}', String(freshnessDays))
    .replaceAll('{daysSeconds}', String(freshnessDays * 86400));
}

function interpolateSearchText(template, keyword, location, pageNumber, freshnessDays = 7, pageSize = 1) {
  return template
    .replaceAll('{query}', normalizeSearchQuery(keyword))
    .replaceAll('{location}', location)
    .replaceAll('{page}', String(pageNumber))
    .replaceAll('{offset}', String((pageNumber - 1) * pageSize))
    .replaceAll('{days}', String(freshnessDays))
    .replaceAll('{daysSeconds}', String(freshnessDays * 86400));
}

function createBrowserAdapter(siteId) {
  const site = config.sites[siteId];
  if (!site || !site.selectors || (site.type !== 'company' && !site.urlTemplate)) throw new Error(`Missing browser site config: ${siteId}`);

  return {
    siteId,
    async fetch(page, keyword, location, pageNumber, detailBudget, freshnessDays) {
      const url = interpolate(site.urlTemplate, keyword, location, pageNumber, freshnessDays, site.pageSize);
      await page.goto(url, { waitUntil: 'domcontentloaded', timeout: config.timeouts.navigationMs });
      const gate = await inspectGate(page);
      if (gate) {
        process.stdout.write('\u0007');
        return { jobs: [], skipped: gate, pageUrl: url };
      }
      if (site.searchInput) {
        const searchField = page.locator(site.searchInput);
        const searchQuery = interpolateSearchText(site.searchQueryTemplate || '{query} in {location}', keyword, location, pageNumber, freshnessDays, site.pageSize);
        await searchField.fill(searchQuery);
        if (site.locationInput) {
          if (/^remote\b/i.test(location) && site.remoteLocationText) {
            const remoteOption = page.getByText(site.remoteLocationText, { exact: false }).last();
            if (await remoteOption.count()) await remoteOption.click();
          } else {
            const locationField = page.locator(site.locationInput);
            await locationField.fill(location);
            await locationField.press('Enter');
          }
        }
        await randomDelay();
        if (site.searchButton) {
          await page.locator(site.searchButton).click();
        } else {
          await searchField.press('Enter');
          try {
            await page.getByRole('button', { name: 'Clear search' })
              .waitFor({ state: 'visible', timeout: config.timeouts.selectorMs });
          } catch (error) {
            if (error.name !== 'TimeoutError') throw error;
          }
        }
      }
      try {
        await page.locator(site.selectors.card).first().waitFor({ state: 'attached', timeout: config.timeouts.selectorMs });
      } catch (error) {
        if (error.name !== 'TimeoutError') throw error;
      }
      const structured = await structuredJobs(page, siteId);
      const selector = site.selectors;
      const cards = page.locator(selector.card);
      const cardCount = await cards.count();
      let count = cardCount;
      const jobs = [...structured];
      if (siteId === 'linkedin' && count === 0 && !structured.length) {
        const fallbackJobs = await linkedInFallbackJobs(page);
        jobs.push(...fallbackJobs.map(row => ({ source: siteId, company: row.company, title: row.title,
          location: row.location, experience: '', salary: '', postedDate: row.postedDate,
          url: row.url, snippet: stripHtml(row.snippet).slice(0, 600) })));
        count = fallbackJobs.length;
      }
      for (let index = 0; index < cardCount; index++) {
        const card = cards.nth(index);
        const title = await selectorText(card, selector.title);
        const company = await selectorText(card, selector.company);
        let locationText = await selectorText(card, selector.location);
        let experience = await selectorText(card, selector.experience);
        let salary = await selectorText(card, selector.salary);
        let postedDate = await selectorText(card, selector.posted);
        const link = await selectorLink(card, selector.link, page.url());
        let snippet = await selectorText(card, selector.description);
        if (!title || !link) continue;
        const needsFullNaukriDescription = siteId === 'naukri' && snippet.trim().length < 200;
        if ((!locationText || !experience || needsFullNaukriDescription) && detailBudget.remaining > 0) {
          detailBudget.remaining--;
          await randomDelay();
          const detail = await page.context().newPage();
          try {
            await detail.goto(link, { waitUntil: 'domcontentloaded', timeout: config.timeouts.navigationMs });
            const detailGate = await inspectGate(detail);
            if (!detailGate) {
              const details = await structuredJobs(detail, siteId);
              const detailJob = details.find(item => item.url === link) || details[0];
              if (!locationText) locationText = detailJob?.location || await selectorText(detail, selector.location);
              if (!experience) experience = detailJob?.experience || await selectorText(detail, selector.experience);
              if (!salary) salary = detailJob?.salary || await selectorText(detail, selector.salary);
              if (!postedDate) postedDate = detailJob?.postedDate || await selectorText(detail, selector.posted);
              if (needsFullNaukriDescription || !snippet) {
                const detailedSnippet = detailJob?.snippet || await selectorText(detail, selector.description);
                if (detailedSnippet && detailedSnippet.length > snippet.length) snippet = detailedSnippet;
              }
            }
          } finally {
            await detail.close();
          }
        }
        jobs.push({ source: siteId, company, title, location: locationText, experience, salary,
          postedDate, url: link, snippet: stripHtml(snippet).slice(0, 600) });
      }

      if (count === 0 && structured.length === 0) {
        if (await isNoResultsPage(page)) return { jobs: [], pageUrl: url };
        console.warn(`adapter broken: ${siteId}`);
        await screenshotDebug(page, siteId);
        const diagnosticText = (await page.locator('body').innerText().catch(() => '')).slice(0, 1000).replace(/\s+/g, ' ').trim();
        return { jobs: [], skipped: `Broken selector: no cards or structured listings${diagnosticText ? `; page says: ${diagnosticText.slice(0, 240)}` : ''}`, pageUrl: url };
      }
      return { jobs, pageUrl: url };
    },
    async fetchCompany(page, company, detailBudget = { remaining: 0 }) {
      await page.goto(company.careersUrl, { waitUntil: 'domcontentloaded', timeout: config.timeouts.navigationMs });
      try {
        await page.locator(site.selectors.card).first().waitFor({ state: 'attached', timeout: config.timeouts.selectorMs });
      } catch (error) {
        if (error.name !== 'TimeoutError') throw error;
      }
      const gate = await inspectGate(page);
      if (gate) return { jobs: [], skipped: gate, pageUrl: company.careersUrl };
      const structured = await structuredJobs(page, siteId);
      const selectors = site.selectors;
      const cards = page.locator(selectors.card);
      const count = await cards.count();
      const jobs = structured.map(job => ({
        ...job,
        source: `careers:${company.name}`,
        company: job.company || company.name
      }));
      for (let index = 0; index < count; index++) {
        const card = cards.nth(index);
        const title = await selectorText(card, selectors.title);
        const link = await selectorLink(card, selectors.link, page.url());
        if (!title || !link || !/job|career|position|opening|role/i.test(`${link} ${title}`)) continue;
        let location = await selectorText(card, selectors.location);
        let experience = await selectorText(card, selectors.experience);
        let salary = await selectorText(card, selectors.salary);
        let snippet = await selectorText(card, selectors.description);
        if ((!location || !experience) && detailBudget.remaining > 0) {
          detailBudget.remaining--;
          await randomDelay();
          const detail = await page.context().newPage();
          try {
            await detail.goto(link, { waitUntil: 'domcontentloaded', timeout: config.timeouts.navigationMs });
            if (!await inspectGate(detail)) {
              const details = await structuredJobs(detail, siteId);
              const detailJob = details[0];
              if (!location) location = detailJob?.location || await selectorText(detail, selectors.location);
              if (!experience) experience = detailJob?.experience || await selectorText(detail, selectors.experience);
              if (!salary) salary = detailJob?.salary || await selectorText(detail, selectors.salary);
              if (!snippet) snippet = detailJob?.snippet || await selectorText(detail, selectors.description);
            }
          } finally {
            await detail.close();
          }
        }
        jobs.push({
          source: `careers:${company.name}`, company: company.name, title,
          location, experience, salary,
          postedDate: await selectorText(card, selectors.posted), url: link,
          snippet: stripHtml(snippet).slice(0, 600)
        });
      }
      if (!count && !structured.length) {
        console.warn(`adapter broken: ${company.name} careers`);
        await screenshotDebug(page, company.name.toLowerCase().replace(/[^a-z0-9]+/g, '-'));
        return { jobs: [], skipped: 'Broken selector: no cards or structured listings', pageUrl: company.careersUrl };
      }
      return { jobs, pageUrl: company.careersUrl };
    }
  };
}

module.exports = { createBrowserAdapter, collectStructured, fromStructured, inspectGate, interpolate, interpolateSearchText, isNoResultsPage, linkedInFallbackJobs, normalizeSearchQuery, parseFixture, parseLinkedInCardText, selectorText, selectorLink };
