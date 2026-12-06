const fs = require('node:fs/promises');
const path = require('node:path');
const { StringDecoder } = require('node:string_decoder');

function tailLines(text, limit = 40) {
  const lines = String(text).split(/\r?\n/);
  if (lines[lines.length - 1] === '') lines.pop();
  return lines.slice(-limit).join('\n');
}

async function findLatestLog(directory) {
  let entries;
  try {
    entries = await fs.readdir(directory, { withFileTypes: true });
  } catch (error) {
    if (error.code === 'ENOENT') throw new Error(`No scrape log directory found at ${directory}. Start npm run scrape first.`);
    throw error;
  }

  const logs = entries.filter(entry => entry.isFile() && /^live-.+\.log$/i.test(entry.name));
  if (!logs.length) throw new Error(`No live scrape log found in ${directory}. Start npm run scrape first.`);

  const candidates = await Promise.all(logs.map(async entry => ({
    file: path.join(directory, entry.name),
    modifiedAt: (await fs.stat(path.join(directory, entry.name))).mtimeMs
  })));
  candidates.sort((left, right) => right.modifiedAt - left.modifiedAt);
  return candidates[0].file;
}

async function followLog(file) {
  const initial = await fs.readFile(file);
  const text = tailLines(initial.toString('utf8'));
  process.stdout.write(`Following ${path.relative(process.cwd(), file)} (Ctrl+C to stop)\n`);
  if (text) process.stdout.write(`${text}\n`);

  let offset = initial.length;
  let reading = false;
  const decoder = new StringDecoder('utf8');
  const interval = setInterval(async () => {
    if (reading) return;
    reading = true;
    try {
      const stats = await fs.stat(file);
      if (stats.size < offset) {
        offset = 0;
        decoder.end();
        process.stdout.write('\n[log file was truncated; continuing from the beginning]\n');
      }
      if (stats.size > offset) {
        const handle = await fs.open(file, 'r');
        try {
          const buffer = Buffer.alloc(stats.size - offset);
          const { bytesRead } = await handle.read(buffer, 0, buffer.length, offset);
          offset += bytesRead;
          process.stdout.write(decoder.write(buffer.subarray(0, bytesRead)));
        } finally {
          await handle.close();
        }
      }
    } catch (error) {
      console.error(`Unable to follow scrape log: ${error.message}`);
      clearInterval(interval);
      process.exitCode = 1;
    } finally {
      reading = false;
    }
  }, 500);

  const stop = () => {
    clearInterval(interval);
    process.stdout.write('\nStopped following the log. The scraper was not stopped.\n');
  };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
}

async function main() {
  const directory = path.resolve(process.env.SCRAPE_OUTPUT_DIR || 'scrape-output');
  const file = await findLatestLog(directory);
  await followLog(file);
}

if (require.main === module) {
  main().catch(error => {
    console.error(`[scrape:logs] ${error.message}`);
    process.exitCode = 1;
  });
}

module.exports = { findLatestLog, tailLines };
