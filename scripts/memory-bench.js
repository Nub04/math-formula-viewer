#!/usr/bin/env node
'use strict';

// Bundle size and heap benchmark for the built extension in dist/.
//
// Usage (from the repo root, after a production build):
//
//   nice -n 19 node esbuild.js --production
//   nice -n 19 node scripts/memory-bench.js [--runs 11] [--json out.json]
//
// It reports
//   - the size of dist/extension.js (raw and gzip), of dist/engine.js (the
//     parser, emitter and vocabulary, required on the first formula), of
//     dist/docs.js (math in LaTeX and Markdown documents, required on the
//     first document formula) and of dist/dialects/;
//   - heap used after forced GC, as a delta from a baseline taken in the same
//     fresh `node --expose-gc` process, median over --runs processes:
//       act   after require('extension.js') + activate() with a stub vscode
//       use1  after one hover on a formula line in a C++ document
//       use3  after hovers in Python and Rust documents as well
//       useDoc  after a Markdown and a LaTeX hover as well
//       useLean after a Lean hover as well (the first load of dist/terms.js)
//       all   after a hover in a document of every activation language
//   and whether dist/docs.js was loaded after the code hovers (it must
//   not be) and after the document hovers, and whether dist/terms.js was
//   loaded before the Lean hover (it must not be) and after it.
//
// The hover runs the whole pipeline (dialect lookup, extract, parse, emit,
// LaTeX cache) but MathJax is replaced by a two-line stub renderer, so the
// heap figures leave out the renderer: one real render adds several MB.
//
// A second set of processes uses the real dist/render.js, and reports
//       real1     heap after one C++ hover that draws with MathJax
//       released  heap after the idle release (the release timer is run by
//                 hand), after the same forced GCs
//       cycles    heap after the release in each of three further
//                 reload-and-release cycles, to show that nothing piles up
//       lastResort heap after one more release and a `last-resort` GC, the
//                 kind V8 runs under memory pressure
//       coldMs    time of that first hover: engine, C table, MathJax, render
//       reloadMs  time of the first new hover after a release: the same work
//       reloadAfterLastResortMs  the same, after the last-resort GC
//       hitUs     time of a repeat hover on line 301 of a 400-line C++ file
//                 (median of 20 batches of 1000), before and after a release
// A third set opens only a 6,000-line Markdown file, with the real renderer:
//       first     heap after the first formula (docs chunk, MathJax, render)
//       released  heap after the idle release
//       coldMs    time of that first hover
//       scanMs    time of a hover on prose near the end of the file: the
//                 whole document is scanned, nothing is drawn
// The absolute figures are Node's; the extension host runs Electron's V8.
//
// Nothing is written inside the repo. dist/ is copied to a temporary
// directory, the stub renderer is written there, and the directory is
// removed afterwards.

const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const { spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');

// One formula line per language, and the column the hover is made at (on the
// function name, so the dialect's function table is used). Languages not
// listed get the C line.
const C_LINE = 'double y = sqrt(a * a + b * b);';
const LINES = {
  python: 'y = math.sqrt(a * a + b * b)',
  rust: 'let y = (a * a + b * b).sqrt();',
  java: 'double y = Math.sqrt(a * a + b * b);',
  csharp: 'double y = Math.Sqrt(a * a + b * b);',
  javascript: 'const y = Math.sqrt(a * a + b * b);',
  javascriptreact: 'const y = Math.sqrt(a * a + b * b);',
  typescript: 'const y = Math.sqrt(a * a + b * b);',
  typescriptreact: 'const y = Math.sqrt(a * a + b * b);',
  hpppl: 'Y:=SQRT(A*A+B*B);',
  'hp-ppl': 'Y:=SQRT(A*A+B*B);',
  hpprime: 'Y:=SQRT(A*A+B*B);',
  hpprgm: 'Y:=SQRT(A*A+B*B);',
  go: 'y := math.Sqrt(a*a + b*b)',
  kotlin: 'val y = sqrt(a * a + b * b)',
  swift: 'let y = sqrt(a * a + b * b)',
  scala: 'val y = math.sqrt(a * a + b * b)',
  dart: 'final y = sqrt(a * a + b * b);',
  zig: 'const y = @sqrt(a * a + b * b);',
  julia: 'y = sqrt(a^2 + b^2)',
  matlab: 'y = sqrt(a.^2 + b.^2);',
  octave: 'y = sqrt(a.^2 + b.^2);',
  r: 'y <- sqrt(a^2 + b^2)',
  FortranFreeForm: 'y = sqrt(a**2 + b**2)',
  fortran: 'y = sqrt(a**2 + b**2)',
  fortran90: 'y = sqrt(a**2 + b**2)',
  'fortran-modern': 'y = sqrt(a**2 + b**2)',
  FortranFixedForm: '      Y = SQRT(A**2 + B**2)',
  'fortran_fixed-form': '      Y = SQRT(A**2 + B**2)',
  lua: 'local y = math.sqrt(a * a + b * b)',
  // A scalar type: a product of values of unknown type may be of vectors.
  wgsl: 'let y: f32 = sqrt(a * a + b * b);',
  lean4: 'theorem hyp (a b : ℝ) : √(a * a + b * b) ≥ 0 := by',
  latex: 'The norm is $\\sqrt{a^2 + b^2}$ here.',
  markdown: 'The norm is $\\sqrt{a^2 + b^2}$ here.'
};
function lineFor(languageId) {
  const text = Object.prototype.hasOwnProperty.call(LINES, languageId) ? LINES[languageId] : C_LINE;
  const at = text.toLowerCase().indexOf('sqrt');
  return { text, column: Math.max(0, at) };
}

if (require.main !== module) {
  // scripts/soak.js uses the same line per language.
  module.exports = { LINES, lineFor };
} else if (process.argv[2] === '--child') {
  child(JSON.parse(process.argv[3]));
} else if (process.argv[2] === '--idle-child') {
  idleChild(JSON.parse(process.argv[3]));
} else if (process.argv[2] === '--docs-child') {
  docsChild(JSON.parse(process.argv[3]));
} else {
  main();
}

// ---------------------------------------------------------------- parent
function main() {
  const args = process.argv.slice(2);
  const opt = (name, dflt) => {
    const i = args.indexOf(name);
    return i < 0 ? dflt : args[i + 1];
  };
  const runs = Number(opt('--runs', 11));
  const jsonOut = opt('--json', '');
  if (!Number.isInteger(runs) || runs < 1) fail('--runs must be a positive integer');

  const dist = path.join(ROOT, 'dist');
  const extFile = path.join(dist, 'extension.js');
  if (!fs.existsSync(extFile)) fail('dist/extension.js not found: run `node esbuild.js --production` first');

  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  const languages = pkg.activationEvents
    .filter((e) => e.startsWith('onLanguage:'))
    .map((e) => e.slice('onLanguage:'.length));

  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'mfv-bench-'));
  try {
    fs.copyFileSync(extFile, path.join(work, 'extension.js'));
    const engineFile = path.join(dist, 'engine.js');
    if (fs.existsSync(engineFile)) fs.copyFileSync(engineFile, path.join(work, 'engine.js'));
    const docsFile = path.join(dist, 'docs.js');
    if (fs.existsSync(docsFile)) fs.copyFileSync(docsFile, path.join(work, 'docs.js'));
    const termsFile = path.join(dist, 'terms.js');
    if (fs.existsSync(termsFile)) fs.copyFileSync(termsFile, path.join(work, 'terms.js'));
    const dialectDir = path.join(dist, 'dialects');
    const dialectFiles = fs.existsSync(dialectDir) ? fs.readdirSync(dialectDir) : [];
    if (dialectFiles.length) fs.cpSync(dialectDir, path.join(work, 'dialects'), { recursive: true });
    fs.writeFileSync(
      path.join(work, 'render.js'),
      "exports.renderToDataUri = async () => ({ dataUri: 'data:image/svg+xml;base64,AA==', bytes: 2 });\n"
    );
    fs.writeFileSync(path.join(work, 'warm.js'), 'module.exports = 1;\n');
    // The same files with the real renderer, for the idle-release figures.
    const real = path.join(work, 'real');
    fs.mkdirSync(real);
    for (const f of ['extension.js', 'engine.js', 'warm.js', 'docs.js', 'terms.js']) {
      if (fs.existsSync(path.join(work, f))) fs.copyFileSync(path.join(work, f), path.join(real, f));
    }
    if (dialectFiles.length) fs.cpSync(dialectDir, path.join(real, 'dialects'), { recursive: true });
    fs.copyFileSync(path.join(dist, 'render.js'), path.join(real, 'render.js'));

    const bundle = fs.readFileSync(extFile);
    const engine = fs.existsSync(engineFile) ? fs.readFileSync(engineFile) : Buffer.alloc(0);
    const docsChunk = fs.existsSync(docsFile) ? fs.readFileSync(docsFile) : Buffer.alloc(0);
    const termsChunk = fs.existsSync(termsFile) ? fs.readFileSync(termsFile) : Buffer.alloc(0);
    const dialectBytes = dialectFiles.reduce((n, f) => n + fs.statSync(path.join(dialectDir, f)).size, 0);

    const samples = [];
    for (let r = 0; r < runs; r++) {
      const res = spawnSync(
        process.execPath,
        ['--expose-gc', __filename, '--child', JSON.stringify({ dir: work, languages })],
        { encoding: 'utf8' }
      );
      if (res.status !== 0) fail(`measurement process failed:\n${res.stderr || res.stdout}`);
      samples.push(JSON.parse(res.stdout.trim().split('\n').pop()));
    }

    const idleSamples = [];
    for (let r = 0; r < runs; r++) {
      const res = spawnSync(process.execPath, ['--expose-gc', __filename, '--idle-child', JSON.stringify({ dir: real })], {
        encoding: 'utf8'
      });
      if (res.status !== 0) fail(`idle measurement process failed:\n${res.stderr || res.stdout}`);
      idleSamples.push(JSON.parse(res.stdout.trim().split('\n').pop()));
    }
    if (idleSamples.some((s) => !s.ok)) fail('the idle run did not release, reload and draw as expected');

    const docsSamples = [];
    for (let r = 0; r < runs; r++) {
      const res = spawnSync(process.execPath, ['--expose-gc', __filename, '--docs-child', JSON.stringify({ dir: real })], {
        encoding: 'utf8'
      });
      if (res.status !== 0) fail(`Markdown measurement process failed:\n${res.stderr || res.stdout}`);
      docsSamples.push(JSON.parse(res.stdout.trim().split('\n').pop()));
    }
    if (docsSamples.some((s) => !s.ok)) fail('the Markdown run did not draw, scan and release as expected');

    const first = samples[0];
    if (!first.cppRendered) fail('the C++ hover rendered nothing, so use1 would measure a no-op');
    if (first.termsAfterOthers) fail('dist/terms.js was loaded before any Lean document was hovered');
    if (!first.termsAfterLean) fail('the Lean hover did not load dist/terms.js');

    const stat = (key) => {
      const xs = samples.map((s) => s[key]).sort((a, b) => a - b);
      return { median: xs[Math.floor(xs.length / 2)], min: xs[0], max: xs[xs.length - 1] };
    };
    const idleStat = (pick, from = idleSamples) => {
      const xs = from.map(pick).sort((a, b) => a - b);
      return { median: xs[Math.floor(xs.length / 2)], min: xs[0], max: xs[xs.length - 1] };
    };
    const result = {
      node: process.version,
      runs,
      bundleBytes: bundle.length,
      bundleGzipBytes: zlib.gzipSync(bundle, { level: 9 }).length,
      engineBytes: engine.length,
      engineGzipBytes: engine.length ? zlib.gzipSync(engine, { level: 9 }).length : 0,
      docsBytes: docsChunk.length,
      docsGzipBytes: docsChunk.length ? zlib.gzipSync(docsChunk, { level: 9 }).length : 0,
      docsAfterCode: first.docsAfterCode,
      docsAfterDocs: first.docsAfterDocs,
      termsBytes: termsChunk.length,
      termsGzipBytes: termsChunk.length ? zlib.gzipSync(termsChunk, { level: 9 }).length : 0,
      termsAfterOthers: first.termsAfterOthers,
      termsAfterLean: first.termsAfterLean,
      dialectFiles: dialectFiles.length,
      dialectBytes,
      registrations: first.registrations,
      hovers: `${first.shown}/${first.attempted}`,
      heap: {
        act: stat('act'),
        actSettled: stat('actSettled'),
        use1: stat('use1'),
        use3: stat('use3'),
        useDoc: stat('useDoc'),
        useLean: stat('useLean'),
        all: stat('all')
      },
      real: {
        act: idleStat((s) => s.act),
        real1: idleStat((s) => s.real1),
        released: idleStat((s) => s.released),
        cycles: [0, 1, 2].map((i) => idleStat((s) => s.cycles[i])),
        lastResort: idleStat((s) => s.lastResort),
        coldMs: idleStat((s) => s.coldMs),
        reloadMs: idleStat((s) => s.reloadMs),
        reloadAfterLastResortMs: idleStat((s) => s.reloadAfterLastResortMs),
        hitUs: idleStat((s) => s.hitUs),
        hitUsReleased: idleStat((s) => s.hitUsReleased)
      },
      markdownOnly: {
        act: idleStat((s) => s.act, docsSamples),
        first: idleStat((s) => s.first, docsSamples),
        released: idleStat((s) => s.released, docsSamples),
        coldMs: idleStat((s) => s.coldMs, docsSamples),
        scanMs: idleStat((s) => s.scanMs, docsSamples)
      }
    };

    const kb = (s) => `${(s.median / 1024).toFixed(1)} KB [${(s.min / 1024).toFixed(1)}..${(s.max / 1024).toFixed(1)}]`;
    console.log(`node ${result.node}, ${runs} runs, heap after forced GC, median [min..max]`);
    console.log(`  bundle dist/extension.js   ${result.bundleBytes} B (gzip ${result.bundleGzipBytes} B)`);
    if (result.engineBytes) console.log(`  dist/engine.js (first use) ${result.engineBytes} B (gzip ${result.engineGzipBytes} B)`);
    if (result.docsBytes) console.log(`  dist/docs.js (first document use) ${result.docsBytes} B (gzip ${result.docsGzipBytes} B)`);
    if (result.termsBytes) console.log(`  dist/terms.js (first Lean use) ${result.termsBytes} B (gzip ${result.termsGzipBytes} B)`);
    console.log(
      `  dist/dialects/             ${result.dialectFiles ? `${result.dialectFiles} files, ${result.dialectBytes} B, read on first use` : 'none'}`
    );
    console.log(`stub renderer, ${runs} runs:`);
    console.log(`  hover registrations        ${result.registrations}`);
    console.log(`  heap after activate()      ${kb(result.heap.act)}`);
    console.log(`  heap after activate(), settled ${kb(result.heap.actSettled)}`);
    console.log(`  heap after one C++ hover   ${kb(result.heap.use1)}`);
    console.log(`  heap after C++, Python, Rust hovers ${kb(result.heap.use3)}  (dist/docs.js loaded: ${result.docsAfterCode})`);
    console.log(`  ... then a Markdown and a LaTeX hover ${kb(result.heap.useDoc)}  (dist/docs.js loaded: ${result.docsAfterDocs}, dist/terms.js loaded: ${result.termsAfterOthers})`);
    console.log(`  ... then a Lean hover          ${kb(result.heap.useLean)}  (dist/terms.js loaded: ${result.termsAfterLean})`);
    console.log(`  heap after a hover in every language ${kb(result.heap.all)}  (hovers rendered ${result.hovers})`);
    const ms = (s) => `${s.median.toFixed(1)} ms [${s.min.toFixed(1)}..${s.max.toFixed(1)}]`;
    const us = (s) => `${s.median.toFixed(2)} us [${s.min.toFixed(2)}..${s.max.toFixed(2)}]`;
    const R = result.real;
    console.log(`real renderer, ${runs} runs:`);
    console.log(`  heap after activate()      ${kb(R.act)}`);
    console.log(`  heap after one C++ render  ${kb(R.real1)}`);
    console.log(`  heap after idle release    ${kb(R.released)}`);
    console.log(`  after release, cycles 1-3  ${R.cycles.map(kb).join(' / ')}`);
    console.log(`  after release and a last-resort GC ${kb(R.lastResort)}`);
    console.log(`  first hover, cold          ${ms(R.coldMs)}`);
    console.log(`  first new hover after release ${ms(R.reloadMs)}`);
    console.log(`  the same after a last-resort GC ${ms(R.reloadAfterLastResortMs)}`);
    console.log(`  repeat hover, line 301     ${us(R.hitUs)}`);
    console.log(`  the same after a release   ${us(R.hitUsReleased)}`);
    const M = result.markdownOnly;
    console.log(`Markdown-only session, real renderer, ${runs} runs:`);
    console.log(`  heap after activate()      ${kb(M.act)}`);
    console.log(`  heap after the first formula ${kb(M.first)}`);
    console.log(`  heap after idle release    ${kb(M.released)}`);
    console.log(`  first hover, cold (docs chunk, MathJax, 6,000-line scan, render) ${ms(M.coldMs)}`);
    console.log(`  hover on line 5,990 of 6,000, scan only ${ms(M.scanMs)}`);
    if (jsonOut) fs.writeFileSync(jsonOut, JSON.stringify(result, null, 2) + '\n');
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
}

function fail(message) {
  console.error(`memory-bench: ${message}`);
  process.exit(1);
}

// ---------------------------------------------------------------- child
function child({ dir, languages }) {
  const Module = require('module');
  const disposable = { dispose() {} };
  const sub = () => disposable;
  const hovers = new Map();
  let registrations = 0;
  class Position {
    constructor(line, character) {
      this.line = line;
      this.character = character;
    }
  }
  const vscode = {
    ColorThemeKind: { Light: 1, Dark: 2, HighContrast: 3, HighContrastLight: 4 },
    DecorationRangeBehavior: { OpenOpen: 0, ClosedClosed: 1 },
    Position,
    Range: class {
      constructor(start, end) {
        this.start = start;
        this.end = end;
      }
    },
    MarkdownString: class {
      constructor() {
        this.value = '';
      }
      appendMarkdown(s) {
        this.value += s;
        return this;
      }
      appendCodeblock(s) {
        this.value += s;
        return this;
      }
    },
    Hover: class {
      constructor(contents) {
        this.contents = contents;
      }
    },
    Uri: { parse: (s) => ({ toString: () => s }) },
    workspace: {
      getConfiguration: () => ({ get: (_k, dflt) => dflt, update: () => Promise.resolve() }),
      onDidChangeConfiguration: sub,
      onDidChangeTextDocument: sub
    },
    window: {
      activeColorTheme: { kind: 2 },
      activeTextEditor: undefined,
      visibleTextEditors: [],
      createTextEditorDecorationType: () => disposable,
      createOutputChannel: () => ({ appendLine() {}, append() {}, show() {}, clear() {}, dispose() {} }),
      onDidChangeTextEditorSelection: sub,
      onDidChangeActiveTextEditor: sub,
      onDidChangeVisibleTextEditors: sub,
      onDidChangeTextEditorVisibleRanges: sub,
      onDidChangeActiveColorTheme: sub
    },
    languages: {
      // Accepts one language id or an array selector.
      registerHoverProvider(selector, provider) {
        registrations++;
        for (const s of Array.isArray(selector) ? selector : [selector]) {
          hovers.set(typeof s === 'string' ? s : s.language, provider);
        }
        return disposable;
      }
    },
    commands: { registerCommand: () => disposable }
  };
  const origLoad = Module._load;
  Module._load = function (request) {
    if (request === 'vscode') return vscode;
    return origLoad.apply(this, arguments);
  };

  // Warm the CommonJS loader with a throwaway module from the same
  // directory, so its first-use allocations are not billed to the bundle.
  require(path.join(dir, 'warm.js'));

  const token = { isCancellationRequested: false };
  let shown = 0;
  let attempted = 0;
  const hover = async (languageId) => {
    attempted++;
    const provider = hovers.get(languageId);
    if (!provider) return false;
    const { text, column } = lineFor(languageId);
    const doc = {
      languageId,
      lineCount: 1,
      version: 1,
      lineAt: () => ({ text, range: { start: new Position(0, 0), end: new Position(0, text.length) } })
    };
    const h = await provider.provideHover(doc, new Position(0, column), token);
    if (h) shown++;
    return !!h;
  };
  const gc = (n) => {
    for (let i = 0; i < n; i++) global.gc();
  };

  (async () => {
    // A dozen GCs before the baseline so start-up garbage is not in it.
    gc(12);
    const base = process.memoryUsage().heapUsed;
    const at = () => process.memoryUsage().heapUsed - base;

    const ext = require(path.join(dir, 'extension.js'));
    const ctx = { subscriptions: [] };
    ext.activate(ctx);
    gc(4);
    const act = at();
    // V8 flushes bytecode a function has not run for 6 major GCs.
    gc(12);
    const actSettled = at();
    const cppRendered = await hover('cpp');
    gc(4);
    const use1 = at();
    await hover('python');
    await hover('rust');
    gc(4);
    const use3 = at();
    const docsLoaded = () => Object.keys(require.cache).some((f) => path.basename(f) === 'docs.js');
    const docsAfterCode = docsLoaded();
    await hover('markdown');
    await hover('latex');
    gc(4);
    const useDoc = at();
    const docsAfterDocs = docsLoaded();
    const termsLoaded = () => Object.keys(require.cache).some((f) => path.basename(f) === 'terms.js');
    const termsAfterOthers = termsLoaded();
    await hover('lean4');
    gc(4);
    const useLean = at();
    const termsAfterLean = termsLoaded();
    for (const l of languages) await hover(l);
    gc(4);
    const all = at();
    console.log(
      JSON.stringify({ act, actSettled, use1, use3, useDoc, docsAfterCode, docsAfterDocs, useLean, termsAfterOthers, termsAfterLean, all, cppRendered, shown, attempted, registrations, keep: !!ext && !!ctx })
    );
  })().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}

// ---------------------------------------------------------- idle children
/**
 * A stub `vscode` whose minutes-long release timer is held to be run by
 * hand, for the processes that load the real renderer.
 */
function idleHost(dir) {
  const Module = require('module');
  const disposable = { dispose() {} };
  const sub = () => disposable;
  let hoverProvider;
  class Position {
    constructor(line, character) {
      this.line = line;
      this.character = character;
    }
  }
  const vscode = {
    ColorThemeKind: { Light: 1, Dark: 2, HighContrast: 3, HighContrastLight: 4 },
    DecorationRangeBehavior: { OpenOpen: 0, ClosedClosed: 1 },
    Position,
    Range: class {},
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
    Uri: { parse: (s) => s },
    workspace: {
      getConfiguration: () => ({ get: (_k, dflt) => dflt }),
      onDidChangeConfiguration: sub,
      onDidChangeTextDocument: sub
    },
    window: {
      activeColorTheme: { kind: 2 },
      visibleTextEditors: [],
      createTextEditorDecorationType: () => disposable,
      createOutputChannel: () => ({ appendLine() {}, show() {}, dispose() {} }),
      onDidChangeTextEditorSelection: sub,
      onDidChangeActiveTextEditor: sub,
      onDidChangeVisibleTextEditors: sub,
      onDidChangeTextEditorVisibleRanges: sub,
      onDidChangeActiveColorTheme: sub
    },
    languages: {
      registerHoverProvider(_selector, provider) {
        hoverProvider = provider;
        return disposable;
      }
    },
    commands: { registerCommand: () => disposable }
  };
  const origLoad = Module._load;
  Module._load = function (request) {
    if (request === 'vscode') return vscode;
    return origLoad.apply(this, arguments);
  };
  // The release timer is minutes long: hold it here and run it by hand.
  const idleTimers = [];
  const realSetTimeout = global.setTimeout;
  global.setTimeout = function (fn, ms, ...rest) {
    if (ms < 60 * 1000) return realSetTimeout(fn, ms, ...rest);
    const handle = { fn, unref: () => handle, ref: () => handle };
    idleTimers.push(handle);
    return handle;
  };
  const renderFile = path.join(dir, 'render.js');
  const release = () => {
    for (let n = 0; n < 3 && idleTimers.length > 0 && require.cache[renderFile]; n++) idleTimers.shift().fn();
    return !require.cache[renderFile];
  };
  return { hover: () => hoverProvider, release, renderFile };
}

function idleChild({ dir }) {
  const host = idleHost(dir);
  const renderFile = host.renderFile;
  const release = host.release;

  require(path.join(dir, 'warm.js'));
  const token = { isCancellationRequested: false };
  const lines = [];
  for (let i = 0; i < 400; i++) lines.push(i % 3 ? `    double y${i} = a * b + sin(x${i}) / pow(r, 2);` : `    // note ${i}`);
  const doc = {
    languageId: 'cpp',
    version: 1,
    lineCount: lines.length,
    lineAt: (n) => ({ text: lines[typeof n === 'number' ? n : n.line] })
  };
  const Position = class {
    constructor(line, character) {
      this.line = line;
      this.character = character;
    }
  };
  const hover = async (line) => {
    const h = await host.hover().provideHover(doc, new Position(line, 20), token);
    return !!h && /base64,/.test(h.contents.value);
  };
  const gc = (n) => {
    for (let i = 0; i < n; i++) global.gc();
  };
  const hitUs = async (line) => {
    const batches = [];
    for (let b = 0; b < 20; b++) {
      const t = process.hrtime.bigint();
      for (let i = 0; i < 1000; i++) await host.hover().provideHover(doc, new Position(line, 20), token);
      batches.push(Number(process.hrtime.bigint() - t) / 1000 / 1000);
    }
    batches.sort((x, y) => x - y);
    return batches[10];
  };

  (async () => {
    gc(12);
    const base = process.memoryUsage().heapUsed;
    const at = () => process.memoryUsage().heapUsed - base;
    const ext = require(path.join(dir, 'extension.js'));
    ext.activate({ subscriptions: [] });
    gc(4);
    const act = at();
    let t = performance.now();
    let ok = await hover(301);
    const coldMs = performance.now() - t;
    gc(12);
    const real1 = at();
    const hit = await hitUs(301);
    ok = release() && ok;
    gc(12);
    const released = at();
    const hitReleased = await hitUs(301);
    ok = ok && !require.cache[renderFile];
    t = performance.now();
    ok = (await hover(302)) && ok;
    const reloadMs = performance.now() - t;
    const cycles = [];
    for (let c = 0; c < 3; c++) {
      ok = release() && ok;
      gc(12);
      cycles.push(at());
      ok = (await hover(304 + 3 * c)) && ok;
    }
    // Last, so it disturbs nothing above: a release followed by the GC V8
    // runs under memory pressure, which also empties its compilation cache,
    // and the cost of a reload once that has happened.
    ok = release() && ok;
    gc(4);
    global.gc({ type: 'major', execution: 'sync', flavor: 'last-resort' });
    const lastResort = at();
    t = performance.now();
    ok = (await hover(316)) && ok;
    const reloadAfterLastResortMs = performance.now() - t;
    console.log(
      JSON.stringify({ act, real1, released, cycles, lastResort, coldMs, reloadMs, reloadAfterLastResortMs, hitUs: hit, hitUsReleased: hitReleased, ok })
    );
  })().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}

// ---------------------------------------------------------- Markdown child
/**
 * A session that opens only a Markdown file, with the real renderer: what
 * the first formula costs, what a hover on a 6,000-line document costs, and
 * what the idle release gives back.
 */
function docsChild({ dir }) {
  const host = idleHost(dir);
  require(path.join(dir, 'warm.js'));
  const token = { isCancellationRequested: false };
  const lines = [];
  for (let i = 0; i < 6000; i++) {
    if (i % 10 === 9) lines.push('');
    else if (i % 20 === 4) lines.push(`$$ E_{${i}} = \\sum_{k=1}^{n} a_k x^{k} $$`);
    else lines.push(`Line ${i} of prose with $x_{${i}}^2 + y$ inline and a \`code $span$\` too.`);
  }
  const doc = {
    languageId: 'markdown',
    uri: { scheme: 'file' },
    version: 1,
    lineCount: lines.length,
    lineAt: (n) => ({ text: lines[typeof n === 'number' ? n : n.line] })
  };
  const Position = class {
    constructor(line, character) {
      this.line = line;
      this.character = character;
    }
  };
  const hover = async (line, character) => {
    const h = await host.hover().provideHover(doc, new Position(line, character), token);
    return !!h && /base64,/.test(h.contents.value);
  };
  const gc = (n) => {
    for (let i = 0; i < n; i++) global.gc();
  };
  const docsFile = path.join(dir, 'docs.js');
  (async () => {
    gc(12);
    const base = process.memoryUsage().heapUsed;
    const at = () => process.memoryUsage().heapUsed - base;
    const ext = require(path.join(dir, 'extension.js'));
    ext.activate({ subscriptions: [] });
    gc(4);
    const act = at();
    let t = performance.now();
    let ok = await hover(5997, 26);
    const coldMs = performance.now() - t;
    gc(12);
    const first = at();
    // Scan cost alone: hovers on prose at the bottom, each at a new position
    // (no cached answer), nothing to draw.
    const scans = [];
    for (let i = 0; i < 21; i++) {
      t = performance.now();
      ok = !(await hover(5990 + (i % 8), 2 + i)) && ok;
      scans.push(performance.now() - t);
    }
    scans.sort((x, y) => x - y);
    ok = host.release() && !require.cache[docsFile] && ok;
    gc(12);
    const released = at();
    console.log(JSON.stringify({ act, coldMs, first, scanMs: scans[10], released, ok }));
  })().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
