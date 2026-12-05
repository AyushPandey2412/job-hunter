const express = require('express');
const cors = require('cors');
const path = require('path');
const apiRoutes = require('./routes/api');

const app = express();

// Protect personal settings and application data on a public deployment.
app.use((req, res, next) => {
  const expectedUser = process.env.DASHBOARD_USER || '';
  const expectedPassword = process.env.DASHBOARD_PASSWORD || process.env.APP_PASSWORD || '';
  if (!process.env.VERCEL && !expectedUser && !expectedPassword) return next();
  const authorization = req.headers.authorization || '';
  const encoded = authorization.match(/^Basic\s+(.+)$/i)?.[1] || '';
  const decoded = Buffer.from(encoded, 'base64').toString('utf8');
  const separator = decoded.indexOf(':');
  const suppliedUser = separator < 0 ? '' : decoded.slice(0, separator);
  const suppliedPassword = separator < 0 ? '' : decoded.slice(separator + 1);
  const crypto = require('crypto');
  const userMatches = !expectedUser || suppliedUser === expectedUser;
  const suppliedBytes = Buffer.from(suppliedPassword);
  const expectedBytes = Buffer.from(expectedPassword);
  const passwordMatches = expectedBytes.length > 0 && suppliedBytes.length === expectedBytes.length &&
    crypto.timingSafeEqual(suppliedBytes, expectedBytes);
  if (!userMatches || !passwordMatches) {
    res.setHeader('WWW-Authenticate', 'Basic realm="Job Hunter"');
    return res.status(401).send('Sign in to Job Hunter');
  }
  next();
});
app.use(express.json());
app.use('/api', (req,res,next) => {
  if (['GET','HEAD','OPTIONS'].includes(req.method) || !req.headers.origin) return next();
  try { if (new URL(req.headers.origin).host === req.headers.host) return next(); } catch {}
  res.status(403).json({ success:false, error:'Cross-site requests are not allowed' });
});

// API endpoints
app.use('/api', apiRoutes);

// Static Web Dashboard files
app.use(express.static(path.resolve(__dirname, '../../public')));

// Fallback to index.html for SPA
app.get('*', (req, res) => {
  res.sendFile(path.resolve(__dirname, '../../public/index.html'));
});

module.exports = app;
