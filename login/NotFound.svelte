<script lang="ts">
  import { ErrorPage } from '@yesid/ui/layout';
  import Chrome from './Chrome.svelte';
  import { notFoundCopy } from './copy.ts';
  import { legalLabels } from './legal/render.ts';
  import { initialLocale } from './preferences.ts';
  const locale = initialLocale();
  const text = notFoundCopy[locale];
</script>
<svelte:head><title>{text.heading} | yesid.dev</title></svelte:head>
<Chrome {locale}><main id="main" class="wide-page" tabindex="-1"><ErrorPage status={404} tape={false} illustration="small-after" heading={text.heading} body={text.reason} suggestions={[{ href: '/?lang=' + locale, label: legalLabels[locale].back }]} /></main></Chrome>
