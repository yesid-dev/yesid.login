<script lang="ts">
  import { onMount, tick, untrack } from 'svelte';
  import { encode } from 'uqr';
  import { Button } from '@yesid/ui/button';
  import { Card } from '@yesid/ui/card';
  import { Input } from '@yesid/ui/input';
  import { copy, accountCopy, type Locale } from './copy.ts';
  import { browserWebAuthn, passkeysAvailable } from './passkey.ts';
  import { browserStorage } from './step.ts';
  import { createSecurityController, type PasskeyRow, type SecurityState } from './security-controller.ts';

  let { slug, locale }: { slug: string; locale: Locale } = $props();
  const common = $derived(copy[locale]), text = $derived(accountCopy[locale]);
  // The page reads its Site and language once; a change reloads it.
  const controller = createSecurityController({
    ...untrack(() => ({ slug, locale })), theme: () => document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light',
    fetch: (...args) => window.fetch(...args), webAuthn: browserWebAuthn, supported: passkeysAvailable(),
    localStorage: browserStorage('localStorage'), replace: url => location.replace(url)
  }, value => { view = value; });

  let view = $state<SecurityState>(controller.state), code = $state(''), setupCode = $state(''), newPassword = $state(''), editingPassword = $state(false), copied = $state(false);
  let newPhone = $state(''), phoneCode = $state(''), editingPhone = $state(false);
  let codeInput = $state<HTMLInputElement | null>(null), sendButton = $state<HTMLButtonElement | null>(null), setupInput = $state<HTMLInputElement | null>(null), passwordInput = $state<HTMLInputElement | null>(null);
  let phoneInput = $state<HTMLInputElement | null>(null), phoneCodeInput = $state<HTMLInputElement | null>(null);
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

  async function ask(action: () => Promise<void>) {
    await action(); await tick();
    if (view.confirm?.stage === 'send') sendButton?.focus();
    else if (view.confirm?.stage === 'code') codeInput?.focus();
    else if (view.setup) setupInput?.focus();
    else if (view.phoneSetup) phoneCodeInput?.focus();
  }
  async function send() { if (await controller.sendCode()) { code = ''; await tick(); codeInput?.focus(); } }
  async function confirm() {
    const result = await controller.confirmCode(code);
    if (result === 'invalid') { await tick(); codeInput?.focus(); codeInput?.select(); }
    else if (result === 'confirmed') { code = ''; await tick(); if (view.setup) setupInput?.focus(); else if (view.phoneSetup) { editingPhone = false; phoneCode = ''; phoneCodeInput?.focus(); } }
  }
  async function finishSetup() {
    const result = await controller.finishSetup(setupCode);
    if (result === 'invalid') { await tick(); setupInput?.focus(); setupInput?.select(); }
    else if (result === 'done') setupCode = '';
  }
  async function savePassword() {
    await controller.setPassword(newPassword);
    if (!view.passwordMessage && !view.confirm) { newPassword = ''; editingPassword = false; }
    else if (view.passwordMessage) { await tick(); passwordInput?.focus(); }
  }
  async function editPassword() { editingPassword = true; newPassword = ''; await tick(); passwordInput?.focus(); }
  async function editPhone() { editingPhone = true; newPhone = ''; phoneCode = ''; await tick(); phoneInput?.focus(); }
  async function requestPhoneCode() {
    await ask(() => controller.sendPhoneCode(newPhone));
    if (view.phoneSetup) { editingPhone = false; phoneCode = ''; await tick(); phoneCodeInput?.focus(); }
    else if (view.phoneMessage) { await tick(); phoneInput?.focus(); }
  }
  async function finishPhone() {
    const result = await controller.confirmPhone(phoneCode);
    if (result === 'invalid') { await tick(); phoneCodeInput?.focus(); phoneCodeInput?.select(); }
    else if (result === 'done') { phoneCode = ''; newPhone = ''; }
  }
  async function copyCodes() {
    try { await navigator.clipboard.writeText((view.recoveryCodes ?? []).join('\n')); copied = true; } catch { copied = false; }
  }
  onMount(() => { void controller.load(); });
</script>
<section class="account-section" aria-labelledby="passkeys-heading">
  <h2 id="passkeys-heading">{text.passkeys}</h2>
  <p class="lead">{text.passkeysLead}</p>
  <Card edge="neutral" textSize="inherit" class="form-card">
    {#if !view.loaded}
      <p role="status">{view.failed ? '' : text.loading}</p>
    {:else}
      {#if view.passkeys.length}
        <ul class="passkey-list">
          {#each view.passkeys as row (row.id)}
            <li>
              <div class="passkey-meta"><strong>{label(row)}</strong><span>{added(row)}{row.backedUp ? ' · ' + text.passkeySynced : ''}</span></div>
              <Button variant="ghost" wrap disabled={view.busy} aria-label={text.passkeyRemoveLabel.replace('{name}', label(row))} onclick={() => ask(() => controller.remove(row.id))}>{text.passkeyRemove}</Button>
            </li>
          {/each}
        </ul>
      {:else}
        <p>{text.passkeysNone}</p>
      {/if}
      <Button size="cta" variant="outline" wrap disabled={view.busy || !!view.confirm || !!view.setup} onclick={() => ask(() => controller.add())}>{view.adding ? text.passkeyAdding : text.passkeyAdd}</Button>
    {/if}
  </Card>
</section>

{#if view.loaded}
  <section class="account-section" aria-labelledby="two-step-heading">
    <h2 id="two-step-heading">{text.twoStep}</h2>
    <p class="lead">{text.twoStepLead}</p>
    <Card edge="neutral" textSize="inherit" class="form-card">
      {#if view.recoveryCodes}
        <div class="confirm-step" role="group" aria-labelledby="recovery-heading">
          <h3 id="recovery-heading">{text.recoveryTitle}</h3>
          <p>{text.recoveryLead}</p>
          <ul class="recovery-codes">{#each view.recoveryCodes as recoveryCode}<li>{recoveryCode}</li>{/each}</ul>
          <div class="step-actions">
            <Button type="button" variant="ghost" wrap onclick={() => void copyCodes()}>{copied ? text.recoveryCopied : text.recoveryCopy}</Button>
            <Button type="button" wrap onclick={() => { copied = false; controller.dismissRecovery(); }}>{text.recoverySaved}</Button>
          </div>
        </div>
      {:else if view.setup}
        <div class="confirm-step" role="group" aria-labelledby="setup-heading">
          <h3 id="setup-heading">{text.twoStepTurnOn}</h3>
          <p>{text.scanLead}</p>
          {#if qr}<svg class="totp-qr" viewBox="0 0 {qr.size} {qr.size}" role="img" aria-label={text.scanLead} shape-rendering="crispEdges"><rect width={qr.size} height={qr.size} fill="#fff" /><path d={qr.path} fill="#000" /></svg>{/if}
          <p class="totp-secret">{text.secretLabel} <code>{view.setup.secret.match(/.{1,4}/g)?.join(' ')}</code></p>
          <form onsubmit={event => { event.preventDefault(); void finishSetup(); }}>
            <label for="setup-code">{text.setupCode}</label>
            <Input id="setup-code" name="setup-code" textSize="body" inputmode="numeric" autocomplete="one-time-code" disabled={view.busy}
              aria-describedby={view.setup.fieldMessage ? 'setup-code-error' : undefined} invalid={Boolean(view.setup.fieldMessage)} bind:value={setupCode} bind:ref={setupInput} />
            {#key view.setup.codeAttempt}{#if view.setup.fieldMessage}<p id="setup-code-error" role="alert">{view.setup.fieldMessage}</p>{/if}{/key}
            <Button type="submit" size="cta" disabled={view.busy}>{text.confirmAction}</Button>
          </form>
          <div class="step-actions"><Button type="button" variant="ghost" wrap disabled={view.busy} onclick={() => controller.cancel()}>{text.confirmCancel}</Button></div>
        </div>
      {:else if view.twoStep === 'on'}
        <p>{text.twoStepIsOn} {text.recoveryLeft.replace('{n}', String(view.recoveryLeft))}</p>
        <div class="step-actions">
          <Button type="button" variant="ghost" wrap disabled={view.busy || !!view.confirm} onclick={() => ask(() => controller.renewRecovery())}>{text.recoveryRenew}</Button>
          <Button type="button" variant="ghost" wrap disabled={view.busy || !!view.confirm} onclick={() => ask(() => controller.turnOffTwoStep())}>{text.twoStepTurnOff}</Button>
        </div>
      {:else}
        <Button size="cta" variant="outline" wrap disabled={view.busy || !!view.confirm} onclick={() => ask(() => controller.startTwoStep())}>{text.twoStepTurnOn}</Button>
      {/if}
    </Card>
  </section>

  <section class="account-section" aria-labelledby="password-heading">
    <h2 id="password-heading">{text.passwordHeading}</h2>
    <p class="lead">{text.passwordLead}</p>
    <Card edge="neutral" textSize="inherit" class="form-card">
      {#if view.password}<p>{text.passwordIsSet}</p>{/if}
      {#if editingPassword}
        <form onsubmit={event => { event.preventDefault(); void savePassword(); }}>
          <label for="new-password">{text.passwordNew}</label>
          <Input id="new-password" name="new-password" type="password" textSize="body" autocomplete="new-password" minlength={12} maxlength={128} required disabled={view.busy}
            aria-describedby={view.passwordMessage ? 'password-hint password-error' : 'password-hint'} invalid={Boolean(view.passwordMessage)} bind:value={newPassword} bind:ref={passwordInput} />
          <p id="password-hint" class="field-hint">{text.passwordHint}</p>
          {#if view.passwordMessage}<p id="password-error" role="alert">{view.passwordMessage}</p>{/if}
          <Button type="submit" size="cta" disabled={view.busy}>{text.passwordSave}</Button>
        </form>
        <div class="step-actions"><Button type="button" variant="ghost" wrap disabled={view.busy} onclick={() => { editingPassword = false; newPassword = ''; }}>{text.confirmCancel}</Button></div>
      {:else}
        <Button type="button" size="cta" variant="outline" wrap disabled={view.busy || !!view.confirm} onclick={() => void editPassword()}>{view.password ? text.passwordChange : text.passwordAdd}</Button>
        {#if view.password}<div class="step-actions"><Button type="button" variant="ghost" wrap disabled={view.busy || !!view.confirm} onclick={() => ask(() => controller.removePassword())}>{text.passwordRemove}</Button></div>{/if}
      {/if}
    </Card>
  </section>

  {#if view.sms || view.phone}
    <section class="account-section" aria-labelledby="phone-heading">
      <h2 id="phone-heading">{text.phoneHeading}</h2>
      <p class="lead">{text.phoneLead}</p>
      <Card edge="neutral" textSize="inherit" class="form-card">
        {#if view.phone}<p>{text.phoneCurrent.replace('{phone}', view.phone)}</p>{/if}
        {#if view.phoneSetup}
          <div class="confirm-step" role="group" aria-labelledby="phone-heading">
            <p>{text.phoneCodeLead}</p>
            <form onsubmit={event => { event.preventDefault(); void finishPhone(); }}>
              <label for="phone-code">{common.code}</label>
              <Input id="phone-code" name="phone-code" textSize="body" inputmode="numeric" autocomplete="one-time-code" disabled={view.busy}
                aria-describedby={view.phoneSetup.fieldMessage ? 'phone-code-error' : undefined} invalid={Boolean(view.phoneSetup.fieldMessage)} bind:value={phoneCode} bind:ref={phoneCodeInput} />
              {#key view.phoneSetup.codeAttempt}{#if view.phoneSetup.fieldMessage}<p id="phone-code-error" role="alert">{view.phoneSetup.fieldMessage}</p>{/if}{/key}
              <Button type="submit" size="cta" disabled={view.busy}>{text.confirmAction}</Button>
            </form>
            <div class="step-actions"><Button type="button" variant="ghost" wrap disabled={view.busy} onclick={() => { phoneCode = ''; controller.cancel(); }}>{text.confirmCancel}</Button></div>
          </div>
        {:else if editingPhone}
          <form onsubmit={event => { event.preventDefault(); void requestPhoneCode(); }}>
            <label for="new-phone">{text.phoneNew}</label>
            <Input id="new-phone" name="new-phone" type="tel" textSize="body" inputmode="tel" autocomplete="tel" required disabled={view.busy}
              aria-describedby={view.phoneMessage ? 'new-phone-hint new-phone-error' : 'new-phone-hint'} invalid={Boolean(view.phoneMessage)} bind:value={newPhone} bind:ref={phoneInput} />
            <p id="new-phone-hint" class="field-hint">{common.phoneHint}</p>
            {#if view.phoneMessage}<p id="new-phone-error" role="alert">{view.phoneMessage}</p>{/if}
            <Button type="submit" size="cta" disabled={view.busy}>{text.phoneSendCode}</Button>
          </form>
          <div class="step-actions"><Button type="button" variant="ghost" wrap disabled={view.busy} onclick={() => { editingPhone = false; newPhone = ''; controller.cancel(); }}>{text.confirmCancel}</Button></div>
        {:else}
          {#if view.sms}<Button type="button" size="cta" variant="outline" wrap disabled={view.busy || !!view.confirm || !!view.setup} onclick={() => void editPhone()}>{view.phone ? text.phoneChange : text.phoneAdd}</Button>{/if}
          {#if view.phone}<div class="step-actions"><Button type="button" variant="ghost" wrap disabled={view.busy || !!view.confirm || !!view.setup} onclick={() => ask(() => controller.removePhone())}>{text.phoneRemove}</Button></div>{/if}
        {/if}
      </Card>
    </section>
  {/if}

  {#if view.confirm}
    <section class="account-section" aria-labelledby="confirm-heading">
      <Card edge="neutral" textSize="inherit" class="form-card">
        <div class="confirm-step" role="group" aria-labelledby="confirm-heading">
          <h3 id="confirm-heading">{text.confirmTitle}</h3>
          {#if view.confirm.stage === 'send'}
            <p>{text.confirmLead.replace('{email}', view.email)}</p>
            <Button size="cta" disabled={view.busy} bind:ref={sendButton} onclick={() => void send()}>{text.confirmSend}</Button>
          {:else}
            {#if view.twoStep === 'on'}<p>{text.confirmAppLead}</p>{/if}
            <form onsubmit={event => { event.preventDefault(); void confirm(); }}>
              <label for="security-code">{view.twoStep === 'on' ? common.secondCode : common.code}</label>
              <Input id="security-code" name="security-code" textSize="body" inputmode={view.twoStep === 'on' ? 'text' : 'numeric'} autocomplete="one-time-code" autocapitalize="none" spellcheck={false} disabled={view.busy}
                aria-describedby={view.confirm.fieldMessage ? 'security-code-error' : undefined} invalid={Boolean(view.confirm.fieldMessage)} bind:value={code} bind:ref={codeInput} />
              {#key view.confirm.codeAttempt}{#if view.confirm.fieldMessage}<p id="security-code-error" role="alert">{view.confirm.fieldMessage}</p>{/if}{/key}
              <Button type="submit" size="cta" disabled={view.busy}>{text.confirmAction}</Button>
            </form>
            {#if view.twoStep !== 'on'}<div class="step-actions"><Button type="button" variant="ghost" wrap disabled={view.busy} onclick={() => void send()}>{common.resend}</Button></div>{/if}
          {/if}
          <div class="step-actions"><Button type="button" variant="ghost" wrap disabled={view.busy} onclick={() => controller.cancel()}>{text.confirmCancel}</Button></div>
        </div>
      </Card>
    </section>
  {/if}
{/if}
<p role="status" class="security-message state-panel">{view.message}</p>
{#if view.failed && !view.loaded}<Button onclick={() => void controller.load()} disabled={view.busy}>{text.retry}</Button>{/if}
