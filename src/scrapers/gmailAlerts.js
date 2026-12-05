const axios = require('axios');
const cheerio = require('cheerio');

async function getAccessToken() {
  const refreshToken = process.env.GMAIL_REFRESH_TOKEN;
  if (!refreshToken || !process.env.GMAIL_CLIENT_ID || !process.env.GMAIL_CLIENT_SECRET) return null;
  const response = await axios.post('https://oauth2.googleapis.com/token', new URLSearchParams({
    client_id: process.env.GMAIL_CLIENT_ID,
    client_secret: process.env.GMAIL_CLIENT_SECRET,
    refresh_token: refreshToken,
    grant_type: 'refresh_token'
  }));
  return response.data.access_token;
}

function decodeBody(payload) {
  const part = payload?.parts?.find(item => item.mimeType === 'text/plain') ||
    payload?.parts?.find(item => item.mimeType === 'text/html') || payload;
  if (!part?.body?.data) return '';
  return Buffer.from(part.body.data, 'base64').toString('utf8');
}

function parseMessage(subject, body, source) {
  const text = cheerio.load(body.replace(/<[^>]+>/g, '\n')).text().replace(/[ \t]+\n/g, '\n');
  const heading = body.match(/<(?:h1|h2)[^>]*>([\s\S]*?)<\/(?:h1|h2)>/i)?.[1]?.replace(/<[^>]+>/g, '').trim();
  const headingMatch = heading?.match(/^(.+?)\s+(?:at|@)\s+(.+)$/i);
  const subjectTitle = subject
    .replace(/^(naukri|linkedin|indeed|foundit|hirist|instahyre|wellfound|cutshort)[^:]*[:-]\s*/i, '')
    .replace(/^(job alert|jobs? for you|new jobs?|[\W]+)\s*/i, '')
    .split(/ at | @ |\|/)[0]
    .trim();
  const title = headingMatch?.[1] || subjectTitle;
  const company = (headingMatch?.[2] ||
    text.match(/(?:at|company)[: ]+([A-Za-z0-9 .&'-]{2,60})/i)?.[1] || 'Unknown').trim();
  const location = (text.match(/(?:location|place)[: ]+([A-Za-z0-9 ,\/-]{2,80})/i)?.[1] || 'India').trim();
  const salary = (text.match(/(?:salary|ctc)[: ]+([₹A-Za-z0-9 .,+/\\-]{2,30})/i)?.[1] || '').trim();
  const link = (body.match(/https?:\/\/[^"'<>\s]+/) || [])[0] || '';
  return title && link ? { title, company, location, salary, snippet: text.slice(0, 600), url: link, source, detailsComplete: true } : null;
}

module.exports = {
  parseMessage,
  async fetchJobs() {
    const token = await getAccessToken();
    if (!token) return { modified: true, jobs: [], warnings: ['Gmail alert credentials not configured'] };
    try {
      const headers = { Authorization: `Bearer ${token}` };
      const list = await axios.get('https://gmail.googleapis.com/gmail/v1/users/me/messages', {
        headers, params: { q: 'label:job-alerts newer_than:7d', maxResults: 100 }
      });
      const jobs = [];
      for (const item of list.data.messages || []) {
        const msg = await axios.get(`https://gmail.googleapis.com/gmail/v1/users/me/messages/${item.id}`, {
          headers, params: { format: 'full' }
        });
        const subject = msg.data.payload?.headers?.find(header => header.name.toLowerCase() === 'subject')?.value || '';
        const body = decodeBody(msg.data.payload);
        const source = /naukri/i.test(subject + body) ? 'Naukri' :
          /instahyre/i.test(subject + body) ? 'Instahyre' :
          /wellfound/i.test(subject + body) ? 'Wellfound' :
          /cutshort/i.test(subject + body) ? 'Cutshort' :
          /indeed/i.test(subject + body) ? 'Indeed' :
          /foundit/i.test(subject + body) ? 'Foundit' :
          /hirist/i.test(subject + body) ? 'Hirist' : 'LinkedIn';
        const job = parseMessage(subject, body, source);
        if (job) jobs.push(job);
      }
      return { modified: true, jobs };
    } catch (error) {
      return { modified: false, jobs: [], warnings: [error.response?.statusText || error.message] };
    }
  }
};
