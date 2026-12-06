const axios = require('axios');
const citySettings = require('../services/citySettings');

const cache = new Map();
const queries = [
  'Node.js developer', 'React developer', 'Next.js developer', 'Full Stack developer',
  'Backend developer TypeScript', 'MERN developer', 'CRM developer',
  'integration engineer', 'e-commerce developer', 'logistics software developer', 'SDE-1'
];

function normalize(row) {
  const publisher = row.job_publisher || row.publisher || 'Aggregator';
  return {
    title: row.job_title || row.title,
    company: row.employer_name || row.company?.display_name || 'Unknown',
    location: [row.job_city, row.job_state, row.job_country].filter(Boolean).join(', ') || row.location || 'India',
    isRemote: /remote|work from home/i.test(row.job_is_remote ? 'remote' : '') ||
      /remote|work from home/i.test(row.job_description || ''),
    snippet: (row.job_description || '').slice(0, 600),
    url: row.job_apply_link || row.job_google_link || row.redirect_url || row.link,
    source: publisher,
    sourceJobId: row.job_id || row.id || '',
    postedAt: row.job_posted_at_datetime_utc || row.created || null,
    salary: row.job_salary || row.salary || '',
    detailsComplete: !!row.job_description
  };
}

async function jsearch() {
  if (!process.env.RAPIDAPI_KEY) return [];
  const results = [];
  for (const location of [...citySettings.getEnabled().map(city => city.name), 'remote India']) {
    for (const query of queries) {
      const key = `${location}:${query}`;
      if (cache.has(key)) { results.push(...cache.get(key)); continue; }
      try {
        const response = await axios.get('https://jsearch.p.rapidapi.com/search', {
          params: { query: `${query} in ${location}`, page: '1', num_pages: '1', country: 'in', date_posted: 'week' },
          headers: { 'X-RapidAPI-Key': process.env.RAPIDAPI_KEY, 'X-RapidAPI-Host': 'jsearch.p.rapidapi.com' },
          timeout: 15000
        });
        const rows = (response.data?.data || []).map(normalize).filter(row => row.title && row.url);
        cache.set(key, rows);
        results.push(...rows);
      } catch (error) {
        console.warn('[JSearch]', error.response?.status || error.message);
      }
    }
  }
  return results;
}

async function adzuna() {
  if (!process.env.ADZUNA_APP_ID || !process.env.ADZUNA_APP_KEY) return [];
  const results = [];
  for (const city of citySettings.getEnabled()) {
   for (const query of queries) {
    try {
      const response = await axios.get('https://api.adzuna.com/v1/api/jobs/in/search/1', {
        params: { app_id: process.env.ADZUNA_APP_ID, app_key: process.env.ADZUNA_APP_KEY, results_per_page: 50,
          what: query, where: city.name, max_days_old: 7, sort_by: 'date' },
        timeout: 15000
      });
      results.push(...(response.data?.results || []).map(row => normalize({
        job_title: row.title, employer_name: row.company?.display_name, location: row.location?.display_name,
        job_description: row.description, job_apply_link: row.redirect_url, id: row.id,
        created: row.created, publisher: 'Adzuna', salary: row.salary_min ? `${row.salary_min}-${row.salary_max}` : ''
      })).filter(row => row.title && row.url));
    } catch (error) {
      console.warn('[Adzuna]', error.response?.status || error.message);
    }
   }
  }
  return results;
}

module.exports = {
  queries,
  async fetchJobs() {
    const jobs = [...await jsearch(), ...await adzuna()];
    const warnings = [];
    if (!process.env.RAPIDAPI_KEY) warnings.push('JSearch skipped: RAPIDAPI_KEY missing');
    if (!process.env.ADZUNA_APP_ID || !process.env.ADZUNA_APP_KEY) {
      warnings.push('Adzuna skipped: ADZUNA_APP_ID or ADZUNA_APP_KEY missing');
    }
    return { modified: true, jobs, totalAvailable: jobs.length, warnings };
  }
};
