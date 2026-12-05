# Future Apply Plan

The current system is search-only. A future apply step may read only jobs with a persisted score of 75 or higher after the user approves each job individually.

Screening answers must be explicit:
- Notice period: 7 days
- Current CTC: 3 LPA
- Expected CTC: 5-6 LPA, adjusted only to a company's stated salary range
- Location: Mumbai, Navi Mumbai, Thane or India-remote with explicit India eligibility
- Never invent skills or experience

Store approvals and snapshots in `apply_queue`; never auto-submit. The queue status fields are `queued`, `approved`, `applied`, and `failed`. CAPTCHA, OTP, login and portal terms require a manual stop.
