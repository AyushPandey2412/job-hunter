const fs = require('node:fs/promises');
const path = require('node:path');
const { markdownReport } = require('./run');

async function main() {
  const file = path.resolve(process.env.SCRAPE_OUTPUT_DIR || 'scrape-output', 'last-report.json');
  let report;
  try { report = JSON.parse(await fs.readFile(file, 'utf8')); }
  catch (error) {
    if (error.code === 'ENOENT') throw new Error('No scrape report found. Run `npm run scrape` first.');
    throw error;
  }
  console.log(markdownReport(report));
}

if (require.main === module) {
  main().catch(error => { console.error(`[scrape:report] ${error.message}`); process.exitCode = 1; });
}

module.exports = { main };
