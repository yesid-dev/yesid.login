<script lang="ts">
  import { tick, untrack } from 'svelte';
  import { encode } from 'uqr';
  import { Button } from '@yesid/ui/button';
  import { Card } from '@yesid/ui/card';
  import { Input } from '@yesid/ui/input';
  import { Skeleton } from '@yesid/ui/skeleton';
  import { CopyButton } from '@yesid/ui/brand';
  import { copy, accountCopy, type Locale } from './copy.ts';
  import { legalLabels } from './legal/render.ts';
  import { browserWebAuthn, passkeysAvailable } from './passkey.ts';
  import { browserStorage } from './step.ts';
  import { createSecurityController, type PasskeyRow, type SecurityState } from './security-controller.ts';

  let { slug, locale, ready, unavailable = false, onPhoneVisible }: { slug: string; locale: Locale; ready: boolean; unavailable?: boolean; onPhoneVisible?: (visible: boolean) => void } = $props();
  const common = $derived(copy[locale]), text = $derived(accountCopy[locale]), legal = $derived(legalLabels[locale]);
  // The page reads its Site and language once; a change reloads it.
  const controller = createSecurityController({
    ...untrack(() => ({ slug, locale })), theme: () => document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light',
    fetch: (...args) => window.fetch(...args), webAuthn: browserWebAuthn, supported: passkeysAvailable(),
    localStorage: browserStorage('localStorage'), replace: url => location.replace(url)
  }, value => { view = value; });

  // The server shell says whether SMS is on, so the Phone card can hold its place while the methods load.
  const smsShell = typeof document !== 'undefined' && document.documentElement.dataset.sms === 'on';
  let view = $state<SecurityState>(controller.state), code = $state(''), setupCode = $state(''), newPassword = $state(''), editingPassword = $state(false);
  let newPhone = $state(''), phoneCode = $state(''), editingPhone = $state(false), phoneConsent = $state(false), phoneConsentError = $state('');
  let codeInput = $state<HTMLInputElement | null>(null), sendButton = $state<HTMLButtonElement | null>(null), setupInput = $state<HTMLInputElement | null>(null), passwordInput = $state<HTMLInputElement | null>(null);
  let phoneInput = $state<HTMLInputElement | null>(null), phoneCodeInput = $state<HTMLInputElement | null>(null), phoneConsentInput = $state<HTMLInputElement | null>(null);
  const dates = $derived(new Intl.DateTimeFormat(locale === 'en' ? 'en-CA' : locale === 'es' ? 'es-CO' : 'fr-CA', { dateStyle: 'medium' }));
  const label = (row: PasskeyRow) => row.name || text.passkeyDefault;
  const added = (row: PasskeyRow) => {
    const date = row.createdAt === null ? undefined : new Date(row.createdAt);
    return date && !Number.isNaN(date.getTime()) ? text.passkeyAddedOn.replace('{date}', dates.format(date)) : '';
  };
  /** Drawn here as one SVG path, so the secret never reaches a QR service or an image origin. */
  const qr = $derived.by(() => {
    if (!view.setup) return undefined;
    const matrix = encode(view.setup.uri, { ecc: 'M', border: 4 });
    const path = matrix.data.flatMap((row, y) => row.flatMap((on, x) => on ? [`M${x} ${y}h1v1h-1z`] : [])).join('');
    return { size: matrix.size, path };
  });
  type Section = 'passkeys' | 'twoStep' | 'password' | 'phone';
  /** The Confirmation opens inside the section whose change asked for it. */
  const confirmIn = $derived.by((): Section | undefined => {
    const kind = view.confirm?.pending.kind;
    if (!kind) return undefined;
    return kind === 'add' || kind === 'remove' ? 'passkeys' : kind === 'password' || kind === 'passwordRemove' ? 'password' : kind.startsWith('phone') ? 'phone' : 'twoStep';
  });
  // Notices appear in the card the person is working in; a whole-page load failure stays below the cards.
  let acting = $state<Section | undefined>();
  const messageIn = $derived(confirmIn ?? acting);

  const phoneVisible = $derived(Boolean(view.sms || view.phone || (smsShell && !view.loaded)));
  $effect(() => { onPhoneVisible?.(phoneVisible); });

  // Account restores the session first (A-1); the sections wait for it with their place already held.
  let started = false;
  $effect(() => { if (ready && !started) { started = true; void controller.load(); } });

  async function ask(section: Section, action: () => Promise<void>) {
    acting = section;
    await action(); await tick();
    if (view.confirm?.stage === 'send') sendButton?.focus();
    else if (view.confirm?.stage === 'code') codeInput?.focus();
    else if (view.setup) setupInput?.focus();
    else if (view.phoneSetup) phoneCodeInput?.focus();
  }
  async function send() { if (await controller.sendCode()) { code = ''; await tick(); codeInput?.focus(); } }
  async function confirm() {
    const kind = view.confirm?.pending.kind;
    const result = await controller.confirmCode(code);
    if (result === 'invalid') { await tick(); codeInput?.focus(); codeInput?.select(); }
    else if (result === 'confirmed') {
      code = ''; await tick();
      if (kind === 'password') await passwordDone();
      if (view.setup) setupInput?.focus(); else if (view.phoneSetup) { editingPhone = false; phoneCode = ''; phoneConsent = false; phoneConsentError = ''; phoneCodeInput?.focus(); }
    }
  }
  /** A saved password closes its form; a refusal keeps it open with the field focused. */
  async function passwordDone() {
    if (view.confirm) return;
    if (view.passwordMessage) { await tick(); passwordInput?.focus(); return; }
    newPassword = ''; editingPassword = false;
  }
  async function finishSetup() {
    acting = 'twoStep';
    const result = await controller.finishSetup(setupCode);
    if (result === 'invalid') { await tick(); setupInput?.focus(); setupInput?.select(); }
    else if (result === 'done') setupCode = '';
  }
  async function savePassword() {
    await ask('password', () => controller.setPassword(newPassword));
    await passwordDone();
  }
  function closePassword() { editingPassword = false; newPassword = ''; controller.cancel(); }
  async function editPassword() { acting = 'password'; editingPassword = true; newPassword = ''; await tick(); passwordInput?.focus(); }
  async function editPhone() { acting = 'phone'; editingPhone = true; newPhone = ''; phoneCode = ''; phoneConsent = false; phoneConsentError = ''; await tick(); phoneInput?.focus(); }
  async function requestPhoneCode() {
    if (!phoneConsent) {
      phoneConsentError = text.phoneConsentRequired;
      await tick();
      phoneConsentInput?.focus();
      return;
    }
    phoneConsentError = '';
    await ask('phone', () => controller.sendPhoneCode(newPhone));
    if (view.phoneSetup) { editingPhone = false; phoneCode = ''; phoneConsent = false; await tick(); phoneCodeInput?.focus(); }
    else if (view.phoneMessage) { await tick(); phoneInput?.focus(); }
  }
  async function finishPhone() {
    acting = 'phone';
    const result = await controller.confirmPhone(phoneCode);
    if (result === 'invalid') { await tick(); phoneCodeInput?.focus(); phoneCodeInput?.select(); }
    else if (result === 'done') { phoneCode = ''; newPhone = ''; }
  }
</script>

{#snippet pending()}
  {#if !unavailable}<Skeleton class="skeleton-action" />{/if}
{/snippet}

{#snippet notice(section: Section)}
  <p role="status" class="security-message">{messageIn === section ? view.message : ''}</p>
{/snippet}

{#snippet confirmation()}
  {#if view.confirm}
    <div class="confirm-step" role="group" aria-labelledby="confirm-heading">
      <h3 id="confirm-heading">{text.confirmTitle}</h3>
      {#if view.confirm.stage === 'send'}
        <p>{text.confirmLead.replace('{email}', view.email)}</p>
        <div class="card-actions"><Button size="cta" disabled={view.busy} bind:ref={sendButton} onclick={() => void send()}>{text.confirmSend}</Button></div>
      {:else}
        {#if view.twoStep === 'on'}<p>{text.confirmAppLead}</p>{/if}
        <form onsubmit={event => { event.preventDefault(); void confirm(); }}>
          <div class="field">
            <label for="security-code">{view.twoStep === 'on' ? common.secondCode : common.code}</label>
            <Input id="security-code" name="security-code" textSize="body" inputmode={view.twoStep === 'on' ? 'text' : 'numeric'} autocomplete="one-time-code" autocapitalize="none" spellcheck={false} disabled={view.busy}
              aria-describedby={view.confirm.fieldMessage ? 'security-code-error' : undefined} invalid={Boolean(view.confirm.fieldMessage)} bind:value={code} bind:ref={codeInput} />
            {#key view.confirm.codeAttempt}{#if view.confirm.fieldMessage}<p id="security-code-error" class="field-error" role="alert">{view.confirm.fieldMessage}</p>{/if}{/key}
          </div>
          <div class="card-actions"><Button type="submit" size="cta" disabled={view.busy}>{text.confirmAction}</Button></div>
        </form>
      {/if}
      <div class="step-actions">
        {#if view.confirm.stage === 'code' && view.twoStep !== 'on'}<Button type="button" variant="ghost" class="quiet-action" wrap disabled={view.busy} onclick={() => void send()}>{common.resend}</Button>{/if}
        <Button type="button" variant="ghost" class="quiet-action" wrap disabled={view.busy} onclick={() => controller.cancel()}>{text.confirmCancel}</Button>
      </div>
    </div>
  {/if}
{/snippet}

<Card edge="neutral" textSize="inherit" class="settings-card">
  <section class="settings-body" aria-labelledby="passkeys-heading">
    <h2 id="passkeys-heading">{text.passkeys}</h2>
    <p class="lead">{text.passkeysLead}</p>
    {#if !view.loaded}
      {#if !view.failed}{@render pending()}{/if}
    {:else}
      {#if view.passkeys.length}
        <ul class="passkey-list">
          {#each view.passkeys as row (row.id)}
            <li>
              <div class="passkey-meta"><strong>{label(row)}</strong><span>{added(row)}{row.backedUp ? ' · ' + text.passkeySynced : ''}</span></div>
              <Button variant="ghost" class="quiet-action" wrap disabled={view.busy} aria-label={text.passkeyRemoveLabel.replace('{name}', label(row))} onclick={() => ask('passkeys', () => controller.remove(row.id))}>{text.passkeyRemove}</Button>
            </li>
          {/each}
        </ul>
      {:else}
        <p class="settings-note">{text.passkeysNone}</p>
      {/if}
      <div class="card-actions"><Button size="cta" variant="outline" wrap disabled={view.busy || !!view.confirm || !!view.setup} onclick={() => ask('passkeys', () => controller.add())}>{view.adding ? text.passkeyAdding : text.passkeyAdd}</Button></div>
      {#if confirmIn === 'passkeys'}{@render confirmation()}{/if}
    {/if}
    {@render notice('passkeys')}
  </section>
</Card>

<Card edge="neutral" textSize="inherit" class={view.setup || view.recoveryCodes ? 'settings-card settings-card--wide' : 'settings-card'}>
  <section class="settings-body" aria-labelledby="two-step-heading">
    <h2 id="two-step-heading">{text.twoStep}</h2>
    <p class="lead">{text.twoStepLead}</p>
    {#if !view.loaded}
      {#if !view.failed}{@render pending()}{/if}
    {:else if view.recoveryCodes}
      <div class="confirm-step" role="group" aria-labelledby="recovery-heading">
        <h3 id="recovery-heading">{text.recoveryTitle}</h3>
        <p>{text.recoveryLead}</p>
        <ul class="recovery-codes">{#each view.recoveryCodes as recoveryCode}<li>{recoveryCode}</li>{/each}</ul>
        <div class="card-actions">
          <Button type="button" size="cta" wrap onclick={() => { acting = 'twoStep'; controller.dismissRecovery(); }}>{text.recoverySaved}</Button>
          <CopyButton text={view.recoveryCodes.join('\n')} label={text.recoveryCopy} copiedLabel={text.recoveryCopied} />
        </div>
      </div>
    {:else if view.setup}
      <div class="confirm-step" role="group" aria-labelledby="setup-heading">
        <h3 id="setup-heading">{text.twoStepTurnOn}</h3>
        <p>{text.scanLead}</p>
        <div class="setup-grid">
          {#if qr}<svg class="totp-qr" viewBox="0 0 {qr.size} {qr.size}" role="img" aria-label={text.scanLead} shape-rendering="crispEdges"><rect width={qr.size} height={qr.size} fill="#fff" /><path d={qr.path} fill="#000" /></svg>{/if}
          <div class="setup-form">
            <p class="totp-secret">{text.secretLabel} <code>{view.setup.secret.match(/.{1,4}/g)?.join(' ')}</code></p>
            <form onsubmit={event => { event.preventDefault(); void finishSetup(); }}>
              <div class="field">
                <label for="setup-code">{text.setupCode}</label>
                <Input id="setup-code" name="setup-code" textSize="body" inputmode="numeric" autocomplete="one-time-code" disabled={view.busy}
                  aria-describedby={view.setup.fieldMessage ? 'setup-code-error' : undefined} invalid={Boolean(view.setup.fieldMessage)} bind:value={setupCode} bind:ref={setupInput} />
                {#key view.setup.codeAttempt}{#if view.setup.fieldMessage}<p id="setup-code-error" class="field-error" role="alert">{view.setup.fieldMessage}</p>{/if}{/key}
              </div>
              <div class="card-actions"><Button type="submit" size="cta" disabled={view.busy}>{text.confirmAction}</Button></div>
            </form>
          </div>
        </div>
        <div class="step-actions"><Button type="button" variant="ghost" class="quiet-action" wrap disabled={view.busy} onclick={() => controller.cancel()}>{text.confirmCancel}</Button></div>
      </div>
    {:else if view.twoStep === 'on'}
      <p class="settings-state">{text.twoStepIsOn} {text.recoveryLeft.replace('{n}', String(view.recoveryLeft))}</p>
      <div class="step-actions">
        <Button type="button" variant="ghost" class="quiet-action" wrap disabled={view.busy || !!view.confirm} onclick={() => ask('twoStep', () => controller.renewRecovery())}>{text.recoveryRenew}</Button>
        <Button type="button" variant="ghost" class="quiet-action" wrap disabled={view.busy || !!view.confirm} onclick={() => ask('twoStep', () => controller.turnOffTwoStep())}>{text.twoStepTurnOff}</Button>
      </div>
    {:else}
      <div class="card-actions"><Button size="cta" variant="outline" wrap disabled={view.busy || !!view.confirm} onclick={() => ask('twoStep', () => controller.startTwoStep())}>{text.twoStepTurnOn}</Button></div>
    {/if}
    {#if confirmIn === 'twoStep'}{@render confirmation()}{/if}
    {@render notice('twoStep')}
  </section>
</Card>

<Card edge="neutral" textSize="inherit" class="settings-card">
  <section class="settings-body" aria-labelledby="password-heading">
    <h2 id="password-heading">{text.passwordHeading}</h2>
    <p class="lead">{text.passwordLead}</p>
    {#if !view.loaded}
      {#if !view.failed}{@render pending()}{/if}
    {:else}
      {#if view.password}<p class="settings-state">{text.passwordIsSet}</p>{/if}
      {#if editingPassword}
        <form onsubmit={event => { event.preventDefault(); void savePassword(); }}>
          <div class="field">
            <label for="new-password">{text.passwordNew}</label>
            <Input id="new-password" name="new-password" type="password" textSize="body" autocomplete="new-password" minlength={12} maxlength={128} required disabled={view.busy || !!view.confirm}
              aria-describedby={view.passwordMessage ? 'password-hint password-error' : 'password-hint'} invalid={Boolean(view.passwordMessage)} bind:value={newPassword} bind:ref={passwordInput} />
            <p id="password-hint" class="field-hint">{text.passwordHint}</p>
            {#if view.passwordMessage}<p id="password-error" class="field-error" role="alert">{view.passwordMessage}</p>{/if}
          </div>
          <div class="card-actions">
            <Button type="submit" size="cta" disabled={view.busy || !!view.confirm}>{text.passwordSave}</Button>
            <Button type="button" variant="ghost" class="quiet-action" wrap disabled={view.busy || !!view.confirm} onclick={closePassword}>{text.confirmCancel}</Button>
          </div>
        </form>
      {:else}
        <div class="card-actions">
          <Button type="button" size="cta" variant="outline" wrap disabled={view.busy || !!view.confirm} onclick={() => void editPassword()}>{view.password ? text.passwordChange : text.passwordAdd}</Button>
          {#if view.password}<Button type="button" variant="ghost" class="quiet-action" wrap disabled={view.busy || !!view.confirm} onclick={() => ask('password', () => controller.removePassword())}>{text.passwordRemove}</Button>{/if}
        </div>
      {/if}
      {#if confirmIn === 'password'}{@render confirmation()}{/if}
    {/if}
    {@render notice('password')}
  </section>
</Card>

{#if phoneVisible}
  <Card edge="neutral" textSize="inherit" class="settings-card">
    <section class="settings-body" aria-labelledby="phone-heading">
      <h2 id="phone-heading">{text.phoneHeading}</h2>
      <p class="lead">{text.phoneLead}</p>
      {#if !view.loaded}
        {#if !view.failed}{@render pending()}{/if}
      {:else}
      {#if view.phone}<p class="settings-state">{text.phoneCurrent.replace('{phone}', view.phone)}</p>{/if}
      {#if view.phoneSetup}
        <div class="confirm-step" role="group" aria-labelledby="phone-heading">
          <p>{text.phoneCodeLead}</p>
          <form onsubmit={event => { event.preventDefault(); void finishPhone(); }}>
            <div class="field">
              <label for="phone-code">{common.code}</label>
              <Input id="phone-code" name="phone-code" textSize="body" inputmode="numeric" autocomplete="one-time-code" disabled={view.busy}
                aria-describedby={view.phoneSetup.fieldMessage ? 'phone-code-error' : undefined} invalid={Boolean(view.phoneSetup.fieldMessage)} bind:value={phoneCode} bind:ref={phoneCodeInput} />
              {#key view.phoneSetup.codeAttempt}{#if view.phoneSetup.fieldMessage}<p id="phone-code-error" class="field-error" role="alert">{view.phoneSetup.fieldMessage}</p>{/if}{/key}
            </div>
            <div class="card-actions">
              <Button type="submit" size="cta" disabled={view.busy}>{text.confirmAction}</Button>
              <Button type="button" variant="ghost" class="quiet-action" wrap disabled={view.busy} onclick={() => { phoneCode = ''; controller.cancel(); }}>{text.confirmCancel}</Button>
            </div>
          </form>
        </div>
      {:else if editingPhone}
        <form onsubmit={event => { event.preventDefault(); void requestPhoneCode(); }}>
          <div class="field">
            <label for="new-phone">{text.phoneNew}</label>
            <Input id="new-phone" name="new-phone" type="tel" textSize="body" inputmode="tel" autocomplete="tel" required disabled={view.busy || !!view.confirm}
              aria-describedby={view.phoneMessage ? 'new-phone-hint new-phone-error' : 'new-phone-hint'} invalid={Boolean(view.phoneMessage)} bind:value={newPhone} bind:ref={phoneInput} />
            <p id="new-phone-hint" class="field-hint">{common.phoneHint}</p>
            {#if view.phoneMessage}<p id="new-phone-error" class="field-error" role="alert">{view.phoneMessage}</p>{/if}
          </div>
          <div class="consent-group">
            <label class="consent-check" for="phone-consent">
              <input id="phone-consent" name="phone-consent" type="checkbox" aria-required="true" disabled={view.busy || !!view.confirm}
                aria-describedby={phoneConsentError ? 'phone-disclosure phone-consent-error' : 'phone-disclosure'}
                aria-invalid={phoneConsentError ? 'true' : undefined}
                bind:checked={phoneConsent} bind:this={phoneConsentInput}
                onchange={() => { if (phoneConsent) phoneConsentError = ''; }} />
              <span>{text.phoneConsent}</span>
            </label>
            <p id="phone-disclosure" class="field-hint sms-disclosure">
              {text.phoneDisclosure}
              <span class="sms-legal-links"><a href={'/legal/privacy?lang=' + locale}>{legal.privacy}</a> · <a href={'/legal/terms?lang=' + locale}>{legal.terms}</a></span>
            </p>
            {#if phoneConsentError}<p id="phone-consent-error" class="field-error" role="alert">{phoneConsentError}</p>{/if}
          </div>
          <div class="card-actions">
            <Button type="submit" size="cta" disabled={view.busy || !!view.confirm}>{text.phoneSendCode}</Button>
            <Button type="button" variant="ghost" class="quiet-action" wrap disabled={view.busy || !!view.confirm} onclick={() => { editingPhone = false; newPhone = ''; phoneConsent = false; phoneConsentError = ''; controller.cancel(); }}>{text.confirmCancel}</Button>
          </div>
        </form>
      {:else}
        <div class="card-actions">
          {#if view.sms}<Button type="button" size="cta" variant="outline" wrap disabled={view.busy || !!view.confirm || !!view.setup} onclick={() => void editPhone()}>{view.phone ? text.phoneChange : text.phoneAdd}</Button>{/if}
          {#if view.phone}<Button type="button" variant="ghost" class="quiet-action" wrap disabled={view.busy || !!view.confirm || !!view.setup} onclick={() => ask('phone', () => controller.removePhone())}>{text.phoneRemove}</Button>{/if}
        </div>
      {/if}
      {#if confirmIn === 'phone'}{@render confirmation()}{/if}
      {/if}
      {@render notice('phone')}
    </section>
  </Card>
{/if}
<p role="status" class="security-message security-global">{messageIn ? '' : view.message}</p>
{#if view.failed && !view.loaded}<div class="card-actions security-global"><Button size="cta" onclick={() => void controller.load()} disabled={view.busy}>{text.retry}</Button></div>{/if}
