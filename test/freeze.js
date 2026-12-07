'use strict';

// An inline pass must not hold the extension host (security review, finding
// 3). A workspace can hold a Markdown file of 60 distinct display formulas,
// every one a large matrix. Drawn inline, those were all rendered in one
// pass in which no timer could run. Now a pass yields to the event loop
// before each render, and stops rendering once about 150 ms of renders are
// spent. It paints what it has, and the next pass of the same request goes
// on from there, until a pass gets no further or eight have run.
//
// Part 1 draws such a file inline once, with the real renderer: 60 matrices
// of about 1,400 characters, each well under the budget, so a pass holds
// several renders. Between every two renders of one pass a 1 ms timer must
// have run, and no stretch without a tick may be longer than the budget
// plus the slowest single render, both measured in this run.
//
// Part 2 draws one formula that runs into the renderer's own limit of
// 250 ms: nested \xrightarrow at depth 20, which took about 4.4 s before
// the limit was enforced while the render runs. On hover and inline, the
// longest stretch without a timer tick must stay near that limit, and the
// two ordinary formulas below it must be drawn in the same request.
//
// Run after a production build:  node test/freeze.js

const path = require('path');
const Module = require('module');
const { performance } = require('perf_hooks');

const DIST = path.join(__dirname, '..', 'dist');
const RENDER = path.join(DIST, 'render.js');
/** The pass budget and the most passes of one request, in src/extension.ts. */
const BUDGET_MS = 150;
const MAX_PASSES = 8;
/** The renderer's limit for one render (src/render.ts), and how far past it a stretch may run. */
const LIMIT_MS = 250;
const MARGIN_MS = 100;

let passed = 0;
const failures = [];
function check(name, cond, detail) {
  if (cond) {
    passed++;
    console.log(`  ok   ${name}`);
  } else {
    failures.push(name);
    console.log(`  FAIL ${name}${detail ? ` :: ${detail}` : ''}`);
  }
}

// ---------------------------------------------------------------- vscode stub
class Position {
  constructor(line, character) {
    this.line = line;
    this.character = character;
  }
}
class Range {
  constructor(start, end) {
    this.start = start;
    this.end = end;
  }
}
let settings = {};
const configListeners = [];
const listeners = {};
const on = (name) => (fn) => {
  (listeners[name] = listeners[name] || []).push(fn);
  return { dispose() {} };
};
const fire = (name, event) => (listeners[name] || []).forEach((fn) => fn(event));
let hoverProvider;
const vscode = {
  ColorThemeKind: { Light: 1, Dark: 2, HighContrast: 3, HighContrastLight: 4 },
  DecorationRangeBehavior: { ClosedClosed: 1 },
  Position,
  Range,
  MarkdownString: class {
    constructor() {
      this.value = '';
    }
    appendMarkdown(s) {
      this.value += s;
    }
    appendCodeblock(s) {
      this.value += s;
    }
  },
  Hover: class {
    constructor(contents) {
      this.contents = contents;
    }
  },
  Uri: { parse: (s) => ({ raw: s }) },
  workspace: {
    getConfiguration: () => ({ get: (key, fallback) => (key in settings ? settings[key] : fallback), update: () => Promise.resolve() }),
    onDidChangeConfiguration: (fn) => {
      configListeners.push(fn);
      return { dispose() {} };
    },
    onDidChangeTextDocument: on('document'),
    notebookDocuments: []
  },
  window: {
    activeColorTheme: { kind: 2 },
    activeTextEditor: undefined,
    visibleTextEditors: [],
    createTextEditorDecorationType: () => ({ dispose() {} }),
    createOutputChannel: () => ({ appendLine() {}, show() {}, dispose() {} }),
    onDidChangeTextEditorSelection: on('selection'),
    onDidChangeActiveTextEditor: on('active'),
    onDidChangeVisibleTextEditors: on('visibleEditors'),
    onDidChangeTextEditorVisibleRanges: on('visible'),
    onDidChangeActiveColorTheme: on('theme')
  },
  languages: {
    registerHoverProvider: (_selector, provider) => {
      hoverProvider = provider;
      return { dispose() {} };
    }
  },
  commands: { registerCommand: () => ({ dispose() {} }) }
};
function setSettings(next) {
  settings = next;
  const event = { affectsConfiguration: (s) => s === 'mathViewer' || s.startsWith('mathViewer.') };
  for (const fn of configListeners) fn(event);
}
const originalLoad = Module._load;
Module._load = function (request, ...rest) {
  if (request === 'vscode') return vscode;
  return originalLoad.call(this, request, ...rest);
};

// ---------------------------------------------------------------- timed renderer
// The extension requires ./render.js through Node's module cache, so the
// real module is loaded here first and its cache entry made to time each call.
const real = require(RENDER);
/** Each render: what it drew, when it started, how long it took in ms, and whether it failed. */
const renders = [];
require.cache[require.resolve(RENDER)].exports = {
  async renderToDataUri(latex, color) {
    const start = performance.now();
    let failed = true;
    try {
      const result = await real.renderToDataUri(latex, color);
      failed = false;
      return result;
    } finally {
      renders.push({ latex, start, ms: performance.now() - start, failed });
    }
  }
};

function makeEditor(lines, languageId) {
  const editor = {
    paints: [],
    document: {
      languageId,
      uri: { scheme: 'file' },
      version: 1,
      getText: () => lines.join('\n'),
      get lineCount() {
        return lines.length;
      },
      lineAt(n) {
        const i = typeof n === 'number' ? n : n.line;
        const text = lines[i] === undefined ? '' : lines[i];
        return { text, range: { start: new Position(i, 0), end: new Position(i, text.length) } };
      }
    },
    selection: { active: new Position(0, 0) },
    visibleRanges: [new Range(new Position(0, 0), new Position(lines.length - 1, 0))],
    setDecorations(_type, decorations) {
      editor.paints.push({ at: performance.now(), count: decorations.length, renders: renders.length });
    }
  };
  return editor;
}

/** A display matrix of about `size` characters, its entries named after `k`. */
function matrix(k, size) {
  const row = Array(14).fill(`x_{${k}}`).join('&');
  let body = '\\begin{matrix}' + Array(200).fill(row).join('\\\\') + '\\end{matrix}';
  while (body.length > size) body = body.replace(/\\\\[^\\]*\\end/, '\\end');
  return body;
}

/** 60 distinct `$$\begin{matrix}...$$` lines of about 1,400 characters. */
function matrixLines() {
  return Array.from({ length: 60 }, (_, k) => `$$${matrix(k, 1400)}$$`);
}

/** `\xrightarrow` nested `n` deep around `inner`. */
const arrows = (n, inner) => (n === 0 ? inner : `\\xrightarrow{${arrows(n - 1, inner)}}`);

/**
 * Run `start`, then wait until nothing has rendered for 500 ms. Meanwhile a
 * 1 ms timer records when it ran. Returns its ticks, the longest stretch
 * without one, and whether the renders ended within a minute.
 */
async function watch(start) {
  const ticks = [];
  let maxGap = 0;
  const begun = performance.now();
  let last = begun;
  const monitor = setInterval(() => {
    const now = performance.now();
    maxGap = Math.max(maxGap, now - last);
    last = now;
    ticks.push(now);
  }, 1);
  const first = renders.length;
  await start();
  let ended = false;
  for (;;) {
    await new Promise((r) => setTimeout(r, 20));
    const now = performance.now();
    const lastRender = renders.length > first ? renders[renders.length - 1] : undefined;
    const lastActive = lastRender ? lastRender.start + lastRender.ms : begun;
    if (now - lastActive > 500) {
      ended = true;
      break;
    }
    if (now > begun + 60_000) break;
  }
  clearInterval(monitor);
  maxGap = Math.max(maxGap, performance.now() - last);
  return { ticks, maxGap, ended, begun };
}

const sum = (list) => list.reduce((a, r) => a + r.ms, 0);

async function matrices() {
  const lines = matrixLines();
  const editor = makeEditor(lines, 'markdown');
  vscode.window.activeTextEditor = editor;
  vscode.window.visibleTextEditors = [editor];
  renders.length = 0;
  const { ticks, maxGap, ended, begun } = await watch(() => fire('visible', { textEditor: editor }));

  const slowest = renders.reduce((a, r) => Math.max(a, r.ms), 0);
  // The renders of each pass: a pass paints once it stops rendering.
  const passes = [];
  let from = 0;
  for (const paint of editor.paints) {
    passes.push(renders.slice(from, paint.renders));
    from = paint.renders;
  }
  if (from < renders.length) passes.push(renders.slice(from));
  const firstPass = passes[0] || [];
  const firstPaint = editor.paints[0];
  const lastPaint = editor.paints[editor.paints.length - 1];
  // Two renders of one pass with no timer tick between them.
  let pairs = 0;
  let withoutTick = 0;
  for (const pass of passes) {
    for (let i = 1; i < pass.length; i++) {
      pairs++;
      const end = pass[i - 1].start + pass[i - 1].ms;
      if (!ticks.some((t) => t > end && t < pass[i].start)) withoutTick++;
    }
  }
  console.log(
    `  first pass: ${firstPass.length} renders, ${sum(firstPass).toFixed(0)} ms rendering, ` +
      `${firstPaint ? firstPaint.count : 0} of ${lines.length} formulas painted after ${firstPaint ? (firstPaint.at - begun).toFixed(0) : '-'} ms ` +
      `(renders ${firstPass.map((r) => r.ms.toFixed(0)).join(', ')} ms)`
  );
  console.log(
    `  all passes: ${editor.paints.length} paints, ${renders.length} renders, ${sum(renders).toFixed(0)} ms rendering, ` +
      `slowest render ${slowest.toFixed(1)} ms, last paint ${lastPaint ? lastPaint.count : 0} formulas after ${lastPaint ? (lastPaint.at - begun).toFixed(0) : '-'} ms; ` +
      `longest stretch without a timer tick ${maxGap.toFixed(1)} ms; ${pairs - withoutTick} of ${pairs} pairs of renders in one pass had a tick between them`
  );

  check('the first pass ends and paints', firstPaint !== undefined, 'no paint');
  check('the first pass renders at least two formulas', firstPass.length >= 2, `${firstPass.length} renders`);
  check(
    `the first pass stops rendering after its budget (${BUDGET_MS} ms) and one more render`,
    sum(firstPass) <= BUDGET_MS + slowest,
    `${sum(firstPass).toFixed(0)} ms of renders, slowest ${slowest.toFixed(1)} ms`
  );
  check('the passes end', ended, `still rendering after ${(performance.now() - begun).toFixed(0)} ms`);
  check(
    `all passes together render for at most ${MAX_PASSES} budgets`,
    sum(renders) <= MAX_PASSES * (BUDGET_MS + slowest),
    `${sum(renders).toFixed(0)} ms of renders`
  );
  check(
    'no stretch without a timer tick is longer than the budget plus the slowest render',
    maxGap <= BUDGET_MS + slowest,
    `longest stretch ${maxGap.toFixed(1)} ms, budget ${BUDGET_MS} ms, slowest render ${slowest.toFixed(1)} ms`
  );
  check(
    'a timer runs between every two renders of one pass',
    pairs > 0 && withoutTick === 0,
    `${withoutTick} of ${pairs} pairs without a tick`
  );
}

async function slowFormula() {
  const near = LIMIT_MS + MARGIN_MS;
  // Each its own formula, so each runs into the limit for the first time.
  const onHover = arrows(20, 'h');
  const inline = arrows(20, 'i');

  const hovered = makeEditor([`$$${onHover}$$`], 'markdown');
  renders.length = 0;
  let hover = 'not run';
  const h = await watch(async () => {
    hover = await hoverProvider.provideHover(hovered.document, new Position(0, 5), { isCancellationRequested: false });
  });
  const hoverRender = renders.find((r) => r.latex.includes('{h}'));
  console.log(
    `  depth 20 on hover: render ${hoverRender ? `${hoverRender.ms.toFixed(1)} ms, ${hoverRender.failed ? 'failed' : 'drawn'}` : 'none'}; ` +
      `longest stretch without a timer tick ${h.maxGap.toFixed(1)} ms`
  );
  check(
    `on hover, nested \\xrightarrow at depth 20 is stopped within ${near} ms`,
    hoverRender !== undefined && hoverRender.failed && hoverRender.ms <= near,
    hoverRender ? `${hoverRender.ms.toFixed(1)} ms` : 'not rendered'
  );
  check(`on hover, no stretch without a timer tick is longer than ${near} ms`, h.maxGap <= near, `${h.maxGap.toFixed(1)} ms`);
  check('the hover shows what any formula that cannot be drawn shows: nothing', hover === undefined, String(hover && hover.contents && hover.contents.value).slice(0, 60));

  const lines = [`$$${inline}$$`, '', '$$a+b$$', '', '$$c^2$$'];
  const editor = makeEditor(lines, 'markdown');
  vscode.window.activeTextEditor = editor;
  vscode.window.visibleTextEditors = [editor];
  renders.length = 0;
  const p = await watch(() => fire('visible', { textEditor: editor }));
  const slow = renders.filter((r) => r.latex.includes('{i}'));
  const lastPaint = editor.paints[editor.paints.length - 1];
  console.log(
    `  depth 20 inline: ${slow.length} render(s) of it, ${slow.map((r) => `${r.ms.toFixed(1)} ms`).join(', ') || '-'}; ` +
      `${renders.length} renders, ${editor.paints.length} paints, last paint ${lastPaint ? lastPaint.count : 0} formulas; ` +
      `longest stretch without a timer tick ${p.maxGap.toFixed(1)} ms`
  );
  check(
    `inline, nested \\xrightarrow at depth 20 is rendered once and stopped within ${near} ms`,
    slow.length === 1 && slow[0].failed && slow[0].ms <= near,
    slow.map((r) => `${r.ms.toFixed(1)} ms ${r.failed ? 'failed' : 'drawn'}`).join(', ') || 'not rendered'
  );
  check(`inline, no stretch without a timer tick is longer than ${near} ms`, p.maxGap <= near, `${p.maxGap.toFixed(1)} ms`);
  check(
    'the two ordinary formulas below it are drawn in the same request',
    p.ended && lastPaint !== undefined && lastPaint.count === 2,
    `${lastPaint ? lastPaint.count : 0} drawn`
  );
}

async function main() {
  console.log('freeze: the inline preview of large and slow display formulas, dist/');
  require(path.join(DIST, 'extension.js')).activate({ subscriptions: [] });

  // Load the document chunk and the renderer first, and draw three matrices
  // like those below, so the passes measured are the ones that repeat on
  // every scroll, not the first load and the first matrices compiled.
  const warm = makeEditor(['Let $x$ be.', ...['u', 'v', 'w'].map((k) => `$$${matrix(k, 1400)}$$`)], 'markdown');
  for (let line = 0; line < 4; line++) {
    await hoverProvider.provideHover(warm.document, new Position(line, 5), { isCancellationRequested: false });
  }

  // The settings first, with no editor open, so that each event below starts
  // the only request.
  setSettings({ inlinePreview: true, inlineScope: 'visibleRange', debounceMs: 0 });
  await new Promise((r) => setTimeout(r, 20));

  await matrices();
  await slowFormula();

  console.log('');
  if (failures.length) {
    console.log(`freeze: ${passed} passed, ${failures.length} FAILED`);
    process.exit(1);
  }
  console.log(`freeze: ${passed} passed, 0 failed`);
}

main().catch((err) => {
  console.error('freeze harness crashed:', err);
  process.exit(1);
});
