import type { Env } from '../../env.ts';
import type { Member } from '../../relay/index.ts';

export type SessionMember = Member & { sessionId?: string; siteSlug?: string | null };
export type SessionLookup = (request: Request, env: Env, ctx: ExecutionContext) => Promise<SessionMember | undefined>;
export interface SecurityMember { id: string; email: string; sessionId: string; siteSlug: string }

export interface SessionAuth {
  api: {
    getSession(input: { headers: Headers }): Promise<{
      session: { id: string };
      user: { id: string; name: string; email: string };
    } | null>;
  };
}

export interface SmsAuth {
  api: {
    signInSms(input: { body: { phone: string; code: string }; headers: Headers; returnHeaders: true }): Promise<{
      headers: Headers;
      response: { user?: { id?: string } } | null;
    }>;
  };
}
