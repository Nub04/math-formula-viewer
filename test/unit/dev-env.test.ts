/**
 * A development build (unit tests, probe, watch) uses the TypeScript tables
 * whatever the environment says. Only the production build reads JSON, and
 * it decides that at build time, so an `MFV_DIALECTS=json` left in a
 * developer's shell must not change which tables load, or crash the load.
 *
 * Bundled by esbuild and run with `node --test` (see `npm run test:unit`);
 * each test file runs in its own process, so the variable set here stays here.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';

process.env.MFV_DIALECTS = 'json';

test('MFV_DIALECTS=json in a development build still loads the TypeScript tables', () => {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const registry = require('../../src/dialects/index') as typeof import('../../src/dialects/index');
  assert.equal(registry.hasDialect('cpp'), true);
  assert.equal(registry.dialectFor('cpp')?.id, 'c');
  assert.equal(registry.dialectFor('python')?.id, 'python');
});
