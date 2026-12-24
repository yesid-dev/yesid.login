/** Source of truth shared by assignment tests and the typed browser registry. */
export const SCENARIO_NAMES = [
  'brandLayouts',
  'log11Acceptance',
  'log10Preferences',
  'sitesHandoff',
  'editorLoading',
  'forgivingCodeEntry',
  'pendingStorageRecovery',
  'accountCorrectness',
  'accountStorageBlocked',
  'accountRecovery',
  'startupRecovery',
  'startupEffectAndIsolation',
  'legalInitialFragment',
  'legalWithoutJavaScript',
  'legalLanguageHash',
  'analyticsCounting',
  'themeAtSendTime',
  'legalNavigation',
  'accountNavigation',
  'signsInWithARealCode',
  'refusesAWrongCode',
  'keepsItsPlaceWhenLanguageChanges',
  'navbarIsWhole',
  'invitationFlow',
  'peopleCorrectness',
  'expiresInBrowser',
  'accountFlow',
  'visualMatrix',
  'emailSamples',
  'passkeyJourney',
  'twoStepJourney',
  'mcpConsentJourney',
  'editorSave',
] as const;
export type ScenarioName = typeof SCENARIO_NAMES[number];

/** Keep stateful journeys together and in their original order. Rebalance from printed timings. */
export const SHARDS: readonly (readonly ScenarioName[])[] = [
  ['brandLayouts', 'sitesHandoff', 'editorLoading', 'passkeyJourney', 'mcpConsentJourney'],
  ['log10Preferences', 'forgivingCodeEntry', 'pendingStorageRecovery', 'accountCorrectness', 'accountStorageBlocked', 'accountRecovery', 'accountNavigation', 'twoStepJourney', 'editorSave'],
  ['log11Acceptance', 'startupRecovery', 'startupEffectAndIsolation', 'legalInitialFragment', 'legalWithoutJavaScript',
    'legalLanguageHash', 'analyticsCounting', 'themeAtSendTime', 'legalNavigation', 'signsInWithARealCode', 'peopleCorrectness', 'refusesAWrongCode',
    'keepsItsPlaceWhenLanguageChanges', 'navbarIsWhole', 'emailSamples'],
  // LOG-4's isolated People replies run after shard 3 signs in, without changing fixture data.
  // S-1/S-5, H-1/H-2 and A-5: invitation establishes the session used by Account;
  // Account changes the address used by the visual matrix. Do not reorder this chain.
  ['invitationFlow', 'expiresInBrowser', 'accountFlow', 'visualMatrix']
];

/** Fail closed when a new scenario has no home, or a scenario would run more than once. */
export function assertShardAssignment(scenarios: readonly string[], shards: readonly (readonly string[])[]): void {
  const remaining = new Set(scenarios);
  if (remaining.size !== scenarios.length) throw new Error('Duplicate scenario registration');
  for (const shard of shards) {
    if (!shard.length) throw new Error('Empty shard');
    for (const name of shard) {
      if (!remaining.delete(name)) throw new Error(`Unknown or duplicate shard assignment: ${name}`);
    }
  }
  if (remaining.size) throw new Error(`Unassigned scenarios: ${[...remaining].join(', ')}`);
}

export function parseShard(value: string, count: number): number {
  const match = /^([1-9]\d*)\/([1-9]\d*)$/.exec(value);
  if (!match || Number(match[2]) !== count || Number(match[1]) > count) {
    throw new Error(`Expected --shard N/${count}, with N from 1 to ${count}`);
  }
  return Number(match[1]);
}
