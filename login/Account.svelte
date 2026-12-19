<script lang="ts">
  import { onMount, tick } from 'svelte';
  import { DashboardGrid, DetailFrame, Masthead } from '@yesid/ui/layout';
  import { Button } from '@yesid/ui/button';
  import { Card } from '@yesid/ui/card';
  import { Input } from '@yesid/ui/input';
  import Chrome from './Chrome.svelte';
  import { copy, accountCopy, peopleCopy, siteSettingsCopy } from './copy.ts';
  import { initialLocale } from './preferences.ts';
  import { browserStorage } from './step.ts';
  import { validTarget } from './controller.ts';
  import { createAccountController, type AccountState } from './account-controller.ts';
  import Security from './Security.svelte';

  const slug = new URLSearchParams(location.search).get('site') || '', locale = initialLocale();
  const common = copy[locale], text = accountCopy[locale], peopleText = peopleCopy[locale], siteSettingsText = siteSettingsCopy[locale];
  const controller = createAccountController({
    slug, locale, theme: () => document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light',
    fetch: (...args) => window.fetch(...args), localStorage: browserStorage('localStorage'), sessionStorage: browserStorage('sessionStorage'),
    replace: url => location.replace(url),
    onExpire: () => { if (document.activeElement?.id === 'account-submit') void tick().then(() => resendButton?.focus({ preventScroll: true })); }
  }, value => { view = value; });

  const smsShell = typeof document !== 'undefined' && document.documentElement.dataset.sms === 'on';
  let view = $state<AccountState>(controller.state), code = $state(''), showPhone = $state(smsShell);
  let emailInput = $state<HTMLInputElement | null>(null), codeInput = $state<HTMLInputElement | null>(null);
  let resendButton = $state<HTMLButtonElement | null>(null), lostAction = $state<HTMLButtonElement | null>(null);
  const codeMessage = $derived(view.expired ? common.expired : view.fieldMessage);
  const stepIndex = $derived(view.step === 'ask' ? 0 : view.step === 'current' ? 1 : 2);
  const hasSite = validTarget(slug);

  async function submit() {
    const result = await controller.submit(code);
    if (result === 'clear-code' || result === 'done') code = '';
    await tick();
    if (result === 'code-error') { codeInput?.focus(); codeInput?.select(); }
    else if (view.step === 'ask') emailInput?.focus();
    else if (view.lostChange) lostAction?.focus();
    else if (view.step !== 'done') codeInput?.focus();
  }
  async function requestAnother() {
    const result = await controller.requestAnother();
    if (result === 'sent' || result === 'restarted') code = '';
    await tick();
    if (result === 'sent') codeInput?.focus(); else if (result === 'restarted') emailInput?.focus(); else if (result === 'failed') resendButton?.focus();
  }
  async function startAgain() { if (!controller.startAgain()) return; code = ''; await tick(); emailInput?.focus(); }
  onMount(() => { void controller.restore(); return () => controller.dispose(); });
</script>
<svelte:head><title>{text.heading} | yesid.dev</title></svelte:head>
{#snippet accountRail()}
  <div class="tool-rail">
    {#if hasSite}
      <Card edge="neutral" textSize="inherit" class="rail-card rail-actions">
        <Button href={'/' + encodeURIComponent(slug) + '/'} variant="outline" size="cta" wrap class="rail-action">{text.back}</Button>
        <Button href={'/' + encodeURIComponent(slug) + '/settings?lang=' + locale} variant="outline" size="cta" wrap class="rail-action">{siteSettingsText.title}</Button>
        {#if view.canManagePeople}
          <Button href={'/' + encodeURIComponent(slug) + '/people?lang=' + locale} variant="outline" size="cta" wrap class="rail-action">{peopleText.title}</Button>
        {/if}
        <Button href={'/?site=' + encodeURIComponent(slug) + '&switch=1&lang=' + locale} variant="outline" size="cta" wrap class="rail-action">{common.switchWebsites}</Button>
      </Card>
    {:else if view.sites.length}
      <Card edge="neutral" textSize="inherit" class="rail-card rail-actions">
        <h2 class="rail-heading">{text.sitesHeading}</h2>
        {#each view.sites as site (site.slug)}
          <div class="rail-site" role="group" aria-label={site.label}>
            <Button href={'/' + encodeURIComponent(site.slug) + '/'} variant="outline" size="cta" wrap class="rail-action" aria-label={`${site.label} · ${common.openEditor}`}>{site.label}</Button>
            <div class="rail-site-links">
              <a class="rail-site-link" href={'/' + encodeURIComponent(site.slug) + '/settings?lang=' + locale} aria-label={`${siteSettingsText.title} · ${site.label}`}>{siteSettingsText.title}</a>
              {#if site.role === 'owner' || site.role === 'it'}
                <a class="rail-site-link" href={'/' + encodeURIComponent(site.slug) + '/people?lang=' + locale} aria-label={`${peopleText.title} · ${site.label}`}>{peopleText.title}</a>
              {/if}
            </div>
          </div>
        {/each}
        <Button type="button" variant="ghost" size="cta" wrap class="rail-action" disabled={view.busy} onclick={() => void controller.signOut()}>{common.signOut}</Button>
      </Card>
    {:else if view.restoreFailed}
      <Card edge="neutral" textSize="inherit" class="rail-card rail-actions">
        <Button href={'/?lang=' + locale} variant="outline" size="cta" wrap class="rail-action">{common.footerSignIn}</Button>
      </Card>
    {:else}
      <Card edge="neutral" textSize="inherit" class="rail-card rail-actions">
        <h2 class="rail-heading">{text.sitesHeading}</h2>
        <div class="skeleton-action bg-skeleton" aria-hidden="true"></div>
      </Card>
    {/if}
    <Card edge="neutral" textSize="inherit" class="rail-card rail-nav-card">
      <nav class="rail-nav" aria-label={text.heading}>
        <a class="rail-nav-link" href="#email-heading">{text.title}</a>
        <a class="rail-nav-link" href="#passkeys-heading">{text.passkeys}</a>
        <a class="rail-nav-link" href="#two-step-heading">{text.twoStep}</a>
        <a class="rail-nav-link" href="#password-heading">{text.passwordHeading}</a>
        {#if showPhone}<a class="rail-nav-link" href="#phone-heading">{text.phoneHeading}</a>{/if}
      </nav>
    </Card>
  </div>
{/snippet}
<Chrome {locale} tool>
  <main id="main" class="tool-page" tabindex="-1">
    <DetailFrame family="app" rule="line" left={view.step === 'done' ? undefined : accountRail} leftMobile={view.step !== 'done'}>
      {#snippet header()}
        <div class="tool-header">
          <Masthead heading={text.heading} lede={text.headingLead} tape={false} />
        </div>
      {/snippet}
      <DashboardGrid minTile="22rem" gutter={false} class={view.step === 'done' ? 'settings settings--single' : 'settings'}>
        <Card edge="neutral" textSize="inherit" class="settings-card">
          <section class="settings-body" aria-labelledby="email-heading">
            <h2 id="email-heading">{text.title}</h2>
            <p class="lead">{text.lead}</p>
            <p class="task-step">{stepIndex + 1} / 3 · {text.steps[stepIndex]}</p>
            {#if view.step !== 'done' && !view.lostChange}
              <form onsubmit={event => { event.preventDefault(); void submit(); }}>
                {#if view.step === 'ask'}
                  <div class="field">
                    <label for="email">{common.email}</label>
                    <Input id="email" name="email" type="email" textSize="body" autocapitalize="none" autocorrect="off" spellcheck={false} autocomplete="email" disabled={view.busy || !view.restored} required bind:ref={emailInput} value={view.email} oninput={event => controller.setEmail(event.currentTarget.value)} />
                  </div>
                {:else}
                  <p class="confirm-address">{text.current} {view.currentEmail}</p>
                  <p class="confirm-address">{text.next} {view.email}</p>
                  <div class="field">
                    <label for="code">{common.code}</label>
                    <Input id="code" name="code" textSize="body" bind:ref={codeInput} inputmode="numeric" autocomplete="one-time-code" disabled={view.busy || !view.restored} aria-describedby={codeMessage ? 'code-error' : undefined} invalid={Boolean(codeMessage)} bind:value={code} />
                    {#key view.codeAttempt}{#if codeMessage}<p id="code-error" class="field-error" role="alert">{codeMessage}</p>{/if}{/key}
                  </div>
                {/if}
                <div class="card-actions"><Button id="account-submit" type="submit" size="cta" wrap disabled={view.busy || !view.restored || view.expired}>{view.step === 'ask' ? common.send : text.save}</Button></div>
              </form>
              {#if view.step !== 'ask'}
                <div class="step-actions"><Button type="button" variant="ghost" class="quiet-action" wrap disabled={view.busy || !view.restored} bind:ref={resendButton} onclick={() => void requestAnother()}>{view.resending ? common.requesting : common.resend}</Button><Button type="button" variant="ghost" class="quiet-action" wrap disabled={view.busy || !view.restored} onclick={() => void startAgain()}>{text.startAgain}</Button></div>
              {/if}
            {/if}
            {#if view.restoreFailed}<div class="card-actions"><Button size="cta" onclick={() => void controller.restore()} disabled={view.busy}>{text.retry}</Button></div>{/if}
            {#if view.storageWarning}<p class="settings-note" role="status">{text.storage}</p>{/if}
            <p role="status" class="message state-panel">{view.message}</p>
            {#if view.step === 'done'}
              <div class="card-actions"><Button type="button" size="cta" wrap onclick={() => controller.signInAgain()}>{text.signInNew}</Button></div>
            {/if}
            {#if view.lostChange}
              <div class="step-actions"><Button type="button" variant="ghost" class="quiet-action" wrap bind:ref={lostAction} onclick={() => controller.signInAgain()}>{text.signInNew}</Button><Button type="button" variant="ghost" class="quiet-action" wrap onclick={() => controller.signInAgain()}>{text.signInCurrent}</Button></div>
            {/if}
          </section>
        </Card>
        {#if view.step !== 'done'}<Security {slug} {locale} ready={view.restored} unavailable={view.restoreFailed} onPhoneVisible={visible => { showPhone = visible; }} />{/if}
      </DashboardGrid>
    </DetailFrame>
  </main>
</Chrome>
