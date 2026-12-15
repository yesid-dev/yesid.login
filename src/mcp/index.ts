/**
 * Remote MCP gateway: `/<slug>/mcp` lets a Member's AI app read, and if allowed change, that Site's Content files, with
 * no code per Site. An OAuth 2.1 authorization server on this origin (PKCE, resource indicators, dynamic registration,
 * client ID metadata documents, rotating refresh tokens) issues the access, after the Member signs in and consents in
 * the sign-in app. The Member's eligibility and the Site are checked again on every call.
 *
 * - `mcpRoute` answers its own paths (`/.well-known/oauth-*`, `/oauth/*`, `/auth/connections*`, `/<slug>/mcp`) and
 *   returns undefined for every other path.
 * - `mcpRetentionStatements` joins the daily retention batch.
 */
import { MAX_GRANT_SECONDS } from './internal/grants.ts';

export { route as mcpRoute, type ResolveMember } from './internal/routes.ts';
export { SCOPE_READ, SCOPE_WRITE } from './internal/metadata.ts';

const DEAD_ROW_SECONDS = 7 * 24 * 60 * 60;

/**
 * Expired codes; tokens expired or revoked more than seven days ago (a rotated refresh token stays until then, so its
 * replay still revokes its grant); grants revoked, or past their 180 days, that long ago, or left without tokens (their
 * tokens go with them); and expired apps no grant names.
 */
export function mcpRetentionStatements(db: D1Database, now: string) {
  return [
    db.prepare('DELETE FROM mcp_code WHERE expires_at <= unixepoch(?)').bind(now),
    db.prepare('DELETE FROM mcp_token WHERE expires_at <= unixepoch(?1) - ?2 OR revoked_at <= unixepoch(?1) - ?2').bind(now, DEAD_ROW_SECONDS),
    db.prepare(`DELETE FROM mcp_grant WHERE revoked_at <= unixepoch(?1) - ?2 OR created_at + ?3 <= unixepoch(?1) - ?2
      OR NOT EXISTS (SELECT 1 FROM mcp_token t WHERE t.grant_id = mcp_grant.id)`).bind(now, DEAD_ROW_SECONDS, MAX_GRANT_SECONDS),
    db.prepare(`DELETE FROM mcp_client WHERE expires_at <= unixepoch(?)
      AND NOT EXISTS (SELECT 1 FROM mcp_grant g WHERE g.client_id = mcp_client.client_id)
      AND NOT EXISTS (SELECT 1 FROM mcp_code c WHERE c.client_id = mcp_client.client_id)`).bind(now)
  ];
}
