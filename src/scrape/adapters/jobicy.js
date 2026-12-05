module.exports = { siteId: 'jobicy', fetch: keyword => require('./publicFeeds').fetch('jobicy', keyword, 'Remote Worldwide') };
