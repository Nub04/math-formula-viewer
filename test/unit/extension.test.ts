/**
 * Event-path tests for the activation module, against a fake `vscode` and a
 * fake renderer. They count calls rather than time anything.
 *
 * Bundled by esbuild with `vscode` and `./render.js` left external, then run
 * with `node --test` (see `npm run test:unit`).
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import Module from 'node:module';
import fs from 'node:fs';
import path from 'node:path';

// ------------------------------------------------------------ fakes
let hoverProvider: any;
const counts = { getConfiguration: 0, setDecorations: 0, renders: 0, logLines: 0 };
let settings: Record<string, unknown> = {};
const listeners: Record<string, Array<(e: any) => void>> = {};
const on = (name: string) => (fn: (e: any) => void) => {
  (listeners[name] ??= []).push(fn);
  return { dispose() {} };
};
const fire = (name: string, event: unknown) => (listeners[name] ?? []).forEach((fn) => fn(event));

class Position {
  constructor(public line: number, public character: number) {}
}
class Range {
  constructor(public start: Position, public end: Position) {}
}

const vscode: any = {
  ColorThemeKind: { Light: 1, Dark: 2, HighContrast: 3, HighContrastLight: 4 },
  DecorationRangeBehavior: { ClosedClosed: 1 },
  Position,
  Range,
  MarkdownString: class {
    value = '';
    appendMarkdown(s: string) { this.value += s; }
    appendCodeblock(s: string) { this.value += s; }
  },
  Hover: class { constructor(public contents: unknown) {} },
  Uri: { parse: (s: string) => ({ raw: s }) },
  workspace: {
    getConfiguration() {
      counts.getConfiguration++;
      return {
        get: (key: string, fallback: unknown) => (key in settings ? settings[key] : fallback),
        update: (key: string, value: unknown) => {
          setSettings({ ...settings, [key]: value });
          return Promise.resolve();
        }
      };
    },
    onDidChangeConfiguration: on('config'),
    onDidChangeTextDocument: on('document')
  },
  window: {
    activeColorTheme: { kind: 2 },
    activeTextEditor: undefined,
    visibleTextEditors: [],
    createTextEditorDecorationType: () => ({ dispose() {} }),
    createOutputChannel: () => ({ appendLine() { counts.logLines++; }, show() {}, dispose() {} }),
    onDidChangeTextEditorSelection: on('selection'),
    onDidChangeActiveTextEditor: on('active'),
    onDidChangeTextEditorVisibleRanges: on('visible'),
    onDidChangeActiveColorTheme: on('theme')
  },
  languages: {
    registerHoverProvider: (_language: string, provider: unknown) => {
      hoverProvider = provider;
      return { dispose() {} };
    }
  },
  commands: { registerCommand: () => ({ dispose() {} }) }
};

/** Renders anything except LaTeX longer than 4000 characters, like the real one. */
const fakeRenderer = {
  async renderToDataUri(latex: string) {
    counts.renders++;
    if (latex.length > 4000) throw new Error('formula too long');
    const dataUri = `data:image/svg+xml;base64,${Buffer.from(latex).toString('base64')}`;
    return { dataUri, bytes: latex.length };
  }
};

function setSettings(next: Record<string, unknown>): void {
  settings = next;
  fire('config', { affectsConfiguration: (s: string) => s === 'mathViewer' || s.startsWith('mathViewer.') });
}

const originalLoad = (Module as any)._load;
(Module as any)._load = function (request: string, ...rest: unknown[]) {
  if (request === 'vscode') return vscode;
  return originalLoad.call(this, request, ...rest);
};

// The extension reaches its renderer with a real `import('./render.js')`,
// which does not go through Module._load, so a stand-in file is written next
// to this bundle (out/unit/, which is not tracked) and forwards to the fake.
(globalThis as any).__fakeRenderer = fakeRenderer;
fs.writeFileSync(
  path.join(__dirname, 'render.js'),
  'exports.renderToDataUri = (...args) => globalThis.__fakeRenderer.renderToDataUri(...args);\n'
);

// eslint-disable-next-line @typescript-eslint/no-var-requires
const extension = require('../../src/extension');
extension.activate({ subscriptions: [] });

function makeEditor(lines: string[], top = 0, height = lines.length) {
  const editor = {
    decorations: [] as unknown[][],
    document: {
      languageId: 'cpp',
      version: 1,
      lineCount: lines.length,
      lineAt(n: number | Position) {
        const i = typeof n === 'number' ? n : n.line;
        const text = lines[i] ?? '';
        return { text, range: { start: new Position(i, 0), end: new Position(i, text.length) } };
      }
    },
    selection: { active: new Position(top, 0) },
    visibleRanges: [new Range(new Position(top, 0), new Position(top + height - 1, 0))],
    setDecorations(_type: unknown, decorations: unknown[]) {
      counts.setDecorations++;
      editor.decorations.push(decorations);
    }
  };
  return editor;
}

/** Let the debounce timer fire and the pass it starts run to the end. */
const settle = () => new Promise<void>((r) => setTimeout(() => setImmediate(() => setImmediate(r)), 5));

function reset(): void {
  for (const key of Object.keys(counts) as Array<keyof typeof counts>) counts[key] = 0;
}

const FORMULAS = [
  'int main() {',
  '    double y = a * b + sin(x) / pow(r, 2);',
  '    double d = sqrt(dx*dx + dy*dy);',
  '    return 0;',
  '}'
];

// ------------------------------------------------------------ tests
test('with the preview off, cursor moves cost no settings reads and no repaint', async () => {
  setSettings({ debounceMs: 0 });
  const editor = makeEditor(FORMULAS);
  vscode.window.activeTextEditor = editor;
  await settle();
  reset();
  for (let i = 0; i < 1000; i++) {
    editor.selection = { active: new Position(i % 5, 3) };
    fire('selection', { textEditor: editor });
  }
  fire('visible', { textEditor: editor });
  await settle();
  assert.equal(counts.setDecorations, 0);
  assert.ok(counts.getConfiguration <= 1, `${counts.getConfiguration} settings reads`);
});

test('visibleRange scope: cursor moves do not redraw, scrolls do, and identical redraws are skipped', async () => {
  setSettings({ debounceMs: 0, inlinePreview: true, inlineScope: 'visibleRange' });
  const editor = makeEditor(FORMULAS);
  vscode.window.activeTextEditor = editor;
  fire('visible', { textEditor: editor });
  await settle();
  assert.equal(editor.decorations.length, 1);
  assert.equal(editor.decorations[0].length, 2);

  reset();
  for (let i = 0; i < 50; i++) {
    editor.selection = { active: new Position(i % 5, 1) };
    fire('selection', { textEditor: editor });
  }
  await settle();
  assert.equal(counts.setDecorations, 0, 'cursor moves repainted');

  // Scrolling back to the same screen sends nothing new.
  fire('visible', { textEditor: editor });
  await settle();
  assert.equal(counts.setDecorations, 0, 'identical screen repainted');

  // An edit bumps the version, so the preview is redrawn even if it looks the same.
  editor.document.version++;
  fire('document', { document: editor.document });
  await settle();
  assert.equal(counts.setDecorations, 1, 'edit did not repaint');
});

test('cursorLine scope still follows the cursor', async () => {
  setSettings({ debounceMs: 0, inlinePreview: true, inlineScope: 'cursorLine' });
  const editor = makeEditor(FORMULAS);
  vscode.window.activeTextEditor = editor;
  editor.selection = { active: new Position(1, 15) };
  fire('selection', { textEditor: editor });
  await settle();
  const first = editor.decorations.at(-1)!;
  assert.equal(first.length, 1);
  editor.selection = { active: new Position(3, 6) };
  fire('selection', { textEditor: editor });
  await settle();
  assert.equal(editor.decorations.at(-1)!.length, 0);
});

test('visibleRange scope with no visible ranges still follows the cursor', async () => {
  setSettings({ debounceMs: 0, inlinePreview: true, inlineScope: 'visibleRange' });
  const editor = makeEditor(FORMULAS);
  editor.visibleRanges = [];
  vscode.window.activeTextEditor = editor;
  editor.selection = { active: new Position(1, 15) };
  fire('selection', { textEditor: editor });
  await settle();
  assert.equal(editor.decorations.at(-1)?.length, 1);
  editor.selection = { active: new Position(3, 6) };
  fire('selection', { textEditor: editor });
  await settle();
  assert.equal(editor.decorations.at(-1)?.length, 0);
});

test('turning the preview off clears a painted editor once, and only that', async () => {
  setSettings({ debounceMs: 0, inlinePreview: true, inlineScope: 'visibleRange' });
  const painted = makeEditor(FORMULAS);
  const untouched = makeEditor(FORMULAS);
  vscode.window.activeTextEditor = painted;
  vscode.window.visibleTextEditors = [painted, untouched];
  fire('visible', { textEditor: painted });
  await settle();
  assert.equal(painted.decorations.at(-1)!.length, 2);

  setSettings({ debounceMs: 0, inlinePreview: false });
  await settle();
  assert.deepEqual(painted.decorations.at(-1), []);
  const clears = painted.decorations.length;
  assert.equal(untouched.decorations.length, 0);

  fire('visible', { textEditor: painted });
  fire('selection', { textEditor: painted });
  await settle();
  assert.equal(painted.decorations.length, clears, 'cleared again');
  vscode.window.visibleTextEditors = [];
});

test('a formula that cannot be rendered is tried and logged once, not on every scroll', async () => {
  setSettings({ debounceMs: 0, inlinePreview: true, inlineScope: 'visibleRange', maxExpressionLength: 2000 });
  const product = Array.from({ length: 180 }, (_, i) => `alphabet${'abcdefghij'[i % 10]}x`).join('*');
  const editor = makeEditor([`double y = ${product};`, 'double z = sin(x) + 1;']);
  vscode.window.activeTextEditor = editor;
  reset();
  for (let i = 0; i < 20; i++) {
    editor.document.version++; // force a full pass every time
    fire('visible', { textEditor: editor });
    await settle();
  }
  const failing = counts.renders;
  assert.ok(failing <= 2, `${failing} render calls`); // the long one once, sin(x)+1 once
  assert.equal(counts.logLines, 2); // one failure: a header line and a context line
  assert.equal(editor.decorations.at(-1)!.length, 1);
});

test('hover renders the statement and reads settings only after a change', async () => {
  setSettings({});
  const editor = makeEditor(FORMULAS);
  const token = { isCancellationRequested: false };
  await hoverProvider.provideHover(editor.document, new Position(1, 22), token);
  reset();
  let hover: any;
  for (let i = 0; i < 100; i++) hover = await hoverProvider.provideHover(editor.document, new Position(1, 22), token);
  assert.match(hover.contents.value, /^!\[formula\]\(data:image\/svg\+xml;base64,/);
  assert.equal(counts.getConfiguration, 0);
  setSettings({ enable: false });
  assert.equal(await hoverProvider.provideHover(editor.document, new Position(1, 22), token), undefined);
  assert.equal(counts.getConfiguration, 1);
});
