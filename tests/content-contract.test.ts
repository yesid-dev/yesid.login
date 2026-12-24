import { expect, test } from 'bun:test';
import { LOGIN_RULES } from '@yesid/content-contract';
import { RESERVED, SLUG } from '../src/shared.ts';
import { CONTENT_FILES } from '../src/sites/index.ts';

// Login owns these rules and enforces its own copy. The package repeats them so a Site's build refuses what a save here
// would. A new name or path is released in the package first, then pinned here in the pull request that adds it.
test('the content contract repeats the reserved names exactly', () => {
  expect([...RESERVED].sort()).toEqual([...LOGIN_RULES.reserved].sort());
});

test('the content contract repeats the slug and Content file patterns exactly', () => {
  const { file, entry, upload } = LOGIN_RULES.paths;
  expect(String(LOGIN_RULES.slug)).toBe(String(SLUG));
  expect([file, entry, upload].map(String)).toEqual(CONTENT_FILES.map(String));
});
