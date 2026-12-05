const button = document.getElementById('export');
const status = document.getElementById('status');

function csvEscape(value) {
  return `"${String(value ?? '').replace(/"/g, '""')}"`;
}

button.addEventListener('click', async () => {
  button.disabled = true;
  status.textContent = 'Reading the active tab…';
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab?.id) throw new Error('No active tab is available.');
    const [result] = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: () => {
        const clean = value => String(value || '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 600);
        const values = value => Array.isArray(value) ? value : value && typeof value === 'object' ? Object.values(value) : [value];
        const postings = [];
        for (const script of document.querySelectorAll('script[type="application/ld+json"]')) {
          try {
            const parsed = JSON.parse(script.textContent || '');
            const visit = value => {
              if (!value) return;
              if (Array.isArray(value)) return value.forEach(visit);
              if (typeof value !== 'object') return;
              const type = values(value['@type']).map(String);
              if (type.includes('JobPosting')) postings.push(value);
              if (value['@graph']) visit(value['@graph']);
            };
            visit(parsed);
          } catch {}
        }
        const job = postings[0] || {};
        const jobLocation = values(job.jobLocation).map(item => {
          const address = item?.address || item;
          return [address?.addressLocality, address?.addressRegion,
            typeof address?.addressCountry === 'object' ? address.addressCountry.name : address?.addressCountry]
            .filter(Boolean).join(', ');
        }).filter(Boolean).join('; ');
        const company = job.hiringOrganization?.name ||
          document.querySelector('meta[property="og:site_name"]')?.content || window.location.hostname;
        const description = job.description ||
          document.querySelector('[itemprop="description"]')?.innerText ||
          document.querySelector('meta[name="description"]')?.content || '';
        const salaryValue = job.baseSalary?.value;
        const salary = salaryValue && typeof salaryValue === 'object'
          ? [salaryValue.minValue, salaryValue.maxValue || salaryValue.value, job.baseSalary.currency]
            .filter(Boolean).join(' - ')
          : [salaryValue, job.baseSalary?.currency].filter(Boolean).join(' ');
        return {
          title: clean(job.title || document.querySelector('h1')?.innerText || document.title),
          company: clean(company),
          location: clean(jobLocation || document.querySelector('[itemprop="jobLocation"]')?.innerText || ''),
          salary: clean(salary),
          description: clean(description),
          url: window.location.href,
          source: window.location.hostname,
          postedDate: clean(job.datePosted || ''),
          experience: clean(typeof job.experienceRequirements === 'string'
            ? job.experienceRequirements : JSON.stringify(job.experienceRequirements || ''))
        };
      }
    });
    const job = result?.result;
    if (!job?.title || !job?.url) throw new Error('No listing title or URL could be read from this page.');
    const headers = ['Role', 'Company', 'Location', 'Salary', 'Why it fits', 'Job link', 'Source', 'Posted date', 'Fit score', 'Experience'];
    const row = [job.title, job.company, job.location, job.salary, job.description, job.url, job.source, job.postedDate, '', job.experience];
    const csv = [headers, row].map(line => line.map(csvEscape).join(',')).join('\r\n');
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = `jobhunter-${Date.now()}.csv`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
    status.textContent = 'CSV exported. Import it with npm run import:jobs -- <file>.';
  } catch (error) {
    status.textContent = error.message || 'Unable to export this listing.';
  } finally {
    button.disabled = false;
  }
});
