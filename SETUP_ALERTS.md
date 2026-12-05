# Job Alert Gmail Setup

1. Create a Gmail label named `job-alerts`.
2. Create one Gmail filter that automatically labels matching job-alert emails:
   `from:(naukri.com OR instahyre.com OR wellfound.com OR cutshort.io OR linkedin.com OR indeed.com OR foundit.in OR hirist.tech)`.
3. Create saved searches on LinkedIn, Naukri, Instahyre, Cutshort, Indeed India, Foundit, Hirist and Wellfound for the exact role/location combinations in `config/profile.json`.
4. Set daily email alerts and apply the same label to the alert emails.
5. Create a Google Cloud OAuth desktop app and enable Gmail API with read-only scope `https://www.googleapis.com/auth/gmail.readonly`.
6. Store `GMAIL_CLIENT_ID`, `GMAIL_CLIENT_SECRET` and `GMAIL_REFRESH_TOKEN` in `.env` or GitHub Secrets. Never commit credentials.
