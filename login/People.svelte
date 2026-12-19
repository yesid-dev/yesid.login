<script lang="ts">
  import { onMount, tick } from 'svelte';
  import { DashboardGrid, DetailFrame, ErrorPage, Masthead } from '@yesid/ui/layout';
  import { Badge } from '@yesid/ui/badge';
  import { StatusDot } from '@yesid/ui/brand';
  import { Card } from '@yesid/ui/card';
  import { Button } from '@yesid/ui/button';
  import { Input } from '@yesid/ui/input';
  import Chrome from './Chrome.svelte';
  import { copy, peopleCopy, siteSettingsCopy } from './copy.ts';
  import { initialLocale } from './preferences.ts';
  import { browserStorage } from './step.ts';
  import { createPeopleController, type MemberRow, type PeopleState } from './people-controller.ts';

  const locale = initialLocale(), text = peopleCopy[locale], common = copy[locale], siteSettingsText = siteSettingsCopy[locale];
  const slug = location.pathname.split('/')[1], editorLink = location.origin + '/' + slug + '/';
  const controller = createPeopleController({
    slug, locale, fetch: (...args) => window.fetch(...args), localStorage: browserStorage('localStorage'), replace: url => location.replace(url)
  }, value => { view = value; });

  let view = $state<PeopleState>(controller.state), removeTrigger: HTMLButtonElement | undefined;
  const peopleCount = (n: number) => `${n} ${new Intl.PluralRules(locale).select(n) === 'one' ? text.singular : text.plural}`;
  // The database stores UTC as `YYYY-MM-DD HH:MM:SS`.
  const formatEditDate = (value: string) => new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(value.replace(' ', 'T') + 'Z'));
  // Until the first list arrives the page keeps its layout, so the list fills in without moving the form.
  const loading = $derived(view.busy && !view.allowed);
  const showTool = $derived(view.allowed || loading);

  async function askRemove(member: MemberRow, trigger: HTMLButtonElement) {
    removeTrigger = trigger; controller.askRemove(member); await tick();
    const question = document.getElementById('remove-question'); question?.focus(); question?.scrollIntoView({ block: 'nearest' });
  }
  async function cancelRemove() { controller.cancelRemove(); await tick(); removeTrigger?.focus(); }
  function renew(address: string) {
    controller.renew(address);
    const input = document.getElementById('email');
    input?.focus();
    input?.scrollIntoView({ block: 'nearest' });
  }
  async function change(method: 'POST' | 'DELETE', id = '') { if (await controller.change(method, id)) { await tick(); document.getElementById('people-count')?.focus(); } }
  onMount(() => { void controller.restore(); });
</script>
<svelte:head><title>{text.title} | yesid.dev</title></svelte:head>
<Chrome {locale} tool={showTool}>
  {#if showTool}
    <main id="main" class="tool-page" tabindex="-1" aria-busy={view.busy}>
      <DetailFrame family="app" rule="line" leftMobile>
        {#snippet header()}
          <div class="tool-header">
            <Masthead heading={text.title} lede={text.roleHelp} tape={false} />
          </div>
        {/snippet}
        {#snippet left()}
          <div class="tool-rail people-add">
            <Card edge="neutral" textSize="inherit" class="form-card">
              {#if view.adding}
                <div role="group" aria-label={text.confirm} class="add-check">
                  <p>{text.addHeading}</p>
                  <p class="confirm-address">{view.email.trim()}?</p>
                  <div class="button-pair">
                    <Button size="cta" wrap disabled={view.busy} onclick={() => change('POST')}>{text.confirm}</Button>
                    <Button size="cta" variant="outline" wrap onclick={() => controller.cancelAdd()}>{text.backAction}</Button>
                  </div>
                </div>
              {:else}
                <form onsubmit={event => { event.preventDefault(); controller.startAdd(); }}>
                  <div class="field">
                    <label for="email">{common.email}</label>
                    <Input id="email" name="email" type="email" textSize="body" autocapitalize="none" autocorrect="off" spellcheck={false} autocomplete="off" required maxlength={254} disabled={loading} value={view.email} oninput={event => controller.setEmail(event.currentTarget.value)} />
                  </div>
                  <Button size="cta" type="submit" wrap disabled={view.busy}>{text.add}</Button>
                </form>
              {/if}
            </Card>
            <Card edge="neutral" textSize="inherit" class="rail-card rail-actions">
              <Button href={'/' + encodeURIComponent(slug) + '/'} variant="outline" size="cta" wrap class="rail-action">{text.back}</Button>
              <Button href={'/' + encodeURIComponent(slug) + '/settings?lang=' + locale} variant="outline" size="cta" wrap class="rail-action">{siteSettingsText.title}</Button>
              <Button href={'/account?site=' + encodeURIComponent(slug) + '&lang=' + locale} variant="outline" size="cta" wrap class="rail-action">{text.account}</Button>
              <Button href={'/?site=' + encodeURIComponent(slug) + '&switch=1&lang=' + locale} variant="outline" size="cta" wrap class="rail-action">{common.switchWebsites}</Button>
            </Card>
          </div>
        {/snippet}
        <section class="people-directory" aria-labelledby="people-count">
          <h2 id="people-count" tabindex="-1" class="people-count">{loading ? text.title : peopleCount(view.members.length)}</h2>
          <div class="message state-panel people-status" role="status">{#if view.message || view.shareLink}<p>{view.message}{#if view.shareLink} <a href={editorLink}>{editorLink}</a>{/if}</p>{/if}{#if view.loadFailure}<p>{view.loadFailure}</p>{/if}</div>
          {#if loading}
            <DashboardGrid minTile="22rem" gutter={false} class="people-grid">
              {#each [0, 1] as row (row)}
                <Card edge="neutral" textSize="inherit" class="person-card">
                  <div class="skeleton-person bg-skeleton" aria-hidden="true"></div>
                </Card>
              {/each}
            </DashboardGrid>
          {:else if view.members.length}
            <DashboardGrid as="ul" minTile="22rem" gutter={false} class={view.members.length <= 1 ? 'people-list people-grid people-grid--single' : 'people-list people-grid'} role="list">
              {#each view.members as member (member.id)}
                <li class="person-item">
                  <Card edge="neutral" textSize="inherit" class="person-card" spread>
                    <div class="person">
                      <strong>{member.email}</strong>
                      <div class="person-badges">
                        <Badge variant="outline" size="sm">{text[member.role]}</Badge>
                        <span class="person-status"><StatusDot color={member.status === "active" ? "green" : member.status === "expired" ? "stop" : "caution"} />{text[member.status]}</span>
                      </div>
                      <span class="person-meta">{member.lastEdit ? text.last + ": " + formatEditDate(member.lastEdit) : text.never}</span>
                    </div>
                    {#if member.role === 'employee'}
                      <div class="person-card-footer">
                        <div class="person-actions">
                          {#if member.status === 'expired'}<Button size="cta-sm" wrap disabled={view.busy} onclick={() => renew(member.email)}>{text.renew}<span class="sr-only"> {member.email}</span></Button>{/if}
                          <Button size="cta-sm" variant="outline" wrap disabled={view.busy} onclick={(event: MouseEvent & { currentTarget: HTMLButtonElement }) => askRemove(member, event.currentTarget)}>{text.remove}<span class="sr-only"> {member.email}</span></Button>
                        </div>
                        {#if view.removing?.id === member.id}
                          <div id="remove-question" tabindex="-1" role="group" aria-labelledby="remove-prompt" class="confirmation">
                            <p id="remove-prompt">{text.removeConfirm} <strong>{member.email}</strong></p>
                            <div class="button-pair">
                              <Button size="cta-sm" wrap disabled={view.busy} onclick={() => change('DELETE', member.id)}>{text.remove}</Button>
                              <Button size="cta-sm" variant="outline" wrap disabled={view.busy} onclick={cancelRemove}>{text.cancel}</Button>
                            </div>
                          </div>
                        {/if}
                      </div>
                    {/if}
                  </Card>
                </li>
              {/each}
            </DashboardGrid>
          {:else}
            <Card edge="neutral" textSize="inherit" class="form-card"><p class="settings-note">{text.empty}</p></Card>
          {/if}
        </section>
      </DetailFrame>
    </main>
  {:else}
    <main id="main" class="wide-page" tabindex="-1" aria-busy={view.busy}>
      <ErrorPage status={view.message === text.forbidden ? 403 : 502} tape={false} illustration="small-after" heading={view.message === text.forbidden ? text.restrictedHeading : text.unavailableHeading} body={view.message} suggestions={[{ href: '/' + encodeURIComponent(slug) + '/', label: text.back }, { href: '/' + encodeURIComponent(slug) + '/settings?lang=' + locale, label: siteSettingsText.title }, { href: '/account?site=' + encodeURIComponent(slug) + '&lang=' + locale, label: text.account }, { href: '/?site=' + encodeURIComponent(slug) + '&switch=1&lang=' + locale, label: common.switchWebsites }]} />
    </main>
  {/if}
</Chrome>
