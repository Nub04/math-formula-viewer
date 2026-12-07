'use strict';

// An inline pass must not hold the extension host. A workspace can hold a
// Markdown file of 60 distinct display formulas of about 2,800 characters
// each, every one a large matrix. Drawn inline, that took about 3 s in one
// pass in which no timer could run (security review, finding 3). Now a pass
// yields to the event loop before each render, and stops rendering once
// about 150 ms of renders are spent. It paints what it has, and the next
// pass of the same request goes on from there, until a pass gets no further
// or eight have run.
//
// This draws that file inline once, with the real renderer, and measures
// the longest stretch in which a 1 ms timer could not run, over all the
// passes. That stretch must stay within the pass budget plus the slowest
// single render, both measured in this run, so a slow machine moves both
// sides alike.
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
/** Each render: when it started and how long it took, in ms. */
const renders = [];
require.cache[require.resolve(RENDER)].exports = {
  async renderToDataUri(latex, color) {
    const start = performance.now();
    try {
      return await real.renderToDataUri(latex, color);
    } finally {
      renders.push({ start, ms: performance.now() - start });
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

/** The review's file: 60 distinct `$$\begin{matrix}...$$` lines of about 2,800 characters. */
function hostileLines() {
  const lines = [];
  for (let k = 0; k < 60; k++) {
    const row = Array(14).fill(`x_{${k}}`).join('&');
    let body = '\\begin{matrix}' + Array(200).fill(row).join('\\\\') + '\\end{matrix}';
    while (body.length > 2900) body = body.replace(/\\\\[^\\]*\\end/, '\\end');
    lines.push('$$' + body + '$$');
  }
  return lines;
}

async function main() {
  console.log('freeze: the inline preview of 60 large display formulas, dist/');
  require(path.join(DIST, 'extension.js')).activate({ subscriptions: [] });

  // Load the document chunk and the renderer first, so the pass measured
  // below is the one that repeats on every scroll, not the first load.
  const warm = makeEditor(['Let $x$ be.'], 'markdown');
  await hoverProvider.provideHover(warm.document, new Position(0, 5), { isCancellationRequested: false });

  // The settings first, with no editor open, so that the event below starts
  // the only pass.
  setSettings({ inlinePreview: true, inlineScope: 'visibleRange', debounceMs: 0 });
  await new Promise((r) => setTimeout(r, 20));
  const lines = hostileLines();
  const editor = makeEditor(lines, 'markdown');
  vscode.window.activeTextEditor = editor;
  vscode.window.visibleTextEditors = [editor];

  renders.length = 0;
  editor.paints.length = 0;
  const ticks = [];
  let maxGap = 0;
  let last = performance.now();
  const monitor = setInterval(() => {
    const now = performance.now();
    maxGap = Math.max(maxGap, now - last);
    last = now;
    ticks.push(now);
  }, 1);

  // Draw the file once, and wait until nothing has rendered for 500 ms: the
  // passes of the request have ended.
  const started = performance.now();
  last = started;
  fire('visible', { textEditor: editor });
  const deadline = started + 60_000;
  let ended = false;
  for (;;) {
    await new Promise((r) => setTimeout(r, 20));
    const now = performance.now();
    const lastRender = renders.length ? renders[renders.length - 1] : undefined;
    const lastActive = lastRender ? lastRender.start + lastRender.ms : started;
    if (renders.length > 0 && now - lastActive > 500) {
      ended = true;
      break;
    }
    if (now > deadline) break;
  }
  clearInterval(monitor);

  const sum = (list) => list.reduce((a, r) => a + r.ms, 0);
  const slowest = renders.reduce((a, r) => Math.max(a, r.ms), 0);
  const firstPaint = editor.paints[0];
  const firstPass = firstPaint ? renders.slice(0, firstPaint.renders) : renders;
  const lastPaint = editor.paints[editor.paints.length - 1];
  const chainEnd = renders.length ? renders[renders.length - 1].start + renders[renders.length - 1].ms : started;
  const ticksDuring = renders.length ? ticks.filter((t) => t > renders[0].start && t < chainEnd).length : 0;
  console.log(
    `  first pass: ${firstPass.length} renders, ${sum(firstPass).toFixed(0)} ms rendering, ` +
      `${firstPaint ? firstPaint.count : 0} of ${lines.length} formulas painted after ${firstPaint ? (firstPaint.at - started).toFixed(0) : '-'} ms`
  );
  console.log(
    `  all passes: ${editor.paints.length} paints, ${renders.length} renders, ${sum(renders).toFixed(0)} ms rendering, ` +
      `slowest render ${slowest.toFixed(1)} ms, last paint ${lastPaint ? lastPaint.count : 0} formulas after ${lastPaint ? (lastPaint.at - started).toFixed(0) : '-'} ms; ` +
      `longest stretch without a timer tick ${maxGap.toFixed(1)} ms, ${ticksDuring} timer ticks between the first and last render`
  );

  // Not how many it painted: on a slow machine a matrix can miss the
  // renderer's own 250 ms limit for one formula, and is then left out.
  check('the first pass ends and paints', firstPaint !== undefined, 'no paint');
  check(
    `the first pass stops rendering after its budget (${BUDGET_MS} ms) and one more render`,
    sum(firstPass) <= BUDGET_MS + slowest,
    `${sum(firstPass).toFixed(0)} ms of renders, slowest ${slowest.toFixed(1)} ms`
  );
  check('the passes end', ended, `still rendering after ${(performance.now() - started).toFixed(0)} ms`);
  check(
    `all passes together render for at most ${MAX_PASSES} budgets`,
    sum(renders) <= MAX_PASSES * (BUDGET_MS + slowest),
    `${sum(renders).toFixed(0)} ms of renders`
  );
  check(
    'no stretch without a yield is longer than the budget plus the slowest render',
    maxGap <= BUDGET_MS + slowest,
    `longest stretch ${maxGap.toFixed(1)} ms, budget ${BUDGET_MS} ms, slowest render ${slowest.toFixed(1)} ms`
  );
  // With one render there is no "between": on a slow machine the first
  // matrix can miss the renderer's 250 ms limit, which spends the budget and
  // resolves nothing, so the pass paints and the request ends there.
  check('timers run between the renders', renders.length < 2 || ticksDuring > 0, `${ticksDuring} ticks over ${renders.length} renders`);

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
