/**
 * What stops a running inline pass and the passes its request chains after
 * it: the active editor going away or becoming one the extension does not
 * read, the editor being closed, and the extension being deactivated. After
 * deactivation nothing renders, paints or creates a decoration type.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { changeSettings, counts, fire, makeEditor, registered, vscode } from './fake-vscode';

/** Renders hold the thread 40 ms each, as large real ones do. */
let onRender: ((n: number) => void) | undefined;
const base = (globalThis as any).__fakeRenderer;
(globalThis as any).__fakeRenderer = {
  async renderToDataUri(latex: string) {
    const result = await base.renderToDataUri(latex);
    onRender?.(counts.renders);
    const end = performance.now() + 40;
    while (performance.now() < end) {
      // MathJax renders synchronously.
    }
    return result;
  }
};

const subscriptions: Array<{ dispose(): void }> = [];
// eslint-disable-next-line @typescript-eslint/no-var-requires
const extension = require('../../src/extension');
extension.activate({ subscriptions });

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function waitFor(done: () => boolean, maxMs = 20_000): Promise<void> {
  const deadline = performance.now() + maxMs;
  while (!done() && performance.now() < deadline) await sleep(5);
}

changeSettings({ inlinePreview: true, inlineScope: 'visibleRange', debounceMs: 0 });

/**
 * Open a screen of 12 formulas tagged `tag`, start a pass, and run `stop`
 * at the start of its second render. Returns the editor, the renders and
 * paints counted once the pass had time to go on (it renders 4 a pass, and
 * chains 3 passes), and the renders before `stop` ran.
 */
async function stopAtSecondRender(tag: string, stop: (editor: ReturnType<typeof makeEditor>) => void) {
  const editor = makeEditor(Array.from({ length: 12 }, (_, i) => `double ${tag}${i} = ${tag}${i}a * ${tag}${i}b + 1;`));
  vscode.window.activeTextEditor = editor;
  vscode.window.visibleTextEditors = [editor];
  const renders0 = counts.renders;
  const paints0 = counts.setDecorations;
  let stopped = false;
  onRender = (n) => {
    if (n - renders0 !== 2 || stopped) return;
    stopped = true;
    stop(editor);
  };
  fire('visible', { textEditor: editor });
  await waitFor(() => stopped);
  await sleep(600);
  onRender = undefined;
  return { editor, renders: counts.renders - renders0, paints: counts.setDecorations - paints0 };
}

test('the active editor going away, and its editor with it, stops the pass and the passes after it', async () => {
  const { editor, renders, paints } = await stopAtSecondRender('ga', () => {
    vscode.window.activeTextEditor = undefined;
    vscode.window.visibleTextEditors = [];
    fire('active', undefined);
  });
  assert.deepEqual([renders, paints], [2, 0]);
  // The editor is drawn when it comes back.
  vscode.window.activeTextEditor = editor;
  vscode.window.visibleTextEditors = [editor];
  fire('active', editor);
  await waitFor(() => editor.decorations.at(-1)?.length === 12);
  assert.equal(editor.decorations.at(-1)?.length, 12);
});

test('focus moving to a webview while the editor stays on screen keeps the pass and the redraw after an edit', async () => {
  // A pass under way goes on.
  const { editor, renders, paints } = await stopAtSecondRender('gv', () => {
    vscode.window.activeTextEditor = undefined;
    fire('active', undefined);
  });
  assert.ok(renders > 2 && paints > 0, `${renders} renders, ${paints} paints`);
  await waitFor(() => editor.decorations.at(-1)?.length === 12);
  assert.equal(editor.decorations.at(-1)?.length, 12);

  // An edit, then the focus moves to a webview before the redraw is due.
  changeSettings({ inlinePreview: true, inlineScope: 'visibleRange', debounceMs: 100 });
  try {
    vscode.window.activeTextEditor = editor;
    const before = editor.decorations.length;
    editor.document.version++;
    fire('document', { document: editor.document, contentChanges: [] });
    vscode.window.activeTextEditor = undefined;
    fire('active', undefined);
    await waitFor(() => editor.decorations.length > before, 2_000);
    assert.ok(editor.decorations.length > before, 'the edited editor was not redrawn');
  } finally {
    changeSettings({ inlinePreview: true, inlineScope: 'visibleRange', debounceMs: 0 });
  }
});

test('switching to an editor the extension does not read stops the pass and the passes after it', async () => {
  const other = makeEditor(['plain text'], 'plaintext');
  const { renders, paints } = await stopAtSecondRender('gu', () => {
    vscode.window.activeTextEditor = other;
    vscode.window.visibleTextEditors = [other];
    fire('active', other);
  });
  assert.deepEqual([renders, paints], [2, 0]);
});

test('closing the editor stops its pass and the passes after it', async () => {
  const { renders, paints } = await stopAtSecondRender('gc', () => {
    vscode.window.activeTextEditor = undefined;
    vscode.window.visibleTextEditors = [];
    fire('visibleEditors', []);
  });
  assert.deepEqual([renders, paints], [2, 0]);
});

test('deactivation stops the pass and the passes after it, and nothing runs or is created afterwards', async () => {
  const loads = () => (globalThis as any).__rendererLoads ?? 0;
  let typesAtStop = -1;
  let loadsAtStop = -1;
  const { editor, renders, paints } = await stopAtSecondRender('gd', () => {
    extension.deactivate();
    for (const subscription of subscriptions) subscription.dispose();
    typesAtStop = counts.decorationTypes;
    loadsAtStop = loads();
  });
  assert.deepEqual([renders, paints], [2, 0]);
  // An event the fake still delivers after disposal changes nothing.
  const renders1 = counts.renders;
  fire('visible', { textEditor: editor });
  editor.selection = { active: { line: 3, character: 1 } } as any;
  fire('selection', { textEditor: editor });
  await sleep(300);
  assert.equal(counts.renders, renders1, 'rendered after deactivation');
  assert.equal(counts.decorationTypes, typesAtStop, 'a decoration type was created after deactivation');
  assert.equal(loads(), loadsAtStop, 'the renderer was loaded again after deactivation');

  // A hover VS Code still delivers renders nothing, and arms no timer to
  // release the renderer later.
  const long: number[] = [];
  const realSetTimeout = globalThis.setTimeout;
  (globalThis as any).setTimeout = (fn: () => void, ms?: number) => {
    if ((ms ?? 0) >= 60_000) long.push(ms ?? 0);
    return realSetTimeout(fn, ms);
  };
  try {
    const late = makeEditor(['double gdz = gdza * gdzb + 1;']);
    const hover = await registered.hover.provideHover(late.document, { line: 0, character: 8 }, { isCancellationRequested: false });
    assert.equal(hover, undefined, 'a hover after deactivation showed something');
  } finally {
    (globalThis as any).setTimeout = realSetTimeout;
  }
  assert.equal(counts.renders, renders1, 'a hover after deactivation rendered');
  assert.deepEqual(long, [], 'a timer was armed after deactivation');
});
