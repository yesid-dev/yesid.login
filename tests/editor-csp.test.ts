import { test, expect } from 'bun:test';
import { EDITOR_HEADERS, editorHeaders } from '../src/pages/index.ts';

test('the editor may reach only its own origin, GitHub status and Gemini for translation', () => {
  const connect = EDITOR_HEADERS['Content-Security-Policy'].split('; ').find(part => part.startsWith('connect-src '));
  expect(connect).toBe("connect-src 'self' blob: data: https://www.githubstatus.com https://generativelanguage.googleapis.com");
});

test('managed translation removes direct browser access to Gemini from the editor CSP', () => {
  const connect = editorHeaders(true)['Content-Security-Policy'].split('; ').find(part => part.startsWith('connect-src '));
  expect(connect).toBe("connect-src 'self' blob: data: https://www.githubstatus.com");
});
