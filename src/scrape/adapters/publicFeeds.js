const axios = require('axios');
const cheerio = require('cheerio');

const api = axios.create({ timeout: 20000, headers: { 'User-Agent': 'JobHunterSearch/1.0 (read-only job discovery)' } });
let hnThread;
let hnThreadLoaded = false;
let hnThreadRequest;
const rawFeedCache = new Map();

async function cachedRawFeed(key, url) {
  if (!rawFeedCache.has(key)) {
    const request = api.get(url).then(response => response.data);
    rawFeedCache.set(key, request);
    request.catch(() => rawFeedCache.delete(key));
  }
  return rawFeedCache.get(key);
}

function clean(value) {
  return String(value || '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 600);
}

function normalize(row, source, fields) {
  const get = (...names) => names.map(name => row[name]).find(value => value != null && value !== '');
  const normalizeLocation = value => {
    if (Array.isArray(value)) return value.map(normalizeLocation).filter(Boolean).join(', ');
    if (value && typeof value === 'object') {
      const address = value.address || value;
      return [address.addressLocality, address.addressRegion, address.addressCountry?.name || address.addressCountry, value.name]
        .filter(Boolean).join(', ');
    }
    return String(value || '');
  };
  const location = fields.location.map(name => normalizeLocation(row[name])).filter(Boolean).join(', ');
  const workTypeValue = get(...fields.workType);
  return {
    source,
    company: get(...fields.company) || 'Unknown',
    title: get(...fields.title) || '',
    location,
    workType: workTypeValue === true ? 'remote' : workTypeValue === false ? '' : workTypeValue || '',
    experience: get(...fields.experience) || '',
    salary: get(...fields.salary) || '',
    postedDate: get(...fields.posted) || '',
    url: get(...fields.url) || '',
    snippet: clean(get(...fields.description) || '')
  };
}

function parseHnThread(thread, keyword) {
  if (!thread) return [];
  const jobs = [];
  const stack = [...(thread.children || [])];
  while (stack.length && jobs.length < 1000) {
    const comment = stack.pop();
    stack.push(...(comment.children || []));
    const text = clean(comment.text || '');
    if (!text || !new RegExp(keyword.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i').test(text)) continue;
    if (!/\bindia\b|\bworldwide\b|\banywhere\b|\bglobal\b|\bapac\b/i.test(text)) continue;
    const firstLine = text.split(/\n|<br\s*\/?>/i)[0];
    const company = (firstLine.match(/^([^|–-]{2,80})\s*(?:\||–|-)/) || [])[1]?.trim() || 'Hacker News employer';
    const title = ((text.match(/\b(?:hiring|looking for)\s+(?:a |an )?([^.;\n]{3,80})/i) || [])[1] || keyword)
      .split(/\||–|—/)[0].trim();
    const location = (text.match(/(?:location|based in|remote(?:ly)? for)[:\s-]*([^.;\n]{2,80})/i) || [])[1] || 'Remote Worldwide';
    jobs.push({
      source: 'hn',
      company,
      title,
      location: /india/i.test(location) ? location : 'Remote Worldwide',
      workType: /remote/i.test(text) ? 'remote' : '',
      experience: text.match(/\b(?:\d+\+?|\d+\s*[-–]\s*\d+)\s*(?:years?|yrs?)\b/i)?.[0] || '',
      salary: text.match(/(?:₹|INR|\$)\s?[\d,.]+(?:\s*[-–]\s*[\d,.]+)?(?:\s*(?:LPA|k|K|per year))?/i)?.[0] || '',
      postedDate: comment.created_at || thread.created_at,
      url: `https://news.ycombinator.com/item?id=${comment.id}`,
      snippet: text.slice(0, 600)
    });
  }
  return jobs;
}

async function fetchLatestHnThread() {
  if (hnThreadLoaded) return hnThread;
  if (!hnThreadRequest) {
    hnThreadRequest = (async () => {
      const params = { query: 'Ask HN: Who is hiring', tags: 'story', hitsPerPage: 10 };
      const search = await api.get('https://hn.algolia.com/api/v1/search_by_date', { params });
      const thread = (search.data.hits || []).find(hit => /who is hiring/i.test(hit.title || ''));
      hnThread = thread
        ? { ...thread, children: (await api.get(`https://hn.algolia.com/api/v1/items/${thread.objectID}`)).data.children || [] }
        : null;
      hnThreadLoaded = true;
      return hnThread;
    })().finally(() => { hnThreadRequest = null; });
  }
  return hnThreadRequest;
}

async function fetchHn(keyword) {
  const thread = await fetchLatestHnThread();
  return parseHnThread(thread, keyword);
}

async function fetchRemotive(keyword) {
  const response = await api.get('https://remotive.com/api/remote-jobs', { params: { search: keyword, limit: 100 } });
  return (response.data.jobs || []).map(row => ({ ...normalize(row, 'remotive', {
    company: ['company_name'], title: ['title'], location: ['candidate_required_location'],
    workType: ['job_type'], experience: ['seniority'], salary: ['salary'],
    posted: ['publication_date'], url: ['url'], description: ['description']
  }), workType: 'remote' }));
}

async function fetchHimalayas(keyword) {
  const response = await api.get('https://himalayas.app/jobs/api', { params: { limit: 100, q: keyword } });
  const rows = response.data.jobs || response.data || [];
  return rows.map(row => ({ ...normalize(row, 'himalayas', {
    company: ['companyName'], title: ['title'], location: ['locationRestrictions', 'location'],
    workType: ['employmentType'], experience: ['experience'], salary: ['salary'], posted: ['pubDate', 'createdAt'],
    url: ['applicationLink', 'url'], description: ['description']
  }), workType: 'remote' }));
}

async function fetchRemoteOk(keyword) {
  const data = await cachedRawFeed('remoteok', 'https://remoteok.com/api');
  return parseRemoteOk(Array.isArray(data) ? data.slice(1) : [], keyword);
}

function parseRemoteOk(rows, keyword) {
  return rows
    .filter(row => `${row.position} ${row.description} ${(row.tags || []).join(' ')}`.toLowerCase().includes(keyword.toLowerCase().split(' ')[0]))
    .map(row => ({ ...normalize(row, 'remoteok', {
      company: ['company'], title: ['position'], location: ['location'],
      workType: [], experience: [], salary: ['salary'], posted: ['date'],
      url: ['url'], description: ['description']
    }), workType: 'remote' }));
}

async function fetchWwr(keyword) {
  const xml = await cachedRawFeed('weworkremotely', 'https://weworkremotely.com/remote-jobs.rss');
  return parseWeWorkRemotely(xml, keyword);
}

function parseWeWorkRemotely(xml, keyword) {
  const $ = cheerio.load(xml, { xmlMode: true });
  const rows = [];
  $('item').each((_index, item) => {
    const title = $(item).find('title').text();
    const description = $(item).find('description').text();
    if (!`${title} ${description}`.toLowerCase().includes(keyword.toLowerCase().split(' ')[0])) return;
    const [company, ...role] = title.split(':');
    rows.push({ source: 'weworkremotely', company: company.trim(), title: role.join(':').trim() || title,
      location: 'Remote Worldwide', workType: 'remote', experience: '', salary: '',
      postedDate: $(item).find('pubDate').text(), url: $(item).find('link').text(), snippet: clean(description) });
  });
  return rows;
}

async function fetchJobicy(keyword) {
  const response = await api.get('https://jobicy.com/api/v2/remote-jobs', {
    params: { count: 100, geo: 'anywhere', tag: keyword }
  });
  return (response.data.jobs || []).map(row => ({ ...normalize(row, 'jobicy', {
    company: ['companyName'], title: ['jobTitle'], location: ['jobGeo'],
    workType: ['jobType'], experience: ['jobLevel'], salary: ['annualSalary'], posted: ['pubDate'],
    url: ['url'], description: ['jobDescription']
  }), workType: 'remote' }));
}

async function fetchJSearch(keyword, location, { searchDays = 7 } = {}) {
  if (!process.env.RAPIDAPI_KEY) return [];
  const response = await api.get('https://jsearch.p.rapidapi.com/search', {
    params: { query: `${keyword} in ${location}`, page: '1', num_pages: '1', country: 'in', date_posted: searchDays > 7 ? 'month' : 'week' },
    headers: { 'X-RapidAPI-Key': process.env.RAPIDAPI_KEY, 'X-RapidAPI-Host': 'jsearch.p.rapidapi.com' }
  });
  return (response.data.data || []).map(row => {
    const salary = row.job_salary || (row.job_min_salary != null && row.job_salary_currency === 'INR'
      ? `${(Number(row.job_min_salary) / 100000).toFixed(1)}-${(Number(row.job_max_salary || row.job_min_salary) / 100000).toFixed(1)} LPA`
      : '');
    return normalize({ ...row, job_salary: salary }, row.job_publisher || 'jsearch', {
      company: ['employer_name'], title: ['job_title'], location: ['job_city', 'job_state', 'job_country'],
      workType: ['job_is_remote'], experience: ['job_required_experience'], salary: ['job_salary'],
      posted: ['job_posted_at_datetime_utc'], url: ['job_apply_link', 'job_google_link'],
      description: ['job_description']
    });
  });
}

const fetchers = {
  hn: fetchHn,
  remotive: fetchRemotive,
  himalayas: fetchHimalayas,
  remoteok: fetchRemoteOk,
  weworkremotely: fetchWwr,
  jobicy: fetchJobicy,
  jsearch: fetchJSearch
};

module.exports = {
  async fetch(site, keyword, location, options) {
    const fetcher = fetchers[site];
    if (!fetcher) throw new Error(`Unknown API adapter: ${site}`);
    return fetcher(keyword, location, options);
  },
  normalize,
  parseHnThread,
  parseRemoteOk,
  parseWeWorkRemotely
};
