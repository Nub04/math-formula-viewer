/**
 * After minutes with no engine or renderer use, the renderer chunk is
 * dropped from `require.cache`, so the next render loads it again; results
 * already computed are still answered without it.
 *
 * Only the renderer can be watched here: in this bundle the engine is
 * compiled in, so its release is checked against dist/ by test/smoke.js.
 */

import { mock, test } from 'node:test';
import assert from 'node:assert/strict';

import { Position, makeEditor, registered } from './fake-vscode';

mock.timers.enable({ apis: ['setTimeout'] });
// eslint-disable-next-line @typescript-eslint/no-var-requires
require('../../src/extension').activate({ subscriptions: [] });

const MINUTE = 60 * 1000;
const token = { isCancellationRequested: false };
const loads = () => (globalThis as any).__rendererLoads ?? 0;

/** Hover line `n` of a document of fresh formulas; true when an image came back. */
const editor = makeEditor(Array.from({ length: 10 }, (_, i) => `double ir${i} = ira${i} * irb${i} + 1;`));
async function hover(n: number): Promise<boolean> {
  const h = await registered.hover.provideHover(editor.document, new Position(n, 14), token);
  return /base64,/.test(h?.contents.value ?? '');
}

test('the renderer is released after five idle minutes and reloaded on the next render', async () => {
  assert.ok(await hover(0));
  assert.equal(loads(), 1);

  // In use every four minutes: never released.
  for (let n = 1; n <= 3; n++) {
    mock.timers.tick(4 * MINUTE);
    assert.ok(await hover(n));
  }
  assert.equal(loads(), 1);

  // Ten minutes with no use: released, and a repeat hover does not reload it.
  mock.timers.tick(5 * MINUTE);
  mock.timers.tick(5 * MINUTE);
  assert.ok(await hover(2));
  assert.equal(loads(), 1);

  // A formula never drawn before loads it again, and the timer is re-armed.
  assert.ok(await hover(4));
  assert.equal(loads(), 2);
  mock.timers.tick(5 * MINUTE);
  mock.timers.tick(5 * MINUTE);
  assert.ok(await hover(5));
  assert.equal(loads(), 3);
});
