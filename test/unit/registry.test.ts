/**
 * Dialect registry tests, against the TypeScript tables (the path every
 * build except the production one takes). The JSON path is covered by
 * test/smoke.js against dist/.
 *
 * Bundled by esbuild and run with `node --test` (see `npm run test:unit`).
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { dialects } from '../../src/dialects/all';
import { dialectFor, hasDialect, languageIds } from '../../src/dialects/index';

test('languageIds lists every language some dialect claims, once', () => {
  const claimed = dialects.flatMap((d) => d.languages);
  assert.deepEqual([...languageIds()].sort(), [...new Set(claimed)].sort());
  assert.equal(languageIds().length, claimed.length, 'a language id is claimed by two dialects');
});

test('dialectFor resolves each language to the dialect that claims it', () => {
  for (const dialect of dialects) {
    for (const language of dialect.languages) {
      assert.equal(hasDialect(language), true, language);
      assert.equal(dialectFor(language), dialect, language);
    }
  }
  assert.equal(dialectFor('cpp')?.id, 'c');
  assert.equal(dialectFor('typescriptreact')?.id, 'javascript');
});

test('a language no dialect claims has no dialect', () => {
  for (const language of ['plaintext', 'markdown', '', 'CPP', 'cobol']) {
    assert.equal(hasDialect(language), false, language);
    assert.equal(dialectFor(language), undefined, language);
  }
});

test('Object.prototype names are not language ids', () => {
  // The manifest is a plain object and its values name the file a dialect is
  // read from, so an inherited key must never be taken for a language.
  for (const language of ['constructor', '__proto__', 'toString', 'hasOwnProperty', 'valueOf']) {
    assert.equal(hasDialect(language), false, language);
    assert.equal(dialectFor(language), undefined, language);
  }
});
