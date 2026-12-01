<script lang="ts">
  import { onMount, tick } from 'svelte';
  import { Masthead, ErrorPage } from '@yesid/ui/layout';
  import { Badge } from '@yesid/ui/badge';
  import { StatusDot } from '@yesid/ui/brand';
  import { Card } from '@yesid/ui/card';
  import { Button } from '@yesid/ui/button';
  import { Input } from '@yesid/ui/input';
  import Chrome from './Chrome.svelte';
  import { copy, peopleCopy } from './copy.ts';
  import { initialLocale } from './preferences.ts';
  import { browserStorage } from './step.ts';
  import { createPeopleController, type MemberRow, type PeopleState } from './people-controller.ts';

  const locale = initialLocale(), text = peopleCopy[locale], common = copy[locale];
  const slug = location.pathname.split('/')[1], editorLink = location.origin + '/' + slug + '/';
  const controller = createPeopleController({
    slug, locale, fetch: (...args) => window.fetch(...args), localStorage: browserStorage('localStorage'), replace: url => location.replace(url)
  }, value => { view = value; });

  let view = $state<PeopleState>(controller.state), removeTrigger: HTMLButtonElement | undefined;
  const peopleCount = (n: number) => `${n} ${new Intl.PluralRules(locale).select(n) === 'one' ? text.singular : text.plural}`;
  // The database stores UTC as `YYYY-MM-DD HH:MM:SS`.
  const formatEditDate = (value: string) => new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(value.replace(' ', 'T') + 'Z'));

  async function askRemove(member: MemberRow, trigger: HTMLButtonElement) {
    removeTrigger = trigger; controller.askRemove(member); await tick();
    const question = document.getElementById('remove-question'); question?.focus(); question?.scrollIntoView({ block: 'nearest' });
  }
  async function cancelRemove() { controller.cancelRemove(); await tick(); removeTrigger?.focus(); }
  function renew(address: string) { controller.renew(address); document.querySelector('.people-add')?.scrollIntoView(); }
  async function change(method: 'POST' | 'DELETE', id = '') { if (await controller.change(method, id)) { await tick(); document.getElementById('people-count')?.focus(); } }
  onMount(() => { void controller.restore(); });
</script>
<svelte:head><title>{text.title} | yesid.dev</title></svelte:head>
<Chrome {locale}>
  <main id="main" class="wide-page" tabindex="-1" aria-busy={view.busy}>
    {#if view.allowed || view.busy}<Masthead heading={text.title} lede={text.lede} tape={false} /><a href={'/' + slug + '/'}>{text.back}</a>{/if}
    {#if view.allowed}
      <div class="people-layout">
        <section aria-label={text.title}>
          <p>{text.roleHelp}</p>
          <p id="people-count" tabindex="-1" class="label-station">{peopleCount(view.members.length)}</p>
          <Card edge="neutral" textSize="inherit" class="member-list">
            <ul class="people-list" role="list">
              {#each view.members as member (member.id)}
                <li>
                  <div class="person-row">
                    <div class="person">
                      <strong>{member.email}</strong>
                      <div class="person-badges">
                        <Badge variant="outline" size="sm">{text[member.role]}</Badge>
                        <span class="person-status"><StatusDot color={member.status === "active" ? "green" : member.status === "expired" ? "stop" : "caution"} />{text[member.status]}</span>
                      </div>
                      <span class="person-meta">{member.lastEdit ? text.last + ": " + formatEditDate(member.lastEdit) : text.never}</span>
                    </div>
                    {#if member.role === 'employee'}
                      <div class="person-actions">
                        {#if member.status === 'expired'}<Button size="cta" disabled={view.busy} onclick={() => renew(member.email)}>{text.renew}<span class="sr-only"> {member.email}</span></Button>{/if}
                        <Button size="cta" variant="outline" disabled={view.busy} onclick={(event: MouseEvent & { currentTarget: HTMLButtonElement }) => askRemove(member, event.currentTarget)}>{text.remove}<span class="sr-only"> {member.email}</span></Button>
                      </div>
                    {/if}
                  </div>
                  {#if view.removing?.id === member.id}
                    <div id="remove-question" tabindex="-1" role="group" aria-labelledby="remove-prompt" class="confirmation"><p id="remove-prompt">{text.removeConfirm} <strong>{member.email}</strong></p><Button size="cta" disabled={view.busy} onclick={() => change('DELETE', member.id)}>{text.remove}</Button> <Button size="cta" variant="outline" disabled={view.busy} onclick={cancelRemove}>{text.cancel}</Button></div>
                  {/if}
                </li>
              {/each}
            </ul>
            {#if !view.members.length}<p>{text.empty}</p>{/if}
          </Card>
        </section>
        <aside class="people-add">
          <Card edge="neutral" textSize="inherit" class="form-card">
            {#if view.adding}
              <div role="group" aria-label={text.confirm}><p>{text.addHeading}</p><p class="confirm-address">{view.email.trim()}?</p><Button size="cta" disabled={view.busy} onclick={() => change('POST')}>{text.confirm}</Button> <Button size="cta" variant="outline" onclick={() => controller.cancelAdd()}>{text.backAction}</Button></div>
            {:else}
              <form onsubmit={event => { event.preventDefault(); controller.startAdd(); }}>
                <label for="email">{common.email}</label>
                <Input id="email" name="email" type="email" textSize="body" autocapitalize="none" autocorrect="off" spellcheck={false} autocomplete="off" required maxlength={254} value={view.email} oninput={event => controller.setEmail(event.currentTarget.value)} />
                <Button size="cta" type="submit" disabled={view.busy}>{text.add}</Button>
              </form>
            {/if}
          </Card>
          <Button href={"/account?site=" + slug + "&lang=" + locale} variant="outline" size="cta">{text.account}</Button>
          <Button wrap href={"/?site=" + slug + "&switch=1&lang=" + locale} variant="outline" size="cta">{common.switchWebsites}</Button>
        </aside>
      </div>
    {:else if !view.busy}
      <ErrorPage status={view.message === text.forbidden ? 403 : 502} tape={false} illustration="small-after" heading={view.message === text.forbidden ? text.restrictedHeading : text.unavailableHeading} body={view.message} suggestions={[{ href: "/" + slug + "/", label: text.back }, { href: "/account?site=" + slug + "&lang=" + locale, label: text.account }]} />
    {/if}
    {#if view.allowed || view.busy}<div class="message state-panel" role="status">{#if view.message || view.shareLink}<p>{view.message}{#if view.shareLink} <a href={editorLink}>{editorLink}</a>{/if}</p>{/if}{#if view.loadFailure}<p>{view.loadFailure}</p>{/if}</div>{/if}
  </main>
</Chrome>
