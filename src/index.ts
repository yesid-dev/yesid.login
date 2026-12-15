import { CODE_FLOOR_MS, type SessionLookup } from './auth/index.ts';
import type { Env } from './env.ts';
import { SECURITY_HEADERS } from './pages/index.ts';
import { denied } from './responses.ts';
import { scheduled } from './retention.ts';
import { routeRequest } from './router.ts';

const PRODUCTION_HOST = 'login.yesid.dev';

/** Decided by the address, not a setting: staging and local copies ask crawlers to keep out. */
function indexing(url: URL, response: Response): Response {
  if (url.hostname === PRODUCTION_HOST) return response;
  const copy = new Response(response.body, response); copy.headers.set('X-Robots-Tag', 'noindex, nofollow');
  return copy;
}

/** Dependency injection for tests, with no environment-controlled bypass. */
export const createHandler = (lookup?: SessionLookup, options?: { codeFloorMs?: number }) => {
  const floor = options?.codeFloorMs ?? CODE_FLOOR_MS;
  return async (request: Request, env: Env, ctx: ExecutionContext): Promise<Response> => {
    const url = new URL(request.url);
    let response: Response;
    try {
      if (url.protocol === 'http:' && !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) {
        const httpsUrl = new URL(url); httpsUrl.protocol = 'https:';
        response = request.method === 'GET' || request.method === 'HEAD' ? Response.redirect(httpsUrl.href, 301) : denied('HTTPS required', 403);
      } else response = await routeRequest(request, url, env, ctx, lookup, floor);
    } catch (error) {
      // Only the error's kind: a message can carry an address or a path.
      console.error('Request failed', error instanceof Error ? error.name : 'unknown');
      response = denied('Service temporarily unavailable', 502);
    }
    const copy = new Response(response.body, response);
    for (const [name, value] of Object.entries(SECURITY_HEADERS)) {
      if (name === 'Strict-Transport-Security' || name === 'Permissions-Policy' || !copy.headers.has(name)) copy.headers.set(name, value);
    }
    return indexing(url, copy);
  };
};

export default { fetch: createHandler(), scheduled } satisfies ExportedHandler<Env>;
