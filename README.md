# yesid.login

The sign-in and content Editor behind [login.yesid.dev](https://login.yesid.dev), for the Client Sites of [yesid.dev](https://yesid.dev). People sign in with a code by email or text message, a passkey, or an optional password with two-step verification. They then edit their own Site's content in [Sveltia CMS](https://github.com/sveltia/sveltia-cms), and every save is one commit in that Site's repository.

One Cloudflare Worker serves every Site. It keeps people and sessions in D1, and reaches GitHub through an App limited to one repository at a time and to content files only. The browser never sees a GitHub token.

The code is published as a reference. `wrangler.toml` names yesid.dev's own Worker, database and GitHub App, so a fork needs its own.

## Documentation

- [Architecture](https://yesid-dev.notion.site/4113e863069081b99778facfd68548a6): how the service works, from routes to releases.
- [Screen rules](https://yesid-dev.notion.site/4403e863069081569047e9cef9f117a0): sign-in, Account and the Editor hand-off. Tests cite its rule numbers, such as `S-7`.
- [Connected AI apps](https://yesid-dev.notion.site/4403e863069081d5827bcb5537d9be67): the MCP endpoint every Site has.
- [Glossary](GLOSSARY.md): the words the code uses.

## Layout

```text
src/          the Worker: one folder per domain, entered only through its index.ts
login/        the sign-in app (Svelte 5), and login/editor/, the script that opens Sveltia
migrations/   D1 schema, additive only
public/       static files; Sveltia, fonts and built scripts are generated here and ignored
scripts/      builds, local fixtures, and the SQL for a new Client
tests/        Bun tests
e2e/          the browser suite: real Worker, local D1, Chromium
```

## Run it locally

Use the Bun version in `package.json`, and Node 26 or newer for the builds and the browser suite.

```sh
bun install --frozen-lockfile
bun run copy-editor
bun run build:login
bun scripts/seed-local.ts
bunx wrangler d1 migrations apply site-editor-login-proof --local --persist-to .wrangler/local
bunx wrangler d1 execute site-editor-login-proof --local --persist-to .wrangler/local --file .wrangler/local-fixture/seed.sql
bunx wrangler dev --local --persist-to .wrangler/local --env-file .dev.vars.fixture --port 8787 --no-infer-origin-from-routes
```

The fixture is fake: two Sites, one Owner, and an App key that cannot reach GitHub. `.wrangler/local-fixture/browser.json` holds a session to set in the browser.

## Check it

| Command | Checks |
| --- | --- |
| `bun run check` | Types, Svelte and import rules |
| `bun run test` | The Worker and the browser code, without a network |
| `bun run test:e2e` | The whole service in Chromium, including the real Editor against an in-memory GitHub. Needs `bunx playwright-core install chromium` |

## Configuration

| Name | Kind | Purpose |
| --- | --- | --- |
| `BETTER_AUTH_SECRET`, `GITHUB_APP_PRIVATE_KEY`, `RESEND_API_KEY` | Secret | Sessions, GitHub and email. Required |
| `GITHUB_APP_ID`, `EMAIL_FROM`, `ALERT_EMAIL` | Variable | The App, the sender and where alerts go |
| `SMS_SIGN_IN`, `TELNYX_API_KEY`, `TELNYX_FROM`, `SMS_DAILY_CAP` | Optional | Codes by text message, off unless `SMS_SIGN_IN` is `on` and the next two are set |
| `TURNSTILE_SITE_KEY`, `TURNSTILE_SECRET_KEY` | Optional | A bot check on sign-in, off unless both are set |
| `GEMINI_API_KEY`, `GEMINI_TRANSLATE_MODEL`, `TRANSLATE_DAILY_CAP` | Optional | Managed translation in the Editor, off without the key |

Releases, rollback and adding a Client are in [Release, rollback and adding a client](https://yesid-dev.notion.site/4113e8630690812a90b1ebb3392598ac).

## Security and licence

Report a vulnerability as described in [SECURITY.md](SECURITY.md). [MIT](LICENSE).
