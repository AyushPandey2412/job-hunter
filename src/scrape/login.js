const fs = require('node:fs/promises');
const path = require('node:path');
const { spawn } = require('node:child_process');
const config = require('../../config/scrape.json');
const { interpolate } = require('./adapters/browserAdapter');
const citySettings = require('../services/citySettings');

const sites = ['naukri', 'foundit', 'instahyre', 'wellfound', 'cutshort', 'hirist', 'internshala', 'glassdoor', 'indeed', 'linkedin'];

function buildLoginUrls(location = 'India') {
  return sites.map(id => {
    const site = config.sites[id];
    return interpolate(site.urlTemplate, 'software engineer', location, 1, 7, site.pageSize);
  });
}

async function findChromeExecutable() {
  const candidates = [
    process.env.CHROME_PATH,
    process.env.PROGRAMFILES && path.join(process.env.PROGRAMFILES, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    process.env['PROGRAMFILES(X86)'] && path.join(process.env['PROGRAMFILES(X86)'], 'Google', 'Chrome', 'Application', 'chrome.exe'),
    process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Google', 'Chrome', 'Application', 'chrome.exe')
  ].filter(Boolean);

  for (const candidate of candidates) {
    try {
      await fs.access(candidate);
      return candidate;
    } catch (error) {
      if (error.code !== 'ENOENT' && error.code !== 'EACCES') throw error;
    }
  }
  throw new Error('Google Chrome was not found. Set CHROME_PATH to the installed chrome.exe location.');
}

async function openManualLoginChrome() {
  await citySettings.ready();
  const executable = await findChromeExecutable();
  const profile = path.resolve(process.cwd(), config.browser.profileDirectory);
  await fs.mkdir(profile, { recursive: true });

  const location = citySettings.getEnabled()[0]?.name || 'India';
  const child = spawn(executable, [`--user-data-dir=${profile}`, '--new-window', ...buildLoginUrls(location)], {
    detached: true,
    stdio: 'ignore'
  });
  await new Promise((resolve, reject) => {
    child.once('spawn', resolve);
    child.once('error', reject);
  });
  child.unref();
}

async function main(argv = process.argv.slice(2)) {
  if (argv.includes('--check')) {
    console.log(`Configured manual-login sites: ${sites.join(', ')}`);
    return;
  }

  await openManualLoginChrome();
  console.log('Regular Chrome opened with the scraper profile. Sign in manually, then close this Chrome window before running the scraper.');
  console.log('The login window is not controlled by Playwright. Passwords and Google verification are never read or bypassed.');
}

if (require.main === module) {
  main().catch(error => { console.error(`[login] ${error.message}`); process.exitCode = 1; });
}

module.exports = { buildLoginUrls, findChromeExecutable, openManualLoginChrome, main };
