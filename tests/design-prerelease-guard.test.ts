import { expect, test } from 'bun:test';
import { checkManifests } from '../.github/scripts/design-prerelease-guard.ts';

const release = (name: string, version = '1.2.3', owner = 'yesid-dev') => `https://github.com/${owner}/yesid.design/releases/download/v${version}/yesid-${name}-${version}.tgz`;
const check = (manifest: unknown) => checkManifests({ 'package.json': JSON.stringify(manifest) });

test('one exact stable release passes, beside packages that are not part of the design system', () => {
  expect(check({ dependencies: { '@yesid/ui': release('ui'), svelte: '5.0.0' }, devDependencies: { '@yesid/tokens': release('tokens'), '@yesid/content-contract': 'https://example.test/contract.tgz' } })).toEqual([]);
});

test('anything else that brings in a design package fails', () => {
  const candidates: [string, unknown][] = [
    ['@yesid/ui', release('ui', '1.2.3-rc.1')], ['@yesid/ui', '^1.2.3'], ['@yesid/ui', 'latest'], ['@yesid/ui', 'workspace:*'],
    ['@yesid/ui', release('tokens')], ['@yesid/ui', release('ui', '1.2.3', 'someone-else')], ['@yesid/ui', release('ui') + '?x'],
    ['@yesid/ui', { version: '1.2.3' }], ['ui', 'npm:@yesid/ui@1.2.3'], ['ui', release('ui')], ['**/@yesid/ui', release('ui')], ['kit', { '@yesid/ui': '1.2.3' }]
  ];
  for (const field of ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies', 'overrides', 'resolutions']) {
    for (const [name, value] of candidates) expect([field, name, value, check({ [field]: { [name]: value } }).length]).toEqual([field, name, value, 1]);
  }
});

test('two releases at once, and a manifest that cannot be read, fail', () => {
  const apart = { 'package.json': { dependencies: { '@yesid/ui': release('ui') } }, 'a/package.json': { dependencies: { '@yesid/tokens': release('tokens', '1.2.4') } } };
  expect(checkManifests(Object.fromEntries(Object.entries(apart).map(([file, manifest]) => [file, JSON.stringify(manifest)])))).toHaveLength(1);
  for (const text of ['{broken', '[]', 'null']) expect(checkManifests({ 'package.json': text })).toHaveLength(1);
});
