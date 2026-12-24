# yesid.login

Cloudflare Worker behind `login.yesid.dev` for email-code sign-in, People management, and the Editor (Sveltia 0.261.0). Bun runs scripts and tests. Better Auth uses D1 and signed bearer sessions; Resend delivers codes. A GitHub App supplies repository-scoped tokens that never reach the browser.

This is the live sign-in service for [yesid.dev](https://yesid.dev) Client Sites, published as a reference. `wrangler.toml` names yesid.dev's own Worker, database, and GitHub App, so a fork needs its own. Security reports: [SECURITY.md](SECURITY.md). Licence: [MIT](LICENSE).

## Documentation

- [Architecture](https://yesid-dev.notion.site/4113e863069081b99778facfd68548a6): system overview verified against this repository (routes, sign-in and sessions, GitHub relay, data model, testing, release, and known limits).
- [Glossary](GLOSSARY.md): canonical terms for Login, Sites, Roles, and Content files.
- [State transitions](docs/state-transitions.md): sign-in, code, Account, and Editor hand-off rules cited by tests.
- [Remote MCP gateway](docs/mcp.md): the per-Site MCP endpoint, its OAuth server, tools and invariants.

## Routes

| Path | Behavior |
| --- | --- |
| `/` | FR/EN/ES sign-in, then membership-based Site choice; one Site opens directly |
| `/?site=<slug>` | Same flow; prefers that Site only when it is an eligible membership |
| `/<slug>` | Redirect to `/<slug>/` for a known active Site |
| `/<slug>/` | Generated Editor page; `boot.js` checks session and membership before loading Sveltia |
| `/<slug>/config.yml` | `cms/config.yml` from that Site's repository and branch, for Members only (60 s Worker cache; `boot.js` attaches the bearer) |
| `/<slug>/api/v3/*`, `/<slug>/api/graphql` | Session and membership required before any GitHub call |
| `/<slug>/api/translate` | Session and membership required; fail-closed Gemini proxy for Sveltia editor translation |
| `/<slug>/settings` | FR/EN/ES Site settings page (copyable Site MCP address and connected AI apps) for every Member role |
| `/<slug>/people` | FR/EN/ES People page; data and actions gated by the bearer API |
| `/<slug>/people/members`, `/<slug>/people/members/<id>` | Owner and IT membership management |
| `/<slug>/mcp` | Remote MCP endpoint for connected AI apps (OAuth bearer, see [docs/mcp.md](docs/mcp.md)) |
| `/.well-known/oauth-authorization-server`, `/.well-known/oauth-protected-resource/<slug>/mcp` | OAuth discovery for the MCP endpoint |
| `/oauth/authorize`, `/oauth/token`, `/oauth/register`, `/oauth/revoke` | FR/EN/ES consent screen and OAuth 2.1 endpoints for connected AI apps |
| `/auth/connections`, `/auth/connections/<id>` | The signed-in Member's connected AI apps on the bound Site; DELETE disconnects one |
| `/auth/sites` | All eligible Sites before binding and for Account-bound sessions (`@account`); only the bound Site afterwards |
| `/auth/session` | Who a bound session belongs to and the Sites it reaches: the one request a signed-in page needs to open |
| `/auth/bind` | POST `{ slug }` or `{ scope: 'account' }` once with a signed bearer; eligible membership required |
| `/auth/api/*` | Better Auth (code flow, passkey sign-in and registration, session, email change, sign-out) |
| `/auth/security` | GET the signed-in person's sign-in methods; POST `/auth/security/confirm` opens a 10-minute Confirmation; DELETE `/auth/security/passkeys/<id>` removes a passkey; `/auth/security/two-step` (POST, `/confirm`, `/recovery-codes`, DELETE), `/auth/security/password` (PUT, DELETE), and `/auth/security/phone` (POST, `/confirm`, DELETE, when SMS is on) manage two-step verification, the optional password, and an optional `+1` SMS phone |
| `/auth/sms/send`, `/auth/sms/sign-in` | Optional `+1` SMS sign-in code send and verification (404 unless `SMS_SIGN_IN=on` and Telnyx settings are set) |
| `/auth/second-factor` | POST an app or recovery code with a new session's token to finish a sign-in that owes the second step |
| `/auth/popup` | Sveltia OAuth popup fallback |
| `/account` | Signed-in person-wide Account page (standalone with `login.session.account`, or `?site=<slug>`), including email change, passkeys, 2FA, password and phone |
| `/legal/privacy`, `/legal/terms` | FR/EN/ES privacy policy and terms of use, public and indexable |
| `/privacy`, `/terms` | 301 redirect to `/legal/*`, keeping the query string |
| `/relay/e` | Cookieless Plausible pageview relay |
| `/admin`, `/admin/` | 302 redirect to `/` |
| `/editor/*`, `/login/*`, `/favicon.ico` | Worker-hosted static files |

Slugs match `^[a-z0-9][a-z0-9.-]{0,62}$`. Reserved slugs: `auth`, `api`, `admin`, `login`, `editor`, `account`, `privacy`, `terms`, `legal`, `relay`, `oauth`, and any Retired slug. Unknown or invalid Site routes return 404; relay routes return 401 without a session and 403 without membership. The GitHub App token is scoped to the Site's installation and repository. Guards restrict reads and writes to Content files (`src/lib/content/*.json`, one-level `src/lib/content/<name>/*.md` with `<name>` matching `^[a-z][a-z0-9-]*$`, and `static/images/uploads/*.{webp,png,jpg,jpeg,avif}`). One rule set applies to every Site, so Client Sites must not store private data under Content file folders.

## Add or retire a Site

Owners and IT manage Employees at `/<slug>/people`. Initial Site provisioning is an authorized Operator task. Grant the GitHub App access to the repository first and obtain its installation ID, then generate SQL outside the repository:

```powershell
bun scripts/new-client.ts --slug example --owner example-owner --repo example-site --branch main --label Example --installation 123456 --person person@example.test --role owner > $env:TEMP/new-client.sql
```

Review the SQL. It looks up the person by email in `user` and sets `confirmed_at` for Owner or IT. Uncomment the optional `user` insert only if no `user` row exists; otherwise execution fails explicitly instead of creating no membership. Self-signup is disabled.

Back up D1 before applying reviewed SQL with authorization, then confirm both counts are `1` without printing addresses:

```powershell
bunx wrangler d1 execute site-editor-login-proof --remote --file $env:TEMP/new-client.sql
bunx wrangler d1 execute site-editor-login-proof --remote --command "SELECT count(*) AS sites FROM site WHERE slug='example'; SELECT count(*) AS confirmed_members FROM membership WHERE site_slug='example' AND role='owner' AND confirmed_at IS NOT NULL;"
```

All three Roles (Owner, IT, Employee) authorize editing. Removing a membership revokes Site access; deleting `session` rows revokes sign-in. `scripts/new-client.ts` refuses the Operator's own repositories (`yesid.*`, `transit`, `yesid-portfolio`). Client data never goes in a migration or tracked file (enforced by test).

For Offboarding, retire a Site in place (`0010_site_retired.sql`): `UPDATE site SET retired_at = datetime('now') WHERE slug = '<slug>'`. Triggers delete its memberships and sessions immediately and refuse new Members, the Worker treats the Site as 404, and logs stay attributed until retention prunes them. Daily cleanup then deletes the `site` row, and a trigger records the Retired slug in `retired_slug` (`0009_retired_slug.sql`) so it can never be reused.

Each Client repository must contain `cms/config.yml` with backend settings. Members read it through the Worker, so keep secrets out and do not enable Sveltia commit author or sign-off options (the Worker drops commit bodies and any headline holding an email address):

```yaml
backend:
  name: github
  repo: repository-owner/repository-name
  branch: main
  api_root: https://login.yesid.dev/example
  graphql_api_root: https://login.yesid.dev/example
  base_url: https://login.yesid.dev
  auth_endpoint: auth/popup
```

## Local running and checks

```powershell
bun install --frozen-lockfile
bun run copy-editor
bun run build:login # Node 24 LTS must be on PATH
bun scripts/seed-local.ts
bunx wrangler d1 migrations apply site-editor-login-proof --local --persist-to .wrangler/s13-local
bunx wrangler d1 execute site-editor-login-proof --local --persist-to .wrangler/s13-local --file .wrangler/s13-fixture/seed.sql
bunx wrangler dev --local --persist-to .wrangler/s13-local --env-file .dev.vars.s13 --port 8787 --no-infer-origin-from-routes
```

`scripts/seed-local.ts` writes fake local data and an exclusive-create gitignored `.dev.vars.s13` with an invalid App key so local fixtures never send email or call GitHub. `.wrangler/s13-fixture/browser.json` holds the fake signed session entry for `login.session.example` on localhost. Generated Sveltia and font files are ignored and copied from exact installed packages.

Runtime bindings: `ASSETS`, `DB`. Variables: `GITHUB_APP_ID`, `EMAIL_FROM`, `ALERT_EMAIL` (optional for SMS: `TELNYX_FROM` is pre-wired in production `wrangler.toml`; `SMS_SIGN_IN` and optional `SMS_DAILY_CAP`, default `50`, stay omitted so SMS stays fail-closed off until turned on; `TURNSTILE_SITE_KEY`, the public key of each environment's Turnstile widget, is in `wrangler.toml` and does nothing without its secret; optional for managed editor translation: `GEMINI_TRANSLATE_MODEL`, default `gemini-3.5-flash-lite`, and `TRANSLATE_DAILY_CAP`, default `100` per site per day (`0` turns translation off) with a fixed `30`/hour per-site cap and `500`/day global safety cap). Secrets (supplied by the Operator): `BETTER_AUTH_SECRET`, `GITHUB_APP_PRIVATE_KEY`, `RESEND_API_KEY` (optional for SMS: `TELNYX_API_KEY`; optional for Turnstile: `TURNSTILE_SECRET_KEY`; optional for managed editor translation: `GEMINI_API_KEY`, which must be a billing-enabled paid-tier key to match the privacy policy). Site owner, repository, branch, and installation ID live in D1.

```powershell
bun run check
bun test tests
```

Handler tests inject SQLite-backed D1 fakes, fetch stubs, and a session resolver; production always uses Better Auth with no auth-bypass flag.

## Sign-in app, People and Account

`login/` is a Svelte 5 client app compiled by Vite (Node 24 LTS required) to ignored `public/login/build/`. Routes `/`, `/auth/popup`, `/<slug>/settings`, `/<slug>/people`, `/account`, and `/legal/*` (plus the 404 fallback) load it; page modules load per route and share one generated CSS file.

- **Design system**: Pinned to `yesid.design` v0.74.0 (`@yesid/ui`, `@yesid/tokens`, `@yesid/motion`, `@yesid/seo-kit`, `@yesid/analytics`) with Svelte 5.57.2 and Satori 0.33.5. CSS order is tokens, Tailwind, UI base, with self-hosted fonts loaded separately.
- **Chrome and components**: `login/Chrome.svelte` wraps the page in `SiteRoot family="marketing"` (theme start, `<html lang>`), as yesid.dev does, and renders `SiteHeader` (empty links/menu, inert navigation lifecycle, `ProductBrand`) and `SiteFooter` (`edge="hazard"`). The yesid.dev page grid (`.site-grid circuit-grid`) is in the server shell, outside `#app`, so it paints first and stays through the mount. Forms use `@yesid/ui/input` (`Input`), `@yesid/ui/button` (`Button`), and `Card`; People and Account also use `Masthead`, `ErrorPage`, `Badge`, and `StatusDot`; legal pages use `ReadingFrame`. Decorative `ConstructionProps` appear only on `/` inside `.construction-ground` (kit ground heights: 240px, 100px below 768px). The content takes the height it needs (it no longer claims a viewport of its own), the ground and footer follow it directly, and the whole column fills at least `100svh`, so on tall screens everything shares one screen.
- **Startup**: The server's localized startup card is the no-JS and failure fallback. While the bundle loads (`data-startup="loading"`) it stays hidden for 1.5 s, so a normal load paints the page grid and then the mounted page, with no swap; a slow load, a failure, a blocked `boot.js` or no JavaScript shows it.
- **Theme and language**: External blocking `/login/boot.js` reads `theme` (otherwise follows system) before `@yesid/ui/state` takes over. Language priority: allowlisted `?lang=`, `login.language`, supported browser language, `fr`. Sign-in step 2 persists only step, email, and 5-minute deadline in `sessionStorage` (never codes or tokens).
- **Emails**: All transactional emails share a table-based card layout (`src/mail/internal/email.ts`, powered by `@yesid/tokens/tokens.json` with preheader, hazard top stripe, localized category badge, mono code tile, callouts, AI connection details tile, AA CTA buttons with fallback URLs, and zero external images). `X-Login-Language` and `X-Login-Theme` (`light`/`dark`, default `dark`) style sign-in, Account, and security code emails with pure inline styles (no `<style>` block). Welcome mail, French first-sign-in Owner notices, security notices, AI connection notices, and old-address notices default to inline light colors with a `prefers-color-scheme:dark` override.
- **Legal pages, CSP, and analytics**: `/legal/privacy` and `/legal/terms` (`login/legal/copy.ts`) are public and indexable; other pages send `noindex`, and non-`login.yesid.dev` hosts add `X-Robots-Tag: noindex, nofollow`. Login HTML allows `'unsafe-inline'` styles and `img-src 'self' data:` (for design-system components and favicon), sets `Cache-Control: no-store, no-transform` (blocking Cloudflare Web Analytics beacon injection), and relays cookieless Plausible pageviews through `/relay/e`.
- **People**: `/<slug>/people/members` requires a bound session and Owner or IT Role on that Site. GET lists Members and their latest retained `edit_log` timestamp. POST invites an Employee after UI confirmation (7-day pending window; `0004_people.sql` caps Sites at 25 Members and 20 additions/hour) and can renew expired invitations. DELETE removes only an Employee membership, keeps the `user` row, and revokes sessions for that Site (and all sessions if no membership remains). First sign-in confirms every valid invitation and queues Owner notices once.
- **Editor People link**: Shown at body level to Owner and IT only; verify mobile placement whenever upgrading Sveltia.
- **Account**: `/account` (standalone via `@account`-bound `login.session.account`, or `?site=<slug>` via a site-bound session) holds person-wide settings only (email, passkeys, two-step verification, password, phone) and proves both current-address and destination-address codes (rules A-1 to A-9 in `docs/state-transitions.md`), limited to 5 code requests per rolling hour across both stages. Changing the address atomically deletes all sessions via trigger and sends a best-effort old-address notice. Site-specific Connected AI apps live at `/<slug>/settings` for every Member role.
- **Passkeys**: Sign-in methods belong to the person, so a passkey added from any Site's Account serves every Site and yesid.dev service (rules P-1 to P-4). Sign-in offers "Sign in with a passkey" and, once the email field has focus, passkey suggestions in the browser's autofill; page load makes no passkey request. Adding or removing a passkey needs a Confirmation: a security code to the current address (`X-Login-Purpose: security`, same Account budget) opens a 10-minute window on that session (`session.elevated_until`, `0012_passkeys.sql`).

### Pinned Sveltia 0.261.0 contract

`copy-editor` copies `fr`, `es-CO`, and `en-CA` locales to `/editor/locales/`; the Editor's own script (`login/editor/`, built to `/editor/boot.js`) rewrites those exact locale requests and answers update checks locally with the installed version. The Editor startup screen loads local token CSS and fonts without the Login app. `sveltia-cms.prefs` (`UE.get/set` in `localStorage`) merges only `locale` (`fr`, `en-CA`, `es-CO`) and `theme`.

Per-Site bearer tokens live under `login.session.<slug>` (removing legacy `sveltia-cms.user`). Before loading Sveltia, `boot.js` remaps `UE`'s `sveltia-cms.user` reads, writes, and cross-tab events (`{ backendName: "github", token }`, replaced after `/user`), intercepts same-Site relay 401 responses back to `/?site=<slug>`, and posts Better Auth sign-out when Sveltia clears the entry. `iRe` appends `/api/v3` and `aRe` appends `/api/graphql` to the configured Site roots. Every one of these undocumented hooks lives in `login/editor/sveltia.ts`: recheck that file whenever upgrading Sveltia.

## Security, retention and alerts

- **Transport and headers**: Non-local HTTP GET/HEAD redirects to HTTPS (301) and other HTTP methods return 403; pass `--no-infer-origin-from-routes` locally. Every response carries HSTS (`max-age=63072000; includeSubDomains`), `Permissions-Policy`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, and default-deny CSP (preserving handler page/asset CSPs).
- **Passkey hardening**: `@better-auth/passkey` binds each passkey to the request's exact host (`rpID`, never a parent domain) with resident keys and required user verification. The plugin's signed challenge cookie travels only as the `X-Login-Challenge` header: the Worker rebuilds a verify request with that one cookie and still drops every other cookie and `Set-Cookie`. Registration needs a bound session with a live Confirmation and accepts only the attestation and a name (the plugin's `createSession` option is dropped). Every refused passkey sign-in reads `400 Passkey not accepted`; `session_needs_site` still refuses a session to anyone without an eligible membership. At most 10 passkeys per person (`passkey_cap` trigger). Per-IP limits per 10 minutes: options 20, verification 10.
- **Two-step verification and password**: Optional, per person (rules T-1 to T-4 and W-1 to W-4). With two-step on, trigger `session_second_factor` (`0013_two_step.sql`) marks every new session as owing an app code, and `sessionSite` treats it as signed out until `/auth/second-factor` accepts one within 10 minutes; a passkey sign-in clears the mark because it is already two factors. App secrets are encrypted with `BETTER_AUTH_SECRET`; recovery codes are keyed hashes; codes are single-use per 30-second step, and every check is counted before comparing, so 5 tries (even simultaneous) lock the step for 15 minutes, beside a per-IP budget of 30 code checks an hour. Turning two-step on signs out the person's other sessions, and invitations are confirmed only after the second step (`confirm_invitations` is redefined in 0013). With two-step on, only an app or recovery code gives a Confirmation. One password row per person (`account_user_credential`). The optional password is PBKDF2-SHA256 (100 000 iterations, the workerd limit), 12 to 128 characters, screened by Have I Been Pwned's k-anonymity range API (allowed when unreachable), with neutral refusals, the 1 s floor and a per-address budget (10 an hour, 20 a day, in `code_budget` under its own keyed-hash domain). Adding a password and turning two-step off notify the current address.
- **Optional `+1` SMS codes**: Fail-closed off unless `SMS_SIGN_IN` is `'on'` and both `TELNYX_API_KEY` and `TELNYX_FROM` are non-empty (rules M-1 to M-4, `0014_sms.sql`). North American CA/US `+1` numbers only (`src/phone.ts`: `^\+1[2-9]\d{2}[2-9]\d{6}$` plus an anti-pumping blocklist refusing toll-free, premium `900`/`976`, N11 service codes, non-geographic/satellite codes, and non-CA/US NANP territories); phone numbers live only on `user.phone_number` (pending codes and budgets store keyed HMAC digests, and pending enrollment numbers are encrypted with `BETTER_AUTH_SECRET`). Atomic D1 budgets cap sends per IP (5/hour, 20/day -> 429), per phone (3/hour, 5/day -> neutral success), globally across rolling 24 hours (`SMS_DAILY_CAP`, default 50 -> neutral success plus throttled `sms-cap` Operator alert), and code checks per phone (10/hour -> neutral 400). Codes are 6 CSPRNG digits, 5 minutes, 3 tries claimed atomically before comparing, single use, delivered via Telnyx v2 Messages using pure ASCII single-segment GSM-7 templates (`<= 155` chars, separate sign-in vs enrollment copy in FR/EN/ES, compact `STOP` opt-out, and a WebOTP `@<host> #<code>` line); delivery failures alert `sms-delivery`. The sign-in code step masks the number and applies a 30 s resend cooldown after a resend. Sessions are minted by a `serverOnly` Better Auth endpoint so signed bearer tokens, `session_needs_site`, and `session_second_factor` still apply. Adding a phone number on Account needs Confirmation and notifies the current address; removing a saved number still works even when `SMS_SIGN_IN` is off.
- **Optional Turnstile sign-in check**: Fail-closed off unless both `TURNSTILE_SITE_KEY` and `TURNSTILE_SECRET_KEY` are non-empty (rule S-18). When on, sign-in pages (`/` and `/auth/popup`) carry `data-turnstile` and widen only `script-src` and `frame-src` with `https://challenges.cloudflare.com`; the script loads lazily with `appearance: 'interaction-only'` and explicit per-request actions (`sign-in-email`, `sign-in-password`, `sign-in-sms`). Email code requests (`type: 'sign-in'`), password sign-in, and SMS code sends require a single-use `X-Turnstile-Token` verified with Cloudflare Siteverify (secret, `cf-connecting-ip`, request hostname, and action; 3 s timeout, fail closed) before claiming any per-address budget, held to the 1 s floor (`403 Verification failed`). Code checks, passkeys, Account, and the second step are not gated.
- **Sign-in and session hardening**: Code requests and checks take at least 1 s (`src/auth/internal/code-requests.ts`) with uniform failure replies. Per-address `code_budget` (`0007_code_budget.sql`, keyed hash) caps requests at 5/hour and 10/day (accepted limit: someone who knows an address can exhaust its hour, while rotating IPs cannot do so endlessly). `/auth/api/*` strips `Cookie` and `Set-Cookie` (bearer-only); sessions store empty IP and user-agent columns while IP rate limiting stays active on code routes. Sessions start unbound (10-minute TTL) and bind once to a single Site (`0008_session_site.sql`).
- **GitHub read/write boundaries**: GraphQL enforces a closed parsed-AST read allowlist for Sveltia 0.261.0 (`src/relay/internal/graphql-read.ts`: max 300 batch aliases, per-file history up to 100 commits, publish status queries). REST trees filter to Content files and ancestor trees (`src/relay/internal/relay.ts`, `src/relay/internal/guard.ts`, `src/relay/internal/content.ts`) using a 60 s recursive tree cache that fails closed if truncated or unavailable; blobs outside the current branch's Content file tree return 403 (a just-removed blob can stay readable during the 60 s TTL).
- **Daily retention (`src/retention.ts`, `17 8 * * *`, 08:17 UTC)**: Runs one atomic D1 batch to:
  - Delete `edit_log` and `people_log` rows strictly older than 12 calendar months.
  - Delete expired `session` and `verification` rows (normalizing SQLite and ISO timestamps).
  - Delete rate and spend budget rows (`src/budget/`) older than 1 day, and expired `sms_code` rows.
  - Delete `rateLimit` rows older than 23 hours.
  - Delete expired MCP codes, MCP tokens and grants revoked or expired (including Connections past 180 days) more than 7 days ago, and expired apps no grant names.
  - Delete retired `site` rows with no remaining `edit_log` or `people_log` references (trigger records the Retired slug).
  - Delete `user` rows with no `membership`, `edit_log`, `people_log`, or `invitation_notice` references.
- **Hourly IP cleanup**: The hourly Cron Trigger (`47 * * * *`, `IP_CRON`) runs only the 23-hour `rateLimit` deletion so IP rows never outlive 24 hours.
- **Operational indexes and backups**: Additive migration `0011_indexes.sql` adds indexes for last-edit lookups, hourly IP retention, Owner notices, and Site retirement. Deploying registers the Cron Triggers, which prune for real; only a D1 backup restores pruned rows, and Worker rollback does not undo retention or migrations.
- **Operator alerts**: `ALERT_EMAIL` (`admin@yesid.dev` in `wrangler.toml`) receives throttled English Operator alerts (once per kind per rolling hour via `alert_throttle`, `0006_alerts.sql`, with per-isolate fallback) for retention failures, Resend failures, and GitHub installation rate limits below 10% (`github-rate`). Alert logs and bodies never carry email addresses.

## Deploy

Pull requests merge into `main` through the merge queue (`gh pr merge --auto --squash`, running the required `verify` check).

Standard releases follow `AGENTS.md`: confirm the PR is merged, apply additive migrations before the Worker that needs them, run `bun run release:staging` (`bun run deploy:staging`), verify a real sign-in, Sandbox Site save/restore, and Account email change up to the destination code (without completing it) on `staging.login.yesid.dev`, then run `bun run release` (`bun run deploy`).

Staging (`[env.staging]` in `wrangler.toml`) uses its own Worker, D1 database, session secret, and GitHub App installed only on the Sandbox Site repository. `deploy` and `deploy:staging` run copy-editor, login build, unit tests, `check`, and browser E2E before `wrangler deploy`. `release` and `release:staging` wrap them with 1Password (`op run --env-file=deploy.env`) to inject a scoped Cloudflare token.

### Turn Turnstile on

Turnstile is on only when both `TURNSTILE_SITE_KEY` and `TURNSTILE_SECRET_KEY` are set. The public site keys of the two Managed widgets, "yesid.login - Production" (`login.yesid.dev`) and "yesid.login - Staging" (`staging.login.yesid.dev`), are in `wrangler.toml`, so a deploy keeps them; each environment stays off until its secret is stored. Enable on staging first:

1. Copy the secret key from the "yesid.login - Staging" widget in the Cloudflare dashboard (Turnstile) and store it with `bunx wrangler secret put TURNSTILE_SECRET_KEY --env staging`.
2. Verify real email code, password, and (when enabled) SMS sign-in on `staging.login.yesid.dev`, plus a smooth page load with no layout shift.
3. Repeat on production with the "yesid.login - Production" widget's secret: `bunx wrangler secret put TURNSTILE_SECRET_KEY`.
4. To turn it off again, delete that secret with `bunx wrangler secret delete TURNSTILE_SECRET_KEY` (add `--env staging` for staging).

### Turn SMS sign-in on

Optional `+1` SMS sign-in stays fail-closed off in production and staging until Telnyx Toll-Free Verification (TFV) approves the dedicated `yesid.login` toll-free number (`SMS_SIGN_IN` and `TELNYX_API_KEY` stay unset in `wrangler.toml`).

- **Dedicated number (`TELNYX_FROM`, pre-wired in production `[vars]` of `wrangler.toml`):** `+18886430321`
- **Telnyx Messaging Profile:** `yesid.login - Production` (`4001a27f-fcf8-4661-a070-57d7b1394424`, API v2, CA + US `+1` only, no webhook; custom `ARRET`/`ALTO`/`PARAR`/`BAJA`, `UNSTOP`, and `AIDE`/`AYUDA` auto-replies configured for `yesid.dev:` / `contact@yesid.dev`)
- **Pure `2FA` TFV ID:** `414f39f9-11e7-5a3c-92e5-657ce0cca191` (submitted with `/login/sms-opt-in-en.png`, `/legal/privacy?lang=en`, and `/legal/terms?lang=en`)
- **1Password secret ref (`yesid-dev` vault, item `API - Telnyx - yesid.login`):** `op://yesid-dev/API - Telnyx - yesid.login/telnyx_api_key`

Once TFV `414f39f9-11e7-5a3c-92e5-657ce0cca191` is approved (enable on staging first; `[env.staging.vars]` does not inherit production `[vars]`, so staging also needs `TELNYX_FROM`):

1. Enable on staging and verify a real enrollment, sign-in, and `STOP`/`ARRET`/`PARAR`/`HELP` replies:

```powershell
op read --no-newline "op://yesid-dev/API - Telnyx - yesid.login/telnyx_api_key" | op run --env-file=deploy.env -- bunx wrangler secret put TELNYX_API_KEY --env staging
"+18886430321" | op run --env-file=deploy.env -- bunx wrangler secret put TELNYX_FROM --env staging
"on" | op run --env-file=deploy.env -- bunx wrangler secret put SMS_SIGN_IN --env staging
```

2. Flip production on (`TELNYX_FROM = "+18886430321"` is already in `wrangler.toml` `[vars]`; optionally set `SMS_DAILY_CAP`, default `50`):

```powershell
op read --no-newline "op://yesid-dev/API - Telnyx - yesid.login/telnyx_api_key" | op run --env-file=deploy.env -- bunx wrangler secret put TELNYX_API_KEY
"on" | op run --env-file=deploy.env -- bunx wrangler secret put SMS_SIGN_IN
```

3. To turn SMS sign-in off again, delete the flag secret: `op run --env-file=deploy.env -- bunx wrangler secret delete SMS_SIGN_IN` (add `--env staging` for staging). If you instead put `SMS_SIGN_IN = "on"` in `wrangler.toml` `[vars]`, update the fail-closed guard in `tests/sms.test.ts`.

### Turn managed editor translation on

Managed editor translation stays fail-closed off until `GEMINI_API_KEY` is set. Apply `migrations/0016_translate_budget.sql` before deploying and setting the secret, and ensure `GEMINI_API_KEY` belongs to a billing-enabled (paid-tier) Google Cloud project so Google does not train on client text as stated in the privacy policy.

1. Apply migration `0016_translate_budget.sql` on staging and set the secret: `bunx wrangler secret put GEMINI_API_KEY --env staging`.
2. Verify a real translation in the staging editor and confirm `connect-src` omits `generativelanguage.googleapis.com`.
3. Apply migration `0016_translate_budget.sql` on production and set `bunx wrangler secret put GEMINI_API_KEY`.
4. To fall back to client BYOK, delete the secret with `bunx wrangler secret delete GEMINI_API_KEY` (add `--env staging` for staging).

### Deploy now

By Yesito's 2026-11-10 owner rule, the Operator may ship a chosen commit after a build only, skipping tests, `check`, E2E, and staging. `bun run release:now` (`release:now:staging`) injects the scoped token via 1Password; `deploy:now` (`deploy:now:staging`) expects caller credentials. `deploy:now` passes `--env=""` so it always targets production regardless of `CLOUDFLARE_ENV`.

Never deploy from a dirty tree. Replace `<sha>` and run from the repository with Node 24 LTS and 1Password CLI on PATH (the target commit must include the deploy-now scripts):

```powershell
$ErrorActionPreference = 'Stop'
$env:PATH = "C:\Users\<user>\Yesito\projects\brand\yesid.static-template\.tools;$env:PATH"
$deploySha = '<sha>'
$deploySource = (Get-Location).Path
if (git status --porcelain) { throw 'Start from a clean tree.' }
git fetch origin
if ($LASTEXITCODE -ne 0) { throw 'Fetch failed.' }
$deployWorktree = Join-Path $env:TEMP ("yesid-login-deploy-" + [guid]::NewGuid())
git worktree add --detach $deployWorktree $deploySha
if ($LASTEXITCODE -ne 0) { throw 'Worktree creation failed.' }
try {
    Set-Location $deployWorktree
    bun install --frozen-lockfile
    if ($LASTEXITCODE -ne 0) { throw 'Install failed.' }
    if (git status --porcelain) { throw 'Refusing to deploy a dirty tree.' }
    bun run release:now
    if ($LASTEXITCODE -ne 0) { throw 'Deploy failed.' }
} finally {
    Set-Location $deploySource
    git worktree remove $deployWorktree
    if ($LASTEXITCODE -ne 0) { throw 'Worktree cleanup failed; inspect it before removing it.' }
}
```

This path does **not apply D1 migrations**; apply required migrations first. Worker rollback is `bunx wrangler rollback` (`--env staging` for staging) and does not undo D1 migrations. There is no GitHub workflow for this path so the Cloudflare token never shares a runner with unreviewed build code.

## End-to-end check

`bun run test:e2e` (`e2e/run.ts`) runs the real Worker and local D1 against Playwright Chromium (`bunx playwright-core install chromium`). Bun bundles the runner and executes it under Node 24 LTS so Wrangler's `unstable_startWorker` and Miniflare use Node's fetch dispatcher. Each shard selects `e2e/worker.ts` (stubs outbound email HTTP and rejects all other outbound fetches; production `src/index.ts` has no test bypass), opens fresh ephemeral storage, applies migrations, and runs fixtures through its own D1 binding without loading `.dev.vars`.

- **Shards and ports**: Four parallel shards (`e2e/shards.ts`; scenario registration is verified before launch, and dependent journeys must stay in order) bind consecutive local ports starting at `LOGIN_E2E_PORT` (default `8799`), staggered by `LOGIN_E2E_STAGGER_MS` (default `6000` ms) so initial Windows process inventories do not overlap. Run one shard with `bun run test:e2e -- --shard 2/4` (or `LOGIN_E2E_SHARD=2/4`), or all shards serially with `bun run test:e2e -- --sequential`.
- **Limits, screenshots, and temp roots**: 10-minute shard watchdog and 1-minute startup/fixture limit. Screenshots land in `.wrangler/e2e/shard-N/shots` (or `LOGIN_E2E_SHOTS/shard-N/shots`). Each shard uses a private OS temp root (`yl-e2e-N-*` under the OS temp directory, outside the checkout to avoid Windows SQLite path-length failures).
- **Cleanup and verification**: Teardown closes contexts and browser, disposes the Worker, audits owned process trees by PID and creation time (atomic native handle check on Windows; 5 s cleanup phase with native escalation), and removes temp roots, retrying for about 27 s while Windows still holds them. Missing identity metadata, surviving processes, or persistent removal failures fail a passing shard.
- **Interrupts**: Signals forward to every active shard for bounded cleanup (parent force-terminates after 7 s on signal or IPC loss); sequential runs stop launching new shards after interruption.
- **Wrangler upgrades**: Because the harness uses `unstable_startWorker` and Miniflare internals, any Wrangler upgrade must rerun the local D1 contention probe (`node e2e/reproduce-d1.mjs binding traffic 8836` compared with `node e2e/reproduce-d1.mjs cli traffic 8836`) and the full browser suite.
