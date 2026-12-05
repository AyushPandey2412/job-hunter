const path = require('node:path');
const { chromium } = require('playwright');
const config = require('../../config/scrape.json');

async function openBrowser() {
  const profile = path.resolve(process.cwd(), config.browser.profileDirectory);
  return chromium.launchPersistentContext(profile, {
    headless: false,
    viewport: config.browser.viewport,
    channel: process.env.PLAYWRIGHT_CHANNEL || 'chrome',
    args: ['--disable-infobars']
  });
}

module.exports = { openBrowser };
