/**
 * An editor that is already open when the extension activates gets its
 * inline pass straight away, without waiting for a cursor move or a scroll.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { FORMULAS, counts, makeEditor, settings, settle, vscode } from './fake-vscode';

const editor = makeEditor(FORMULAS);
vscode.window.activeTextEditor = editor;
vscode.window.visibleTextEditors = [editor];
Object.assign(settings, { inlinePreview: true, inlineScope: 'visibleRange', debounceMs: 0 });

// eslint-disable-next-line @typescript-eslint/no-var-requires
require('../../src/extension').activate({ subscriptions: [] });

test('the editor open at activation is painted without any event', async () => {
  await settle();
  assert.equal(editor.decorations.at(-1)?.length, 2);
  assert.equal(counts.renders, 2);
});
