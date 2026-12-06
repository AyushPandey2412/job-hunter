const path = require('node:path');
const { spawn } = require('node:child_process');
const config = require('../config');
const coordinator = require('../scrapers');
const schedules = require('./scheduleService');

class Scheduler {
  constructor() {
    this.state = { running: false, lastStartedAt: null, lastCompletedAt: null, nextRunAt: null, error: null };
    this.timer = null;
    this.groupRunning = new Set();
    this.onComplete = () => {};
  }

  status() {
    return { ...this.state, intervalMinutes: config.pollIntervalMinutes };
  }

  isRunning(group) {
    return group ? this.groupRunning.has(group) : this.groupRunning.size > 0;
  }

  runningGroups() {
    return [...this.groupRunning];
  }

  async run(force = true) {
    if (this.groupRunning.has('api_sources')) return { status: 'already_running' };
    this.groupRunning.add('api_sources');
    this.state.running = true;
    this.state.lastStartedAt = new Date().toISOString();
    this.state.error = null;
    try {
      const result = await schedules.run('api_sources', schedule => coordinator.runCycle({ tiers: schedule.tiers }), { force });
      if (result.status === 'skipped') return result;
      this.state.lastCompletedAt = new Date().toISOString();
      this.onComplete(result);
      return result;
    } catch (error) {
      this.state.error = error.message;
      throw error;
    } finally {
      coordinator.isPolling = false;
      this.groupRunning.delete('api_sources');
      this.state.running = false;
    }
  }

  async runBrowser(force = false) {
    if (this.groupRunning.has('browser_scraper')) return { status: 'already_running' };
    this.groupRunning.add('browser_scraper');
    try {
      return await schedules.run('browser_scraper', schedule => new Promise((resolve, reject) => {
        const script = path.resolve(__dirname, '../scrape/run.js');
        const child = spawn(process.execPath, [script, `--tiers=${schedule.tiers.join(',')}`], {
          cwd: path.resolve(__dirname, '../..'),
          env: process.env,
          stdio: ['ignore', 'pipe', 'pipe']
        });
        child.stdout.pipe(process.stdout);
        child.stderr.pipe(process.stderr);
        child.once('error', reject);
        child.once('close', code => code === 0
          ? resolve({ status: 'complete' })
          : reject(new Error(`Browser scraper exited with code ${code}`)));
      }), { force });
    } finally {
      this.groupRunning.delete('browser_scraper');
    }
  }

  async tick() {
    for (const group of ['api_sources', 'browser_scraper']) {
      const due = await schedules.isDue(group);
      if (!due.due || this.groupRunning.has(group)) continue;
      const run = group === 'api_sources' ? this.run(false) : this.runBrowser(false);
      run.catch(error => console.error(`Scheduled ${group} scan failed:`, error.message));
    }
    this.state.nextRunAt = new Date(Date.now() + 30000).toISOString();
  }

  reschedule() {
    clearInterval(this.timer);
    this.state.nextRunAt = new Date(Date.now() + 30000).toISOString();
    this.timer = setInterval(() => {
      this.tick().catch(error => console.error('Schedule tick failed:', error.message));
    }, 30000);
  }

  start() {
    this.reschedule();
    this.tick().catch(error => console.error('Initial schedule check failed:', error.message));
  }

  stop() {
    clearInterval(this.timer);
    this.timer = null;
    this.state.nextRunAt = null;
  }
}

module.exports = new Scheduler();
