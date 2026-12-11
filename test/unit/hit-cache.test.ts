/**
 * Work already done is free afterwards: a hover that was answered once is
 * answered again without reading the document or running the engine, for as
 * long as the document, its language and the settings are unchanged.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { Position, Range, changeSettings, counts, fire, makeEditor, registered, settle, vscode } from './fake-vscode';

// eslint-disable-next-line @typescript-eslint/no-var-requires
require('../../src/extension').activate({ subscriptions: [] });

const token = { isCancellationRequested: false };

/** The LaTeX a hover drew, read back out of the fake renderer's data URI. */
async function hoverLatex(document: unknown, line: number, character: number): Promise<string | undefined> {
  const hover = await registered.hover.provideHover(document, new Position(line, character), token);
  const m = /base64,([A-Za-z0-9+/=]+)/.exec(hover?.contents.value ?? '');
  return m ? Buffer.from(m[1], 'base64').toString() : undefined;
}

/** A C++ file with a formula on line 300, deep enough to replay 200 lines of comment state. */
function deepFile(formula: string): string[] {
  const lines = Array.from({ length: 300 }, (_, i) => `    int k${i} = ${i};`);
  lines.push(`    double y = ${formula};`);
  return lines;
}

test('a repeat hover reads no line of the document', async () => {
  changeSettings({});
  const editor = makeEditor(deepFile('hca * hcb + sin(hcx)'));
  assert.equal(await hoverLatex(editor.document, 300, 20), 'y = \\mathit{hca} \\cdot \\mathit{hcb} + \\sin\\left(\\mathit{hcx}\\right)');
  counts.lineAt = 0;
  counts.renders = 0;
  for (let i = 0; i < 50; i++) {
    assert.equal(await hoverLatex(editor.document, 300, 20), 'y = \\mathit{hca} \\cdot \\mathit{hcb} + \\sin\\left(\\mathit{hcx}\\right)');
  }
  assert.deepEqual([counts.lineAt, counts.renders], [0, 0]);
});

test('a repeat hover of a line that draws nothing reads no line either', async () => {
  changeSettings({});
  const editor = makeEditor(deepFile('hcq').concat(['    return 0;']));
  assert.equal(await hoverLatex(editor.document, 301, 6), undefined);
  counts.lineAt = 0;
  assert.equal(await hoverLatex(editor.document, 301, 6), undefined);
  assert.equal(counts.lineAt, 0);
});

test('an edit is seen: the same position after a new version is read again', async () => {
  changeSettings({});
  const lines = deepFile('hda + hdb');
  const editor = makeEditor(lines);
  assert.equal(await hoverLatex(editor.document, 300, 20), 'y = \\mathit{hda} + \\mathit{hdb}');
  // Opening a block comment above the formula puts it inside the comment.
  lines[299] = '/*';
  editor.document.version++;
  assert.equal(await hoverLatex(editor.document, 300, 20), undefined);
  lines[299] = '    int k = 0;';
  lines[300] = '    double y = hda - hdb;';
  editor.document.version++;
  assert.equal(await hoverLatex(editor.document, 300, 20), 'y = \\mathit{hda} - \\mathit{hdb}');
});

test('the same document in another language is read again', async () => {
  changeSettings({});
  const editor = makeEditor(['y = hea ^ heb'], 'julia');
  assert.equal(await hoverLatex(editor.document, 0, 6), 'y = \\mathit{hea}^{\\mathit{heb}}');
  (editor.document as any).languageId = 'python';
  assert.equal(await hoverLatex(editor.document, 0, 6), 'y = \\mathit{hea} \\oplus \\mathit{heb}');
});

test('a settings change is seen: previewInComments and maxExpressionLength', async () => {
  changeSettings({});
  const editor = makeEditor(['    // hfa * hfb + sin(hfx)', `    double z = ${Array.from({ length: 12 }, (_, i) => `hg${i}`).join(' + ')};`]);
  assert.equal(await hoverLatex(editor.document, 0, 22), undefined);
  changeSettings({ previewInComments: true });
  assert.equal(await hoverLatex(editor.document, 0, 22), '\\sin\\left(\\mathit{hfx}\\right)');

  changeSettings({});
  assert.ok(await hoverLatex(editor.document, 1, 20));
  changeSettings({ maxExpressionLength: 20 });
  assert.equal(await hoverLatex(editor.document, 1, 20), undefined);
});

test('a redraw of a screen already drawn reads no line of the document', async () => {
  changeSettings({ inlinePreview: true, inlineScope: 'visibleRange', debounceMs: 0 });
  const lines = deepFile('hia * hib');
  lines.push('    double w = hic / hid;', '    return 0;');
  const editor = makeEditor(lines);
  editor.visibleRanges = [new Range(new Position(290, 0), new Position(302, 0))];
  vscode.window.activeTextEditor = editor;
  vscode.window.visibleTextEditors = [editor];
  fire('visible', { textEditor: editor });
  await settle();
  assert.equal(editor.decorations.at(-1)?.length, 2);

  // Scroll away and back: the screen at 290..302 was drawn before.
  editor.visibleRanges = [new Range(new Position(0, 0), new Position(12, 0))];
  fire('visible', { textEditor: editor });
  await settle();
  editor.visibleRanges = [new Range(new Position(290, 0), new Position(302, 0))];
  counts.lineAt = 0;
  counts.renders = 0;
  fire('visible', { textEditor: editor });
  await settle();
  assert.equal(editor.decorations.at(-1)?.length, 2);
  // Only the decoration ranges are read: one line end per formula drawn.
  assert.deepEqual([counts.lineAt, counts.renders], [2, 0]);

  // An edit is a new version: the screen is read again.
  lines[301] = '    double w = hic * hid;';
  editor.document.version++;
  fire('visible', { textEditor: editor });
  await settle();
  assert.ok(counts.lineAt > 200);
  vscode.window.visibleTextEditors = [];
  vscode.window.activeTextEditor = undefined;
});
