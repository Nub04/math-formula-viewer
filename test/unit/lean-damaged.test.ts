/**
 * A damaged Lean grammar (a table edited by hand, a bad build) is refused
 * the first time it is needed, reported once to the output channel, and
 * draws nothing after that. It never throws out of the hover.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { Position, changeSettings, makeEditor, registered, vscode } from './fake-vscode';
import { dialectFor } from '../../src/dialects/index';

const logged: string[] = [];
vscode.window.createOutputChannel = () => ({ appendLine: (line: string) => logged.push(line), show() {}, dispose() {} });

// eslint-disable-next-line @typescript-eslint/no-var-requires
require('../../src/extension').activate({ subscriptions: [] });

test('a damaged Lean grammar is refused once, logged once, and draws nothing', async () => {
  changeSettings({});
  const dialect = dialectFor('lean4');
  assert.ok(dialect?.terms);
  (dialect.terms.values as Record<string, string>)['π'] = '\\href{x}';
  const editor = makeEditor(['theorem t (x : ℝ) : x ^ 2 + 1 > 0 := by', 'theorem u (x : ℝ) : x ^ 2 ≥ 0 := by'], 'lean4');
  const token = { isCancellationRequested: false };
  for (const [line, ch] of [[0, 4], [0, 9], [1, 4], [1, 12]]) {
    const hover = await registered.hover.provideHover(editor.document, new Position(line, ch), token);
    assert.equal(hover, undefined, `line ${line} char ${ch}`);
  }
  const failures = logged.filter((l) => l.includes(' failed: '));
  assert.equal(failures.length, 1, logged.join('\n'));
  assert.match(failures[0], /term grammar/);
  assert.doesNotMatch(logged.join('\n'), /\[object Object\]/);
});
