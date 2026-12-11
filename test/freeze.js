'use strict';

// An inline pass must not hold the extension host (security review, finding
// 3). A workspace can hold a Markdown file of 60 distinct display formulas,
// every one a large matrix. Drawn inline, those were all rendered in one
// pass in which no timer could run. Now a pass yields to the event loop
// before each render, and stops rendering once about 150 ms of renders are
// spent. It paints what it has, and the next pass of the same request goes
// on from there, until a pass gets no further or eight have run (part 4:
// a pass that stops a formula waiting behind a slow one also goes on).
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
// Part 3 puts ten such formulas above two ordinary ones, which must be
// painted in the first request. Part 4 puts two of them above matrices of
// about 2,800 characters, which take longer than the short first try (20 ms)
// and far less than the limit: the matrices wait behind the second slow
// formula and must still be drawn in the first request. Part 5 repeats an
// ordinary formula below a slow one: the repeat must be painted with it.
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
/**
 * The renderer's limit for one render (src/render.ts), and how far past it a
 * stretch without a timer tick may run. What the checks below guard is that
 * a slow formula is stopped near the limit, not after seconds (depth 20 took
 * about 4.4 s before). A busy CI runner has stretched a stop to 320 ms.
 */
const LIMIT_MS = 250;
const MARGIN_MS = 250;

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
/**
 * Each render: what it drew, when it started, how long it took in ms,
 * whether it failed and with what message, and whether it was a short first
 * try.
 */
const renders = [];
require.cache[require.resolve(RENDER)].exports = {
  async renderToDataUri(latex, color, options) {
    const start = performance.now();
    let failed = true;
    let error;
    try {
      const result = await real.renderToDataUri(latex, color, options);
      failed = false;
      return result;
    } catch (err) {
      error = String(err && err.message);
      throw err;
    } finally {
      renders.push({ latex, start, ms: performance.now() - start, failed, error, quick: !!(options && options.quick) });
    }
  }
};
/** The renderer's messages for a render stopped at its full limit, and on a short first try. */
const TIME_LIMIT = 'render exceeded time budget';
const SHORT_LIMIT = 'render exceeded the short time limit';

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

/** Record, for each paint of `editor`, when it happened and which lines it drew. */
function paintedLines(editor) {
  const painted = [];
  const paint = editor.setDecorations;
  editor.setDecorations = (type, decorations) => {
    paint(type, decorations);
    painted.push({ at: performance.now(), lines: decorations.map((d) => d.range.start.line) });
  };
  return painted;
}

/** Make `lines` the one editor on screen and draw it once: the paints, and the watch of the request. */
async function drawOnce(lines) {
  const editor = makeEditor(lines, 'markdown');
  const painted = paintedLines(editor);
  vscode.window.activeTextEditor = editor;
  vscode.window.visibleTextEditors = [editor];
  renders.length = 0;
  const p = await watch(() => fire('visible', { textEditor: editor }));
  return { painted, p };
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
    hoverRender !== undefined && hoverRender.error === TIME_LIMIT && hoverRender.ms <= near,
    hoverRender ? `${hoverRender.ms.toFixed(1)} ms, ${hoverRender.error || 'drawn'}` : 'not rendered'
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
    slow.length === 1 && slow[0].error === TIME_LIMIT && slow[0].ms <= near,
    slow.map((r) => `${r.ms.toFixed(1)} ms ${r.error || 'drawn'}`).join(', ') || 'not rendered'
  );
  check(`inline, no stretch without a timer tick is longer than ${near} ms`, p.maxGap <= near, `${p.maxGap.toFixed(1)} ms`);
  check(
    'the two ordinary formulas below it are drawn in the same request',
    p.ended && lastPaint !== undefined && lastPaint.count === 2,
    `${lastPaint ? lastPaint.count : 0} drawn`
  );
}

/**
 * Ten slow formulas above two ordinary ones. Each slow one used to take a
 * pass of its own, at 250 ms, and the request ended at eight passes before
 * the ordinary ones were reached. Now, once one render of the request has
 * run into the limit, each formula not tried before gets a short first try
 * (20 ms), and the slow ones wait until the others have had their turn.
 */
async function manySlowFormulas() {
  const near = LIMIT_MS + MARGIN_MS;
  const n = 10;
  const lines = [...Array.from({ length: n }, (_, k) => `$$${arrows(20, `m${k}`)}$$`), '$$a+m$$', '$$c^m$$'];
  const { painted, p } = await drawOnce(lines);
  const ordinary = painted.find((x) => x.lines.includes(n) && x.lines.includes(n + 1));
  const before = ordinary ? renders.filter((r) => r.start < ordinary.at) : renders;
  const full = before.filter((r) => r.error === TIME_LIMIT);
  const short = before.filter((r) => r.error === SHORT_LIMIT);
  const stoppedMs = [...full, ...short].reduce((a, r) => a + r.ms, 0);
  // A busy machine can stop a formula that draws in a few milliseconds on
  // its short try, right after the renderer was built again. It then waits
  // behind the slow ones, and is drawn on its second short try, after two
  // more full stops, in the same request.
  const stoppedOrdinary = renders.filter((r) => !r.latex.includes('xrightarrow') && r.error === SHORT_LIMIT).length;
  console.log(
    `  ${n} slow formulas above two ordinary ones: ` +
      (ordinary
        ? `ordinary painted after ${(ordinary.at - p.begun).toFixed(0)} ms, after ${full.length} full and ${short.length} short stops (${stoppedMs.toFixed(0)} ms stopped)`
        : 'ordinary not painted') +
      `; ${stoppedOrdinary} of them stopped on the short try; longest stretch without a timer tick ${p.maxGap.toFixed(1)} ms`
  );
  check(`with ${n} slow formulas above them, the two ordinary ones are painted in the first request`, ordinary !== undefined, `${painted.length} paints`);
  check(
    'at most two renders ran into the full time limit before they were painted, three if one was stopped on its short try',
    ordinary !== undefined && full.length <= (stoppedOrdinary > 0 ? 3 : 2),
    `${full.length} full stops, ${stoppedOrdinary} stopped on the short try`
  );
  // The renders timed here include building the renderer again after each
  // stop, so the time check is loose.
  check(
    `when neither was stopped on its short try, the renders stopped before they were painted took at most ${3 * LIMIT_MS} ms`,
    ordinary !== undefined && (stoppedOrdinary > 0 || stoppedMs <= 3 * LIMIT_MS),
    `${stoppedMs.toFixed(0)} ms`
  );
  check(`no stretch without a timer tick is longer than ${near} ms`, p.maxGap <= near, `${p.maxGap.toFixed(1)} ms`);
}

/**
 * Formulas that take longer than the short first try but far less than the
 * limit, behind slow ones: matrices of about 2,800 characters, about 50 ms
 * each where this was written. They wait with the second slow formula, which
 * has its full try first. That stop used to end the request, and no matrix
 * was drawn until the next cursor move.
 */
async function deferredBehindSlow() {
  const near = LIMIT_MS + MARGIN_MS;
  const isMatrix = (r) => r.latex.includes('matrix');
  // A busy machine can stop a matrix at the full limit too. It is then a slow
  // formula there: the third full stop, after which the matrices left get
  // only their second short try in the request. The checks of what is drawn
  // and of the full stops before it are skipped then, and say so.
  const skipped = (what) => console.log(`  skipped: ${what}, since a matrix ran into the ${LIMIT_MS} ms limit itself`);

  const one = await drawOnce([`$$${arrows(20, 'ea')}$$`, `$$${arrows(20, 'eb')}$$`, `$$${matrix('e', 2800)}$$`]);
  const drawnOne = one.painted.find((x) => x.lines.includes(2));
  const fullOne = renders.filter((r) => r.error === TIME_LIMIT && (!drawnOne || r.start < drawnOne.at)).length;
  const slowOne = renders.some((r) => isMatrix(r) && r.error === TIME_LIMIT);
  console.log(
    `  two slow formulas above a matrix: ` +
      (drawnOne ? `drawn after ${(drawnOne.at - one.p.begun).toFixed(0)} ms and ${fullOne} full stops` : `not drawn, ${fullOne} full stops`) +
      ` (${renders.filter((r) => isMatrix(r) && r.error === SHORT_LIMIT).length} short stop of it)`
  );
  if (slowOne) skipped('the check that the matrix is drawn after at most two full stops');
  check(
    'two slow formulas above a matrix: unless it ran into the full limit itself, the matrix is drawn in the first request, after at most two full stops',
    slowOne || (drawnOne !== undefined && fullOne <= 2),
    `${fullOne} full stops`
  );

  const lines = [`$$${arrows(20, 'da')}$$`, `$$${arrows(20, 'db')}$$`, ...Array.from({ length: 10 }, (_, k) => `$$${matrix(`d${k}`, 2800)}$$`)];
  const { painted, p } = await drawOnce(lines);
  const first = painted.find((x) => x.lines.some((l) => l >= 2));
  const last = painted[painted.length - 1];
  const drawn = last ? last.lines.filter((l) => l >= 2).length : 0;
  const full = renders.filter((r) => r.error === TIME_LIMIT && (!first || r.start < first.at)).length;
  const slowMatrix = renders.some((r) => isMatrix(r) && r.error === TIME_LIMIT && (!first || r.start < first.at));
  console.log(
    `  two slow formulas above ten matrices: ${drawn} of 10 drawn in the first request, ` +
      (first ? `the first after ${(first.at - p.begun).toFixed(0)} ms and ${full} full stops` : 'none') +
      `; ${renders.filter((r) => isMatrix(r) && r.error === SHORT_LIMIT).length} short stops of matrices, ${renders.filter((r) => r.error === TIME_LIMIT).length} full stops in all, ` +
      `${painted.length} paints; longest stretch without a timer tick ${p.maxGap.toFixed(1)} ms`
  );
  if (slowMatrix) skipped('the checks that matrices are drawn and of the full stops before the first');
  check('two slow formulas above ten matrices: unless one ran into the full limit itself, matrices are drawn in the first request', slowMatrix || drawn > 0, `${drawn} drawn`);
  check(
    'unless a matrix ran into the full limit itself, at most two renders ran into the full time limit before the first matrix was painted',
    slowMatrix || (first !== undefined && full <= 2),
    `${full} full stops`
  );
  check(`no stretch without a timer tick is longer than ${near} ms`, p.maxGap <= near, `${p.maxGap.toFixed(1)} ms`);
}

/**
 * An ordinary formula, a slow one, and the first again. The slow one ends the
 * pass; the repeat is in the render cache, and used to be left undrawn when
 * the pass stopped before looking it up.
 */
async function repeatAfterSlow() {
  const { painted } = await drawOnce(['$$a+r$$', `$$${arrows(20, 'r')}$$`, '$$a+r$$']);
  const last = painted[painted.length - 1];
  console.log(`  a formula, a slow one, the first again: lines ${last ? last.lines.join(', ') : '-'} painted`);
  check('a formula repeated below a slow one is painted in the same request', last !== undefined && last.lines.includes(0) && last.lines.includes(2), last ? last.lines.join(', ') : 'no paint');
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
  await manySlowFormulas();
  await deferredBehindSlow();
  await repeatAfterSlow();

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
