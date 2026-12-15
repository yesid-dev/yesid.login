<script lang="ts">
  import { onMount } from 'svelte';
  import { Masthead } from '@yesid/ui/layout';
  import { Button } from '@yesid/ui/button';
  import { Card } from '@yesid/ui/card';
  import { Switch } from '@yesid/ui/switch';
  import Chrome from '../Chrome.svelte';
  import { arrive } from '../motion.ts';
  import { initialLocale } from '../preferences.ts';
  import { browserStorage } from '../step.ts';
  import { consentCopy } from './copy.ts';
  import { createConsentController, type ConsentState } from './consent-controller.ts';

  const locale = initialLocale(), text = consentCopy[locale];
  const controller = createConsentController({
    search: location.search, origin: location.origin, locale, fetch: (...args) => window.fetch(...args),
    localStorage: browserStorage('localStorage'), sessionStorage: browserStorage('sessionStorage'),
    assign: url => location.assign(url), replace: url => location.replace(url)
  }, value => { view = value; });
  let view = $state<ConsentState>(controller.state), write = $state(false);
  const fill = (template: string, values: Record<string, string>) => template.replace(/\{(\w+)\}/g, (_, key: string) => values[key] ?? '');
  onMount(() => { void controller.load(); });
</script>
<svelte:head><title>{text.title} | yesid.dev</title></svelte:head>
<Chrome {locale}>
  <main id="main" tabindex="-1" class="consent">
    <Masthead heading={text.title} tape={false} />
    {#if view.stage === 'loading'}
      <p class="consent-status" role="status">{text.loading}</p>
    {:else if view.stage === 'leaving'}
      <p class="consent-status" role="status">{fill(text.leaving, { app: view.app })}</p>
    {:else if view.stage === 'stopped'}
      <div class="consent-stopped" in:arrive>
        <p role="alert" class="message">{text[view.reason]}</p>
        {#if view.reason === 'sessionEnded'}<div class="card-actions"><Button size="cta" wrap onclick={() => controller.signIn(true)}>{text.signIn}</Button></div>
        {:else if view.reason === 'failed' || view.reason === 'rate'}<div class="card-actions"><Button size="cta" variant="outline" wrap onclick={() => void controller.load()}>{text.retry}</Button></div>{/if}
      </div>
    {:else}
      <div class="consent-card" in:arrive>
      <Card edge="neutral" textSize="inherit" class="form-card"><div class="consent-body">
        <div class="consent-who">
          <p class="consent-lead">{fill(text.lead, { app: view.app, site: view.site })}</p>
          {#if view.host}<p class="consent-meta">{fill(text.host, { host: view.host })}</p>{/if}
          {#if view.email}<p class="consent-meta">{fill(text.account, { email: view.email })}</p>{/if}
        </div>
        <ul class="consent-list">
          <li>{text.canRead}</li>
          <li>{text.never}</li>
        </ul>
        {#if view.canWrite}
          <div class="consent-write">
            <Switch label={text.writeLabel} stateLabels={{ on: text.writeOn, off: text.writeOff }} bind:checked={write} disabled={view.busy} />
            <p class="consent-meta">{text.writeHint}</p>
          </div>
        {/if}
        <p class="consent-meta">{text.later}</p>
        {#if view.failed}<p role="alert" class="field-error">{text[view.failed]}</p>{/if}
        <div class="consent-actions">
          <Button size="cta" wrap disabled={view.busy} onclick={() => void controller.decide(true, write)}>{view.busy ? text.working : text.allow}</Button>
          <Button size="cta" variant="outline" wrap disabled={view.busy} onclick={() => void controller.decide(false, false)}>{text.deny}</Button>
        </div>
      </div></Card>
      </div>
    {/if}
  </main>
</Chrome>

<style>
  .consent-status, .consent-stopped, .consent-card { margin-block-start: 1.25rem; }
  .consent-stopped { display: grid; gap: 1rem; }
  .consent-body { display: grid; gap: 1rem; }
  .consent-body p { margin: 0; }
  .consent-who { display: grid; gap: 0.25rem; overflow-wrap: anywhere; }
  .consent-lead { font-weight: 600; }
  .consent-meta { color: var(--muted-foreground); overflow-wrap: anywhere; }
  .consent-list { list-style: disc; margin: 0; padding-inline-start: 1.25rem; display: grid; gap: 0.5rem; }
  .consent-write { display: grid; gap: 0.5rem; padding-block: 0.75rem; border-block: 1px solid var(--border); }
  .consent-actions { display: flex; flex-wrap: wrap; gap: 0.75rem; }
</style>
