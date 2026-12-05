const { openBrowser } = require('./browser');
const config = require('../../config/scrape.json');

const sites = ['naukri', 'foundit', 'instahyre', 'wellfound', 'cutshort', 'hirist', 'internshala', 'glassdoor', 'indeed', 'linkedin'];

async function main() {
  if (process.argv.includes('--check')) {
    console.log(`Configured manual-login sites: ${sites.join(', ')}`);
    return;
  }
  const context = await openBrowser();
  console.log('Log in manually in these tabs. This tool never reads or stores passwords.');
  for (const id of sites) {
    const site = config.sites[id];
    const url = site.urlTemplate
      .replace('{query}', encodeURIComponent('software engineer'))
      .replace('{location}', encodeURIComponent('Mumbai'));
    const page = await context.newPage();
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: config.timeouts.navigationMs }).catch(error => {
      console.warn(`[login] ${id}: ${error.message}`);
    });
  }
  console.log('Close the Chromium window when finished; the persistent profile will retain your browser session.');
  await context.waitForEvent('close');
}

main().catch(error => { console.error(error.message); process.exitCode = 1; });
