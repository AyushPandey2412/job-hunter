require('dotenv').config();

const checks = [
  ['RAPIDAPI_KEY', 'JSearch'],
  ['ADZUNA_APP_ID', 'Adzuna'],
  ['ADZUNA_APP_KEY', 'Adzuna'],
  ['TURSO_DATABASE_URL', 'Turso'],
  ['TURSO_AUTH_TOKEN', 'Turso'],
  ['GMAIL_CLIENT_ID', 'Gmail alerts'],
  ['GMAIL_CLIENT_SECRET', 'Gmail alerts'],
  ['GMAIL_REFRESH_TOKEN', 'Gmail alerts'],
  ['DISCORD_WEBHOOK_URL', 'Discord digest'],
  ['DASHBOARD_USER', 'Dashboard Basic Auth'],
  ['DASHBOARD_PASSWORD', 'Dashboard Basic Auth']
];

const configured = new Map();
for (const [name] of checks) {
  const isSet = Boolean(String(process.env[name] || '').trim());
  configured.set(name, isSet);
  console.log(`${name}: ${isSet ? 'SET' : 'MISSING'}`);
}

const missing = (names) => names.some(name => !configured.get(name));
if (missing(['RAPIDAPI_KEY'])) console.log('JSearch skipped: RAPIDAPI_KEY missing');
if (missing(['ADZUNA_APP_ID', 'ADZUNA_APP_KEY'])) console.log('Adzuna skipped: ADZUNA_APP_ID or ADZUNA_APP_KEY missing');
if (missing(['TURSO_DATABASE_URL', 'TURSO_AUTH_TOKEN'])) console.log('Turso not configured: local SQLite will be used outside hosted deployments');
if (missing(['GMAIL_CLIENT_ID', 'GMAIL_CLIENT_SECRET', 'GMAIL_REFRESH_TOKEN'])) console.log('Gmail alerts skipped: Gmail OAuth credentials missing');
if (missing(['DISCORD_WEBHOOK_URL'])) console.log('Discord digest skipped: DISCORD_WEBHOOK_URL missing');
if (process.env.VERCEL && missing(['DASHBOARD_USER', 'DASHBOARD_PASSWORD'])) {
  console.log('Dashboard warning: set DASHBOARD_USER and DASHBOARD_PASSWORD for hosted Basic Auth');
} else if (missing(['DASHBOARD_USER', 'DASHBOARD_PASSWORD']) && !process.env.APP_PASSWORD) {
  console.log('Dashboard warning: no Basic Auth configured for local use');
}
