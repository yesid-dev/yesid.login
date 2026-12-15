<script lang="ts">
  import { onMount, tick, untrack } from 'svelte';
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

  let view = $state<SecurityState>(controller.state), code = $state('');
  let codeInput = $state<HTMLInputElement | null>(null), sendButton = $state<HTMLButtonElement | null>(null);
  const dates = $derived(new Intl.DateTimeFormat(locale === 'en' ? 'en-CA' : locale === 'es' ? 'es-CO' : 'fr-CA', { dateStyle: 'medium' }));
  const label = (row: PasskeyRow) => row.name || text.passkeyDefault;
  const added = (row: PasskeyRow) => {
    const date = row.createdAt === null ? undefined : new Date(row.createdAt);
    return date && !Number.isNaN(date.getTime()) ? text.passkeyAddedOn.replace('{date}', dates.format(date)) : '';
  };

  async function ask(action: () => Promise<void>) {
    await action(); await tick();
    if (view.confirm?.stage === 'send') sendButton?.focus();
  }
  async function send() { if (await controller.sendCode()) { code = ''; await tick(); codeInput?.focus(); } }
  async function confirm() {
    const result = await controller.confirmCode(code);
    if (result === 'invalid') { await tick(); codeInput?.focus(); codeInput?.select(); }
    else if (result === 'confirmed') code = '';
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
      {#if view.confirm}
        <div class="confirm-step" role="group" aria-labelledby="confirm-heading">
          <h3 id="confirm-heading">{text.confirmTitle}</h3>
          {#if view.confirm.stage === 'send'}
            <p>{text.confirmLead.replace('{email}', view.email)}</p>
            <Button size="cta" disabled={view.busy} bind:ref={sendButton} onclick={() => void send()}>{text.confirmSend}</Button>
          {:else}
            <form onsubmit={event => { event.preventDefault(); void confirm(); }}>
              <label for="security-code">{common.code}</label>
              <Input id="security-code" name="security-code" textSize="body" inputmode="numeric" autocomplete="one-time-code" disabled={view.busy}
                aria-describedby={view.confirm.fieldMessage ? 'security-code-error' : undefined} invalid={Boolean(view.confirm.fieldMessage)} bind:value={code} bind:ref={codeInput} />
              {#key view.confirm.codeAttempt}{#if view.confirm.fieldMessage}<p id="security-code-error" role="alert">{view.confirm.fieldMessage}</p>{/if}{/key}
              <Button type="submit" size="cta" disabled={view.busy}>{text.confirmAction}</Button>
            </form>
            <div class="step-actions"><Button type="button" variant="ghost" wrap disabled={view.busy} onclick={() => void send()}>{common.resend}</Button></div>
          {/if}
          <div class="step-actions"><Button type="button" variant="ghost" wrap disabled={view.busy} onclick={() => controller.cancel()}>{text.confirmCancel}</Button></div>
        </div>
      {:else}
        <Button size="cta" variant="outline" wrap disabled={view.busy} onclick={() => ask(() => controller.add())}>{view.adding ? text.passkeyAdding : text.passkeyAdd}</Button>
      {/if}
    {/if}
  </Card>
  <p role="status" class="security-message state-panel">{view.message}</p>
  {#if view.failed && !view.loaded}<Button onclick={() => void controller.load()} disabled={view.busy}>{text.retry}</Button>{/if}
</section>
