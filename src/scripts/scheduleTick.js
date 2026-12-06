const path = require('node:path');
const projectRoot = path.resolve(__dirname, '../..');
require('dotenv').config({ path: path.join(projectRoot, '.env') });
process.chdir(projectRoot);

async function main() {
  const schedules = require('../services/scheduleService');
  const scheduler = require('../services/scheduler');
  await schedules.ready;
  for (const group of ['api_sources', 'browser_scraper']) {
    const due = await schedules.isDue(group);
    if (!due.due) {
      console.log(`${group}: skipped (${due.reason})`);
      continue;
    }
    console.log(`${group}: starting scheduled scan`);
    if (group === 'api_sources') await scheduler.run(false);
    else await scheduler.runBrowser(false);
  }
}

main().catch(error => {
  console.error('Schedule tick failed:', error.message);
  process.exitCode = 1;
});
