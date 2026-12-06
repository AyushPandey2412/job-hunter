require('dotenv').config();
if (process.env.GITHUB_ACTIONS && (!process.env.TURSO_DATABASE_URL || !process.env.TURSO_AUTH_TOKEN)) throw new Error('Hosted database secrets are required for scheduled scans');
const preferences = require('../services/preferences');
const scraperCoordinator = require('./index');
const scheduleService = require('../services/scheduleService');

async function main() {
  await preferences.ready;
  console.log('⚡ Running Manual One-Shot ATS Scan...');
  const cloud = process.env.GITHUB_ACTIONS ? require('../services/cloudScanState') : null;
  const state = { lastStartedAt: new Date().toISOString(), error: null };
  if (cloud) await cloud.save(state);
  let result;
  try {
    result = await scheduleService.run('api_sources', schedule => scraperCoordinator.runCycle({ tiers: schedule.tiers }), {
      force: !process.env.GITHUB_ACTIONS || process.env.SCAN_FORCE === 'true'
    });
    if (result.status === 'skipped') {
      console.log(`Scan skipped by schedule gate: ${result.reason}`);
      process.exit(0);
      return;
    }
    if (cloud) await cloud.save({ ...state, lastCompletedAt: new Date().toISOString(), newJobsFound: result.newJobsFound });
  } catch (error) {
    if (cloud) await cloud.save({ ...state, lastCompletedAt: new Date().toISOString(), error: 'Scan failed; check GitHub Actions logs' });
    throw error;
  }
  console.log('Scan complete:', { status: result.status, newJobsFound: result.newJobsFound });
  process.exit(0);
}

main().catch(error => { console.error(error.message); process.exitCode = 1; });
