<script lang="ts">
  import { onMount, tick } from 'svelte';
  import { Card } from '@yesid/ui/card';
  import { Button } from '@yesid/ui/button';
  import { Input } from '@yesid/ui/input';
  import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@yesid/ui/collapsible';
  import { ChevronToggle } from '@yesid/ui/brand';
  import { maskPhone } from '../src/phone.ts';
  import Chrome from './Chrome.svelte';
  import { copy, peopleCopy, siteSettingsCopy, throttleMessage } from './copy.ts';
  import { ACCOUNT_KEY, createController, popupHandover, siteKey, validTarget, type State } from './controller.ts';
  import { initialLocale } from './preferences.ts';
  import { browserStorage } from './step.ts';
  import { browserSupportsWebAuthnAutofill } from '@simplewebauthn/browser';
  import { browserWebAuthn, passkeySignIn, passkeysAvailable } from './passkey.ts';
  import { createBrowserTurnstile } from './turnstile.ts';
  import { arrive } from './motion.ts';
  import { afterSignIn } from './oauth/consent-controller.ts';

  const locale = initialLocale(), text = copy[locale], peopleText = peopleCopy[locale], siteSettingsText = siteSettingsCopy[locale];
  const popup = location.pathname === '/auth/popup';
  const localStore = browserStorage('localStorage');
  const turnstileKey = typeof document !== 'undefined' ? (document.documentElement.dataset.turnstile?.trim() || '') : '';
  let turnstileHost = $state<HTMLElement | null>(null), turnstileInteractive = $state(false);
  const turnstile = turnstileKey ? createBrowserTurnstile({
    siteKey: turnstileKey, locale, getHost: () => turnstileHost,
    getTheme: () => document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light',
    onInteractive: visible => { turnstileInteractive = visible; }
  }) : undefined;
  const controller = createController({
    fetch: (...args) => window.fetch(...args), storage: localStore, sessionStorage: browserStorage('sessionStorage'),
    search: location.search, navigate: path => location.assign(afterSignIn(browserStorage('sessionStorage'), path)), handOver: (token, update) => popupHandover(window, token, update),
    turnstile,
    onExpire: () => { if (document.activeElement?.id === 'sign-in') void tick().then(() => resendButton?.focus({ preventScroll: true })); }
  }, popup, value => {
    const changed = view.step !== value.step || view.switching !== value.switching || view.empty !== value.empty || (view.message === 'connected') !== (value.message === 'connected');
    // Once a resumed session has left the Site load (to the list, or back to sign-in when it has ended), the screen is its own again.
    if (restoring && view.step === 'loadingSites' && value.step !== 'loadingSites') restoring = false;
    view = value;
    if (changed && value.step !== 'enter' && value.step !== 'loadingSites') void tick().then(() => value.step === 'sitesFailure' ? messageElement?.focus() : heading?.focus());
  });

  let view = $state<State>(controller.state), email = $state(controller.state.email), phone = $state(''), code = $state('');
  let messageElement = $state<HTMLParagraphElement>(), heading = $state<HTMLHeadingElement>();
  let codeInput = $state<HTMLInputElement | null>(null), emailInput = $state<HTMLInputElement | null>(null), phoneInput = $state<HTMLInputElement | null>(null), resendButton = $state<HTMLButtonElement | null>(null);
  // Known before the first paint, so neither the passkey nor the SMS choice ever appears late or moves the form.
  const passkeys = passkeysAvailable();
  const sms = typeof document !== 'undefined' && document.documentElement.dataset.sms === 'on';
  /** A stored session for the requested Site or Account resumes straight to the Site list, so the email form never flashes first. */
  const resuming = (() => {
    if (popup || controller.state.step !== 'ask') return false;
    const key = validTarget(controller.requested) ? siteKey(controller.requested) : controller.accountTarget ? ACCOUNT_KEY : '';
    if (!key) return false;
    try { const stored = JSON.parse(localStore.getItem(key) || 'null'); return typeof stored?.token === 'string' && Boolean(stored.token); } catch { return false; }
  })();
  let restoring = $state(resuming);
  const switchRequest = new URLSearchParams(location.search).has('switch');
  let autofill = false;
  let askMode = $state<'email' | 'password' | 'sms'>('email'), password = $state(''), recovery = $state(false), secondCode = $state('');
  let passwordInput = $state<HTMLInputElement | null>(null), secondInput = $state<HTMLInputElement | null>(null);
  let othersOpen = $state(false);
  let smsResendCooldown = $state(0);
  let smsResendTimer: ReturnType<typeof setInterval> | null = null;
  const SMS_RESEND_COOLDOWN_SEC = 30;
  function stopSmsCooldown() {
    if (smsResendTimer !== null) { clearInterval(smsResendTimer); smsResendTimer = null; }
    smsResendCooldown = 0;
  }
  function startSmsCooldown() {
    stopSmsCooldown();
    smsResendCooldown = SMS_RESEND_COOLDOWN_SEC;
    smsResendTimer = setInterval(() => {
      if (smsResendCooldown <= 1) stopSmsCooldown();
      else smsResendCooldown -= 1;
    }, 1000);
  }
  $effect(() => { if (view.step !== 'enter' || view.channel !== 'sms' || view.expired) stopSmsCooldown(); });
  const modes: ('email' | 'password' | 'sms')[] = sms ? ['email', 'password', 'sms'] : ['email', 'password'];
  const others = $derived(modes.filter(mode => mode !== askMode));
  const otherLabel = { email: text.useCode, password: text.usePassword, sms: text.useSms };

  const loading = $derived(view.step === 'loadingSites' || (restoring && view.step === 'ask'));
  const screenTitle = $derived(view.step === 'second' ? text.secondTitle : view.step === 'enter' ? view.channel === 'sms' ? text.smsCodeTitle : text.codeTitle : view.step === 'opening' ? view.message === 'connected' ? text.connected : text.openingEditor : loading ? text.loadingSites : view.step === 'sitesFailure' ? text.sitesError : view.step === 'sites' ? view.empty ? text.empty : view.switching ? text.switchWebsites : text.choose : text.title);
  const fieldMessage = $derived(view.expired ? text.expired : view.message === 'format' || view.message === 'invalid' || view.message === 'secondInvalid' || view.message === 'smsFormat' || view.message === 'smsInvalid' || view.message === 'phoneInvalid' ? text[view.message] : '');
  const statusMessage = $derived(view.message === 'rate' ? throttleMessage(locale, view.retryMinutes) : view.message && !['neutral', 'smsNeutral', 'format', 'smsFormat', 'invalid', 'smsInvalid', 'phoneInvalid', 'secondInvalid', 'empty', 'connected', 'reopen', 'openingEditor', 'handoverFailed'].includes(view.message) ? text[view.message] : '');
  const announcement = $derived([view.step === 'sites' && (view.message === 'switchNotice' || (view.message === 'editorStorage' && Boolean(view.openError))) ? '' : statusMessage, view.storageWarning ? text.noRestore : ''].filter(Boolean).join(' '));
  const currentSite = $derived(view.switching ? view.sites.find(site => site.slug === controller.requested) : undefined);
  const canManageCurrent = $derived(currentSite?.role === 'owner' || currentSite?.role === 'it');

  async function back() { if (view.busy) return; code = ''; controller.back(); await tick(); (askMode === 'sms' ? phoneInput : emailInput)?.focus(); }
  /** Saved passkeys join the email field's suggestions once the person is in it, never on page load. */
  async function offerAutofill() {
    if (!passkeys || autofill || view.busy) return;
    autofill = true;
    try {
      if (await browserSupportsWebAuthnAutofill()) await controller.usePasskey(() => passkeySignIn(window.fetch.bind(window), browserWebAuthn, true), true);
    } finally { autofill = false; }
  }
  async function usePasskey() {
    if (view.busy) return;
    await controller.usePasskey(() => passkeySignIn(window.fetch.bind(window), browserWebAuthn));
  }
  async function requestCode(resending = false) {
    if (view.busy) return;
    if (passkeys) browserWebAuthn.cancel();
    const sent = await controller.send(email, locale, document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light', resending);
    if (!sent) { await tick(); (resending ? resendButton : emailInput)?.focus(); return; }
    email = view.email; code = ''; await tick(); codeInput?.focus({ preventScroll: true }); window.scrollTo({ top: 0 });
  }
  async function requestSmsCode(resending = false) {
    if (view.busy || (resending && smsResendCooldown > 0)) return;
    if (passkeys) browserWebAuthn.cancel();
    const sent = await controller.sendSms(phone, locale, resending);
    if (!sent) { await tick(); (resending ? resendButton : phoneInput)?.focus(); return; }
    if (resending) startSmsCooldown();
    phone = view.phone; code = ''; await tick(); codeInput?.focus({ preventScroll: true }); window.scrollTo({ top: 0 });
  }
  async function verify() {
    if (view.busy) return;
    if (view.channel === 'sms') await controller.verifySms(phone, code);
    else await controller.verify(email, code);
    await tick();
    if (view.message === 'format' || view.message === 'invalid' || view.message === 'smsFormat' || view.message === 'smsInvalid') {
      codeInput?.focus();
      if (view.message === 'invalid' || view.message === 'smsInvalid') codeInput?.select();
    } else if (view.step === 'second') { secondCode = ''; secondInput?.focus(); }
  }
  async function submitAsk() {
    if (askMode === 'sms') return requestSmsCode();
    if (askMode === 'email') return requestCode();
    if (view.busy) return;
    if (passkeys) browserWebAuthn.cancel();
    await controller.signInWithPassword(email, password); await tick();
    if (view.step === 'second') { password = ''; secondCode = ''; secondInput?.focus(); }
    else if (view.message === 'passwordInvalid') { passwordInput?.focus(); passwordInput?.select(); }
  }
  async function switchAsk(next: 'email' | 'password' | 'sms') {
    if (next === 'sms' && !sms) return;
    askMode = next; password = '';
    // Back on the default path, the other ways fold away again.
    if (next === 'email') othersOpen = false;
    if (view.message) controller.back();
    await tick();
    (next === 'password' ? passwordInput : next === 'sms' ? phoneInput : emailInput)?.focus();
  }
  async function finishSecond() {
    await controller.secondStep(secondCode); await tick();
    if (view.message === 'secondInvalid') { secondInput?.focus(); secondInput?.select(); }
  }
  async function toggleRecovery() { recovery = !recovery; secondCode = ''; await tick(); secondInput?.focus(); }
  onMount(() => {
    void controller.restore().finally(() => { restoring = false; });
    turnstile?.preload();
    const leave = (event: PageTransitionEvent) => { if (!event.persisted) { controller.dispose(); turnstile?.dispose(); } };
    const show = (event: PageTransitionEvent) => {
      if (!event.persisted || popup) return;
      if (validTarget(controller.requested) || controller.accountTarget) void controller.restore();
      else if (controller.left) location.reload();
    };
    window.addEventListener('pagehide', leave);
    window.addEventListener('pageshow', show);
    return () => { stopSmsCooldown(); controller.dispose(); turnstile?.dispose(); window.removeEventListener('pagehide', leave); window.removeEventListener('pageshow', show); };
  });
</script>
<svelte:head><title>{screenTitle} | yesid.dev</title></svelte:head>
<Chrome {locale} center>
  <main id="main" tabindex="-1">
    {#if !loading && view.step !== 'sitesFailure'}<h1 tabindex="-1" bind:this={heading}>{screenTitle}</h1>{/if}
    {#key view.step}<div class="task" in:arrive>
    {#if !loading && (view.step === 'ask' || view.step === 'enter')}
      {#if askMode !== 'password' || view.step === 'enter'}<p class="task-step">{view.step === 'ask' ? text.step1 : text.step2}</p>{/if}
      <p class="lead">{view.step === 'enter' ? (view.channel === 'sms' ? text.smsCodeLead.replace('{phone}', maskPhone(view.phone)) : text.codeLead.replace('{email}', view.email)) : askMode === 'sms' ? text.phoneLead : text.lead}</p>
    {/if}
    {#if loading}
      <p class="loading-state" class:switch-loading={switchRequest} role="status">{view.opening ? text.openingSite.replace('{site}', view.sites.find(site => site.slug === view.opening)?.label ?? '') : text.loadingSites}</p>
    {:else if view.step === 'ask'}
      <Card edge="neutral" textSize="inherit" class="form-card"><form onsubmit={event => { event.preventDefault(); void submitAsk(); }}>
        {#if askMode === 'sms'}
          <div class="field">
            <label for="phone">{text.phone}</label>
            <Input id="phone" name="phone" type="tel" textSize="body" inputmode="tel" autocomplete="tel" required aria-describedby={fieldMessage ? 'phone-hint phone-error' : 'phone-hint'} invalid={Boolean(fieldMessage)} bind:value={phone} bind:ref={phoneInput} />
            <p id="phone-hint" class="field-hint">{text.phoneHint}</p>
            {#if fieldMessage}<p id="phone-error" class="field-error" role="alert">{fieldMessage}</p>{/if}
          </div>
          <Button type="submit" size="cta" disabled={view.busy}>{view.busy && view.operation === 'send' ? text.requesting : text.send}</Button>
        {:else}
          <div class="field">
            <label for="email">{text.email}</label>
            <Input id="email" name="email" type="email" textSize="body" autocapitalize="none" autocorrect="off" spellcheck={false} autocomplete={passkeys ? 'email webauthn' : 'email'} required bind:value={email} bind:ref={emailInput} onfocus={() => void offerAutofill()} />
          </div>
          {#if askMode === 'password'}
            <div class="field" in:arrive>
              <label for="password">{text.password}</label>
              <Input id="password" name="password" type="password" textSize="body" autocomplete="current-password" required maxlength={128} bind:value={password} bind:ref={passwordInput} />
            </div>
          {/if}
          <Button type="submit" size="cta" disabled={view.busy}>{view.busy && (view.operation === 'send' || view.operation === 'password') ? askMode === 'password' ? text.signingIn : text.requesting : askMode === 'password' ? text.verify : text.send}</Button>
        {/if}
      </form>
      {#if turnstileKey}<div class="turnstile-slot" class:turnstile-interactive={turnstileInteractive} bind:this={turnstileHost}></div>{/if}
      {#if passkeys}<div class="passkey-choice"><p class="or-divider">{text.or}</p><Button type="button" variant="outline" size="cta" wrap disabled={view.busy} onclick={() => void usePasskey()}>{view.busy && view.operation === 'passkey' ? text.passkeyChecking : text.passkey}</Button></div>{/if}
      </Card>
    {:else if view.step === 'second'}
      <p class="lead">{recovery ? text.recoveryLead : text.secondLead}</p>
      <Card edge="neutral" textSize="inherit" class="form-card"><form onsubmit={event => { event.preventDefault(); void finishSecond(); }}>
        <div class="field">
          <label for="second-code">{recovery ? text.recoveryCode : text.secondCode}</label>
          <Input id="second-code" name="second-code" textSize="body" inputmode={recovery ? 'text' : 'numeric'} autocomplete="one-time-code" autocapitalize="none" spellcheck={false}
            aria-describedby={fieldMessage ? 'second-error' : undefined} invalid={Boolean(fieldMessage)} bind:value={secondCode} bind:ref={secondInput} />
          {#key view.codeAttempt}{#if fieldMessage}<p id="second-error" class="field-error" role="alert">{fieldMessage}</p>{/if}{/key}
        </div>
        <Button type="submit" size="cta" disabled={view.busy}>{view.busy && view.operation === 'second' ? text.checking : text.verify}</Button>
      </form></Card>
    {:else if view.step === 'enter'}
      <Card edge="neutral" textSize="inherit" class="form-card"><form onsubmit={event => { event.preventDefault(); void verify(); }}>
        <div class="field">
          <label for="code">{text.code}</label>
          <Input id="code" name="code" textSize="body" inputmode="numeric" autocomplete="one-time-code" aria-describedby={fieldMessage ? "code-error" : undefined} invalid={Boolean(fieldMessage)} bind:value={code} bind:ref={codeInput} />
          {#key view.codeAttempt}{#if fieldMessage}<p id="code-error" class="field-error" role="alert">{fieldMessage}</p>{/if}{/key}
        </div>
        <Button id="sign-in" type="submit" size="cta" disabled={view.busy || view.expired}>{view.busy && view.operation === 'verify' ? text.checking : text.verify}</Button>
      </form>
      {#if turnstileKey}<div class="turnstile-slot" class:turnstile-interactive={turnstileInteractive} bind:this={turnstileHost}></div>{/if}
      </Card>
    {:else if view.step === 'opening'}
      <p role="status">{text[view.message ?? 'openingEditor']}</p>
    {:else if view.step === 'sites' && view.sites.length}
      <Card edge="neutral" textSize="inherit" class="form-card"><div class="sites">
        {#each view.switching ? view.sites.filter(site => site.slug === controller.requested) : view.sites as site (site.slug)}
          <div class="site-row">
            <p class="site-name">{site.label}</p>
            <Button wrap size="cta" variant="outline" disabled={view.busy} aria-busy={view.opening === site.slug} onclick={() => controller.open(site.slug)}>{view.opening === site.slug ? text.openingSite.replace('{site}', site.label) : view.openError === site.slug ? text.retry : view.switching && site.slug === controller.requested ? text.keepEditing : text.openEditor}</Button>
            {#if !view.switching && !popup}
              <div class="site-row-links" role="group" aria-label={site.label}>
                <Button type="button" variant="ghost" class="quiet-action" wrap disabled={view.busy} aria-label={`${siteSettingsText.title} · ${site.label}`} onclick={() => void controller.open(site.slug, 'settings', locale)}>{siteSettingsText.title}</Button>
                {#if site.role === 'owner' || site.role === 'it'}
                  <Button type="button" variant="ghost" class="quiet-action" wrap disabled={view.busy} aria-label={`${peopleText.title} · ${site.label}`} onclick={() => void controller.open(site.slug, 'people', locale)}>{peopleText.title}</Button>
                {/if}
              </div>
            {/if}
            {#if view.openError === site.slug}<p class="site-error" role="status">{view.message === 'editorStorage' ? text.editorStorage : text.openFailure}</p>{/if}
          </div>
        {/each}
      </div>{#if view.switching}<p class="switch-notice" role="status">{text.switchNotice}</p><Button wrap size="cta" disabled={view.busy} onclick={() => controller.switchSite()}>{text.switchSite}</Button>{#if currentSite && !popup}<nav class="switch-links" aria-label={currentSite.label}>{#if view.resumed}<Button wrap size="cta-sm" variant="outline" disabled={view.busy} href={'/account?site=' + encodeURIComponent(currentSite.slug) + '&lang=' + locale}>{peopleText.account}</Button><Button wrap size="cta-sm" variant="outline" disabled={view.busy} href={'/' + encodeURIComponent(currentSite.slug) + '/settings?lang=' + locale}>{siteSettingsText.title}</Button>{#if canManageCurrent}<Button wrap size="cta-sm" variant="outline" disabled={view.busy} href={'/' + encodeURIComponent(currentSite.slug) + '/people?lang=' + locale}>{peopleText.title}</Button>{/if}{:else}<Button type="button" wrap size="cta-sm" variant="outline" disabled={view.busy} onclick={() => void controller.open(currentSite.slug, 'account', locale)}>{peopleText.account}</Button><Button type="button" wrap size="cta-sm" variant="outline" disabled={view.busy} onclick={() => void controller.open(currentSite.slug, 'settings', locale)}>{siteSettingsText.title}</Button>{#if canManageCurrent}<Button type="button" wrap size="cta-sm" variant="outline" disabled={view.busy} onclick={() => void controller.open(currentSite.slug, 'people', locale)}>{peopleText.title}</Button>{/if}{/if}</nav>{/if}{:else if !popup}<div class="switch-links">{#if view.resumed && validTarget(controller.requested)}<Button wrap size="cta-sm" variant="outline" disabled={view.busy} href={'/account?site=' + encodeURIComponent(controller.requested) + '&lang=' + locale}>{peopleText.account}</Button>{:else}<Button type="button" wrap size="cta-sm" variant="outline" disabled={view.busy} aria-busy={view.opening === '@account'} onclick={() => void controller.openAccount(locale)}>{peopleText.account}</Button>{/if}</div>{/if}</Card>
    {/if}
    </div>{/key}
    <p id="sign-in-message" class="message" role="status" tabindex="-1" bind:this={messageElement}>{announcement}</p>
    {#key view.step}<div class="task-after" in:arrive>
    {#if view.step === 'ask' && !loading && others.length}
      <Collapsible bind:open={othersOpen} class="other-ways">
        <CollapsibleTrigger disabled={view.busy}>
          {#snippet child({ props })}<Button {...props} variant="ghost" class="quiet-action other-ways-trigger" wrap>{text.otherWays}<ChevronToggle open={othersOpen} size="sm" /></Button>{/snippet}
        </CollapsibleTrigger>
        <CollapsibleContent>
          <div class="other-ways-list">
            {#each others as mode (mode)}<Button type="button" variant="ghost" class="quiet-action" wrap disabled={view.busy} onclick={() => void switchAsk(mode)}>{otherLabel[mode]}</Button>{/each}
          </div>
        </CollapsibleContent>
      </Collapsible>
    {:else if view.step === 'second'}
      <div class="step-actions"><Button type="button" variant="ghost" class="quiet-action" wrap disabled={view.busy} onclick={() => void toggleRecovery()}>{recovery ? text.useApp : text.useRecovery}</Button><Button type="button" variant="ghost" class="quiet-action" wrap disabled={view.busy} onclick={back}>{text.change}</Button></div>
    {:else if view.step === 'enter'}
      <div class="step-actions"><Button variant="ghost" class="quiet-action" wrap disabled={view.busy || (view.channel === 'sms' && smsResendCooldown > 0)} bind:ref={resendButton} onclick={() => view.channel === 'sms' ? requestSmsCode(true) : requestCode(true)}>{view.busy && view.operation === 'send' ? text.requesting : view.channel === 'sms' && smsResendCooldown > 0 ? text.smsResendWait.replace('{n}', String(smsResendCooldown)) : text.resend}</Button><Button variant="ghost" class="quiet-action" wrap disabled={view.busy} onclick={back}>{view.channel === 'sms' ? text.changePhone : text.change}</Button></div>
    {:else if view.step === 'opening'}
      {#if view.message === 'handoverFailed'}<Button size="cta" onclick={() => controller.retryHandover()}>{text.retry}</Button>{/if}
      {#if view.message === 'reopen'}<a href="/">{text.title}</a>{/if}
    {:else if view.step === 'sites' || view.step === 'sitesFailure'}
      {#if view.message === 'sitesError'}<Button size="cta" disabled={view.busy} onclick={() => controller.retrySites()}>{text.retry}</Button>{/if}
      {#if view.empty}<Button size="cta" variant="outline" disabled={view.busy} onclick={() => controller.switchSite()}>{text.signOut}</Button>{/if}
    {/if}
    </div>{/key}
  </main>
</Chrome>
