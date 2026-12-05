module.exports = { siteId: 'remoteok', fetch: keyword => require('./publicFeeds').fetch('remoteok', keyword, 'Remote Worldwide') };
