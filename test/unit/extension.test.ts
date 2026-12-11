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
const counts = { getConfiguration: 0, setDecorations: 0, renders: 0, logLines: 0, lineAt: 0 };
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
    onDidChangeVisibleTextEditors: on('visibleEditors'),
    onDidChangeTextEditorVisibleRanges: on('visible'),
    onDidChangeActiveColorTheme: on('theme')
  },
  languages: {
    registerHoverProvider: (_selector: unknown, provider: unknown) => {
      hoverProvider = provider;
      return { dispose() {} };
    }
  },
  commands: { registerCommand: () => ({ dispose() {} }) }
};

/**
 * Renders anything except LaTeX longer than 4000 characters, like the real
 * one. Tests can make the next render miss its time budget, hold renders on a
 * gate, or pad the data URI.
 */
const fakeRenderer = {
  budgetFailures: 0,
  gate: undefined as Promise<void> | undefined,
  padTo: 0,
  /** Milliseconds each render holds the thread, as a real one does. */
  busyMs: 0,
  /** Called at the start of each render. */
  onRender: undefined as ((latex: string) => void) | undefined,
  /**
   * LaTeX that runs into the renderer's time limit: the render holds the
   * thread for the limit (250 ms, or 20 ms on a short first try), then
   * fails with the renderer's message, as the real one does.
   */
  slow: undefined as ((latex: string) => boolean) | undefined,
  /** How long a slow render holds the thread, when not its limit. */
  slowMs: undefined as number | undefined,
  /**
   * How long a render stopped on its short first try holds the thread: 20 ms
   * by default; more stands for a slow machine, where building the renderer
   * again after each stop adds to it.
   */
  shortStopMs: 20,
  /** LaTeX that takes 40 ms: stopped on a short first try, drawn otherwise. */
  medium: undefined as ((latex: string) => boolean) | undefined,
  /**
   * How long LaTeX takes, in ms: a render over its limit holds the thread for
   * the limit and fails with the renderer's message; one within it is drawn.
   */
  takes: undefined as ((latex: string) => number | undefined) | undefined,
  /**
   * LaTeX whose first short try is stopped, as a busy machine can stop a
   * formula that draws in a few milliseconds; every later try draws it.
   */
  stopOnce: undefined as ((latex: string) => boolean) | undefined,
  stoppedOnce: new Set<string>(),
  /** Every render: what, whether a short first try, how it ended, when, how long. */
  history: [] as Array<{ latex: string; quick: boolean; outcome: 'drawn' | 'full' | 'short' | 'error'; at: number; ms: number }>,
  async renderToDataUri(latex: string, _color?: string, options?: { quick?: boolean }) {
    const at = performance.now();
    const quick = options?.quick === true;
    let outcome: 'drawn' | 'full' | 'short' | 'error' = 'error';
    try {
      const result = await this.render(latex, quick);
      outcome = 'drawn';
      return result;
    } catch (err) {
      const message = (err as Error).message;
      outcome = message === 'render exceeded time budget' ? 'full' : message === 'render exceeded the short time limit' ? 'short' : 'error';
      throw err;
    } finally {
      this.history.push({ latex, quick, outcome, at, ms: performance.now() - at });
    }
  },
  async render(latex: string, quick: boolean) {
    counts.renders++;
    this.onRender?.(latex);
    const limit = quick ? this.shortStopMs : 250;
    const hold = (ms: number) => {
      const end = performance.now() + ms;
      while (performance.now() < end) {
        // MathJax renders synchronously: nothing else runs meanwhile.
      }
    };
    if (this.medium?.(latex)) {
      hold(Math.min(40, limit));
      if (quick) throw new Error('render exceeded the short time limit');
    }
    const takes = this.takes?.(latex);
    if (takes !== undefined) {
      hold(Math.min(takes, limit));
      if (takes > limit) throw new Error(quick ? 'render exceeded the short time limit' : 'render exceeded time budget');
    }
    if (quick && this.stopOnce?.(latex) && !this.stoppedOnce.has(latex)) {
      this.stoppedOnce.add(latex);
      hold(limit);
      throw new Error('render exceeded the short time limit');
    }
    if (this.gate) await this.gate;
    if (this.busyMs > 0) {
      const end = performance.now() + this.busyMs;
      while (performance.now() < end) {
        // MathJax renders synchronously: nothing else runs meanwhile.
      }
    }
    if (this.slow?.(latex)) {
      hold(this.slowMs ?? limit);
      throw new Error(quick ? 'render exceeded the short time limit' : 'render exceeded time budget');
    }
    if (this.budgetFailures > 0) {
      this.budgetFailures--;
      throw new Error('render exceeded time budget');
    }
    if (latex.length > 4000) throw new Error('formula too long');
    let dataUri = `data:image/svg+xml;base64,${Buffer.from(latex).toString('base64')}`;
    if (this.padTo > dataUri.length) dataUri += 'A'.repeat(this.padTo - dataUri.length);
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

// The extension reaches its renderer with a real `require('./render.js')`,
// which esbuild leaves to Node, so a stand-in file is written next to this
// bundle (out/unit/, which is not tracked) and forwards to the fake.
(globalThis as any).__fakeRenderer = fakeRenderer;
// Test files run in parallel and activation.test.ts writes the same file, so
// it is written only when it is not already there.
const stub = 'globalThis.__rendererLoads = (globalThis.__rendererLoads || 0) + 1;\nexports.renderToDataUri = (...args) => globalThis.__fakeRenderer.renderToDataUri(...args);\n';
const stubFile = path.join(__dirname, 'render.js');
if (!fs.existsSync(stubFile) || fs.readFileSync(stubFile, 'utf8') !== stub) fs.writeFileSync(stubFile, stub);

// eslint-disable-next-line @typescript-eslint/no-var-requires
const extension = require('../../src/extension');
extension.activate({ subscriptions: [] });

function makeEditor(lines: string[], top = 0, height = lines.length) {
  const editor = {
    decorations: [] as unknown[][],
    document: {
      languageId: 'cpp',
      version: 1,
      get lineCount() {
        return lines.length;
      },
      lineAt(n: number | Position) {
        counts.lineAt++;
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

/**
 * Let the debounce timer fire and the pass it starts run to the end. A pass
 * yields to the event loop between renders, so it is given a turn for each.
 */
const settle = async (): Promise<void> => {
  await new Promise<void>((r) => setTimeout(r, 5));
  for (let i = 0; i < 250; i++) await new Promise<void>((r) => setImmediate(r));
};

/**
 * Wait until nothing has rendered or painted for three rounds of 5 ms: the
 * passes a request started have all ended. Gives up after `maxMs`.
 */
async function quiet(maxMs = 20_000): Promise<void> {
  const deadline = performance.now() + maxMs;
  let last = -1;
  let still = 0;
  while (still < 3 && performance.now() < deadline) {
    await new Promise<void>((r) => setTimeout(r, 5));
    for (let i = 0; i < 20; i++) await new Promise<void>((r) => setImmediate(r));
    const now = counts.renders + counts.setDecorations;
    still = now === last ? still + 1 : 0;
    last = now;
  }
}

/** Wait until `done()` holds, for at most `maxMs`. */
async function waitFor(done: () => boolean, maxMs = 20_000): Promise<void> {
  const deadline = performance.now() + maxMs;
  while (!done() && performance.now() < deadline) await new Promise<void>((r) => setTimeout(r, 5));
}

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

/** Formulas no earlier test has rendered, so the render cache cannot hide work. */
function freshFormulas(tag: string): string[] {
  return [
    'int main() {',
    `    double ${tag}1 = ${tag}a * ${tag}b + sin(${tag}x);`,
    `    double ${tag}2 = sqrt(${tag}c*${tag}c + ${tag}d);`,
    '    return 0;',
    '}'
  ];
}

/** Make `editor` the active one without raising any event for it. */
async function openQuietly(editor: ReturnType<typeof makeEditor>): Promise<void> {
  await settle();
  vscode.window.activeTextEditor = editor;
  vscode.window.visibleTextEditors = [editor];
}

test('visibleRange scope: the first cursor move paints an editor that was open before activation', async () => {
  setSettings({ debounceMs: 0, inlinePreview: true, inlineScope: 'visibleRange' });
  const editor = makeEditor(freshFormulas('st'));
  await openQuietly(editor);
  editor.selection = { active: new Position(1, 3) };
  fire('selection', { textEditor: editor });
  await settle();
  assert.equal(editor.decorations.at(-1)?.length, 2, 'cursor move did not paint');

  // Once that pass is current, cursor moves cost nothing at all.
  reset();
  for (let i = 0; i < 50; i++) {
    editor.selection = { active: new Position(i % 5, 2) };
    fire('selection', { textEditor: editor });
  }
  await settle();
  assert.deepEqual([counts.setDecorations, counts.renders, counts.lineAt], [0, 0, 0]);
  vscode.window.visibleTextEditors = [];
});

test('visibleRange scope: a cursor move retries a render that missed its time budget', async () => {
  setSettings({ debounceMs: 0, inlinePreview: true, inlineScope: 'visibleRange' });
  const editor = makeEditor(freshFormulas('tb'));
  await openQuietly(editor);
  fakeRenderer.budgetFailures = 1;
  fire('visible', { textEditor: editor });
  await settle();
  assert.equal(editor.decorations.at(-1)?.length, 1);

  editor.selection = { active: new Position(2, 4) };
  fire('selection', { textEditor: editor });
  await settle();
  assert.equal(editor.decorations.at(-1)?.length, 2, 'the failed formula was not retried');

  reset();
  for (let i = 0; i < 20; i++) {
    editor.selection = { active: new Position(i % 5, 1) };
    fire('selection', { textEditor: editor });
  }
  await settle();
  assert.deepEqual([counts.setDecorations, counts.renders, counts.lineAt], [0, 0, 0]);
  vscode.window.visibleTextEditors = [];
});

test('visibleRange scope: a cursor move repaints an editor whose redraw another split pre-empted', async () => {
  setSettings({ debounceMs: 0, inlinePreview: true, inlineScope: 'visibleRange' });
  const lines = freshFormulas('sp');
  const a = makeEditor(lines);
  const b = makeEditor(['double spw = spq*spq + 1;']);
  await openQuietly(a);
  vscode.window.visibleTextEditors = [a, b];
  fire('visible', { textEditor: a });
  await settle();
  assert.equal(a.decorations.at(-1)?.length, 2);

  // A formula is typed into A while B scrolls in the same tick; B's event
  // cancels A's pending redraw.
  lines.splice(3, 0, '    double sp3 = spr / (spe + 1);');
  a.document.version++;
  a.visibleRanges = [new Range(new Position(0, 0), new Position(lines.length - 1, 0))];
  fire('document', { document: a.document });
  fire('visible', { textEditor: b });
  await settle();
  assert.equal(b.decorations.at(-1)?.length, 1);

  a.selection = { active: new Position(3, 5) };
  fire('selection', { textEditor: a });
  await settle();
  assert.equal(a.decorations.at(-1)?.length, 3, 'A was not repainted');
  vscode.window.visibleTextEditors = [];
});

test('turning the preview off while a pass is rendering leaves nothing painted', async () => {
  setSettings({ debounceMs: 0, inlinePreview: true, inlineScope: 'visibleRange' });
  const editor = makeEditor(freshFormulas('rc'));
  await openQuietly(editor);
  let release!: () => void;
  fakeRenderer.gate = new Promise<void>((r) => (release = r));
  reset();
  fire('visible', { textEditor: editor });
  await settle();
  assert.equal(counts.renders, 1, 'the pass did not reach the renderer');

  setSettings({ debounceMs: 0, inlinePreview: false });
  fakeRenderer.gate = undefined;
  release();
  await settle();
  assert.equal(
    editor.decorations.filter((d) => d.length > 0).length,
    0,
    'a pass started before the preview was turned off painted afterwards'
  );
  vscode.window.visibleTextEditors = [];
});

test('the render cache is bounded by the data URIs it stores', async () => {
  setSettings({});
  const lines = ['w', 'x', 'y', 'z'].map((v) => `double cw${v} = cw${v}a * cw${v}b + 1;`);
  const editor = makeEditor(lines);
  const token = { isCancellationRequested: false };
  // Four 600 KB data URIs are 2.4 MB, over the 2 MB cap, though each one
  // reports only a few dozen bytes of SVG.
  fakeRenderer.padTo = 600 * 1024;
  try {
    for (let i = 0; i < lines.length; i++) {
      await hoverProvider.provideHover(editor.document, new Position(i, 10), token);
    }
    reset();
    await hoverProvider.provideHover(editor.document, new Position(lines.length - 1, 10), token);
    assert.equal(counts.renders, 0, 'the newest entry was evicted');
    await hoverProvider.provideHover(editor.document, new Position(0, 10), token);
    assert.equal(counts.renders, 1, 'the oldest entry was kept past the cap');
  } finally {
    fakeRenderer.padTo = 0;
  }
});

/** The LaTeX a hover drew, read back out of the fake renderer's data URI. */
async function hoverLatex(lines: string[], line: number, character: number): Promise<string | undefined> {
  const editor = makeEditor(lines);
  const hover = await hoverProvider.provideHover(editor.document, new Position(line, character), {
    isCancellationRequested: false
  });
  const m = /base64,([A-Za-z0-9+/=]+)/.exec(hover?.contents.value ?? '');
  return m ? Buffer.from(m[1], 'base64').toString() : undefined;
}

test('an assigned name that cannot be drawn leaves the line undrawn, not drawn as a box, cut short or without its label', async () => {
  setSettings({});
  // A Greek letter is drawn as itself: the label is kept.
  assert.equal(await hoverLatex(['double \u03bb = cnl / fnl;'], 0, 13), '\\lambda = \\frac{\\mathit{cnl}}{\\mathit{fnl}}');
  // C++ accepts these names; LaTeX gets no glyph for them from this
  // extension, and the value alone would drop the label.
  assert.equal(await hoverLatex(['double caf\u00e9 = anl * bnl;'], 0, 16), undefined);
  assert.equal(await hoverLatex(['double \u00e9t = anl * bnl;'], 0, 14), undefined);
  // Names it can draw keep their label.
  assert.equal(await hoverLatex(['double ynl = anl * bnl;'], 0, 14), '\\mathit{ynl} = \\mathit{anl} \\cdot \\mathit{bnl}');
});

/** {@link hoverLatex} in a given language. */
async function hoverIn(languageId: string, lines: string[], line: number, character: number): Promise<string | undefined> {
  const editor = makeEditor(lines);
  editor.document.languageId = languageId;
  const hover = await hoverProvider.provideHover(editor.document, new Position(line, character), { isCancellationRequested: false });
  const m = /base64,([A-Za-z0-9+/=]+)/.exec(hover?.contents.value ?? '');
  return m ? Buffer.from(m[1], 'base64').toString() : undefined;
}

test('a statement split over lines is drawn on none of them, by hover or inline', async () => {
  setSettings({});
  // C: a declaration with no `;` goes on to the next line; the next line alone is a fragment.
  const c = ['double E = 0.5 * m * v * v', '    + m * g * h;'];
  assert.equal(await hoverIn('c', c, 0, 12), undefined);
  assert.equal(await hoverIn('c', c, 1, 8), undefined);
  // A leading `*` is a continuation, not a dereference.
  assert.equal(await hoverIn('c', ['double y = a', '    * (1 - x);'], 1, 8), undefined);
  // JavaScript: no `;` is needed, but a line that begins with an operator continues the one above.
  assert.equal(await hoverIn('javascript', ['const y = a * b', '', '    - c * d'], 0, 10), undefined);
  // MATLAB `...`, Fortran `&`, Python `\` leave the line above open.
  assert.equal(await hoverIn('matlab', ['y = a + b ...', '    + c * d;'], 1, 8), undefined);
  assert.equal(await hoverIn('FortranFreeForm', ['y = a + b &', '    + c * d'], 1, 8), undefined);
  assert.equal(await hoverIn('python', ['y = a + b \\', '    + c * d'], 1, 8), undefined);
  // Fortran fixed form: a mark in column 6 below continues the line.
  assert.equal(await hoverIn('FortranFixedForm', ['      Y = A + B', '     &  + C * D'], 0, 10), undefined);
  // A whole statement beside others is still drawn.
  assert.equal(await hoverIn('c', ['double F = m * a;', '', 'double E = m * g * h;'], 2, 12), 'E = m \\cdot g \\cdot h');
  assert.equal(await hoverIn('c', ['double E = m * g * h;', '*p = a * b;'], 0, 12), 'E = m \\cdot g \\cdot h');

  // The inline pass agrees.
  setSettings({ debounceMs: 0, inlinePreview: true, inlineScope: 'visibleRange' });
  const editor = makeEditor(['double E = 0.5 * m * v * v', '    + m * g * h;', 'double F = m * a;']);
  editor.document.languageId = 'c';
  vscode.window.activeTextEditor = editor;
  fire('visible', { textEditor: editor });
  await settle();
  assert.equal(editor.decorations.at(-1)?.length, 1);
  setSettings({});
});

test('the hover reads the names of the whole line, and the call under the cursor does too', async () => {
  setSettings({});
  // A name another statement assigns is a variable, never the constant.
  assert.equal(await hoverIn('python', ['pi = 2; c = pi * r'], 0, 9), 'c = \\mathit{pi} \\cdot r');
  // The call fallback, on a line that draws nothing else: still the variable.
  assert.equal(await hoverIn('python', ['pi = 2; foo(sqrt(pi))'], 0, 13), '\\sqrt{\\mathit{pi}}');
  // A width n beside a variable n = 5 on the line is not drawn, nor its call.
  assert.equal(await hoverIn('zig', ['const n = 5; const w = a +% b;'], 0, 26), undefined);
  assert.equal(await hoverIn('zig', ['const n = 5; foo(@sqrt(a +% b));'], 0, 18), undefined);
  // A Swift literal quotient whose type is not on the line, under the cursor's call too.
  assert.equal(await hoverIn('swift', ['let r = Double(7 / 2)'], 0, 10), undefined);
  assert.equal(await hoverIn('swift', ['print(Double(7 / 2))'], 0, 8), undefined);
  // A notation passed a selector, under the cursor's call.
  assert.equal(await hoverIn('csharp', ['Console.WriteLine(xs.Max(f));'], 0, 22), undefined);
});

test('a line inside a triple-quoted Python string is not drawn, with or without previewInComments', async () => {
  const lines = ['def f(a, b):', '    s = """', '    yq = aq ** bq', '    """', '    zq = aq * bq'];
  const token = { isCancellationRequested: false };
  for (const previewInComments of [false, true]) {
    setSettings({ debounceMs: 0, inlinePreview: true, inlineScope: 'visibleRange', previewInComments });
    const editor = makeEditor(lines);
    editor.document.languageId = 'python';
    const inside = await hoverProvider.provideHover(editor.document, new Position(2, 9), token);
    assert.equal(inside, undefined, `hover inside the string, previewInComments ${previewInComments}`);
    const after = await hoverProvider.provideHover(editor.document, new Position(4, 9), token);
    assert.match(after?.contents.value ?? '', /^!\[formula\]/, 'the code below the string is drawn');

    vscode.window.activeTextEditor = editor;
    fire('visible', { textEditor: editor });
    await settle();
    const drawn = editor.decorations.at(-1) as Array<{ range: { start: Position } }>;
    assert.deepEqual(drawn.map((d) => d.range.start.line), [4], `inline, previewInComments ${previewInComments}`);
  }
  setSettings({});
});

test('a Modelica documentation string or annotation is never drawn, and the equations around it are', async () => {
  setSettings({});
  const lines = [
    'model Diode',
    '  parameter Real Ids = 1e-6 "Saturation current";',
    '  annotation(Documentation(info="<html>',
    '<p>The current is</p>',
    'i = Ids*(exp(v/Vt) - 1);',
    '</html>"), experiment(StopTime = 2*tf));',
    'equation',
    '  i = Ids*(exp(v/Vt) - 1);',
    'end Diode;'
  ];
  assert.equal(await hoverIn('modelica', lines, 4, 6), undefined);
  assert.equal(await hoverIn('modelica', lines, 5, 36), undefined);
  assert.match((await hoverIn('modelica', lines, 7, 8)) ?? '', /^i = /);
  // Below the lines replayed from the top, nothing is known to be code.
  const long = ['model M', ...Array.from({ length: 5000 }, () => '  // x'), '  y = a*b;'];
  assert.equal(await hoverIn('modelica', long, long.length - 1, 4), undefined);
  assert.match((await hoverIn('modelica', ['model M', '  y = a*b;'], 1, 4)) ?? '', /^y = /);
  // Nor below a million characters, however few the lines.
  const wide = ['model M', ...Array.from({ length: 3 }, () => `  // ${'x'.repeat(400_000)}`), '  y = a*b;'];
  assert.equal(await hoverIn('modelica', wide, wide.length - 1, 4), undefined);
  assert.match((await hoverIn('wolfram', ['(* x *)', 'y = a*b'], 1, 0)) ?? '', /^y = /);
  assert.equal(await hoverIn('wolfram', [`(* ${'x'.repeat(1_100_000)} *)`, 'y = a*b'], 1, 0), undefined);
});

test('the hover applies the rules of the whole line: scalar names, reassignment, a radix literal beside', async () => {
  setSettings({});
  // A name the line declares a number counts as a scalar in a shader product.
  assert.equal(await hoverIn('glsl', ['float s = 2.0; vec3 y = s * v;'], 0, 22), 'y = s \\cdot v');
  // A later statement that changes a name an earlier one read: nothing.
  assert.equal(await hoverIn('c', ['y = x + 1; x = y * 2;'], 0, 0), undefined);
  // A line the lexer refuses (a hexadecimal literal) neither opens nor continues a statement.
  assert.equal(await hoverIn('c', ['int m = 0xFF;', 'double y = a * b + 1;', 'int k = 0x10;'], 1, 12), 'y = a \\cdot b + 1');
  assert.equal(await hoverIn('julia', ['m = 0xFF', 'y = a * b + 1', 'k = 0b101'], 1, 6), 'y = a \\cdot b + 1');
});

test('adversarial view cases, by hover', async () => {
  // The cases of view-cases.js, which the dialect tests run through
  // renderLine: the use line draws the same with the lines above as alone.
  setSettings({});
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { viewCases, judge } = require('../view-cases');
  const cases = viewCases();
  const wrong: string[] = [];
  const drawn = { constant: 0, variable: 0 };
  for (const c of cases) {
    const text: string = c.lines[c.use];
    const col = text.indexOf('=') + 2;
    const latex = await hoverIn(c.lang, c.lines, c.use, col);
    const alone = await hoverIn(c.lang, [text], 0, col);
    if (latex) drawn[/\\mathrm\{[eij]\}|\\sqrt\{-1\}/.test(latex) ? 'constant' : 'variable']++;
    const why = judge(c, latex, alone);
    if (why) wrong.push(`${c.id}: ${why}: ${latex}`);
  }
  assert.deepEqual(wrong.slice(0, 20), []);
  assert.ok(cases.length > 8000, `${cases.length} cases`);
  // The hover draws: the plain variables of each language are drawn.
  assert.ok(drawn.variable > 1000, JSON.stringify(drawn));
  console.log(`adversarial view cases by hover: ${cases.length}, ${wrong.length} wrong, drawn ${JSON.stringify(drawn)}`);
});

test('e, i and j are decided by the line alone, by hover and inline', async () => {
  setSettings({});
  // A loop above proves nothing; the line's own target does.
  assert.equal(await hoverIn('matlab', ['for i = 1:n', '  z = a*i;', 'end'], 1, 4), undefined);
  assert.equal(await hoverIn('matlab', ['for i = 1:n', '  z(i) = a*i;', 'end'], 1, 4), 'z_{i} = a \\cdot i');
  assert.equal(await hoverIn('matlab', ['y = exp(i*w*t);'], 0, 4), undefined);
  assert.equal(await hoverIn('matlab', ['y = 1i*x;'], 0, 4), 'y = \\mathrm{i} \\cdot x');
  assert.equal(await hoverIn('sage', ['y = x^2 + i'], 0, 2), undefined);
  assert.equal(await hoverIn('octave', ['e = 0.1;', 'y = x*e;'], 1, 2), undefined);
  assert.equal(await hoverIn('matlab', ['y = x*e;'], 0, 2), 'y = x \\cdot e');

  setSettings({ debounceMs: 0, inlinePreview: true, inlineScope: 'visibleRange' });
  const editor = makeEditor(['for i = 1:n', '  z = a*i;', '  w(i) = 2*i;', 'end']);
  editor.document.languageId = 'matlab';
  vscode.window.activeTextEditor = editor;
  fire('visible', { textEditor: editor });
  await settle();
  // Only the line whose target shows i is drawn.
  assert.equal(editor.decorations.at(-1)?.length, 1);
  setSettings({});
});

test('a SageMath file opened as Python is read as SageMath, and Python files are not', async () => {
  setSettings({});
  const at = async (fileName: string | undefined) => {
    const editor = makeEditor(['y = x^2 + 1']);
    editor.document.languageId = 'python';
    (editor.document as { fileName?: string }).fileName = fileName;
    const hover = await hoverProvider.provideHover(editor.document, new Position(0, 5), { isCancellationRequested: false });
    const m = /base64,([A-Za-z0-9+/=]+)/.exec(hover?.contents.value ?? '');
    return m ? Buffer.from(m[1], 'base64').toString() : undefined;
  };
  assert.equal(await at('work/curve.sage'), 'y = x^{2} + 1');
  assert.equal(await at('work/Notes.SAGEWS'), 'y = x^{2} + 1');
  assert.equal(await at('work/curve.py'), 'y = x \\oplus \\left(2 + 1\\right)');
  assert.equal(await at(undefined), 'y = x \\oplus \\left(2 + 1\\right)');
});

test('a statement beside a block header, a label, a doc comment or a decorator is drawn, by hover and inline', async () => {
  setSettings({});
  const y = 'y = a \\cdot b + 1';
  // A trailing `:` opens a block or ends a label; it continues nothing.
  assert.equal(await hoverIn('python', ['if x > 0:', '    y = a * b + 1'], 1, 8), y);
  assert.equal(await hoverIn('python', ['class A:', '    g = 9.81 * 2'], 1, 8), 'g = 9.81 \\cdot 2');
  assert.equal(await hoverIn('c', ['case 1:', '    y = a * b + 1;'], 1, 8), y);
  assert.equal(await hoverIn('c', ['default:', '    y = a * b + 1;'], 1, 8), y);
  assert.equal(await hoverIn('cpp', ['public:', '    static constexpr double g = 9.81 * 2;'], 1, 30), 'g = 9.81 \\cdot 2');
  assert.equal(await hoverIn('javascript', ['case 1:', '  y = a * b + 1;'], 1, 6), y);
  // The lines of a block comment are not code: ` */` above, ` * doc` below.
  assert.equal(await hoverIn('c', ['/**', ' * doc', ' */', 'double y = a * b + 1;'], 3, 12), y);
  assert.equal(await hoverIn('java', ['double y = a * b + 1;', '/**', ' * doc', ' */'], 0, 12), y);
  assert.equal(await hoverIn('javascript', ['const y = a * b + 1;', '  /*', '   * doc', '   */'], 0, 12), y);
  // A Python decorator, even two blank lines down, and a starred target begin statements.
  assert.equal(await hoverIn('python', ['y = a * b + 1', '@decorator', 'def f():'], 0, 6), y);
  assert.equal(await hoverIn('python', ['y = a * b + 1', '', '', '@decorator'], 0, 6), y);
  assert.equal(await hoverIn('python', ['y = a * b + 1', '*rest, last = xs'], 0, 6), y);
  // A header or a label below is no continuation either.
  assert.equal(await hoverIn('python', ['y = a * b + 1', 'if x > 0:'], 0, 6), y);

  // The inline pass agrees.
  setSettings({ debounceMs: 0, inlinePreview: true, inlineScope: 'visibleRange' });
  const editor = makeEditor(['/**', ' * doc', ' */', 'double y = a * b + 1;', '/*', ' * doc', ' */', 'switch (k) {', 'case 1:', '    z = a * b + 1;', '}']);
  editor.document.languageId = 'c';
  vscode.window.activeTextEditor = editor;
  fire('visible', { textEditor: editor });
  await settle();
  assert.equal(editor.decorations.at(-1)?.length, 2);
  const py = makeEditor(['if x > 0:', '    y = a * b + 1', '', '', '@decorator', 'def f():', '    return 0']);
  py.document.languageId = 'python';
  vscode.window.activeTextEditor = py;
  fire('visible', { textEditor: py });
  await settle();
  assert.equal(py.decorations.at(-1)?.length, 1);
  setSettings({});
});

test('an inline pass renders for about 150 ms, paints what it has, and the next pass goes on from there', async () => {
  setSettings({ debounceMs: 0, inlinePreview: true, inlineScope: 'visibleRange' });
  const lines = Array.from({ length: 12 }, (_, i) => `double bg${i} = bg${i}a * bg${i}b + 1;`);
  const editor = makeEditor(lines);
  await openQuietly(editor);
  fakeRenderer.busyMs = 40;
  try {
    reset();
    fire('visible', { textEditor: editor });
    await quiet();
    const paints = editor.decorations.map((d) => d.length);
    // 40 ms a render against the budget: four renders a pass, fewer on a busy
    // machine. Each pass paints what it has, and the last one paints all.
    assert.ok(paints.length >= 2, `paints ${paints.join(', ')}`);
    assert.ok(paints[0] >= 1 && paints[0] <= 4, `paints ${paints.join(', ')}`);
    assert.equal(paints.at(-1), 12, `paints ${paints.join(', ')}`);
    assert.equal(counts.renders, 12, 'a formula was rendered twice');

    // The chain ended complete, so cursor moves cost nothing.
    reset();
    for (let i = 0; i < 20; i++) {
      editor.selection = { active: new Position(i % 12, 2) };
      fire('selection', { textEditor: editor });
    }
    await quiet();
    assert.deepEqual([counts.setDecorations, counts.renders], [0, 0]);
  } finally {
    fakeRenderer.busyMs = 0;
    vscode.window.visibleTextEditors = [];
  }
});

test('the passes of one request stop once a pass gets no further, when the render cache cannot hold the screen', async () => {
  setSettings({ debounceMs: 0, inlinePreview: true, inlineScope: 'visibleRange' });
  const editor = makeEditor(Array.from({ length: 12 }, (_, i) => `double bh${i} = bh${i}a * bh${i}b + 1;`));
  await openQuietly(editor);
  // About three 600 KB data URIs fit in the 2 MB cache, so a pass evicts
  // what the pass before it rendered, and a new pass never gets further.
  fakeRenderer.busyMs = 40;
  fakeRenderer.padTo = 600 * 1024;
  try {
    reset();
    fire('visible', { textEditor: editor });
    await quiet();
  } finally {
    fakeRenderer.busyMs = 0;
    fakeRenderer.padTo = 0;
    vscode.window.visibleTextEditors = [];
  }
  // Four renders a pass (fewer on a busy machine): the second pass renders
  // the evicted ones again and gets no further, so the chain ends there.
  // Without that check it would run all eight passes, 32 renders.
  assert.ok(counts.renders <= 12, `${counts.renders} renders`);
  assert.ok((editor.decorations.at(-1)?.length ?? 0) >= 1, 'nothing was painted');
  // A theme change empties the render cache of the 600 KB entries.
  fire('theme', {});
  await settle();
});

test('a newer event cancels the next pass of a request', async () => {
  // A debounce longer than a render: a next pass for A that was not
  // cancelled would render before B's pass started.
  setSettings({ debounceMs: 50, inlinePreview: true, inlineScope: 'visibleRange' });
  const a = makeEditor(Array.from({ length: 12 }, (_, i) => `double bc${i} = bc${i}a * bc${i}b + 1;`));
  const b = makeEditor(['double bcb = bcbp * bcbq + 1;']);
  await openQuietly(a);
  vscode.window.visibleTextEditors = [a, b];
  // B scrolls while A's first pass paints, after that pass asked for a next one.
  let firstPass = -1;
  const paint = a.setDecorations.bind(a);
  a.setDecorations = (type: unknown, decorations: unknown[]) => {
    paint(type, decorations);
    if (a.decorations.length !== 1) return;
    firstPass = counts.renders;
    fire('visible', { textEditor: b });
  };
  fakeRenderer.busyMs = 40;
  try {
    reset();
    fire('visible', { textEditor: a });
    await waitFor(() => b.decorations.length > 0);
    // Time for a next pass for A to render, had it not been cancelled.
    await new Promise((r) => setTimeout(r, 100));
    await quiet();
    assert.equal(a.decorations.length, 1, 'a next pass for A painted');
    assert.ok(a.decorations[0].length < 12);
    assert.equal(counts.renders, firstPass + 1, 'a next pass for A rendered');
    assert.equal(b.decorations.at(-1)?.length, 1);

    // A is not complete, so a cursor move in it draws the rest.
    a.selection = { active: new Position(3, 1) };
    fire('selection', { textEditor: a });
    await waitFor(() => a.decorations.at(-1)?.length === 12);
    assert.equal(a.decorations.at(-1)?.length, 12);
  } finally {
    fakeRenderer.busyMs = 0;
    vscode.window.visibleTextEditors = [];
    setSettings({});
  }
});

test('an inline pass lets timers run between renders', async () => {
  setSettings({ debounceMs: 0, inlinePreview: true, inlineScope: 'visibleRange' });
  const editor = makeEditor(Array.from({ length: 5 }, (_, i) => `double yt${i} = yt${i}p * yt${i}q + 1;`));
  await openQuietly(editor);
  let ticks = 0;
  const seen: number[] = [];
  const timer = setInterval(() => ticks++, 1);
  fakeRenderer.busyMs = 15;
  fakeRenderer.onRender = () => seen.push(ticks);
  try {
    fire('visible', { textEditor: editor });
    await settle();
  } finally {
    clearInterval(timer);
    fakeRenderer.busyMs = 0;
    fakeRenderer.onRender = undefined;
    vscode.window.visibleTextEditors = [];
  }
  assert.equal(editor.decorations.at(-1)?.length, 5);
  assert.equal(seen.length, 5);
  assert.ok(seen[4] > seen[0], `no timer ran between the renders: ${seen.join(', ')}`);
});

test('a newer pass stops an inline pass that is still rendering, before it paints', async () => {
  setSettings({ debounceMs: 0, inlinePreview: true, inlineScope: 'visibleRange' });
  const a = makeEditor(Array.from({ length: 6 }, (_, i) => `double ys${i} = ys${i}p * ys${i}q + 1;`));
  const b = makeEditor(['double ysb = ysbp * ysbq + 1;']);
  await openQuietly(a);
  vscode.window.visibleTextEditors = [a, b];
  let renders = 0;
  fakeRenderer.busyMs = 15;
  // B scrolls while A's second formula is being rendered.
  fakeRenderer.onRender = () => {
    if (++renders === 2) fire('visible', { textEditor: b });
  };
  try {
    fire('visible', { textEditor: a });
    await settle();
  } finally {
    fakeRenderer.busyMs = 0;
    fakeRenderer.onRender = undefined;
    vscode.window.visibleTextEditors = [];
  }
  assert.equal(b.decorations.at(-1)?.length, 1, 'B was not painted');
  assert.equal(a.decorations.filter((d) => d.length > 0).length, 0, 'the superseded pass painted A');
  assert.ok(renders < 7, `A's pass rendered all its formulas: ${renders} renders`);
});

test('a numeric setting that is not a number falls back to its default', async () => {
  // maxInlineFormulas: 70 formulas on screen, of which the default draws 60.
  setSettings({ debounceMs: 0, inlinePreview: true, inlineScope: 'visibleRange', maxInlineFormulas: 'all' });
  const many = makeEditor(Array.from({ length: 70 }, (_, i) => `double nm${i} = nm${i}a * nm${i}b + 1;`));
  await openQuietly(many);
  fire('visible', { textEditor: many });
  await settle();
  assert.equal(many.decorations.at(-1)?.length, 60);
  vscode.window.visibleTextEditors = [];

  // maxExpressionLength: a 600-character line is longer than the default 400.
  const long = `double y = ${Array.from({ length: 70 }, (_, i) => `ml${i}a`).join(' + ')};`;
  assert.ok(long.length > 500 && long.length < 2000, `${long.length} characters`);
  setSettings({ maxExpressionLength: 2000 });
  assert.ok(await hoverLatex([long], 0, 12), 'the long line is not drawn even when allowed');
  setSettings({ maxExpressionLength: 'long' });
  assert.equal(await hoverLatex([long], 0, 12), undefined);
  setSettings({ maxExpressionLength: null });
  assert.equal(await hoverLatex([long], 0, 12), undefined);

  // debounceMs: the redraw waits the default 120 ms.
  const editor = makeEditor(freshFormulas('nd'));
  await openQuietly(editor);
  const delays: unknown[] = [];
  const realSetTimeout = globalThis.setTimeout;
  (globalThis as any).setTimeout = (fn: () => void, ms: unknown, ...rest: unknown[]) => {
    delays.push(ms);
    return (realSetTimeout as any)(fn, ms, ...rest);
  };
  try {
    setSettings({ debounceMs: 'soon', inlinePreview: true, inlineScope: 'visibleRange' });
  } finally {
    globalThis.setTimeout = realSetTimeout;
  }
  assert.deepEqual(delays, [120]);
  await waitFor(() => editor.decorations.length > 0);
  assert.equal(editor.decorations.at(-1)?.length, 2);
  vscode.window.visibleTextEditors = [];
  setSettings({});
});

test('an edit during an inline pass stops it, and the pass for the new text paints', async () => {
  // The debounce outlasts the pass, so the pass for the edit starts only
  // after the first pass would have finished.
  setSettings({ debounceMs: 50, inlinePreview: true, inlineScope: 'visibleRange' });
  const lines = Array.from({ length: 4 }, (_, i) => `double ye${i} = ye${i}p * ye${i}q + 1;`);
  const editor = makeEditor(lines);
  await openQuietly(editor);
  let renders = 0;
  fakeRenderer.busyMs = 5;
  // A line is inserted at the top while the second formula renders.
  fakeRenderer.onRender = () => {
    if (++renders !== 2) return;
    lines.unshift('// note');
    editor.document.version++;
    editor.visibleRanges = [new Range(new Position(0, 0), new Position(lines.length - 1, 0))];
    fire('document', { document: editor.document });
  };
  try {
    fire('visible', { textEditor: editor });
    await waitFor(() => (editor.decorations.at(-1)?.length ?? 0) === 4);
    // Long enough for a stale paint, had there been one, to land as well.
    await new Promise((r) => setTimeout(r, 100));
    await settle();
  } finally {
    fakeRenderer.busyMs = 0;
    fakeRenderer.onRender = undefined;
    vscode.window.visibleTextEditors = [];
    setSettings({});
  }
  // Every paint puts each formula beside the line that holds it.
  for (const paint of editor.decorations as Array<Array<{ range: { start: Position } }>>) {
    for (const d of paint) assert.match(lines[d.range.start.line], /^double ye/, `painted beside ${JSON.stringify(lines[d.range.start.line])}`);
  }
  assert.equal(editor.decorations.length, 1, 'the pass for the old text painted');
  assert.equal(editor.decorations.at(-1)?.length, 4);
});

test('a formula that runs into the time limit is skipped for the rest of the request, and the formulas after it are drawn', async () => {
  setSettings({ debounceMs: 0, inlinePreview: true, inlineScope: 'visibleRange' });
  const editor = makeEditor(['double sl0 = slz * slw + 1;', 'double sl1 = sla + slb;', 'double sl2 = slc * slc;']);
  await openQuietly(editor);
  fakeRenderer.slow = (latex) => latex.includes('slz');
  try {
    reset();
    fire('visible', { textEditor: editor });
    await quiet();
    assert.equal(editor.decorations.at(-1)?.length, 2, 'the formulas after the slow one were not drawn in the same request');
    assert.equal(counts.renders, 3, 'the slow formula was rendered twice in one request');

    // The next request tries it once more; then it is remembered as failing.
    editor.selection = { active: new Position(1, 2) };
    fire('selection', { textEditor: editor });
    await quiet();
    assert.equal(counts.renders, 4);
    reset();
    for (let i = 0; i < 10; i++) {
      editor.selection = { active: new Position(i % 3, 1) };
      fire('selection', { textEditor: editor });
    }
    await quiet();
    assert.deepEqual([counts.renders, counts.setDecorations], [0, 0]);
  } finally {
    fakeRenderer.slow = undefined;
    vscode.window.visibleTextEditors = [];
  }
});

test('a hover on a formula that runs into the time limit shows its LaTeX, and stops rendering it after the second time', async () => {
  fakeRenderer.slow = (latex) => latex.includes('shz');
  try {
    const editor = makeEditor(['double sh0 = shz * shw + 1;']);
    reset();
    for (let i = 0; i < 3; i++) {
      const hover = await hoverProvider.provideHover(editor.document, new Position(0, 14), { isCancellationRequested: false });
      const value = String(hover?.contents.value ?? '');
      assert.ok(!/base64,/.test(value) && value.includes('shz'), `hover ${i + 1}: ${value.slice(0, 60)}`);
    }
    assert.equal(counts.renders, 2, 'every hover rendered the formula again');
  } finally {
    fakeRenderer.slow = undefined;
  }
});

test('a scroll stops an inline pass that is still rendering, before the pass for the scroll starts', async () => {
  setSettings({ debounceMs: 300, inlinePreview: true, inlineScope: 'visibleRange' });
  const editor = makeEditor(Array.from({ length: 12 }, (_, i) => `double ss${i} = ss${i}a * ss${i}b + 1;`));
  await openQuietly(editor);
  fakeRenderer.busyMs = 40;
  let scrolled = false;
  fakeRenderer.onRender = () => {
    if (counts.renders !== 2 || scrolled) return;
    scrolled = true;
    fire('visible', { textEditor: editor });
  };
  try {
    reset();
    fire('visible', { textEditor: editor });
    await waitFor(() => scrolled);
    // Well before the scroll's own pass starts (300 ms).
    await new Promise((r) => setTimeout(r, 150));
    assert.equal(counts.renders, 2, 'the pass went on rendering after the scroll');
    assert.equal(editor.decorations.length, 0, 'the stopped pass painted');
    await waitFor(() => editor.decorations.at(-1)?.length === 12);
    assert.equal(editor.decorations.at(-1)?.length, 12);
  } finally {
    fakeRenderer.busyMs = 0;
    fakeRenderer.onRender = undefined;
    vscode.window.visibleTextEditors = [];
    setSettings({});
  }
});

/**
 * Paint `editor` records when each paint happened and which lines it drew.
 */
function timePaints(editor: ReturnType<typeof makeEditor>): Array<{ at: number; lines: number[] }> {
  const paints: Array<{ at: number; lines: number[] }> = [];
  const paint = editor.setDecorations.bind(editor);
  editor.setDecorations = (type: unknown, decorations: unknown[]) => {
    paint(type, decorations);
    paints.push({ at: performance.now(), lines: decorations.map((d: any) => d.range.start.line) });
  };
  return paints;
}

/** The outcome of each render since the history was cleared: d drawn, f full stop, s short stop, e error. */
function story(): string {
  return fakeRenderer.history.map((h) => (h.outcome === 'drawn' ? 'd' : h.outcome[0])).join('');
}

for (const n of [7, 8, 10]) {
  test(`${n} formulas that run into the time limit above two ordinary ones: the ordinary ones are painted in the first request, after at most two stops' time`, async () => {
    setSettings({ debounceMs: 0, inlinePreview: true, inlineScope: 'visibleRange' });
    const tag = `mz${n}`;
    const lines = [
      ...Array.from({ length: n }, (_, i) => `double ${tag}s${i} = ${tag}z${i} * ${tag}w + 1;`),
      `double ${tag}o1 = ${tag}a + ${tag}b;`,
      `double ${tag}o2 = ${tag}c * ${tag}c;`
    ];
    const editor = makeEditor(lines);
    const paints = timePaints(editor);
    await openQuietly(editor);
    fakeRenderer.slow = (latex) => latex.includes(`${tag}z`);
    fakeRenderer.history = [];
    try {
      fire('visible', { textEditor: editor });
      await quiet();
      const ordinary = paints.find((p) => p.lines.includes(n) && p.lines.includes(n + 1));
      assert.ok(ordinary, `the ordinary formulas were not painted in the first request: paints ${paints.map((p) => p.lines.length).join(', ')}`);
      const before = fakeRenderer.history.filter((h) => h.at < ordinary.at && h.outcome !== 'drawn');
      const full = before.filter((h) => h.outcome === 'full').length;
      const stopped = before.reduce((a, h) => a + h.ms, 0);
      assert.ok(full <= 2, `${full} renders stopped at the full limit before the ordinary formulas were painted`);
      // Two full stops' time, counted as what the stand-in renderer holds
      // for each stopped render (250 ms a full stop, shortStopMs a short
      // one): a busy machine stretches every hold, but not this sum.
      const held = before.reduce((a, h) => a + (h.outcome === 'full' ? 250 : h.outcome === 'short' ? fakeRenderer.shortStopMs : 0), 0);
      assert.ok(held <= 2 * 250, `${held} ms held in stopped renders before the ordinary formulas were painted (${stopped.toFixed(0)} ms measured)`);
    } finally {
      fakeRenderer.slow = undefined;
      vscode.window.visibleTextEditors = [];
    }
  });
}

test('a formula stopped on its short first try is drawn later in the same request, and is not counted as failing', async () => {
  setSettings({ debounceMs: 0, inlinePreview: true, inlineScope: 'visibleRange' });
  const editor = makeEditor(['double md0 = mdz * mdw + 1;', 'double md1 = mdm * mdm + 2;', 'double md2 = mda + mdb;']);
  const paints = timePaints(editor);
  await openQuietly(editor);
  fakeRenderer.slow = (latex) => latex.includes('mdz');
  fakeRenderer.medium = (latex) => latex.includes('mdm');
  fakeRenderer.history = [];
  try {
    fire('visible', { textEditor: editor });
    await quiet();
    const medium = fakeRenderer.history.filter((h) => h.latex.includes('mdm')).map((h) => h.outcome);
    assert.deepEqual(medium, ['short', 'drawn']);
    assert.deepEqual(paints.at(-1)?.lines.sort(), [1, 2], 'the medium formula was not drawn in the first request');
    // The ordinary formula was painted before the medium one had its full try.
    const ordinary = paints.find((p) => p.lines.includes(2));
    const full = fakeRenderer.history.find((h) => h.latex.includes('mdm') && h.outcome === 'drawn');
    assert.ok(ordinary && full && ordinary.at < full.at);
  } finally {
    fakeRenderer.slow = undefined;
    fakeRenderer.medium = undefined;
    vscode.window.visibleTextEditors = [];
  }
});

test('a formula that ran into the time limit before is rendered after all the others, in a later pass', async () => {
  setSettings({ debounceMs: 0, inlinePreview: true, inlineScope: 'visibleRange' });
  fakeRenderer.slow = (latex) => latex.includes('sfz');
  try {
    const first = makeEditor(['double sf0 = sfz * sfw + 1;']);
    await openQuietly(first);
    fire('visible', { textEditor: first });
    await quiet();
    // It has one strike. A second screen holds it above two new formulas.
    const second = makeEditor(['double sf0 = sfz * sfw + 1;', 'double sf1 = sfa + sfb;', 'double sf2 = sfc * sfc;']);
    const paints = timePaints(second);
    await openQuietly(second);
    fakeRenderer.history = [];
    fire('visible', { textEditor: second });
    await quiet();
    const order = fakeRenderer.history.map((h) => (h.latex.includes('sfz') ? 'slow' : 'new'));
    assert.deepEqual(order, ['new', 'new', 'slow']);
    const drawn = paints.find((p) => p.lines.includes(1) && p.lines.includes(2));
    const slow = fakeRenderer.history.find((h) => h.latex.includes('sfz'));
    assert.ok(drawn && slow && drawn.at < slow.at, 'the new formulas were painted after the slow one ran');
  } finally {
    fakeRenderer.slow = undefined;
    vscode.window.visibleTextEditors = [];
  }
});

test('100 long formulas that run into the time limit are each rendered at most twice', async () => {
  setSettings({ maxExpressionLength: 2000 });
  fakeRenderer.slow = (latex) => latex.includes('lq');
  fakeRenderer.slowMs = 0;
  const lines = Array.from({ length: 100 }, (_, i) => `double lq${i} = ${Array.from({ length: 150 }, (_, k) => `lq${i}x${k}`).join(' + ')};`);
  try {
    const editor = makeEditor(lines);
    const latexOf = new Map<number, string>();
    fakeRenderer.history = [];
    for (let round = 0; round < 3; round++) {
      for (let i = 0; i < lines.length; i++) {
        await hoverProvider.provideHover(editor.document, new Position(i, 9), { isCancellationRequested: false });
      }
    }
    const times = new Map<string, number>();
    for (const h of fakeRenderer.history) times.set(h.latex, (times.get(h.latex) ?? 0) + 1);
    for (const [latex] of times) latexOf.set(latexOf.size, latex);
    assert.equal(times.size, 100, `${times.size} formulas rendered`);
    assert.ok([...times.keys()].every((latex) => latex.length > 1000), 'the formulas are not long');
    const thrice = [...times.values()].filter((t) => t > 2).length;
    assert.equal(thrice, 0, `${thrice} formulas were rendered a third time`);
  } finally {
    fakeRenderer.slow = undefined;
    fakeRenderer.slowMs = undefined;
    setSettings({});
  }
});

test('on a slow machine, where a short stop takes 40 ms, ten slow formulas still cost at most two full stops before two ordinary ones are painted', async () => {
  setSettings({ debounceMs: 0, inlinePreview: true, inlineScope: 'visibleRange' });
  const n = 10;
  const tag = 'sm';
  const lines = [
    ...Array.from({ length: n }, (_, i) => `double ${tag}s${i} = ${tag}z${i} * ${tag}w + 1;`),
    `double ${tag}o1 = ${tag}a + ${tag}b;`,
    `double ${tag}o2 = ${tag}c * ${tag}c;`
  ];
  const editor = makeEditor(lines);
  const paints = timePaints(editor);
  await openQuietly(editor);
  fakeRenderer.slow = (latex) => latex.includes(`${tag}z`);
  fakeRenderer.shortStopMs = 40;
  fakeRenderer.history = [];
  try {
    fire('visible', { textEditor: editor });
    await quiet();
    const ordinary = paints.find((p) => p.lines.includes(n) && p.lines.includes(n + 1));
    assert.ok(ordinary, 'the ordinary formulas were not painted in the first request');
    const full = fakeRenderer.history.filter((h) => h.at < ordinary.at && h.outcome === 'full').length;
    assert.ok(full <= 2, `${full} full stops before the ordinary formulas were painted`);
  } finally {
    fakeRenderer.slow = undefined;
    fakeRenderer.shortStopMs = 20;
    vscode.window.visibleTextEditors = [];
  }
});

test('ten slow formulas above two ordinary ones: the first request stops two deferred ones at the full limit, then gives the rest one more short try', async () => {
  setSettings({ debounceMs: 0, inlinePreview: true, inlineScope: 'visibleRange' });
  const tag = 'sa';
  const lines = [
    ...Array.from({ length: 10 }, (_, i) => `double ${tag}s${i} = ${tag}z${i} * ${tag}w + 1;`),
    `double ${tag}o1 = ${tag}a + ${tag}b;`,
    `double ${tag}o2 = ${tag}c * ${tag}c;`
  ];
  const editor = makeEditor(lines);
  await openQuietly(editor);
  fakeRenderer.slow = (latex) => latex.includes(`${tag}z`);
  fakeRenderer.history = [];
  try {
    fire('visible', { textEditor: editor });
    await quiet();
    // The first slow formula, then two of the nine deferred ones.
    const full = fakeRenderer.history.filter((h) => h.outcome === 'full').length;
    assert.equal(full, 3, `${full} full stops in the first request: ${story()}`);
    const tries = new Map<string, number>();
    for (const h of fakeRenderer.history) tries.set(h.latex, (tries.get(h.latex) ?? 0) + 1);
    const most = Math.max(...tries.values());
    assert.ok(most <= 2, `a formula was rendered ${most} times in one request: ${story()}`);
  } finally {
    fakeRenderer.slow = undefined;
    vscode.window.visibleTextEditors = [];
  }
});

test('one slow formula above ten that take 40 ms each: all ten are drawn in the first request', async () => {
  setSettings({ debounceMs: 0, inlinePreview: true, inlineScope: 'visibleRange' });
  const lines = ['double tm0 = tmz * tmw + 1;', ...Array.from({ length: 10 }, (_, i) => `double tm${i + 1} = tmm${i} * tmq + ${i};`)];
  const editor = makeEditor(lines);
  await openQuietly(editor);
  fakeRenderer.slow = (latex) => latex.includes('tmz');
  fakeRenderer.medium = (latex) => latex.includes('tmm');
  try {
    fire('visible', { textEditor: editor });
    await quiet();
    assert.equal(editor.decorations.at(-1)?.length, 10, `paints ${editor.decorations.map((d) => d.length).join(', ')}`);
  } finally {
    fakeRenderer.slow = undefined;
    fakeRenderer.medium = undefined;
    vscode.window.visibleTextEditors = [];
  }
});

/** Open `lines` in a new editor and draw them once: the paints of that one request. */
async function drawOnce(lines: string[]): Promise<Array<{ at: number; lines: number[] }>> {
  setSettings({ debounceMs: 0, inlinePreview: true, inlineScope: 'visibleRange' });
  const editor = makeEditor(lines);
  const paints = timePaints(editor);
  await openQuietly(editor);
  fakeRenderer.history = [];
  fire('visible', { textEditor: editor });
  await quiet();
  return paints;
}

/** Undo what a test set on the fake renderer. */
function plainRenderer(): void {
  fakeRenderer.slow = undefined;
  fakeRenderer.medium = undefined;
  fakeRenderer.takes = undefined;
  fakeRenderer.stopOnce = undefined;
  fakeRenderer.shortStopMs = 20;
  vscode.window.visibleTextEditors = [];
}

/** The paint that first holds all of `lines`, and the full stops before it. */
function firstWith(paints: Array<{ at: number; lines: number[] }>, lines: number[]): { at: number; full: number } | undefined {
  const paint = paints.find((p) => lines.every((l) => p.lines.includes(l)));
  if (!paint) return undefined;
  return { at: paint.at, full: fakeRenderer.history.filter((h) => h.at < paint.at && h.outcome === 'full').length };
}

test('two slow formulas, then one that takes 40 ms: it is drawn in the first request, after two full stops', async () => {
  fakeRenderer.slow = (latex) => latex.includes('rsz');
  fakeRenderer.medium = (latex) => latex.includes('rsm');
  try {
    const paints = await drawOnce(['double rs0 = rsz0 * rsw + 1;', 'double rs1 = rsz1 * rsw + 2;', 'double rs2 = rsm * rsq + 3;']);
    const drawn = firstWith(paints, [2]);
    assert.ok(drawn, `the 40 ms formula was not drawn in the first request: ${story()}`);
    assert.ok(drawn.full <= 2, `${drawn.full} full stops before it was drawn: ${story()}`);
  } finally {
    plainRenderer();
  }
});

test('two slow formulas above ten that take 40 ms each: all ten are drawn in the first request, after two full stops', async () => {
  fakeRenderer.slow = (latex) => latex.includes('rtz');
  fakeRenderer.medium = (latex) => latex.includes('rtm');
  // Short stops held briefly: the request needs most of its eight passes,
  // and how many 20 ms stops fit in one pass is not what is tested here.
  fakeRenderer.shortStopMs = 5;
  try {
    const lines = ['double rt0 = rtz0 * rtw + 1;', 'double rt1 = rtz1 * rtw + 2;', ...Array.from({ length: 10 }, (_, i) => `double rt${i + 2} = rtm${i} * rtq + ${i};`)];
    const paints = await drawOnce(lines);
    const all = firstWith(paints, Array.from({ length: 10 }, (_, i) => i + 2));
    assert.ok(all, `not all ten were drawn in the first request: ${paints.at(-1)?.lines.length ?? 0} drawn; ${story()}`);
    assert.ok(all.full <= 2, `${all.full} full stops before all ten were drawn: ${story()}`);
  } finally {
    plainRenderer();
  }
});

test('slow, five that take 30 ms, slow, five more: all ten are drawn in the first request, after two full stops', async () => {
  // At 30 ms the full tries of the first five fill the 150 ms of a pass, so
  // the next pass does nothing but stop the second slow formula. Such a pass
  // gets no further, and the request must go on after it.
  fakeRenderer.slow = (latex) => latex.includes('ruz');
  fakeRenderer.takes = (latex) => (latex.includes('rum') ? 30 : undefined);
  try {
    const medium = (i: number): string => `double ru${i} = rum${i} * ruq + ${i};`;
    const lines = ['double ru0 = ruz0 * ruw + 1;', ...[1, 2, 3, 4, 5].map(medium), 'double ru6 = ruz1 * ruw + 2;', ...[7, 8, 9, 10, 11].map(medium)];
    const paints = await drawOnce(lines);
    const all = firstWith(paints, [1, 2, 3, 4, 5, 7, 8, 9, 10, 11]);
    assert.ok(all, `not all ten were drawn in the first request: ${paints.at(-1)?.lines.length ?? 0} drawn; ${story()}`);
    assert.ok(all.full <= 2, `${all.full} full stops before all ten were drawn: ${story()}`);
  } finally {
    plainRenderer();
  }
});

test('slow, slow, eleven that take 40 ms, slow: the eleven are drawn in the first request, though the short tries ran out', async () => {
  // Twelve short stops use up the short tries, so the last slow formula has
  // its full try among the new ones: the request has two full stops before
  // the first deferred formula has its full try. Counting those stops in the
  // rule that lets the chain go on would leave the eleven for the next request.
  fakeRenderer.slow = (latex) => latex.includes('rvz');
  fakeRenderer.medium = (latex) => latex.includes('rvm');
  fakeRenderer.shortStopMs = 5;
  try {
    const lines = [
      'double rv0 = rvz0 * rvw + 1;',
      'double rv1 = rvz1 * rvw + 2;',
      ...Array.from({ length: 11 }, (_, i) => `double rv${i + 2} = rvm${i} * rvq + ${i};`),
      'double rv13 = rvz2 * rvw + 3;'
    ];
    const paints = await drawOnce(lines);
    const all = firstWith(paints, Array.from({ length: 11 }, (_, i) => i + 2));
    assert.ok(all, `not all eleven were drawn in the first request: ${paints.at(-1)?.lines.length ?? 0} drawn; ${story()}`);
  } finally {
    plainRenderer();
  }
});

test('ten slow formulas above an ordinary one whose first short try is stopped, and another: both are drawn in the first request', async () => {
  // A busy machine can stop a formula that draws in a few milliseconds on its
  // 20 ms try. It is deferred behind the nine slow ones that were deferred too.
  fakeRenderer.slow = (latex) => latex.includes('rwz');
  fakeRenderer.stopOnce = (latex) => latex.includes('rwo');
  fakeRenderer.shortStopMs = 5;
  try {
    const lines = [...Array.from({ length: 10 }, (_, i) => `double rw${i} = rwz${i} * rww + 1;`), 'double rw10 = rwo + rwa;', 'double rw11 = rwc * rwc;'];
    const paints = await drawOnce(lines);
    const both = firstWith(paints, [10, 11]);
    assert.ok(both, `the ordinary formulas were not both drawn in the first request: ${story()}`);
    assert.ok(both.full <= 3, `${both.full} full stops before both were drawn: ${story()}`);
    assert.ok(fakeRenderer.history.some((h) => h.latex.includes('rwo') && h.outcome === 'short'), 'the formula was not stopped on its first short try');
  } finally {
    plainRenderer();
  }
});

test('three slow formulas above eight that take 40 ms and one whose first short try is stopped: it is drawn in the first request, on its second short try', async () => {
  // The second and third slow formulas are the two deferred ones stopped at
  // the full limit. The eight then get their second short try and are
  // stopped again; at 20 ms each they fill a pass, which ends before the
  // last formula. That pass gets no further and stops nothing at the full
  // limit: the request goes on because it gave second short tries. Short
  // stops are held for the full 20 ms here: at 5 ms all nine fit in one pass.
  fakeRenderer.slow = (latex) => latex.includes('pkz');
  fakeRenderer.medium = (latex) => latex.includes('pkm');
  fakeRenderer.stopOnce = (latex) => latex.includes('pko');
  try {
    const lines = [
      ...Array.from({ length: 3 }, (_, i) => `double pk${i} = pkz${i} * pkw + 1;`),
      ...Array.from({ length: 8 }, (_, i) => `double pk${i + 3} = pkm${i} * pkq + ${i};`),
      'double pk11 = pko + pka;'
    ];
    const paints = await drawOnce(lines);
    const tries = fakeRenderer.history.filter((h) => h.latex.includes('pko')).map((h) => `${h.quick ? 'short try' : 'full try'} ${h.outcome}`);
    assert.deepEqual(tries, ['short try short', 'short try drawn'], story());
    assert.ok(firstWith(paints, [11]), `it was not painted in the first request: ${story()}`);
  } finally {
    plainRenderer();
  }
});

for (const [what, ms] of [
  ['takes 160 ms', 160],
  ['runs into the time limit', 5000]
] as const) {
  test(`a formula repeated after one that ${what} is painted in the same request`, async () => {
    // The pass runs out of its budget on the middle line; the third repeats
    // the first, so it is in the render cache and costs nothing to draw.
    const tag = ms === 160 ? 'rx' : 'ry';
    fakeRenderer.takes = (latex) => (latex.includes(`${tag}k`) ? ms : undefined);
    try {
      const paints = await drawOnce([`double ${tag}r = ${tag}a + ${tag}b;`, `double ${tag}1 = ${tag}k * ${tag}q + 1;`, `double ${tag}r = ${tag}a + ${tag}b;`]);
      const last = paints.at(-1)?.lines ?? [];
      assert.ok(last.includes(0) && last.includes(2), `painted lines ${last.join(', ')}: ${story()}`);
      assert.equal(fakeRenderer.history.filter((h) => h.latex.includes(`${tag}a`)).length, 1, 'the repeated formula was rendered twice');
    } finally {
      plainRenderer();
    }
  });
}

test('six slow formulas above one that takes 30 ms: it is drawn by the end of the second request', async () => {
  // The first request stops two deferred ones at the full limit, and gives
  // the rest one more short try. The second goes on through the ones still
  // untried at the full limit, remembered from the first, and reaches it.
  setSettings({ debounceMs: 0, inlinePreview: true, inlineScope: 'visibleRange' });
  fakeRenderer.slow = (latex) => latex.includes('rzz');
  fakeRenderer.takes = (latex) => (latex.includes('rzm') ? 30 : undefined);
  try {
    const lines = [...Array.from({ length: 6 }, (_, i) => `double rz${i} = rzz${i} * rzw + 1;`), 'double rz6 = rzm * rzq + 2;'];
    const editor = makeEditor(lines);
    const paints = timePaints(editor);
    await openQuietly(editor);
    fakeRenderer.history = [];
    fire('visible', { textEditor: editor });
    await quiet();
    const first = story();
    editor.selection = { active: new Position(3, 1) };
    fire('selection', { textEditor: editor });
    await quiet();
    assert.ok(paints.at(-1)?.lines.includes(6), `not drawn by the end of the second request: ${first} | ${story().slice(first.length)}`);
  } finally {
    plainRenderer();
  }
});

test('twelve slow formulas above one that takes 30 ms: it is drawn by the end of the third request', async () => {
  // The first request stops three slow formulas at the full limit. The next
  // ones go on through the rest, one a pass at the full limit, for at most
  // eight passes: the second request stops eight, and the third stops the
  // last one, then draws the formula.
  setSettings({ debounceMs: 0, inlinePreview: true, inlineScope: 'visibleRange' });
  fakeRenderer.slow = (latex) => latex.includes('plz');
  fakeRenderer.takes = (latex) => (latex.includes('plm') ? 30 : undefined);
  try {
    const lines = [...Array.from({ length: 12 }, (_, i) => `double pl${i} = plz${i} * plw + 1;`), 'double pl12 = plm * plq + 2;'];
    const editor = makeEditor(lines);
    const paints = timePaints(editor);
    await openQuietly(editor);
    fakeRenderer.history = [];
    fire('visible', { textEditor: editor });
    await quiet();
    const stories = [story()];
    for (const line of [3, 5]) {
      editor.selection = { active: new Position(line, 1) };
      fire('selection', { textEditor: editor });
      await quiet();
      stories.push(story().slice(stories.join('').length));
    }
    assert.ok(paints.at(-1)?.lines.includes(12), `not drawn by the end of the third request: ${stories.join(' | ')}`);
  } finally {
    plainRenderer();
  }
});
