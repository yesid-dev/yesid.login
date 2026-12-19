# Remote MCP gateway

Every Site has an MCP endpoint at `https://login.yesid.dev/<slug>/mcp`. A Member connects an AI app to it, signs in and consents in Login, and the app can then read, and if the Member allows it, change that Site's Content files. The tools learn each Site from its own `cms/config.yml`, so no Site needs code of its own. The code is `src/mcp/`; `src/mcp/index.ts` is its only entry.

## Protocol

- Stateless Streamable HTTP: one JSON-RPC 2.0 message per `POST`, answered with one `application/json` body. No SSE stream, no session, no batches. Other methods answer `405`.
- MCP versions `2025-06-18` and `2025-03-26`. Capabilities: `tools` only.
- Bodies are limited to 512 KB. Errors: `-32001` unauthorized (`401` with `WWW-Authenticate`), `-32003` insufficient scope (`403`), `-32029` budget spent (`429`).

## Authorization

Login is an OAuth 2.1 authorization server for the resource `https://<origin>/<slug>/mcp`.

| Path | Purpose |
| --- | --- |
| `/.well-known/oauth-authorization-server` | RFC 8414 metadata: code flow, PKCE `S256` only, public clients (`none`), client ID metadata documents |
| `/.well-known/oauth-protected-resource/<slug>/mcp` | RFC 9728 metadata for one live Site; the `401` challenge points here |
| `/oauth/register` | RFC 7591 dynamic registration (`dcr_` ids, idle expiry 90 days) |
| `/oauth/authorize` | The consent screen in the sign-in app (FR/EN/ES) |
| `/oauth/authorize/request`, `/oauth/authorize/decision` | Consent API, with the Member's bearer session bound to that Site |
| `/oauth/token` | `authorization_code` and `refresh_token` grants |
| `/oauth/revoke` | RFC 7009; revokes the whole grant |
| `/auth/connections`, `/auth/connections/<id>` | Site settings' list of connected apps (GET) and disconnection (DELETE) |

- The `resource` parameter is required and must be exactly `<origin>/<slug>/mcp` for a live Site (RFC 8707). Tokens work only there.
- Redirect URIs match exactly (a loopback URI may differ by port, RFC 8252). Allowed: public `https`, loopback `http`, lowercase native schemes; never Login's own host.
- An `https` `client_id` with a path is a client ID metadata document: fetched only from a public DNS name other than Login's own, never through a redirect, at most 16 KB, cached one hour, and only after a signed-in Member opens the consent request. Its `https` redirect URIs must be on the document's own host. The consent screen shows the document's host, and beside it a loopback or native destination when the code goes there; the Connection keeps the same label.
- Allow is bound to what the consent screen showed: `/request` returns a keyed digest of the app, its name, destination, Site and scopes, and `/decision` refuses (409) when they no longer match, so the screen shows the new details again.
- The Worker runs with `global_fetch_strictly_public`, so outbound fetches never reach this zone or private origins.
- Codes live 5 minutes and work once; a replay revokes the grant. Access tokens live 1 hour. Refresh tokens live 30 days and rotate; reusing a rotated one revokes the grant. A Connection lasts at most 180 days from consent however often it refreshes: then refresh is refused (`invalid_grant`), calls get 401, Site settings no longer lists it, and the app must ask for consent again. Retention purges it 7 days later, like a revoked grant. Codes and tokens are kept only as keyed digests (`BETTER_AUTH_SECRET`).
- The consent screen needs a session bound to the Site the request names, so passkeys, email codes and two-step verification all apply first. Without one, the screen sends the Member through sign-in and back.

## Scopes and access

- `content:read`, always granted. `content:write`, an unchecked choice on the consent screen, offered when the app asks for it. Every Role may grant it, as every Role may edit in the Editor.
- Every code, refresh and call checks again that the grant is live and the Member is still eligible on a Site that is not retired. Removing the membership or retiring the Site ends access at once (trigger `mcp_membership_ends` also revokes the grant and deletes codes not yet exchanged). The events that sign a person's other sessions out end all of their grants and pending codes too: a new address, two-step verification turned on, a replaced password. Removing a password and signing out end nothing.
- A new Connection sends the Member's address a notice (FR/EN/ES, in the consent screen's language) naming the Site, the app, its host and the access, once per grant and never on refresh.
- Budgets (D1 `code_budget`, keyed digests), per hour and per day: tool calls 600 and 3000 per grant; saves (`update_content`) 60 and 200 per grant; failed bearer checks 60 and 300 per IP; registrations 10 and 30 per IP; token and revocation requests 120 and 1000 per IP; consent checks 60 and 200 per Member. MCP's GitHub calls feed the relay's rate watch (`github-rate` alert).

## Tools

| Tool | Scope | Does |
| --- | --- | --- |
| `get_site_schema` | read | Languages, pages, collections, fields (widgets, hints, options, list counts, patterns, language rules) from `cms/config.yml` |
| `read_page`, `read_entry` | read | A page or entry in each language, with each file's path and blob `sha` |
| `list_entries` | read | A collection's entries and their files |
| `list_media` | read | Existing media files by the public path image fields store (never file contents) |
| `update_content` | write | JSON Merge Patches for one or more files, checked against the schema, saved in one commit |
| `get_publish_status` | read | The branch's latest commit and its checks and commit statuses |

`update_content` needs the `sha` read for every file (`null` creates a collection entry): a mismatch saves nothing and returns `CONFLICT`. Changed values are checked, and a new file, list item or object must give every required field (booleans aside): unknown fields, wrong types, values outside `select` options (compared with their exact type), list counts, patterns, dates (`YYYY-MM-DD`, or ISO 8601 with a time), and image paths that are not existing media are refused. Language rules apply at the top and inside objects; a list is translated as one value. Fields shared by every language (`i18n: duplicate`) change in every language file at once; untranslated fields live in the default language file. Fields stay read-only here when their widget cannot be checked, their date format is not one of those two, or their pattern repeats a group that holds a repetition or an alternation (such as `(a+)+`); patterned values are tested up to 1024 characters (or the field's `maxlength`, at most 4096). The commit is a `createCommitOnBranch` request with `expectedHeadOid`, passed through `checkGraphql` and `withEditor` like an Editor save, and `edit_log.source` names the app. If the branch moved and none of these files changed, the save retries.

## Invariants

- Reads go through `checkRest` and keep only Content files; writes go through `checkGraphql` and `withEditor`. `cms/config.yml` is read only through the Site config read in `src/sites/`.
- Never over MCP: People and invitations, Site retirement, sign-in methods and Account security, and uploads. Image fields can only name existing media.
- Logs carry kinds and statuses only. Refusals are neutral.

## Operator setup

- Apply migration `0015_mcp.sql` before the Worker that needs it.
- Confirm that no Site uses the slug `oauth`, now reserved.
- For `get_publish_status`, give both GitHub Apps (production and staging) the read-only repository permissions **Checks** and **Commit statuses**, then accept the new permissions on each installation. Until then the tool answers `unknown` with a note; the content token is never widened. The status token asks for `checks`, `statuses`, `contents` and `metadata`, all read.
