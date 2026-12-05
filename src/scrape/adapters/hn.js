module.exports = { siteId: 'hn', fetch: keyword => require('./publicFeeds').fetch('hn', keyword, 'Worldwide') };
