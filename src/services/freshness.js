const profile = require('../../config/profile.json');

const tiers = profile.freshness?.tiers || [
  { name: '24h', hours: 24 },
  { name: '3d', hours: 72 },
  { name: '7d', hours: profile.freshnessDays * 24 }
];

function parsePostedDate(value, now = Date.now()) {
  if (!value) return null;
  const text = String(value).trim();
  if (/^(?:just now|moments? ago|today|less than a minute ago)$/i.test(text)) return new Date(now).toISOString();
  if (/^yesterday$/i.test(text)) return new Date(now - 86400000).toISOString();

  const relative = text.match(/(\d+)\+?\s*(minutes?|mins?|m|hours?|hrs?|h|days?|d|weeks?|w|months?|mos?|mo|years?|yrs?|y)\s*(?:ago)?/i);
  if (relative) {
    const unit = relative[2].toLowerCase();
    const units = {
      minute: 60000, minutes: 60000, min: 60000, mins: 60000, m: 60000,
      hour: 3600000, hours: 3600000, hr: 3600000, hrs: 3600000, h: 3600000,
      day: 86400000, days: 86400000, d: 86400000,
      week: 604800000, weeks: 604800000, w: 604800000,
      month: 2592000000, months: 2592000000, mo: 2592000000, mos: 2592000000,
      year: 31536000000, years: 31536000000, yr: 31536000000, yrs: 31536000000, y: 31536000000
    };
    return new Date(now - Number(relative[1]) * units[unit]).toISOString();
  }
  const parsed = new Date(text);
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
}

function freshnessBucket(value, now = Date.now()) {
  const posted = parsePostedDate(value, now);
  if (!posted) return null;
  const ageHours = Math.max(0, (now - Date.parse(posted)) / 3600000);
  return tiers.find(tier => ageHours <= tier.hours)?.name || 'expired';
}

function freshnessOrder(bucket) {
  const index = tiers.findIndex(tier => tier.name === bucket);
  return index < 0 ? tiers.length : index;
}

function compareFreshnessAndScore(left, right) {
  const bucketDifference = freshnessOrder(left.freshnessBucket) - freshnessOrder(right.freshnessBucket);
  if (bucketDifference) return bucketDifference;
  const scoreDifference = (right.score || 0) - (left.score || 0);
  if (scoreDifference) return scoreDifference;
  return (Date.parse(right.postedDate || right.firstSeenAt || 0) || 0) -
    (Date.parse(left.postedDate || left.firstSeenAt || 0) || 0);
}

module.exports = { tiers, parsePostedDate, freshnessBucket, freshnessOrder, compareFreshnessAndScore };
