/**
 * With the inline preview off (the default), an editor that is open when the
 * extension activates costs nothing: no line is read and nothing is painted.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { FORMULAS, counts, makeEditor, settle, vscode } from './fake-vscode';

const editor = makeEditor(FORMULAS);
vscode.window.activeTextEditor = editor;
vscode.window.visibleTextEditors = [editor];

// eslint-disable-next-line @typescript-eslint/no-var-requires
require('../../src/extension').activate({ subscriptions: [] });

test('with the preview off, activation reads no line of the open editor', async () => {
  await settle();
  assert.deepEqual([counts.lineAt, counts.setDecorations, counts.renders], [0, 0, 0]);
});
