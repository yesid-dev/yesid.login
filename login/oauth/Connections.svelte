<script lang="ts">
  import { untrack } from 'svelte';
  import { Badge } from '@yesid/ui/badge';
  import { CopyButton } from '@yesid/ui/brand';
  import { Button } from '@yesid/ui/button';
  import { Card } from '@yesid/ui/card';
  import { Skeleton } from '@yesid/ui/skeleton';
  import type { Locale } from '../copy.ts';
  import { browserStorage } from '../step.ts';
  import { connectionsCopy } from './copy.ts';
  import { createConnectionsController, siteMcpUrl, type ConnectionRow, type ConnectionsState } from './connections-controller.ts';

  let { slug, locale, ready = true, unavailable = false, wide = false }: { slug: string; locale: Locale; ready?: boolean; unavailable?: boolean; wide?: boolean } = $props();
  const text = $derived(connectionsCopy[locale]);
  const endpoint = $derived(typeof window !== 'undefined' ? siteMcpUrl(window.location.origin, slug) : undefined);
  // The page reads its Site and language once; a change reloads it.
  const controller = createConnectionsController({
    ...untrack(() => ({ slug, locale })), fetch: (...args) => window.fetch(...args), localStorage: browserStorage('localStorage')
  }, value => { view = value; });
  let view = $state<ConnectionsState>(controller.state);
  const dates = $derived(new Intl.DateTimeFormat(locale === 'en' ? 'en-CA' : locale === 'es' ? 'es-CO' : 'fr-CA', { dateStyle: 'medium' }));
  const used = (row: ConnectionRow) => row.lastUsedAt ? text.lastUsed.replace('{date}', dates.format(new Date(row.lastUsedAt * 1000))) : text.neverUsed;
  // Wait for Account's session restore (A-1) with the card's place held, matching Security.
  let started = false;
  $effect(() => { if (ready && !started) { started = true; void controller.load(); } });
</script>
<Card edge="neutral" textSize="inherit" class={wide ? 'settings-card settings-card--wide' : 'settings-card'}>
  <section class="settings-body" aria-labelledby="connections-heading">
    <h2 id="connections-heading">{text.heading}</h2>
    <p class="lead">{text.lead}</p>
    {#if !view.loaded}
      {#if view.failed}
        <div class="card-actions"><Button size="cta" variant="outline" onclick={() => void controller.load()}>{text.retry}</Button></div>
      {:else if !unavailable}
        <Skeleton class="skeleton-action" />
      {/if}
    {:else}
      {#if endpoint}
        <div class="mcp-endpoint">
          <p class="mcp-endpoint-label" id="mcp-endpoint-label">{text.endpointLabel}</p>
          <p class="mcp-endpoint-hint">{text.endpointHint}</p>
          <div class="mcp-endpoint-row">
            <code class="mcp-endpoint-url" aria-labelledby="mcp-endpoint-label">{endpoint}</code>
            <CopyButton text={endpoint} label={text.copyEndpoint} copiedLabel={text.copiedEndpoint} failedLabel={text.copyFailed} class="mcp-endpoint-copy" />
          </div>
          <p class="mcp-endpoint-help">
            {text.helpPrompt}
            <a href="https://yesid.dev/contact" target="_blank" rel="noopener noreferrer">{text.helpLink}</a>
          </p>
        </div>
      {/if}
      {#if view.rows.length}
        <ul class="passkey-list connections">
          {#each view.rows as row (row.id)}
            <li>
              <div class="passkey-meta">
                <strong>{row.clientName}</strong>
                <span>{row.clientHost}</span>
                <span><Badge variant="outline" size="sm">{row.scopes.includes('content:write') ? text.write : text.read}</Badge></span>
                <span>{text.connectedOn.replace('{date}', dates.format(new Date(row.createdAt * 1000)))} · {used(row)}</span>
              </div>
              <Button variant="ghost" class="quiet-action connection-action" disabled={!!view.busy} aria-label={text.disconnectLabel.replace('{name}', row.clientName)} onclick={() => void controller.disconnect(row)}>{text.disconnect}</Button>
            </li>
          {/each}
        </ul>
      {:else}
        <p class="settings-note">{text.none}</p>
      {/if}
    {/if}
    <p role="status" class="connections-message">{view.message}</p>
  </section>
</Card>

<style>
  .mcp-endpoint {
    display: grid; gap: 0.5rem; padding: 0.875rem 1rem;
    border: 1px solid var(--border); border-radius: var(--radius-md);
    min-width: 0;
  }
  .mcp-endpoint-label { margin: 0; font-size: var(--text-small); font-weight: 600; color: var(--foreground); }
  .mcp-endpoint-hint, .mcp-endpoint-help { margin: 0; font-size: var(--text-small); color: var(--muted-foreground); }
  .mcp-endpoint-help { padding-block-start: 0.125rem; }
  .mcp-endpoint-row { display: flex; flex-wrap: wrap; align-items: center; gap: 0.5rem 0.75rem; min-width: 0; }
  .mcp-endpoint-url {
    flex: 1 1 16rem; min-width: 0; padding: 0.5rem 0.75rem;
    border: 1px solid var(--border); border-radius: var(--radius-sm);
    background: var(--muted); color: var(--foreground);
    font-family: var(--font-mono); font-size: var(--text-small); line-height: 1.4;
    overflow-wrap: anywhere; user-select: all;
  }
  .mcp-endpoint :global(.mcp-endpoint-copy) { flex-shrink: 0; }
  .connections :global(.connection-action) { flex-shrink: 0; }
  .connections-message:empty { display: none; }
  .connections-message:not(:empty) {
    margin: 0; padding: 0.75rem 1rem; border: 1px solid var(--border);
    border-radius: var(--radius-md); background: var(--card); color: var(--foreground); overflow-wrap: anywhere;
  }
</style>
