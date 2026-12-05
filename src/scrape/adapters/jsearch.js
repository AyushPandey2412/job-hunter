module.exports = { siteId: 'jsearch', fetch: (keyword, location) => require('./publicFeeds').fetch('jsearch', keyword, location) };
