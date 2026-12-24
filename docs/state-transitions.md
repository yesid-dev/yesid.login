# Sign-in, code, Account and editor hand-off: state transitions

This is the behaviour of the sign-in app's screens: what each stage asks for, what it consumes, what it keeps and where every outcome leads. Tests and pull requests cite its rule numbers, such as `S-7` or `A-4`.

It changes no server rule. The Worker, Better Auth and the tests in `tests/` stay the authority for codes, budgets, sessions and site binding. Nothing here weakens `src/relay/internal/guard.ts`, `src/relay/internal/relay.ts`, `src/relay/internal/graphql-read.ts`, `src/relay/internal/content.ts`, permissions, the neutral sign-in wording or `sameCodeFailure`.

## Fixed server facts

These come from the code at the time of writing (Better Auth 1.7.30). A change to any of them changes this document first.

| Fact | Value | Source |
| --- | --- | --- |
| Code validity | 5 minutes from its creation on the server | `CODE_TTL_SECONDS`, `src/auth/internal/auth.ts` |
| Wrong guesses | 3 per code. The record is then locked until a new code replaces it | `allowedAttempts`, Better Auth `atomicVerifyOTP` |
| A new code | replaces the previous code for the same purpose and address. Only the latest code works | Better Auth `createVerificationValue` |
| A correct code | is consumed. It cannot be used twice | Better Auth `atomicVerifyOTP` |
| Every unusable code | wrong, expired, exhausted, replaced or consumed: the same reply, 400 `Invalid or expired code` | `sameCodeFailure`, `src/responses.ts` |
| Sign-in code requests | the same success reply whether the address has an account or not, and whether its budget is spent or not, after at least 1 second. Failures that do not depend on the address still pass through: a per-IP 429, a 400 for a malformed request, a 5xx | `claimBudget`, `src/budget/`; `atLeast`, `src/auth/internal/route.ts` |
| Per-address budget | 5 codes an hour, 10 a day. Over budget the reply is still the neutral success, never 429 | `src/auth/internal/code-requests.ts` |
| Per-IP limits | one bucket per endpoint, per 10 minutes: `send-verification-otp` 5, `sign-in/email-otp` 10, `request-email-change` 5, `change-email` 10. Over a limit the reply is 429 with an `X-Retry-After` header in seconds | `rateLimit`, `src/auth/internal/auth.ts`; Better Auth `rateLimitResponse` |
| Account budget | 5 code requests an hour per person, across both Account requests. Over it the reply is 429, without `X-Retry-After` | `src/auth/internal/account.ts` |
| Session | 8 hours. It is bound once by `/auth/bind` to one site (`{ slug }`, narrowing `/auth/sites` to that site) or to person-wide Account (`{ scope: 'account' }`, stored as `@account`, refused on every site and MCP route) | `src/auth/internal/auth.ts`, `src/auth/internal/route.ts` |
| Address change | deletes every session of that person, so every stored token stops working | trigger `email_change_sessions`, `migrations/0005_invite_safeguards.sql` |
| A refused Account code | can follow a correct code: `request-email-change` and `change-email` consume the code before their later checks, and a later failure still replies 400. A 400 never proves the code is still usable | Better Auth, `sameCodeFailure` |
| Account proofs | a code to the current address, then a code to the new address. Both are required | `verifyCurrentEmail`, `src/auth/internal/account.ts` |
| New address already in use | `request-email-change` replies success and sends nothing | Better Auth |
| Passkey | bound to this exact host (`login.yesid.dev`), discoverable and user-verified, so it is a two-factor sign-in on its own. It belongs to the person, not to a site | `passkey()`, `src/auth/internal/auth.ts` |
| Passkey challenge | 5 minutes, single use, carried in the `X-Login-Challenge` header both ways, never a cookie | `src/auth/internal/passkeys.ts` |
| Passkey sign-in refusals | unknown key, wrong origin, missing, forged or used challenge, or a person with no eligible site: the same reply, 400 `Passkey not accepted` | `src/auth/internal/passkeys.ts`, trigger `session_needs_site` |
| Confirmation | a current-address code checked by `/auth/security/confirm` lets that session change sign-in methods for 10 minutes. The code shares the Account budget | `src/auth/internal/security.ts` |
| Current-address code | one slot (`email-verification`) serves both A1 and P-4: both prove the same mailbox, so a code sent with either wording works for either, and only the latest works. Both wordings say never to share it | Better Auth, `src/mail/internal/email.ts` |
| Passkey added | the current address gets a "Passkey added" notice at once (best effort, `security-notice` alert on failure) | `src/auth/internal/passkeys.ts` |
| Passkeys per person | 10 | `PASSKEY_LIMIT`, trigger `passkey_cap` |
| Second step | with two-step verification on, every new session except a passkey's starts owing an app code (trigger `session_second_factor`). Until `/auth/second-factor` accepts one, the session works nowhere: sites, bind, session, Account and the relay all answer 401. It must be finished within 10 minutes of sign-in | `migrations/0013_two_step.sql`, `sessionSite`, `src/auth/internal/second-factor.ts` |
| App codes | 6 digits, 30-second steps, one step of drift either side, each step accepted once. Every check is counted before anything is compared, so 5 tries in a row, even sent at once, lock the second step for 15 minutes, for sign-in and Confirmation alike; a correct code clears the count. Each client IP may also check 30 codes an hour and 100 a day on `/auth/second-factor` and `/auth/security/confirm` | `src/auth/internal/totp.ts`, `checkSecondFactor`, `CODE_CHECK_IP_BUDGET` |
| Invitations with two-step on | confirmed, and their Owner notices sent, only when the second step is passed, not on the first factor alone | triggers `confirm_invitations`, `confirm_invitations_second_step` |
| Recovery codes | 10, shown once, kept as keyed hashes, each deleted when used; case, spaces and dashes are forgiven | `src/auth/internal/second-factor.ts` |
| Confirmation with two-step on | only an app code or a recovery code confirms; a current-address code is refused, so the mailbox alone cannot undo the second step | `src/auth/internal/security.ts` |
| Password | optional, 12 to 128 characters, refused when Have I Been Pwned lists it (allowed when that service is unreachable), PBKDF2-SHA256 at 100 000 iterations. Every refused password sign-in reads `400 Invalid email or password` after at least 1 second, with 10 attempts an hour and 20 a day per address. Replacing a password signs out the person's other sessions | `src/auth/internal/password.ts`, `src/auth/internal/route.ts`, `PASSWORD_BUDGET` |
| Turnstile (optional) | off unless both `TURNSTILE_SITE_KEY` and `TURNSTILE_SECRET_KEY` are non-empty. When on, gates sign-in email code sends, password sign-in and SMS code sends via single-use `X-Turnstile-Token` checked against Siteverify (secret, `cf-connecting-ip`, request hostname and action; 3 s timeout, fail closed) before claiming any address budget, held to the 1 s floor (`403 Verification failed`). Never gates code checks, passkeys, the second step or Account | `src/auth/internal/turnstile.ts`, `src/auth/internal/route.ts`, `src/auth/internal/sms.ts` |
| Security notices | adding a passkey, saving a password and turning two-step verification off each send the current address a notice | `securityNoticeEmail` |

The app may never tell apart what the server keeps identical: unusable codes, known and unknown addresses, and in-budget and over-budget sign-in requests.

## What the browser keeps

| Key | Storage | Holds | Never holds |
| --- | --- | --- | --- |
| `login.pending` | sessionStorage, this tab | `{ step: 'enter', email, sentAt, expiresAt }` | the code |
| (in memory) | the page | the token after sign-in, and which records are void | |
| `login.account.<slug\|account>` | sessionStorage, this tab | `{ userId, stage, newEmail, sentAt, expiresAt }`, where `userId` is the signed-in person's id from the session | either code |
| `login.session.<slug>` | localStorage | `{ backendName: 'github', token }`, written when a Site binds (editor, Site settings, People or from-site Account) | an address |
| `login.session.account` | localStorage | `{ token }`, written only when standalone Account binds `@account` | an address |
| `login.language` | localStorage | the chosen language | |

Retained context is nonsecret: an address the person typed and timestamps. A code is never stored, logged, put in a URL or sent anywhere except the code check it was typed for. A token is held in memory until an editor opens, and then only under its site's key.

**Blocked storage.** Each rule says what happens when a read, write or removal throws.
- **Restorable context** (`login.pending`, `login.account.<slug>`, `login.language`): a failed write never stops the current screen. It only loses what a reload or a language change would have restored, and the person is told once, near the task, with the storage warning in the copy.
- **The editor session** (`login.session.<slug>`): writing it is a prerequisite for opening the editor directly (H-2). If the write fails, the editor does not open.
- **Removals:** a failed removal never turns a server success into a reported failure. The page keeps going from the server's outcome and remembers in memory that the record is void. If a void record comes back after a reload, it restores a screen for the same tab and person. Its code may still work until it expires on the server or is consumed, and every server request gets its normal reply. Nothing is revealed that the person did not already see. A stale `login.session.<slug>` is either still the person's own valid session or already rejected by the server (401), and every 401 sends the person to sign in.

**Reading a record.** A `login.pending` or `login.account.<slug>` record is used only if it parses, has every field with the right type, its `step` or `stage` is one this document defines, `sentAt <= now`, and `expiresAt` equals `sentAt + 300000` and is not more than 5 minutes ahead of now. Any other record is removed and treated as absent. A new record always replaces the old one whole. Records are never merged.

**Reload and language change are the same event.** The language toggle reloads the page with `?lang=`, so every reload rule below also applies to a language change.

**Clock.** `sentAt` is taken just before a code request leaves the browser, and `expiresAt = sentAt + 300000`. The server creates the code after that moment, so the local deadline is never later than the code's real expiry. No live per-second countdown is shown.

## Sign-in

### Stages

| Stage | Shown | Retained | Leaves by |
| --- | --- | --- | --- |
| **Email** | Step 1 of 2, the email field, the send action | the typed address, in the field | S-1 to S-3 |
| **Code** | Step 2 of 2, the neutral sent statement naming the address, the code field, Sign in, Request another code, Change email address | `login.pending` | S-4 to S-12 |
| **Code, expired** | the same screen with the deadline message, Sign in disabled and Request another code as the main action | `login.pending` | S-8, S-9 |
| **Sites** | the site list, the single-site jump, the switch question or the empty message | the token, in memory only | S-13 to S-17 |
| **Opening** | the editor loading screen, or in a popup the hand-off status | `login.session.<slug>` (direct only) | H-1 to H-7 |

### Rules

**S-1. Send from Email.** The request is `send-verification-otp` with `type: 'sign-in'`, the address trimmed, and the language and theme headers. The button reads "Requesting a code…" while busy. On any 2xx: go to Code, record `sentAt` and `expiresAt`, save `login.pending`, and move focus to the code field. If the save throws, stay on Code and show the storage warning.

**S-2. Send fails.** On a 429, stay on Email with the S-12 message. On a lost response, a network error or another status, stay on Email with the request failure message. The address stays in the field. The request may have reached the server, so a later code may still arrive; the next successful request replaces it (fixed facts).

**S-3. Email validation.** The browser's native email check runs first. No request is sent for an invalid address.

**S-4. Code format.** Before the check, the app removes separators and tests the result:
- Separators are spaces, tabs, no-break spaces, zero-width spaces, hyphen-minus and en dashes, anywhere in the value.
- What remains must be exactly six ASCII digits. Leading zeros are kept.
- Anything else is a format error, and no request is sent: letters, other punctuation (a full stop included), other digit scripts, or more or fewer than six digits. Digits are never pulled out of surrounding text.
- The field must accept a pasted value longer than six characters, so `maxlength` is not 6. Normalizing happens on submit and may also tidy the field on paste.

The format error is "Enter the 6-digit code from the email. You can paste it." in the page language, tied to the field with `aria-describedby` and `aria-invalid`, with focus on the field.

Required pastes: `123456`, ` 123456`, `123456 `, `123 456`, `123-456`, `000123`. Required refusals: `12345`, `1234567`, `12a456`, `Code: 123456`, `123456.`.

**S-5. Sign in from Code.** The request is `sign-in/email-otp` with the address and the normalized code. The button reads "Checking code…" while busy.
- On 2xx with a token: clear `login.pending`, keep the token in memory, and load the sites (S-13).
- On 2xx without a token: treat it as a lost response (S-7).

**S-6. Code refused.** On a 400 (every unusable code), stay on Code with "That code did not work. Check the latest email, or request another code." The digits stay and are selected, the error is tied to the field, and focus is on the field. On a 429, stay with the S-12 message. Nothing in the app says whether the code was wrong, expired, exhausted or replaced.

**S-7. Lost check.** On a network error or lost response, stay on Code with the request failure message and keep the digits. If the lost reply was a success, the code is now consumed, a retry gets S-6, and the person requests another code. That is accepted.

**S-8. Request another code**, from Code or Code, expired. This is the same request as S-1 for the retained address, with "Requesting a code…" on the action.
- On 2xx: clear the digits, record the new deadline, save `login.pending`, leave the expired state, show "Request received. Check your inbox and junk mail. Use the latest code.", and focus the code field.
- On 429, a failure or a lost response: keep the digits and the current deadline, and show the matching S-2 message. Digits are cleared only after an accepted request.

**S-9. Change email address**, from Code or Code, expired. Go to Email with the address still in the field, clear the digits, clear `login.pending`, and focus the email field. The code already sent stays valid on the server until it expires or is replaced. That is harmless.

**S-10. Local deadline.** When `expiresAt` passes on Code, the screen stays on Code and enters Code, expired:
- "This code request has expired. Request another code to continue." is tied to the field.
- Sign in is disabled. The digits stay.
- If focus was on Sign in, it moves to Request another code. Otherwise focus does not move.
- Nothing goes back to Email, and no error appears on another stage.

**S-11. Reload or language change on Code.** `readStep` restores the stage from `login.pending`:
- **Before `expiresAt`:** Code, with the address and the neutral statement. The digits are empty, because the code is never stored.
- **Within 30 minutes after `expiresAt`:** Code, expired (S-10), with the address.
- **Later, unreadable, or failing the sanity bound** (`expiresAt` more than 5 minutes ahead of now): clear the record and show Email, empty.
- **Storage that cannot be read:** Email, empty. If the write failed earlier, the person was already warned (S-1).

**S-12. Throttle wording.** A throttle message appears only for a 429 from the server. When the reply carries `X-Retry-After`, the message gives that wait rounded up to whole minutes ("Too many requests. Try again in {n} minutes.", with the singular for 1). Without it, the message is "Too many requests. Try again later." A per-IP limit does not depend on the address, so showing its wait reveals nothing about accounts.

**S-13. Sites load.** `GET /auth/sites` with the token. While the request is pending, show "Loading your websites…" in the page language, without a chooser heading or list. A failure shows the failure message and Try again without a chooser heading. Automatic opening never flashes the chooser first.
- On 401: clear the requested site's stored session, then go to Email with "Your sign-in has ended. Sign in again." in the page language.
- On another failure, or a list that fails `validTarget`: stay with the site-list failure message and a Try again that repeats S-13 with the token in memory.

**S-14. One site, or the requested site.** S-17 is checked first: with `?switch` and a listed requested site, the switch question wins, even when it is the only site. Otherwise, if `?site=` names a listed site, or the list has exactly one site, open it (H-1).

**S-15. Several sites.** Show the list with one heading, and one Open editor action per site. Opening one marks only that row as busy.

**S-16. No site.** The empty message replaces the list and its heading, with Sign out. No empty card is drawn.

**S-17. Switch.** With `?switch` and a listed requested site, show the switch question with Sign out and continue and Keep editing.
- Sign out and continue posts `sign-out` with the token. On success it removes `login.session.<requested>` and returns to Email with the normal sign-in heading, explanation, email field and send action. No switch explanation or additional notice is shown. On failure, including the Worker's 502 `Session still active`, it stays with the request failure message.
- Keep editing opens the requested site (H-1). Binding the same site again is accepted by the Worker.
- If removing the stored session fails after a successful sign-out, the sign-out still counts (the server has ended the session) and the stale token gets a 401 wherever it is used.
- Clearing storage alone is never a sign-out.

**S-18. Turnstile check (optional).** Off unless both `TURNSTILE_SITE_KEY` and `TURNSTILE_SECRET_KEY` are non-empty. When on, the sign-in shell carries `data-turnstile` and widens only `script-src` and `frame-src` to allow `https://challenges.cloudflare.com`. The sign-in page loads Turnstile lazily with `appearance: 'interaction-only'` and explicit execution, staying calm with no layout shift on load and revealing the widget only if Cloudflare asks for an interaction. Each protected request (email code send with `sign-in-email`, password sign-in with `sign-in-password`, SMS code send with `sign-in-sms`) acquires a fresh token, sends it in `X-Turnstile-Token`, and resets the widget afterwards. If the script cannot load, verification fails, or the server answers 403, the page stays on the current step with a clear, neutral retry message. Code checks, passkeys, the second step and Account are never gated.

**Reload on Sites.** The token is in memory only, so a reload returns to Email, and a new code is needed. This is accepted: a token is never written before an editor opens.

## Editor hand-off

**H-1. Bind.** `POST /auth/bind` with the slug.
- On 401: go to Email (as S-13).
- On 403 or another failure: show the open failure on that row with Try again.
- A session is bound once. A second bind to another site is refused by the Worker.

**H-2. Direct opening.** Write `login.session.<slug>`.
- If the write throws, stay with "This browser is blocking the storage sign-in needs. Allow site data for login.yesid.dev, then try again." in the page language.
- Otherwise clear `login.pending` and go to `/<slug>/`.

**H-3. Editor loading screen.** It names the site when its label is known, and says "Opening your editor…" otherwise. The live region holds a sentence, never only punctuation. The screen uses the family `'Inter Variable'`, which `fonts.css` declares.
- If the stored token is missing or the session check returns 401, the editor clears the key and goes to `/?site=<slug>`.
- Any other failure shows the failure message with Try again (reload) and help.

**H-4. Popup requested.** In `/auth/popup`, after H-1, the popup captures `window.opener` once and runs one handshake at a time.
- If the captured opener is null or `closed`, show "Open sign-in from your editor, then try again." The token is not handed over, and the code challenge is replaced.
- Otherwise install one message listener, post `authorizing:github` to the captured opener with this origin as the target, and start a 10-second timer. The hand-off is **requested**. The screen replaces the code challenge with "Opening the editor…" and shows no form.

**H-5. Popup acknowledged.** The hand-off is **acknowledged** only by a message whose `origin` is this origin, whose `source` is the captured opener and whose data is exactly `authorizing:github`. On the first acknowledgement:
- post exactly `'authorization:github:success:' + JSON.stringify({ token })` to the captured opener, with this origin as the target;
- remove the listener and the timer;
- show "Sign-in confirmed. Return to your editor window to continue."

The token is posted once per popup. A non-null opener alone is never success.

**H-6. No acknowledgement.** If the timer ends first, show "We could not reach your editor window." with Try again.
- The listener stays installed. A late acknowledgement is accepted and follows H-5.
- Try again posts `authorizing:github` again and restarts the timer. It never installs a second listener.
- If the opener is `closed` when the timer ends or Try again is pressed, show the H-4 missing-opener message, then remove the listener and the timer.
- The token is never posted before an acknowledgement.

**H-7. Closing.** The editor may close the popup after success. The popup never claims that unsaved work in the editor is safe or lost. Leaving or closing the popup removes the listener and the timer. A `pagehide` with `persisted: true` keeps the handshake active so restoring the popup from the back-forward cache can still accept acknowledgement or offer retry.

## Account and Site settings

Account lives at `/account` (standalone, using an `@account`-bound session stored in `login.session.account`) and at `/account?site=<slug>` (from a site, using that site's `login.session.<slug>`). Both hold only person-wide settings (email, passkeys, two-step verification, password, phone) and are open to every signed-in role. Site-specific Connected AI apps and the copyable Site MCP address live at `/<slug>/settings` for every member role on that site (requiring a session bound to `<slug>`), alongside People at `/<slug>/people` for Owner and IT.

### Stages

| Stage | Shown | Request on submit | Consumes | Retained |
| --- | --- | --- | --- | --- |
| **A0 Restoring** | the page, with the form disabled | `/auth/session` | | |
| **A1 New address** | the current address, named; the new-address field | `send-verification-otp` with `type: 'email-verification'`: a code to the **current** address | an Account budget slot | `login.account.<slug>` with `newEmail` |
| **A2 Current code** | both addresses, named; the code field | `request-email-change` with `newEmail` and the current code: the server checks it and sends a code to the **new** address | the current-address code; a budget slot | `newEmail`, deadline |
| **A3 New code** | both addresses, named; the code field | `change-email` with `newEmail` and the new code | the new-address code | `newEmail`, deadline |
| **A4 Done** | "Sign in with your new email", without a form | | the session (the token is removed) | nothing |

### Rules

**A-1. Restore.**
- If a non-empty `site` query is not a valid target, go to `/`. Without a valid token (`login.session.<slug>` or `login.session.account`), if the session is gone (401 or no session), Account is not allowed for this session (403), or no matching site is listed: go to `/?site=<slug>&to=account` (with a valid site) or `/?account=1` (standalone), with the language. Signing in again comes back to Account.
- On any other failure (a network failure, a 429, a 5xx, another status or a malformed reply): keep the form disabled, say which step failed ("We could not load your account. Try again."), and offer Retry, which repeats A-1.
- The form is never enabled until A-1 succeeds.

**A-2. Messages before any code.** No code message ("That code did not work…") appears before the person has submitted a code. No sign-in failure message ("Could not sign in") appears to a signed-in person. Each failure names its operation: sending a code to the current address, sending a code to the new address, or changing the address.

**Every Account request.** A 401 follows A-9. A 429 shows the S-12 message, with the wait when `X-Retry-After` is present (the Account budget sends none). A 400 on a code shows the S-6 message, worded identically, and the app never says why. Any other status, a malformed reply or a lost response shows the failure for that operation:
- A1: "We could not send a code to your current address. Try again."
- A2: "We could not check this code or send a code to your new address. Try again or start again."
- A3: "We could not change your email. Try again or start again."

**A-3. A1 to A2.** On 2xx: replace the record with `{ userId, stage: 'current', newEmail, sentAt, expiresAt }`, go to A2, clear the code field and focus it. On anything else: stay on A1 with the address kept.

**A-4. A2 to A3.** Code format as S-4, with the same paste table.
- On 2xx: replace the record with stage `new` and a new deadline, go to A3, clear the digits, and say a code was sent to the new address if it can be used. The server replies the same when the address is taken.
- On any failure: stay on A2 with the digits kept. A 400 can follow a consumed correct code (fixed facts), so A2 always offers both a retry with the same field and Start again (A-6). Nothing claims the code is still usable.

**A-5. A3 to A4.** Code format as S-4.
- On 2xx: remove `login.session.<slug>` and `login.account.<slug>` and show A4. If a removal fails, A4 is still shown: the trigger has deleted every session, so a stale token gets a 401. The Worker notifies the old address.
- On a 400 or another failure: stay on A3 with the digits kept, and offer Start again (A-6).
- On a lost response: say the change may have happened, and offer "Sign in with your new email" and "Sign in with your current email".

**A-6. Back, Request another code, and Start again.** A record is always replaced whole, never edited.
- **In A2:** Request another code repeats A1's request for the same new address. On 2xx it stays on A2, clears the digits, replaces the record with stage `current` and a new deadline, and focuses the field. On any failure it stays on A2 with the digits and the record unchanged, and shows the S-12 message or the A1 failure message. Back and Start again both return to A1 with the address kept, the digits cleared and the record replaced by stage `address`.
- **In A3:** a code cannot be sent alone, because the current-address code is consumed. Request another code, Back and Start again all return to A1 with the new address kept, the digits cleared and the record replaced by stage `address`. A new current-address code is needed, and a short note says so, so a second code to the current address is no surprise.
- Another tab can request a code for the same person and replace this tab's challenge. The next check then fails with the neutral S-6 reply, and Start again recovers.

**A-7. Deadlines.** At the local deadline in A2 or A3, the stage stays with the deadline message and Request another code (A-6). The digits stay, and the submit action is disabled.

**A-8. Reload or language change.** After A-1 succeeds, read `login.account.<slug>` under "Reading a record". A record whose `userId` is not the signed-in person's is removed and treated as absent.
- Stage `address` (written by Back or Start again; `sentAt` is the moment it was written), within 35 minutes of `sentAt`: A1 with `newEmail`.
- Stage `current` or `new`, before its deadline: restore A2 or A3 with an empty code.
- Stage `current` or `new`, within 30 minutes after its deadline: A1 with `newEmail` and the deadline message.
- Anything else, no record, or unreadable storage: A1, empty.
- A4 is never restored. The token is already gone, so A-1 sends the person to sign in.

**A-9. 401 at any stage.** The session ended. Remove `login.account.<slug|account>` (a failure is ignored, and the `userId` check covers a stale record) and go to `/?site=<slug>&to=account&lang=<locale>` (from a site) or `/?account=1&lang=<locale>` (standalone).

## Passkeys

Passkeys belong to the person, so one added from any site's Account signs in to every site and yesid.dev service. The page keeps nothing about them in the browser: no record, no flag, no remembered method.

**P-1. Sign in with a passkey.** On Email, "Sign in with a passkey" appears below the form when the browser has `PublicKeyCredential`, decided before the first paint so nothing moves. It asks for options, runs the browser's passkey prompt and sends the answer with the challenge header. On success it goes straight to the site list (S-13), skipping Code. Closing the prompt changes nothing on screen. A 400 shows "That passkey did not work. Choose another one, or get a code by email." A 429 shows the S-12 message. Anything else shows "We could not use a passkey right now. Get a code by email instead." The email form stays usable throughout.

**P-2. Passkey suggestions.** When the person enters the email field, and only then, the browser is asked to offer saved passkeys among its suggestions (`autocomplete="email webauthn"`). Loading the page makes no passkey request. Picking a suggestion follows P-1 without marking the page busy, and only a refusal of the picked passkey is shown; a suggestion ceremony that fails on its own stays silent. Sending a code cancels the waiting suggestion.

**P-3. Add or remove a passkey.** Account lists the person's passkeys with their date and whether they are synced. Adding or removing one needs a confirmation (P-4) less than 10 minutes old; otherwise the action first asks to confirm, then carries on with what was asked. A refusal for a missing confirmation (403) asks again. At 10 passkeys, adding says to remove one first. Closing the browser prompt during an addition adds nothing and shows no error.

**P-4. Confirm it is you.** "Confirm it is you" names the current address and sends it a security code (`send-verification-otp`, `type: 'email-verification'`, `X-Login-Purpose: security`), worded as a security code, under the Account budget. The code field follows S-4 and S-6. A correct code opens the 10-minute window for this session only and runs the waiting action. Cancel closes the confirmation without sending anything more.

## Two-step verification and password

**T-1. Sign in with a password.** "Use my password" below the Email form adds a password field to the same form and drops the step counter; "Get a code by email instead" removes it. Signing in posts `sign-in/email` with the address and password only. A 400 shows "That email and password did not work. Check them, or get a code by email." with focus back in the password field; a 429 shows the S-12 message. Without a second step it goes to the site list (S-13).

**T-2. Second step.** A sign-in reply carrying `X-Login-Second-Factor: required` (from a code, a password, or later an SMS code) goes to Second step and keeps its token in memory only. Second step asks for the 6-digit app code, with "Use a recovery code" switching the field to a recovery code. Nothing about it is stored in the browser, so a reload starts sign-in again.

**T-3. Finish or leave the second step.** A correct code goes to the site list. A 400 shows "That code did not work. Use the newest code from your app, or a recovery code." tied to the field; a 429 (locked) shows the S-12 message; a 401 (more than 10 minutes, or the session ended) returns to Email with the session-ended message. "Change email address" returns to Email and forgets the unfinished session.

**T-4. Passkeys skip it.** A passkey is already two factors, so P-1 never shows Second step.

**W-1. Turn on two-step verification.** On Account, after P-4, "Turn on two-step verification" shows a QR code drawn on the page (never fetched from elsewhere), the key in groups of four for typing by hand, and a field for the app's first code. A wrong code keeps the setup with the S-6-style message. A correct code turns it on, signs out the person's other sessions (they never passed a second step), and shows the 10 recovery codes once, with Copy and "I have saved these codes".

**W-2. While it is on.** Account says it is on and how many recovery codes are left, and offers "New recovery codes" (the old ones stop working) and "Turn off". Both need P-4, which then asks for an app code or a recovery code directly, without sending an email.

**W-3. Password.** "Add a password" or "Change password" opens a new-password field (12 to 128 characters, checked before sending). Saving needs P-4. A breached password shows "This password appears in known data breaches. Choose another one." "Remove password" also needs P-4. Replacing a password signs out the person's other sessions; adding a first one does not.

**W-4. Notices.** Saving a password and turning two-step verification off send the current address a notice, as adding a passkey does (P-3).

## SMS codes (optional, gated by flag)

SMS sign-in is off by default and active only when `SMS_SIGN_IN === 'on'` with non-empty `TELNYX_API_KEY` and `TELNYX_FROM`. While off, every SMS route answers 404 `Not found`, no SMS UI appears on sign-in, and no Telnyx request is made; only removing a number saved earlier still works (M-4).

**M-1. Request an SMS code.** When the server shell carries `data-sms="on"`, "Get a code by text message" beside the password choice switches the Email form to a `+1` North American phone field (`type="tel"`, `autocomplete="tel"`, `inputmode="tel"`). Invalid or blocked `+1` numbers (toll-free, premium `900`/`976`, N11 service codes, non-geographic codes, and non-CA/US NANP territories) stay local with a format error; allowed numbers normalize to `+1NXXNXXXXXX` and post `/auth/sms/send` with `X-Login-Language`. On any 2xx, the screen moves to the SMS code step with a neutral sent statement naming the masked number (last two digits) and keeps the full phone number in memory only (never in `sessionStorage`, so a reload returns to Email). On 429, it shows the S-12 throttle message; on any other failure it stays on the phone field. The server answers the same 200 `{ "success": true }` after at least 1 second whether or not the number belongs to an eligible Member, whether the per-phone budget or global daily cap was spent, or whether Telnyx accepted delivery: the code is stored and sent in the background, as email codes are, so a Telnyx round trip never makes a known number answer slower.

**M-2. Sign in with an SMS code.** Code format follows S-4 (`autocomplete="one-time-code"`). Submitting posts `/auth/sms/sign-in` `{ phone, code }`. Every refusal (wrong, expired, exhausted, replaced, unknown number, per-phone check cap, or removed Member refused by `session_needs_site`) answers 400 `Invalid or expired code` after at least 1 second and shows the neutral SMS code error with focus and selection on the field. On 2xx with `set-auth-token`, two-step verification still applies (T-2) before loading the site list (S-13).

**M-3. Resend, change number and deadline.** Request another code repeats M-1 for the current phone number, clears the digits on 2xx, starts a 30-second UI resend cooldown (cleared on expiry or leaving the step), and resets the 5-minute deadline; a 429 or failure keeps the digits and deadline. At the local deadline the screen follows S-10. Change phone number returns to the phone field with the number kept.

**M-4. Manage a phone number on Account.** When `GET /auth/security` reports `sms: true`, or a number is saved, Account shows a Phone section with the masked saved number (last two digits, e.g. `+1 ••• ••• ••23`) or none; with SMS off it offers only removal. Enrolling or changing a number requires an explicit unchecked consent checkbox (naming `yesid.dev` / `login.yesid.dev`, message frequency, message and data rates, `STOP`/`ARRET`/`HELP`, and Privacy Policy / Terms links) before requesting a code. Adding, changing or removing a number requires a live Confirmation (P-4). `POST /auth/security/phone` sends an enrollment code under the same D1 budgets and answers the same 200 success when another person already uses that number (sending nothing), and finishes that check in the background so its timing cannot tell. `POST /auth/security/phone/confirm` saves the number (unique; conflicts read as the neutral 400) and sends the current address a "Phone number added" notice. `DELETE /auth/security/phone` removes the number and clears pending codes.
