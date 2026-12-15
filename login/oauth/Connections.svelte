<script lang="ts">
  import { onMount, untrack } from 'svelte';
  import { Badge } from '@yesid/ui/badge';
  import { Button } from '@yesid/ui/button';
  import { Card } from '@yesid/ui/card';
  import type { Locale } from '../copy.ts';
  import { browserStorage } from '../step.ts';
  import { connectionsCopy } from './copy.ts';
  import { createConnectionsController, type ConnectionRow, type ConnectionsState } from './connections-controller.ts';

  let { slug, locale }: { slug: string; locale: Locale } = $props();
  const text = $derived(connectionsCopy[locale]);
  // The page reads its Site and language once; a change reloads it.
  const controller = createConnectionsController({
    ...untrack(() => ({ slug, locale })), fetch: (...args) => window.fetch(...args), localStorage: browserStorage('localStorage')
  }, value => { view = value; });
  let view = $state<ConnectionsState>(controller.state);
  const dates = $derived(new Intl.DateTimeFormat(locale === 'en' ? 'en-CA' : locale === 'es' ? 'es-CO' : 'fr-CA', { dateStyle: 'medium' }));
  const used = (row: ConnectionRow) => row.lastUsedAt ? text.lastUsed.replace('{date}', dates.format(new Date(row.lastUsedAt * 1000))) : text.neverUsed;
  onMount(() => { void controller.load(); });
</script>
<section class="account-section" aria-labelledby="connections-heading">
  <h2 id="connections-heading">{text.heading}</h2>
  <p class="lead">{text.lead}</p>
  <Card edge="neutral" textSize="inherit" class="form-card">
    {#if !view.loaded}
      <p role="status">{view.failed ? '' : text.loading}</p>
      {#if view.failed}<Button variant="outline" onclick={() => void controller.load()}>{text.retry}</Button>{/if}
    {:else if view.rows.length}
      <ul class="passkey-list connections">
        {#each view.rows as row (row.id)}
          <li>
            <div class="passkey-meta">
              <strong>{row.clientName}</strong>
              <span>{row.clientHost}</span>
              <span><Badge variant="outline" size="sm">{row.scopes.includes('content:write') ? text.write : text.read}</Badge></span>
              <span>{text.connectedOn.replace('{date}', dates.format(new Date(row.createdAt * 1000)))} · {used(row)}</span>
            </div>
            <Button variant="ghost" class="connection-action" disabled={!!view.busy} aria-label={text.disconnectLabel.replace('{name}', row.clientName)} onclick={() => void controller.disconnect(row)}>{text.disconnect}</Button>
          </li>
        {/each}
      </ul>
    {:else}
      <p>{text.none}</p>
    {/if}
  </Card>
  <p role="status" class="connections-message">{view.message}</p>
</section>

<style>
  .connections :global(.connection-action) { flex-shrink: 0; }
  .connections-message { margin-top: 0.75rem; color: var(--foreground); }
  .connections-message:empty { display: none; }
</style>
