/**
 * Stateless MCP Streamable HTTP: one JSON-RPC 2.0 request per POST, answered with one `application/json` body (no SSE
 * stream, no session). Negotiates the protocol version, bounds the body, refuses batches (removed in `2025-06-18`),
 * answers notifications and client responses with 202, and dispatches `initialize`, `ping` and `tools/*`.
 */
import { readBounded } from './secrets.ts';

export const PROTOCOL_VERSIONS = ['2025-06-18', '2025-03-26'] as const;
const MAX_BODY_BYTES = 512 * 1024;
const SERVER_INFO = { name: 'login.yesid.dev', version: '1.0.0' };

const PARSE_ERROR = -32700, INVALID_REQUEST = -32600, METHOD_NOT_FOUND = -32601, INVALID_PARAMS = -32602, INTERNAL_ERROR = -32603;
/** Server-defined: the bearer token is missing or no longer valid. */
const UNAUTHORIZED = -32001;
/** Server-defined: the token lacks the scope a tool needs. */
const FORBIDDEN = -32003;
/** Server-defined: the caller spent its request budget. */
const RATE_LIMITED = -32029;

type Id = string | number;
export interface ToolListing { name: string; title: string; description: string; inputSchema: Record<string, unknown>; annotations: Record<string, unknown> }
export interface ToolResult { content: { type: 'text'; text: string }[]; structuredContent?: Record<string, unknown>; isError?: true }
export type CallAnswer = { kind: 'result'; result: ToolResult } | { kind: 'unknown_tool' } | { kind: 'forbidden'; challenge: string };
export interface Endpoint { instructions: string; listTools(): ToolListing[]; callTool(name: string, args: unknown): Promise<CallAnswer> }

export const CORS_HEADERS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Authorization, Content-Type, Accept, MCP-Protocol-Version, Mcp-Session-Id',
  'Access-Control-Expose-Headers': 'WWW-Authenticate, Mcp-Session-Id',
  'Access-Control-Max-Age': '600'
};

const reply = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...CORS_HEADERS, ...headers } });
const rpcError = (id: Id | null, code: number, message: string, status = 200, headers: Record<string, string> = {}) =>
  reply({ jsonrpc: '2.0', id, error: { code, message } }, status, headers);
const rpcResult = (id: Id, result: unknown) => reply({ jsonrpc: '2.0', id, result });

/** Only POST carries messages: this server opens no stream and keeps no session. */
export const rejectNonPost = (request: Request): Response | undefined => request.method === 'POST' ? undefined
  : rpcError(null, INVALID_REQUEST, 'Method not allowed: send JSON-RPC messages by POST.', 405, { Allow: 'POST, OPTIONS' });
export const unauthorized = (challenge: string) => rpcError(null, UNAUTHORIZED, 'Unauthorized: connect this app to the Site first.', 401, { 'WWW-Authenticate': challenge });
export const rateLimited = () => rpcError(null, RATE_LIMITED, 'Too many requests: try again later.', 429, { 'Retry-After': '60' });
export const notFound = () => rpcError(null, INVALID_REQUEST, 'Not found.', 404);

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const isId = (value: unknown): value is Id => typeof value === 'string' || (typeof value === 'number' && Number.isFinite(value));

async function dispatch(endpoint: Endpoint, id: Id, method: string, params: Record<string, unknown>): Promise<Response> {
  switch (method) {
    case 'initialize': {
      const requested = params.protocolVersion;
      const protocolVersion = typeof requested === 'string' && (PROTOCOL_VERSIONS as readonly string[]).includes(requested) ? requested : PROTOCOL_VERSIONS[0];
      return rpcResult(id, { protocolVersion, capabilities: { tools: {} }, serverInfo: SERVER_INFO, instructions: endpoint.instructions });
    }
    case 'ping': return rpcResult(id, {});
    case 'tools/list': return rpcResult(id, { tools: endpoint.listTools() });
    case 'tools/call': {
      if (typeof params.name !== 'string') return rpcError(id, INVALID_PARAMS, 'Invalid params: name is required.');
      const answer = await endpoint.callTool(params.name, params.arguments ?? {});
      if (answer.kind === 'unknown_tool') return rpcError(id, INVALID_PARAMS, `Unknown tool: ${params.name.slice(0, 80)}`);
      if (answer.kind === 'forbidden') return rpcError(id, FORBIDDEN, 'Forbidden: this tool needs content:write.', 403, { 'WWW-Authenticate': answer.challenge });
      return rpcResult(id, answer.result);
    }
    default: return rpcError(id, METHOD_NOT_FOUND, `Method not found: ${method.slice(0, 80)}`);
  }
}

export async function serve(request: Request, endpoint: Endpoint): Promise<Response> {
  if (!(request.headers.get('content-type') ?? '').toLowerCase().includes('application/json')) return rpcError(null, INVALID_REQUEST, 'Content-Type must be application/json.', 415);
  const text = await readBounded(request, MAX_BODY_BYTES);
  if (text === null) return rpcError(null, INVALID_REQUEST, 'Request body too large.', 413);
  let message: unknown;
  try { message = JSON.parse(text); } catch { return rpcError(null, PARSE_ERROR, 'Parse error: the body is not JSON.', 400); }
  if (Array.isArray(message)) return rpcError(null, INVALID_REQUEST, 'Batches are not supported: send one message.', 400);
  if (!isRecord(message) || message.jsonrpc !== '2.0') return rpcError(null, INVALID_REQUEST, 'Invalid request: not a JSON-RPC 2.0 message.', 400);
  const version = request.headers.get('mcp-protocol-version');
  if (version !== null && message.method !== 'initialize' && !(PROTOCOL_VERSIONS as readonly string[]).includes(version)) return rpcError(null, INVALID_REQUEST, 'Unsupported MCP-Protocol-Version.', 400);
  const hasId = 'id' in message;
  if (typeof message.method !== 'string') {
    // A response to a server request (this server sends none): accepted and ignored.
    return hasId && ('result' in message || 'error' in message) ? new Response(null, { status: 202, headers: CORS_HEADERS }) : rpcError(null, INVALID_REQUEST, 'Invalid request: method is required.', 400);
  }
  if (!hasId) return new Response(null, { status: 202, headers: CORS_HEADERS });
  if (!isId(message.id)) return rpcError(null, INVALID_REQUEST, 'Invalid request: id must be a string or number.', 400);
  if (message.params !== undefined && !isRecord(message.params)) return rpcError(message.id, INVALID_PARAMS, 'Invalid params: params must be an object.');
  try { return await dispatch(endpoint, message.id, message.method, (message.params as Record<string, unknown> | undefined) ?? {}); }
  catch (error) {
    console.error('MCP call failed', error instanceof Error ? error.name : 'unknown');
    return rpcError(message.id, INTERNAL_ERROR, 'Internal error.');
  }
}
