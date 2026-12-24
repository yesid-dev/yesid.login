import { deliverMail, emailLanguage, securityNoticeEmail, type SecurityNotice } from '../../mail/index.ts';
import type { Env } from '../../env.ts';

/** Tells the person's current address about a new way in, or one fewer step, at once and in the language they are using. */
export const sendSecurityNotice = (request: Request, env: Env, ctx: ExecutionContext, email: string, notice: SecurityNotice): void =>
  ctx.waitUntil(deliverMail(env, { to: email, ...securityNoticeEmail(notice, emailLanguage(request.headers.get('X-Login-Language'))) },
    { label: 'Security notice', alertKind: 'security-notice' }));
