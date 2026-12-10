const db = require('../db/database');
const { openBrowser } = require('../scrape/browser');

let busy = false;

function visibleText(page) {
  return page.locator('body').innerText().catch(() => '');
}

async function updateQueue(id, status, notes) {
  await db.db.prepare(`UPDATE apply_queue SET status=?,notes=?,updated_at=datetime('now') WHERE id=?`)
    .run(status, String(notes || '').slice(0, 1000), id);
}

async function setApplied(jobId) {
  await db.db.prepare("UPDATE jobs SET status='applied' WHERE id=?").run(jobId);
  await db.db.prepare(`INSERT INTO applications (job_id,apply_type,status)
    SELECT ?, 'auto_ats', 'submitted' WHERE NOT EXISTS (SELECT 1 FROM applications WHERE job_id=?)`)
    .run(jobId, jobId);
}

async function attempt(jobId, { browserContext } = {}) {
  if (busy) throw new Error('Another Easy Apply attempt is already running.');
  busy = true;
  let context;
  let page;
  let queueId;
  let submissionMayHaveOccurred = false;
  const ownsContext = !browserContext;
  try {
    await db.ready;
    if (process.env.VERCEL) throw new Error('Portal applications require the local Chrome profile.');
    const job = await db.db.prepare(`SELECT id,title,company_name,job_url,status,availability,source,description_snippet
      FROM jobs WHERE id=?`).get(jobId);
    if (!job) throw new Error('Job not found.');
    if (job.status === 'applied') return { status: 'already_applied', message: 'This job is already marked applied.' };
    if (job.status !== 'new') return { status: 'skipped', message: 'This job was already reviewed; automatic apply only handles new matches.' };
    const previousAttempt = await db.db.prepare('SELECT status FROM apply_queue WHERE job_id=? ORDER BY id DESC LIMIT 1').get(job.id);
    if (previousAttempt && ['running', 'submitted', 'uncertain'].includes(previousAttempt.status)) {
      return { status: 'skipped', message: previousAttempt.status === 'uncertain'
        ? 'A previous submission may have gone through. Check the portal before retrying.'
        : 'An application attempt is already recorded for this job.' };
    }
    if (job.availability === 'closed') return { status: 'skipped', message: 'The job is marked closed.' };
    let target;
    try { target = new URL(job.job_url); } catch { throw new Error('This listing has no valid application URL.'); }
    if (!['http:', 'https:'].includes(target.protocol) || target.username || target.password) {
      throw new Error('The application URL is not a safe web link.');
    }

    const queue = await db.db.prepare(`INSERT INTO apply_queue (job_id,status,notes) VALUES (?,'running',?)`)
      .run(job.id, `Attempting one-step application for ${job.company_name} — ${job.title}`);
    queueId = queue.lastInsertRowid;
    if (job.source === 'naukri' && String(job.description_snippet || '').trim().length < 200) {
      const message = 'Skipped: Naukri only provided a short preview, so the role requirements could not be checked safely.';
      await updateQueue(queueId, 'skipped', message);
      return { status: 'skipped', message };
    }
    context = browserContext || await openBrowser();
    page = await context.newPage();
    await page.goto(target.href, { waitUntil: 'domcontentloaded', timeout: 30000 });
    await page.waitForTimeout(1200);

    const initialText = await visibleText(page);
    if (/captcha|verify you are human|security check|unusual traffic/i.test(initialText)) {
      const message = 'Skipped: the portal requires human verification.';
      await updateQueue(queueId, 'skipped', message);
      return { status: 'skipped', message };
    }
    if (/sign in to continue|log in to continue|login to apply|sign in to apply/i.test(initialText)) {
      const message = 'Skipped: sign in to the portal with the scraper Chrome profile, then retry.';
      await updateQueue(queueId, 'skipped', message);
      return { status: 'skipped', message };
    }
    if (/successfully applied|application (?:has been )?submitted|thank you for applying/i.test(initialText)) {
      await setApplied(job.id);
      await updateQueue(queueId, 'submitted', 'The portal already confirms this application was submitted.');
      return { status: 'submitted', message: 'The portal confirms this application was submitted.' };
    }

    const applyButton = page.getByRole('button', { name: /^(?:easy apply|apply now|apply)$/i }).first();
    const applyLink = page.getByRole('link', { name: /^(?:easy apply|apply now|apply)$/i }).first();
    let clicked = false;
    if (await applyButton.count() && await applyButton.isVisible().catch(() => false)) {
      submissionMayHaveOccurred = true;
      await applyButton.click();
      clicked = true;
    } else if (await applyLink.count() && await applyLink.isVisible().catch(() => false)) {
      const href = await applyLink.getAttribute('href');
      if (href) {
        const linkUrl = new URL(href, page.url());
        if (linkUrl.hostname !== new URL(page.url()).hostname) {
          const message = 'Skipped: the portal sends applications to an external company site.';
          await updateQueue(queueId, 'skipped', message);
          return { status: 'skipped', message };
        }
      }
      submissionMayHaveOccurred = true;
      await applyLink.click();
      clicked = true;
    }
    if (!clicked) {
      const message = 'Skipped: no supported one-step Easy Apply action was found.';
      await updateQueue(queueId, 'skipped', message);
      return { status: 'skipped', message };
    }

    await page.waitForTimeout(1000);
    const dialog = page.getByRole('dialog').last();
    const hasDialog = await dialog.count().catch(() => 0) > 0;
    const scope = hasDialog ? dialog : page.locator('main').last();
    const formFields = scope.locator('input:not([type="hidden"]),textarea,select,[contenteditable="true"]');
    const fieldCount = await formFields.evaluateAll(fields => fields.filter(field => {
      const style = getComputedStyle(field);
      return style.display !== 'none' && style.visibility !== 'hidden' && field.getAttribute('aria-hidden') !== 'true';
    }).length).catch(() => 0);
    const applyText = hasDialog ? await dialog.innerText().catch(() => '') : await visibleText(page);
    if (fieldCount > 0 || /screening question|additional question|questionnaire|work authorization|salary expectation|cover letter|upload (?:a )?resume|attach (?:a )?resume/i.test(applyText)) {
      const message = 'Skipped: this application asks for fields, a resume upload, or screening questions.';
      await updateQueue(queueId, 'skipped', message);
      return { status: 'skipped', message };
    }
    if (new URL(page.url()).hostname !== target.hostname) {
      const message = 'Skipped: the application redirected to another site.';
      await updateQueue(queueId, 'skipped', message);
      return { status: 'skipped', message };
    }

    const submit = scope.getByRole('button', { name: /^(?:submit application|send application|submit|confirm application)$/i }).last();
    if (await submit.count() && await submit.isVisible().catch(() => false) && await submit.isEnabled().catch(() => false)) {
      submissionMayHaveOccurred = true;
      await submit.click();
      await page.waitForTimeout(1500);
    }
    const finalText = await visibleText(page);
    if (/successfully applied|application (?:has been )?submitted|thank you for applying|application sent/i.test(finalText)) {
      await setApplied(job.id);
      await updateQueue(queueId, 'submitted', 'The portal confirmed the application submission.');
      return { status: 'submitted', message: 'Application submitted successfully.' };
    }
    const message = submissionMayHaveOccurred
      ? 'The portal did not confirm the result. Check your portal applications before retrying.'
      : 'Skipped: the portal did not confirm a completed one-step submission.';
    await updateQueue(queueId, submissionMayHaveOccurred ? 'uncertain' : 'skipped', message);
    return { status: submissionMayHaveOccurred ? 'uncertain' : 'skipped', message };
  } catch (error) {
    if (queueId) await updateQueue(queueId, submissionMayHaveOccurred ? 'uncertain' : 'failed',
      submissionMayHaveOccurred ? 'Submission may have reached the portal. Check the portal before retrying.' : error.message);
    throw error;
  } finally {
    if (page) await page.close().catch(() => {});
    if (ownsContext && context) await context.close().catch(() => {});
    busy = false;
  }
}

module.exports = { attempt };
