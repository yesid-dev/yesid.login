<script lang="ts">
  import { onMount } from 'svelte';
  import { DashboardGrid, DetailFrame, Masthead } from '@yesid/ui/layout';
  import { Button } from '@yesid/ui/button';
  import { Card } from '@yesid/ui/card';
  import Chrome from './Chrome.svelte';
  import { copy, peopleCopy, siteSettingsCopy } from './copy.ts';
  import { initialLocale } from './preferences.ts';
  import { browserStorage } from './step.ts';
  import { createSiteSettingsController, type SiteSettingsState } from './site-settings-controller.ts';
  import Connections from './oauth/Connections.svelte';

  const slug = location.pathname.split('/')[1] || '', locale = initialLocale();
  const common = copy[locale], text = siteSettingsCopy[locale], peopleText = peopleCopy[locale];
  const controller = createSiteSettingsController({
    slug, locale, fetch: (...args) => window.fetch(...args), localStorage: browserStorage('localStorage'), replace: url => location.replace(url)
  }, value => { view = value; });

  let view = $state<SiteSettingsState>(controller.state);
  const pageTitle = $derived(view.siteLabel ? `${text.title} · ${view.siteLabel}` : text.title);
  const lead = $derived(view.siteLabel ? text.lead.replace('{site}', view.siteLabel) : text.leadGeneric);
  onMount(() => { void controller.restore(); });
</script>
<svelte:head><title>{pageTitle} | yesid.dev</title></svelte:head>
{#snippet settingsRail()}
  <div class="tool-rail">
    <Card edge="neutral" textSize="inherit" class="rail-card rail-actions">
      <Button href={'/' + encodeURIComponent(slug) + '/'} variant="outline" size="cta" wrap class="rail-action">{peopleText.back}</Button>
      {#if view.canManagePeople}
        <Button href={'/' + encodeURIComponent(slug) + '/people?lang=' + locale} variant="outline" size="cta" wrap class="rail-action">{peopleText.title}</Button>
      {/if}
      <Button href={'/account?site=' + encodeURIComponent(slug) + '&lang=' + locale} variant="outline" size="cta" wrap class="rail-action">{peopleText.account}</Button>
      <Button href={'/?site=' + encodeURIComponent(slug) + '&switch=1&lang=' + locale} variant="outline" size="cta" wrap class="rail-action">{common.switchWebsites}</Button>
    </Card>
  </div>
{/snippet}
<Chrome {locale} tool>
  <main id="main" class="tool-page" tabindex="-1">
    <DetailFrame family="app" rule="line" left={settingsRail} leftMobile>
      {#snippet header()}
        <div class="tool-header">
          <Masthead heading={text.title} lede={lead} tape={false} />
        </div>
      {/snippet}
      <DashboardGrid minTile="22rem" gutter={false} class="settings">
        {#if view.restoreFailed}
          <Card edge="neutral" textSize="inherit" class="settings-card settings-card--wide">
            <section class="settings-body">
              <p role="status" class="message state-panel">{view.message}</p>
              <div class="card-actions"><Button size="cta" onclick={() => void controller.restore()} disabled={view.busy}>{text.retry}</Button></div>
            </section>
          </Card>
        {/if}
        <Connections {slug} {locale} ready={view.restored} unavailable={view.restoreFailed} wide />
      </DashboardGrid>
    </DetailFrame>
  </main>
</Chrome>
