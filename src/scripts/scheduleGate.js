require('dotenv').config();
const scheduleService = require('../services/scheduleService');

async function main() {
  const force = process.env.SCAN_FORCE === 'true' || process.env.FORCE_SCAN === 'true';
  const result = await scheduleService.isDue('api_sources', { force });
  const output = `run=${result.due ? 'true' : 'false'}\nreason=${result.reason}\n`;
  if (process.env.GITHUB_OUTPUT) {
    require('node:fs').appendFileSync(process.env.GITHUB_OUTPUT, output);
  }
  console.log(`Schedule gate: ${result.due ? 'run' : 'skip'} (${result.reason})`);
  if (!result.due) process.exitCode = 0;
}

main().catch(error => {
  console.error('Schedule gate failed:', error.message);
  process.exitCode = 1;
});
