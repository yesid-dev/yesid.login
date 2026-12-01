import { deliverMail } from './alerts.ts';
import type { Env } from './env.ts';
import { ownerNoticeEmail } from './email.ts';

const NOTICES = 'SELECT site_slug, user_id FROM invitation_notice';

/** A notice stays until the mail provider accepts it. The stable key stops concurrent or repeated sends arriving twice. */
export async function confirmInvitations(env: Env, id: string): Promise<void> {
  await sendNotices(env, `${NOTICES} WHERE user_id = ?`, id);
}

/** Tries again whatever an earlier send could not deliver, when an Owner next opens People. */
export async function retryNotices(env: Env, slug: string): Promise<void> {
  await sendNotices(env, `${NOTICES} WHERE site_slug = ?`, slug);
}

async function sendNotices(env: Env, query: string, value: string): Promise<void> {
  try {
    const notices = await env.DB.prepare(query).bind(value).all<{ site_slug: string; user_id: string }>();
    for (const { site_slug: slug, user_id: id } of notices.results) {
      if (await notifyOwners(env, slug, id)) {
        await env.DB.prepare('DELETE FROM invitation_notice WHERE site_slug = ? AND user_id = ?').bind(slug, id).run();
      }
    }
  } catch { console.error('Invitation notification unavailable'); }
}

async function notifyOwners(env: Env, slug: string, id: string): Promise<boolean> {
  const rows = await env.DB.prepare(`SELECT o.id AS owner, o.email AS recipient, u.email, s.label FROM membership m
    JOIN user o ON o.id = m.user_id JOIN site s ON s.slug = m.site_slug JOIN user u ON u.id = ?
    WHERE m.site_slug = ? AND m.role = 'owner'`).bind(id, slug).all<{ owner: string; recipient: string; email: string; label: string }>();
  let accepted = true;
  for (const row of rows.results) {
    const sent = await deliverMail(env, { to: row.recipient, ...ownerNoticeEmail(row.email, row.label, slug) }, {
      label: 'Invitation notification',
      alertKind: 'owner-notice',
      idempotencyKey: `invite-${slug}-${id}-${row.owner}`
    });
    if (!sent) accepted = false;
  }
  return accepted;
}
