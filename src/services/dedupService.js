const crypto = require('crypto');
const dbService = require('../db/database');

class DedupService {
  constructor() {
    this.memoryCache = new Set();
    this.storedFingerprints = null;
  }

  /**
   * Generates a unique SHA-256 hash for a job
   */
  generateFingerprint(company, title, location, url) {
    const normalize = value => (value || '').toLowerCase().replace(/\b(navi mumbai|greater mumbai)\b/g, 'mumbai').replace(/[^a-z0-9]+/g, ' ').trim();
    const raw = `${normalize(company)}:${normalize(title)}:${normalize(location)}`;
    return crypto.createHash('sha256').update(raw).digest('hex');
  }

  /**
   * Checks if job has already been seen and stored
   */
  async isDuplicate(fingerprint) {
    if (this.memoryCache.has(fingerprint)) {
      return true;
    }
    const existsInDb = this.storedFingerprints ? this.storedFingerprints.has(fingerprint) : await dbService.hasJob(fingerprint);
    if (existsInDb) {
      this.memoryCache.add(fingerprint);
      return true;
    }
    return false;
  }

  /**
   * Marks job as seen
   */
  preload(fingerprints) {
    this.storedFingerprints = new Set(fingerprints);
    this.memoryCache.clear();
  }

  markStored(fingerprint) {
    this.storedFingerprints?.add(fingerprint);
    this.markSeen(fingerprint);
  }

  markSeen(fingerprint) {
    this.memoryCache.add(fingerprint);
  }
}

module.exports = new DedupService();
