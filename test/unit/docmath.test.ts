/**
 * Math in Markdown and LaTeX documents, through the activation module: the
 * hover, the inline preview, LaTeX Workshop's hover, and the Markdown
 * settings that change what a document renders.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { Position, changeSettings, makeEditor, registered, setNotebook, settle, vscode } from './fake-vscode';

// eslint-disable-next-line @typescript-eslint/no-var-requires
require('../../src/extension').activate({ subscriptions: [] });

const token = { isCancellationRequested: false };

/** The LaTeX a hover drew (the fake renderer encodes it as the image), or undefined. */
async function hoverTex(document: unknown, line: number, character: number): Promise<string | undefined> {
  const hover = await registered.hover.provideHover(document, new Position(line, character), token);
  const value: string | undefined = hover?.contents.value;
  const at = value?.indexOf('base64,') ?? -1;
  return value && at >= 0 ? Buffer.from(value.slice(at + 7, value.lastIndexOf(')')), 'base64').toString('utf8') : undefined;
}

/** The LaTeX of every formula the last inline pass drew. */
function inlineTex(editor: ReturnType<typeof makeEditor>): string[] {
  const last = (editor.decorations.at(-1) ?? []) as Array<{ renderOptions: { after: { contentIconPath: { raw: string } } } }>;
  return last.map((d) => {
    const raw = d.renderOptions.after.contentIconPath.raw;
    return Buffer.from(raw.slice(raw.indexOf(',') + 1), 'base64').toString('utf8');
  });
}

test('a Markdown hover draws the math under the cursor, expanded', async () => {
  changeSettings({});
  const editor = makeEditor(['$$\\newcommand{\\RR}{\\mathbb{R}}$$', '', 'Let $x \\in \\RR$ be real.'], 'markdown');
  assert.equal(await hoverTex(editor.document, 2, 6), 'x \\in \\mathbb{R}');
  assert.equal(await hoverTex(editor.document, 2, 1), undefined);
});

test('markdown.math.enabled false turns Markdown math off, as in the preview', async () => {
  changeSettings({ 'math.enabled': false }, 'markdown.math.enabled');
  const editor = makeEditor(['Let $x$ be.'], 'markdown');
  assert.equal(await hoverTex(editor.document, 0, 5), undefined);
  changeSettings({}, 'markdown.math.enabled');
  assert.equal(await hoverTex(editor.document, 0, 5), 'x');
});

test('a change to markdown.math.macros changes the hover of an unchanged document', async () => {
  const editor = makeEditor(['Let $\\vv$ be.'], 'markdown');
  changeSettings({ 'math.macros': { '\\vv': 'v_1' } }, 'markdown.math.macros');
  assert.equal(await hoverTex(editor.document, 0, 5), 'v_1');
  changeSettings({ 'math.macros': { '\\vv': 'w_2' } }, 'markdown.math.macros');
  assert.equal(await hoverTex(editor.document, 0, 5), 'w_2');
  changeSettings({}, 'markdown.math.macros');
});

test('a notebook Markdown cell takes a bare \\begin block; a Markdown file does not', async () => {
  changeSettings({});
  const lines = ['cell', '', '\\begin{align}', 'a &= b', '\\end{align}'];
  const cell = makeEditor(lines, 'markdown', 'vscode-notebook-cell').document;
  setNotebook([cell]);
  assert.equal(await hoverTex(cell, 3, 1), '\\begin{align}\na &= b\n\\end{align}');
  assert.equal(await hoverTex(makeEditor(lines, 'markdown').document, 3, 1), undefined);
});

test('LaTeX: hover and inline preview, display math only inline', async () => {
  const lines = ['Text $a$ here.', '\\[ b^2 \\]', '\\begin{equation} c \\label{x} \\end{equation}'];
  const editor = makeEditor(lines, 'latex');
  vscode.window.activeTextEditor = editor;
  changeSettings({ inlinePreview: true, inlineScope: 'visibleRange', debounceMs: 0 });
  assert.equal(await hoverTex(editor.document, 0, 6), 'a');
  await settle();
  // Display math only, and the label is not drawn.
  assert.deepEqual(inlineTex(editor), [' b^2 ', '\\begin{equation} c  \\end{equation}']);
  vscode.window.activeTextEditor = undefined;
  changeSettings({});
});

test('LaTeX: no hover while LaTeX Workshop shows its own, but the inline preview still draws', async () => {
  const lines = ['Text $a$ here.', '\\[ b^2 \\]', '\\begin{equation} c \\label{x} \\end{equation}'];
  const editor = makeEditor(lines, 'latex');
  vscode.window.activeTextEditor = editor;
  const preview = { inlinePreview: true, inlineScope: 'visibleRange', debounceMs: 0 };
  changeSettings({ ...preview, 'hover.preview.enabled': true });
  changeSettings({ ...preview, 'hover.preview.enabled': true }, 'latex-workshop.hover.preview.enabled');
  assert.equal(await hoverTex(editor.document, 1, 4), undefined);
  await settle();
  // Display math only, and the label is not drawn.
  assert.deepEqual(inlineTex(editor), [' b^2 ', '\\begin{equation} c  \\end{equation}']);

  // With LaTeX Workshop's hover off (or LaTeX Workshop not installed), ours shows.
  changeSettings({ ...preview, 'hover.preview.enabled': false }, 'latex-workshop.hover.preview.enabled');
  assert.equal(await hoverTex(editor.document, 0, 6), 'a');
  changeSettings(preview, 'latex-workshop.hover.preview.enabled');
  assert.equal(await hoverTex(editor.document, 1, 4), ' b^2 ');
  vscode.window.activeTextEditor = undefined;
  changeSettings({});
});

test('a document definition does not reach a later document', async () => {
  changeSettings({});
  const first = makeEditor(['\\newcommand{\\foo}{x}', '$\\foo$'], 'latex');
  const second = makeEditor(['$\\foo$'], 'latex');
  assert.equal(await hoverTex(first.document, 1, 1), 'x');
  // The second document never defined \foo: it is drawn as written, and the
  // real renderer refuses it (test/render-state.js).
  assert.equal(await hoverTex(second.document, 0, 1), '\\foo');
});

test('the cursor-line inline preview draws the formula under the caret', async () => {
  const editor = makeEditor(['A $p+q$ and $r$.'], 'markdown');
  editor.selection = { active: new Position(0, 13) };
  vscode.window.activeTextEditor = editor;
  changeSettings({ inlinePreview: true, inlineScope: 'cursorLine', debounceMs: 0 });
  await settle();
  assert.deepEqual(inlineTex(editor), ['r']);
  changeSettings({});
  vscode.window.activeTextEditor = undefined;
});

test('a notebook cell: a definition in another cell may apply, and markdown.math.macros does not', async () => {
  // VS Code's notebook renderer keeps one KaTeX macro table for all cells
  // and starts it empty.
  changeSettings({ 'math.macros': { '\\vv': 'v_1' } }, 'markdown.math.macros');
  const cell = makeEditor(['Let $\\div F$ and $x + y$ and $\\vv$.'], 'markdown', 'vscode-notebook-cell').document;
  const plain = makeEditor(['Some $a$.'], 'markdown', 'vscode-notebook-cell').document;
  const defining = makeEditor(['$\\renewcommand{\\div}{\\nabla\\cdot}$'], 'markdown', 'vscode-notebook-cell').document;
  setNotebook([plain, cell]);
  assert.equal(await hoverTex(cell, 0, 6), '\\div F');
  assert.equal(await hoverTex(cell, 0, 32), '\\vv');
  setNotebook([defining, cell]);
  assert.equal(await hoverTex(cell, 0, 6), undefined);
  assert.equal(await hoverTex(cell, 0, 20), 'x + y');
  // A cell of no notebook that can be found: the same.
  setNotebook([]);
  assert.equal(await hoverTex(cell, 0, 6), undefined);
  changeSettings({}, 'markdown.math.macros');
});

test('a document formula that does not render shows no hover, not its TeX', async () => {
  changeSettings({});
  const fake = (globalThis as any).__fakeRenderer;
  const real = fake.renderToDataUri;
  fake.renderToDataUri = async () => {
    throw new Error('Undefined control sequence');
  };
  try {
    const editor = makeEditor(['Let $\\nosuch x$ be.', '```'], 'markdown');
    const hover = await registered.hover.provideHover(editor.document, new Position(0, 6), token);
    assert.equal(hover, undefined);
  } finally {
    fake.renderToDataUri = real;
  }
});
