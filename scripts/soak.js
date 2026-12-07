#!/usr/bin/env node
'use strict';

// A simulated day of use, in rounds, to find memory that grows with use and
// memory that stays held after use.
//
//   nice -n 19 npm run soak            (production build, then this script)
//   nice -n 19 node --expose-gc scripts/soak.js [options]
//
// The default, 5 runs of each variant, takes 7 to 8 minutes on the machine
// it was written on; --runs 1 takes about 90 s.
//
// Options:
//   --runs N          processes per variant, numbers are the median (5)
//   --rounds N        rounds of ordinary use (200)
//   --idle-rounds N   rounds of the variant with idle gaps (192; the tables
//                     of slow formulas are full by round 64)
//   --only day|idle   run one variant
//   --plain           load dist/ itself: no cache or table counts
//   --disable         mathViewer.enable off: what the harness alone does
//   --inject-leak N   the harness keeps N more bytes each round (a check
//                     that the script fails on growth)
//   --json FILE       write the samples and the summary
//
// What a round replays, with the unit tests' vscode stand-in
// (test/unit/fake-vscode.ts) and the real renderer, never real VS Code:
//   - a code document in one language (lines generated from the one line per
//     language of scripts/memory-bench.js), and one of the formula lines of
//     test/dialects.test.js for another language, each with names numbered
//     by round so that every round brings new formulas;
//   - a Markdown or a LaTeX document of inline and display math, with
//     formulas that stop at the renderer's time limits (see below), one
//     large matrix, and in some rounds several;
//   - a Lean document of 32 new statements;
//   - one of the files test/math_test.* kept open all day, scrolled and
//     edited;
//   - hovers on the formula lines, inline previews, scrolls, cursor moves,
//     edits, a split with two visible editors, switching and closing;
//   - in a cycle of 16 rounds: a colour theme change, four settings changes,
//     two changes of markdown.math.macros, two notebooks, a formula that runs
//     into the 250 ms limit (nested \xrightarrow, 20 deep) and two matrices
//     that take longer than the 20 ms short try.
// The variant with idle gaps closes everything after each round and moves a
// fake clock on by eleven minutes, so the idle release runs; no real waiting.
//
// Formulas that stop at the time limits: a real one takes 250 ms each time,
// so the thousands needed to fill the tables of slow formulas are simulated.
// A display formula holding \mathrm{simslow} is answered by the renderer
// wrapper below with the renderer's own time-limit error, at once, full try
// or short try; one holding \mathrm{simmid} gets the short-try error on a
// short try and is drawn by the real renderer on a full one. The extension's
// code paths and tables are the same as for real ones.
//
// After each round: 20 ms of real time for V8's background compiler (see
// still() below), forced GCs, then heap used, external and array buffers,
// live handles (process.getActiveResourcesInfo()) and the fake clock's
// pending timers, child processes, listeners and objects not disposed on the
// stand-in, the extension's files in require.cache, closed editors still
// reachable, and the entries of every cache and table the extension keeps.
// For those counts the extension, engine and term chunk are built again from
// src/ with the production options into out/soak/ext/, with one line each
// that hands the tables to this script; docs.js, render.js and the syntax
// files are copied from dist/. --plain runs dist/ itself.
//
// Per measure: the first, median and last value, and the slope per round by
// least squares over the second half of the run (whole cycles of 16 rounds,
// with an offset per round of the cycle, so the cycle's own pattern does not
// count as growth). The exit code is 1 when a measure grows faster than its
// threshold, when a capped table goes over its cap, or when the end checks
// fail. The heap is judged in two parts, because V8 goes on compiling more
// of the code with its optimizing tiers for the first few hundred rounds.
// The thresholds per round, from two sets of 5 runs of each variant:
//   - the heap outside V8's code spaces, 2 KB: the most any run grew was
//     1.32 KB (with idle gaps, while the render cache's weight still rose
//     1.04 KB a round under its cap; ordinary use 0.37 to 0.44 KB, the
//     script alone with the extension off 0.10 KB), and --inject-leak 4096
//     shows as 4.45 KB;
//   - V8's code spaces, 8 KB: 4.42 to 4.54 KB in ordinary use, where it
//     levels off (one run of 400 rounds: 3.9, 2.5 and 0.6 KB a round over
//     rounds 97-192, 193-288 and 289-400), 0.86 KB with the extension off;
//   - external memory, array buffers and the render cache's weight, 1 KB;
//   - every count, 0.02 (one more every 50 rounds).
//
// For looking into a finding: SOAK_DEBUG=1 prints the children's stderr,
// SOAK_NODE_FLAGS passes V8 flags to them, SOAK_NO_MINIFY=1 builds the
// copy unminified, SOAK_SNAPSHOT=FILE writes a heap snapshot the first time
// a released module is still reachable, and SOAK_SNAPSHOT_AT=104,200 with
// SOAK_SNAPSHOT_DIR=DIR writes one after each of those rounds.
//
// What it cannot see: the real extension host (Electron's V8 and its own
// memory), webviews, and the Windows-only paths. Those are measured in the
// Windows Sandbox.

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const v8 = require('v8');

const ROOT = path.resolve(__dirname, '..');
const DIST = path.join(ROOT, 'dist');
const SOAK_DIR = path.join(ROOT, 'out', 'soak');
const EXT_DIR = path.join(SOAK_DIR, 'ext');
const HOST_DIR = path.join(SOAK_DIR, 'host');
const HOOK = "Symbol.for('mathFormulaViewer.soak')";

/** The day's cycle, in rounds; the slope's window is a whole number of them. */
const CYCLE = 16;

/** The renderer's messages for a render stopped at its full limit and on a short try (src/render.ts). */
const FULL_STOP = 'render exceeded time budget';
const SHORT_STOP = 'render exceeded the short time limit';

/**
 * Each measure: its label, its growth threshold per round, and the cap of a
 * table (a table at its cap is judged by its cap, not its slope).
 */
const MEASURES = [
  ['heap', 'heap used (bytes, from baseline)', null],
  ['heapData', '  of it outside the code spaces', 2048],
  ['heapCode', "  of it V8's code spaces", 8192],
  ['external', 'external (bytes, from baseline)', 1024],
  ['arrayBuffers', 'array buffers (bytes, from baseline)', 1024],
  ['resources', 'active handles (getActiveResourcesInfo)', 0.02],
  ['fakeTimers', 'timers pending (fake clock)', 0.02],
  ['children', 'child processes alive', 0.02],
  ['listeners', 'listeners on the stand-in, not disposed', 0.02],
  ['objects', 'decoration types and channels, not disposed', 0.02],
  ['requireCache', "extension's files in require.cache", 0.02],
  ['closedAlive', 'closed editors still reachable', 0.02],
  ['releasedAlive', 'released modules still reachable', 0.02],
  ['render', 'render cache entries', 0.02, 192],
  ['renderBytes', 'render cache weight (bytes)', 1024, 2 * 1024 * 1024],
  ['latex', 'LaTeX cache entries', 0.02, 2048],
  ['hover', 'hover cache entries', 0.02, 512],
  ['scan', 'screen cache entries', 0.02, 32],
  ['strikes', 'time-limit strikes', 0.02, 512],
  ['shortStops', 'short-try stops', 0.02, 512],
  ['faults', 'faults reported', 0.02, 64],
  ['term', 'Lean statement cache entries', 0.02, 512],
  ['dialects', 'syntax tables loaded', 0.02]
];
/** Per-round counts of work done, to show the rounds did what they say. */
const WORK = [
  'hovers', 'hoversDrawn', 'renders', 'drawn', 'simFull', 'simShort', 'realFull', 'realShort', 'paints',
  'loadsRender', 'loadsEngine', 'loadsDocs', 'loadsTerms', 'releases'
];
/** Measures in bytes. */
const BYTES = new Set(['heap', 'heapData', 'heapCode', 'external', 'arrayBuffers', 'renderBytes']);
/** Tables the instrumented build exposes; --plain has none of them. */
const TABLES = new Set(['render', 'renderBytes', 'latex', 'hover', 'scan', 'strikes', 'shortStops', 'faults', 'term', 'dialects']);

if (process.argv[2] === '--child') {
  child(JSON.parse(process.argv[3])).catch((err) => {
    console.error(err && err.stack ? err.stack : err);
    process.exit(1);
  });
} else {
  main().catch((err) => {
    console.error(`soak: ${err && err.stack ? err.stack : err}`);
    process.exit(1);
  });
}

// ================================================================ parent

async function main() {
  const args = process.argv.slice(2);
  const opt = (name, dflt) => {
    const i = args.indexOf(name);
    return i < 0 ? dflt : args[i + 1];
  };
  const flag = (name) => args.includes(name);
  const runs = Number(opt('--runs', 5));
  const rounds = Number(opt('--rounds', 200));
  const idleRounds = Number(opt('--idle-rounds', 192));
  const only = opt('--only', '');
  const plain = flag('--plain');
  const disable = flag('--disable');
  const injectLeak = Number(opt('--inject-leak', 0));
  const jsonOut = opt('--json', '');
  for (const [name, n] of [['--runs', runs], ['--rounds', rounds], ['--idle-rounds', idleRounds]]) {
    if (!Number.isInteger(n) || n < 1) throw new Error(`${name} must be a positive integer`);
  }
  if (rounds < 2 * CYCLE) throw new Error(`--rounds must be at least ${2 * CYCLE}`);
  if (!Number.isInteger(injectLeak) || injectLeak < 0) throw new Error('--inject-leak takes a number of bytes');
  if (only && only !== 'day' && only !== 'idle') throw new Error('--only takes day or idle');
  if (process.env.SOAK_SNAPSHOT_AT && !process.env.SOAK_SNAPSHOT_DIR) throw new Error('SOAK_SNAPSHOT_AT needs SOAK_SNAPSHOT_DIR');
  if (!fs.existsSync(path.join(DIST, 'extension.js'))) throw new Error('dist/extension.js not found: run `node esbuild.js --production` first');

  await prepare(plain);
  const extDir = plain ? DIST : EXT_DIR;
  const started = Date.now();
  const variants = [];
  if (only !== 'idle') variants.push({ mode: 'day', rounds });
  if (only !== 'day') variants.push({ mode: 'idle', rounds: idleRounds });

  const summary = { node: process.version, platform: `${process.platform} ${process.arch}`, plain, disable, injectLeak, runs, variants: {} };
  let failed = false;
  for (const variant of variants) {
    const results = [];
    for (let run = 0; run < runs; run++) {
      const t = Date.now();
      const res = spawnSync(
        process.execPath,
        ['--expose-gc', ...(process.env.SOAK_NODE_FLAGS ? process.env.SOAK_NODE_FLAGS.split(' ') : []), __filename, '--child', JSON.stringify({ ...variant, extDir, hostDir: HOST_DIR, plain, disable, injectLeak })],
        { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }
      );
      if (res.status !== 0) throw new Error(`${variant.mode} run ${run + 1} failed:\n${(res.stderr || res.stdout || '').slice(-4000)}`);
      if (process.env.SOAK_DEBUG && res.stderr) process.stderr.write(res.stderr);
      const out = JSON.parse(res.stdout.trim().split('\n').pop());
      results.push(out);
      process.stderr.write(`soak: ${variant.mode} run ${run + 1}/${runs}, ${variant.rounds} rounds, ${((Date.now() - t) / 1000).toFixed(1)} s\n`);
    }
    const report = summarize(variant, results, plain);
    summary.variants[variant.mode] = report;
    failed = printReport(variant, report) || failed;
  }
  console.log(`\nsoak: ${((Date.now() - started) / 1000).toFixed(0)} s in all, node ${process.version}, ${process.platform} ${process.arch}${plain ? ', dist/ (--plain)' : ', out/soak/ext/'}`);
  if (jsonOut) fs.writeFileSync(jsonOut, JSON.stringify(summary, null, 2) + '\n');
  if (failed) {
    console.log('soak: FAILED (see above)');
    process.exit(1);
  }
  console.log('soak: every measure flat or at its cap, end checks passed');
}

/** Build the instrumented copy, bundle the stand-in, and write the day's data. */
async function prepare(plain) {
  const esbuild = require('esbuild');
  fs.rmSync(SOAK_DIR, { recursive: true, force: true });
  fs.mkdirSync(HOST_DIR, { recursive: true });

  // The stand-in goes in a folder of its own: it writes a stub render.js
  // beside itself, which must never be the renderer measured.
  await esbuild.build({
    entryPoints: [path.join(ROOT, 'test', 'unit', 'fake-vscode.ts')],
    outfile: path.join(HOST_DIR, 'fake-vscode.js'),
    bundle: true,
    platform: 'node',
    format: 'cjs',
    logLevel: 'error'
  });
  fs.writeFileSync(path.join(HOST_DIR, 'day.json'), JSON.stringify(dayData()));
  if (plain) return;

  fs.mkdirSync(EXT_DIR, { recursive: true });
  const { extensionConfig, engineConfig, termsConfig } = require('../esbuild.js');
  const manifest = {};
  const dialectDir = path.join(DIST, 'dialects');
  for (const file of fs.readdirSync(dialectDir)) {
    const dialect = JSON.parse(fs.readFileSync(path.join(dialectDir, file), 'utf8'));
    for (const language of dialect.languages) manifest[language] = dialect.id;
  }
  const define = { MFV_JSON_DIALECTS: 'true', DIALECT_MANIFEST: JSON.stringify(manifest) };
  // esbuild.js reads --production from its own command line; this is the
  // production build of the same entry points.
  const production = { minify: !process.env.SOAK_NO_MINIFY, sourcemap: false, absWorkingDir: ROOT, plugins: [instrument()], logLevel: 'error' };
  await esbuild.build({ ...extensionConfig, ...production, outfile: path.join(EXT_DIR, 'extension.js'), define });
  await esbuild.build({ ...engineConfig, ...production, outfile: path.join(EXT_DIR, 'engine.js'), define });
  await esbuild.build({ ...termsConfig, ...production, outfile: path.join(EXT_DIR, 'terms.js') });
  for (const file of ['docs.js', 'render.js']) fs.copyFileSync(path.join(DIST, file), path.join(EXT_DIR, file));
  fs.cpSync(dialectDir, path.join(EXT_DIR, 'dialects'), { recursive: true });
}

/**
 * The esbuild plugin that hands the extension's tables to this script: the
 * result caches and the fault set of src/extension.ts, the syntax tables of
 * src/dialects/index.ts and the statement cache of src/terms/index.ts. The
 * last two go with the engine at an idle release, so the script holds them
 * only through a WeakRef. A source that no longer has what is looked for
 * fails the build.
 */
function instrument() {
  const hook = `(globalThis as any)[${HOOK}]`;
  return {
    name: 'soak-tables',
    setup(build) {
      build.onLoad({ filter: /[\\/]src[\\/](extension|terms[\\/]index|dialects[\\/]index)\.ts$/ }, (args) => {
        const rel = path.relative(ROOT, args.path).split(path.sep).join('/');
        let text = fs.readFileSync(args.path, 'utf8');
        const after = (anchor, add) => {
          if (text.split(anchor).length !== 2) throw new Error(`soak: ${rel} has no single ${JSON.stringify(anchor)}; update scripts/soak.js`);
          text = text.replace(anchor, `${anchor}\n${add}`);
        };
        if (rel === 'src/extension.ts') {
          const names = ['renderCache', 'latexCache', 'hoverCache', 'scanCache', 'timeLimitStrikes', 'shortStops', 'reportedFaults'];
          for (const name of names) {
            if (!new RegExp(`^const ${name} = new `, 'm').test(text)) throw new Error(`soak: ${rel} has no table ${name}; update scripts/soak.js`);
          }
          const found = text.match(/^const \w+ = new LruCache\b/gm) || [];
          if (found.length !== 6) throw new Error(`soak: ${rel} has ${found.length} LruCaches, the soak counts 6; update scripts/soak.js`);
          text += `\n;${hook}?.extension?.({ ${names.join(', ')} });\n`;
        } else if (rel === 'src/dialects/index.ts') {
          after('const loaded = new Map<string, Dialect | null>();', `;${hook}?.dialects?.(loaded);`);
        } else {
          after('const cache = new Map<string, string>();', `;${hook}?.term?.(cache);`);
        }
        return { contents: text, loader: 'ts' };
      });
    }
  };
}

/**
 * The day's text, all of it generic: the one line per language of
 * scripts/memory-bench.js, the formula and non-formula lines of
 * test/dialects.test.js, and the test/math_test.* files.
 */
function dayData() {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  const languages = pkg.activationEvents.filter((e) => e.startsWith('onLanguage:')).map((e) => e.slice('onLanguage:'.length));
  const { lineFor } = require('./memory-bench.js');
  const base = {};
  for (const id of languages) if (id !== 'latex' && id !== 'markdown') base[id] = lineFor(id).text;

  // line('label', 'language', 'source', ...) and silent('label', 'language', 'source')
  const source = fs.readFileSync(path.join(ROOT, 'test', 'dialects.test.js'), 'utf8');
  const str = "'((?:[^'\\\\\\n]|\\\\.)*)'";
  const call = new RegExp(`^\\s*(line|silent)\\(\\s*${str},\\s*${str},\\s*${str}`, 'gm');
  const testLines = {};
  const silentLines = {};
  for (const m of source.matchAll(call)) {
    const into = m[1] === 'line' ? testLines : silentLines;
    (into[unescapeJs(m[3])] ??= []).push(unescapeJs(m[4]));
  }
  const fixtures = [
    ['math_test.cpp', 'cpp'],
    ['math_test.cs', 'csharp'],
    ['math_test.java', 'java'],
    ['math_test.js', 'javascript'],
    ['math_test.rs', 'rust'],
    ['math_test.hpprgm', 'hpprgm']
  ].map(([file, languageId]) => ({ languageId, lines: fs.readFileSync(path.join(ROOT, 'test', file), 'utf8').replace(/\r\n/g, '\n').split('\n') }));
  return { languages, base, testLines, silentLines, fixtures };
}

/** The value of a single-quoted JavaScript string literal's body. */
function unescapeJs(s) {
  const named = { n: '\n', t: '\t', r: '\r', b: '\b', f: '\f', v: '\v', 0: '\0' };
  return s.replace(/\\(u\{[0-9a-fA-F]+\}|u[0-9a-fA-F]{4}|x[0-9a-fA-F]{2}|[\s\S])/g, (_, e) => {
    if (e[0] === 'u' && e.length > 1) return String.fromCodePoint(parseInt(e[1] === '{' ? e.slice(2, -1) : e.slice(1), 16));
    if (e[0] === 'x' && e.length === 3) return String.fromCharCode(parseInt(e.slice(1), 16));
    return Object.prototype.hasOwnProperty.call(named, e) ? named[e] : e;
  });
}

// ---------------------------------------------------------------- statistics

const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  const n = s.length;
  return n === 0 ? NaN : n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2;
};

/**
 * Least-squares slope per round over the second half of `ys`, in whole
 * cycles of `cycle` rounds, with an offset for each round of the cycle: a
 * pattern that repeats every cycle (a theme change that empties the render
 * cache, a burst of matrices) adds nothing to it, and growth does.
 */
function slopeOf(ys, cycle) {
  const n = ys.length;
  const span = cycle > 1 ? Math.floor(n / 2 / cycle) * cycle : Math.floor(n / 2);
  const from = n - span;
  if (span < 2) return 0;
  const phases = cycle > 1 && span >= 2 * cycle ? cycle : 1;
  const tMean = new Float64Array(phases);
  const yMean = new Float64Array(phases);
  const count = new Float64Array(phases);
  for (let i = from; i < n; i++) {
    const p = i % phases;
    tMean[p] += i;
    yMean[p] += ys[i];
    count[p]++;
  }
  for (let p = 0; p < phases; p++) {
    tMean[p] /= count[p];
    yMean[p] /= count[p];
  }
  let sxy = 0;
  let sxx = 0;
  for (let i = from; i < n; i++) {
    const p = i % phases;
    sxy += (i - tMean[p]) * (ys[i] - yMean[p]);
    sxx += (i - tMean[p]) ** 2;
  }
  return sxx ? sxy / sxx : 0;
}

function summarize(variant, results, plain) {
  // Both variants open the same documents on the 16-round cycle.
  const cycle = CYCLE;
  const measures = {};
  for (const [key, label, threshold, cap] of MEASURES) {
    if (plain && TABLES.has(key)) continue;
    if (variant.mode === 'day' && key === 'releasedAlive') continue;
    const per = results.map((r) => {
      const ys = r.samples[key];
      return { first: ys[0], median: median(ys), last: ys[ys.length - 1], max: Math.max(...ys), slope: slopeOf(ys, cycle), reachedAt: cap ? ys.findIndex((y) => atCap(key, y, cap)) : -1 };
    });
    const m = {
      label,
      threshold,
      cap,
      first: median(per.map((p) => p.first)),
      median: median(per.map((p) => p.median)),
      last: median(per.map((p) => p.last)),
      slope: median(per.map((p) => p.slope)),
      slopes: per.map((p) => p.slope),
      max: Math.max(...per.map((p) => p.max)),
      reachedAt: cap ? per.map((p) => p.reachedAt) : undefined
    };
    m.over = cap !== undefined && m.max > cap;
    m.grows = threshold !== null && m.slope > threshold;
    measures[key] = m;
  }
  const work = {};
  for (const key of WORK) {
    work[key] = median(results.map((r) => r.work[key].reduce((a, b) => a + b, 0)));
  }
  const points = {};
  for (const key of Object.keys(results[0].points)) points[key] = median(results.map((r) => r.points[key]));
  const checks = {};
  for (const key of Object.keys(results[0].checks)) checks[key] = results.every((r) => r.checks[key]);
  const neverDrawn = results[0].neverDrawn.filter((id) => results.every((r) => r.neverDrawn.includes(id)));
  const ms = median(results.map((r) => r.ms));
  return { mode: variant.mode, rounds: variant.rounds, cycle, measures, work, points, checks, neverDrawn, ms, samples: results.map((r) => r.samples) };
}

/**
 * A table at its cap. The render cache's weight evicts down to under 2 MB,
 * so it is at its cap within one large formula of it (a 2,800-character
 * matrix weighs about 213 KB).
 */
function atCap(key, v, cap) {
  if (cap === undefined) return false;
  return key === 'renderBytes' ? v >= cap - 256 * 1024 : v >= cap;
}

function fmt(key, v) {
  if (v === undefined || Number.isNaN(v)) return '-';
  if (BYTES.has(key)) {
    return Math.abs(v) >= 1024 * 1024 ? `${(v / 1024 / 1024).toFixed(2)} MB` : `${(v / 1024).toFixed(1)} KB`;
  }
  return Number.isInteger(v) ? String(v) : v.toFixed(1);
}

function fmtSlope(key, v) {
  if (BYTES.has(key)) return `${v >= 0 ? '+' : ''}${(v / 1024).toFixed(2)} KB`;
  return `${v >= 0 ? '+' : ''}${v.toFixed(3)}`;
}

/** Print one variant's table, work and checks; true when something failed. */
function printReport(variant, report) {
  let failed = false;
  const title = variant.mode === 'day' ? `ordinary use, ${variant.rounds} rounds` : `idle gaps, ${variant.rounds} rounds, release after each`;
  console.log(`\n== ${title}; median of ${report.samples.length} runs (${(report.ms / 1000).toFixed(1)} s each)`);
  console.log(`   slope per round: least squares over rounds ${report.rounds - (report.cycle > 1 ? Math.floor(report.rounds / 2 / report.cycle) * report.cycle : Math.floor(report.rounds / 2)) + 1}-${report.rounds}${report.cycle > 1 ? `, an offset per round of the ${report.cycle}-round cycle` : ''}`);
  const rows = [['measure', 'first', 'median', 'last', 'slope/round', 'verdict']];
  for (const [key, m] of Object.entries(report.measures)) {
    let verdict;
    // Flat: under a quarter of a KB, or one more every 200 rounds.
    const flat = Math.abs(m.slope) < (BYTES.has(key) ? 256 : 0.005);
    const trend = flat ? 'flat' : `${m.slope > 0 ? 'grows' : 'shrinks'} by ${fmtSlope(key, Math.abs(m.slope)).slice(1)} per round`;
    if (m.threshold === null) verdict = `${trend} (judged in its two parts)`;
    else if (m.over) verdict = `OVER ITS CAP ${fmt(key, m.cap)} (max ${fmt(key, m.max)})`;
    else if (atCap(key, m.max, m.cap)) {
      const at = m.reachedAt.filter((r) => r >= 0);
      verdict = `at its cap ${fmt(key, m.cap)}, never over${at.length ? ` (reached in round ${median(at) + 1})` : ''}`;
    } else if (m.grows) verdict = `GROWS by ${fmtSlope(key, m.slope)} per round, over its threshold ${fmtSlope(key, m.threshold).slice(1)}`;
    else if (!flat) verdict = `${trend}, under its threshold ${fmtSlope(key, m.threshold).slice(1)}`;
    else verdict = m.cap !== undefined ? `flat, under its cap ${fmt(key, m.cap)} (max ${fmt(key, m.max)})` : 'flat';
    // A capped table that went over is a failure; growth up to the cap is not.
    if (m.over || (m.grows && !atCap(key, m.max, m.cap))) failed = true;
    rows.push([m.label, fmt(key, m.first), fmt(key, m.median), fmt(key, m.last), fmtSlope(key, m.slope), verdict]);
  }
  printTable(rows);
  const w = report.work;
  console.log(
    `   work in all (median run): ${w.hovers} hovers (${w.hoversDrawn} drawn), ${w.renders} renders (${w.drawn} drawn), ` +
      `${w.realFull} real and ${w.simFull} simulated stops at 250 ms, ${w.realShort} real and ${w.simShort} simulated at 20 ms, ` +
      `${w.paints} paints; loads: renderer ${w.loadsRender}, engine ${w.loadsEngine}, documents ${w.loadsDocs}, Lean ${w.loadsTerms}; idle releases ${w.releases}`
  );
  if (report.neverDrawn.length) console.log(`   language ids never drawn: ${report.neverDrawn.join(', ')}`);
  const p = report.points;
  const kb = (v) => (v === undefined ? '-' : fmt('heap', v));
  console.log(`   heap after activation ${kb(p.act)}; after the first hover (MathJax) ${kb(p.firstHover)}; round 1 with everything open ${kb(p.openFirst)}`);
  if (variant.mode === 'idle') {
    console.log(`   after everything is closed and the idle delays have passed: round 1 ${kb(p.firstRound)}, last round ${kb(p.lastRound)}`);
    console.log(`   held after the release, above activation: round 1 ${kb(p.firstRound - p.act)}, median ${kb(report.measures.heap.median - p.act)}, last round ${kb(p.lastRound - p.act)}`);
  } else {
    console.log(`   after round 1, all closed ${kb(p.firstRound)}; after the last round ${kb(p.lastRound)}`);
  }
  console.log(`   the run closed and its idle delays passed: ${kb(p.closedIdle)} (above activation ${kb(p.closedIdle - p.act)})`);
  console.log(
    `   of what is held: ` +
      (p.cachesHeld !== undefined ? `the result caches ${kb(p.cachesHeld)} (freed by emptying them), ` : '') +
      `V8's compilation cache ${kb(p.compiledHeld)} (forced GCs leave it, a last-resort GC frees it); left above activation ${kb(p.afterLastResort - p.act)}, of it V8's code spaces ${kb(p.codeLeft)}`
  );
  const bad = Object.entries(report.checks).filter(([, ok]) => !ok).map(([k]) => k);
  console.log(`   end checks: ${bad.length ? `FAILED: ${bad.join('; ')}` : Object.keys(report.checks).join('; ') + ': all passed'}`);
  if (bad.length) failed = true;
  return failed;
}

function printTable(rows) {
  const widths = rows[0].map((_, c) => Math.max(...rows.map((r) => String(r[c]).length)));
  for (const [i, r] of rows.entries()) {
    console.log('   ' + r.map((cell, c) => (c === 0 || c === r.length - 1 ? String(cell).padEnd(widths[c]) : String(cell).padStart(widths[c]))).join('  '));
    if (i === 0) console.log('   ' + widths.map((w) => '-'.repeat(w)).join('  '));
  }
}

// ================================================================ child

async function child(opts) {
  const Module = require('module');
  if (typeof global.gc !== 'function') throw new Error('run with node --expose-gc');
  const clock = installClock();

  // What the instrumented build hands over.
  const tables = { ext: undefined, term: undefined, dialects: undefined };
  globalThis[Symbol.for('mathFormulaViewer.soak')] = {
    extension(t) {
      tables.ext = t;
    },
    term(map) {
      tables.term = new WeakRef(map);
    },
    dialects(map) {
      tables.dialects = new WeakRef(map);
    }
  };

  // The unit tests' stand-in, with every registration counted.
  const fake = require(path.join(opts.hostDir, 'fake-vscode.js'));
  const { vscode, Position, Range, fire, changeSettings, makeEditor } = fake;
  const live = { listeners: 0, objects: 0 };
  const counted = (kind, disposable) => {
    live[kind]++;
    let done = false;
    const dispose = disposable.dispose;
    disposable.dispose = function () {
      if (!done) {
        done = true;
        live[kind]--;
      }
      return dispose && dispose.apply(this, arguments);
    };
    return disposable;
  };
  const wrap = (obj, name, kind) => {
    const f = obj[name];
    obj[name] = (...a) => counted(kind, f(...a));
  };
  for (const name of Object.keys(vscode.window)) if (name.startsWith('onDid')) wrap(vscode.window, name, 'listeners');
  for (const name of Object.keys(vscode.workspace)) if (name.startsWith('onDid')) wrap(vscode.workspace, name, 'listeners');
  wrap(vscode.languages, 'registerHoverProvider', 'listeners');
  wrap(vscode.commands, 'registerCommand', 'listeners');
  wrap(vscode.window, 'createTextEditorDecorationType', 'objects');
  wrap(vscode.window, 'createOutputChannel', 'objects');

  // The modules the extension loads on demand: counted, held only weakly,
  // and the renderer wrapped on every load (see the header).
  const extDir = fs.realpathSync(opts.extDir);
  const ON_DEMAND = { './render.js': 'Render', './engine': 'Engine', './docs': 'Docs', './terms': 'Terms' };
  const loads = { Render: 0, Engine: 0, Docs: 0, Terms: 0 };
  // No WeakRef here: deref() keeps its target alive until the current job
  // ends, so the check would hold what it checks. A WeakSet tells a new
  // load, and a FinalizationRegistry counts what is collected.
  const seen = new WeakSet();
  let loadedNow = [];
  const pendingRelease = { count: 0, names: new Map() };
  const collected = new FinalizationRegistry((token) => {
    if (token.released) {
      pendingRelease.count--;
      pendingRelease.names.set(token.name, (pendingRelease.names.get(token.name) || 1) - 1);
    }
    token.collected = true;
  });
  const work = Object.fromEntries(WORK.map((k) => [k, 0]));
  const origLoad = Module._load;
  Module._load = function (request, parent) {
    const exports = origLoad.apply(this, arguments);
    const name = ON_DEMAND[request];
    if (name && parent && parent.filename && path.dirname(parent.filename) === extDir) {
      if (!seen.has(exports)) {
        seen.add(exports);
        loads[name]++;
        const token = { name, released: false, collected: false };
        collected.register(exports, token);
        loadedNow.push(token);
      }
      if (name === 'Render') return wrapRenderer(exports, work);
    }
    return exports;
  };

  const day = JSON.parse(fs.readFileSync(path.join(opts.hostDir, 'day.json'), 'utf8'));
  const codeLanguages = day.languages.filter((id) => id !== 'latex' && id !== 'markdown');
  const testLanguages = Object.keys(day.testLines).filter((id) => codeLanguages.includes(id)).sort();
  const drawnIn = new Set();
  const token = { isCancellationRequested: false };

  // Samples, allocated before the baseline.
  const N = opts.rounds;
  const samples = Object.fromEntries(MEASURES.map(([k]) => [k, new Float64Array(N)]));
  const perRound = Object.fromEntries(WORK.map((k) => [k, new Float64Array(N)]));
  const leak = [];
  let closedRefs = [];

  // Editors kept open all day.
  const fixtures = day.fixtures.map((f) => {
    const editor = soakEditor(f.lines.slice(), f.languageId);
    return { editor, original: f.lines };
  });

  function soakEditor(lines, languageId, scheme = 'file') {
    const editor = makeEditor(lines, languageId, scheme);
    editor.lines = lines;
    // The stand-in keeps every paint; an editor open all day keeps the last.
    const paint = editor.setDecorations;
    editor.setDecorations = (type, decorations) => {
      paint(type, decorations);
      work.paints++;
      if (editor.decorations.length > 1) editor.decorations.splice(0, editor.decorations.length - 1);
    };
    return editor;
  }

  const gc = (n) => {
    for (let i = 0; i < n; i++) global.gc();
  };
  const settle = () => clock.settle(5000);

  // Settings: one of four in each quarter of the cycle, all generic.
  const VARIANTS = [
    { inlinePreview: true, inlineScope: 'visibleRange', debounceMs: 120 },
    { inlinePreview: true, inlineScope: 'cursorLine', debounceMs: 60, previewInComments: true },
    { inlinePreview: false, debounceMs: 120 },
    { inlinePreview: true, inlineScope: 'visibleRange', debounceMs: 250, maxInlineFormulas: 200, maxExpressionLength: 2000 }
  ];
  let viewer = VARIANTS[0];
  let markdown = {};
  const applySettings = (section) => changeSettings({ ...viewer, ...markdown, ...(opts.disable ? { enable: false } : {}) }, section);
  applySettings();

  // V8's code and trusted spaces hold compiled code and what goes with it
  // (deoptimization data, relocation info), which grows as V8 optimizes more
  // functions; the other spaces hold the data.
  const codeSpaces = () => {
    let n = 0;
    for (const sp of v8.getHeapSpaceStatistics()) if (/code|trusted/.test(sp.space_name)) n += sp.space_used_size;
    return n;
  };
  codeSpaces();

  // ---- the baseline, then activation
  await clock.settle(0);
  gc(12);
  const base = process.memoryUsage();
  const baseCode = codeSpaces();
  const heapNow = () => process.memoryUsage().heapUsed - base.heapUsed;
  // The fake clock passes an idle gap in no real time, so a function V8 began
  // optimizing on a background thread during the round may still be waiting
  // to be installed, and until then the job holds what it read, the modules
  // just released among them (about 6 MB). In VS Code the release comes
  // after minutes of quiet, when no such job is left. So the script gives the
  // compiler a moment of real time and a turn before it measures.
  const pause = new Int32Array(new SharedArrayBuffer(4));
  async function still() {
    await clock.settle(0);
    Atomics.wait(pause, 0, 0, 20);
    await clock.settle(0);
    gc(4);
  }
  const ext = require(path.join(extDir, 'extension.js'));
  const context = { subscriptions: [] };
  ext.activate(context);
  await settle();
  await still();
  const points = { act: heapNow() };
  if (!opts.plain && !tables.ext) throw new Error('the instrumented extension did not hand over its tables');

  async function hover(editor, line, character) {
    work.hovers++;
    const h = await fake.registered.hover.provideHover(editor.document, new Position(line, character), token);
    const value = h && h.contents && h.contents.value;
    if (typeof value === 'string' && value.includes('base64,')) {
      work.hoversDrawn++;
      drawnIn.add(editor.document.languageId);
      return value;
    }
    return undefined;
  }

  // The first hover must be drawn by MathJax, not by the stand-in's stub.
  {
    const probe = soakEditor(['    double y0 = sqrt(a0 * a0 + b0 * b0);'], 'cpp');
    const value = await hover(probe, 0, 18);
    const svg = value ? Buffer.from(value.slice(value.indexOf('base64,') + 7, value.lastIndexOf(')')), 'base64').toString('utf8') : '';
    if (!svg.startsWith('<svg') || globalThis.__rendererLoads !== undefined) {
      if (!opts.disable) throw new Error('the first hover was not drawn by the real renderer');
    }
    await settle();
    await still();
    points.firstHover = heapNow();
  }

  const show = async (visible, active) => {
    vscode.window.visibleTextEditors = visible;
    fire('visibleEditors', visible);
    vscode.window.activeTextEditor = active;
    fire('active', active);
    await settle();
  };
  const scroll = async (editor, top, height = 40) => {
    const last = Math.max(0, Math.min(editor.lines.length - 1, top + height - 1));
    editor.visibleRanges = [new Range(new Position(Math.min(top, last), 0), new Position(last, 0))];
    fire('visible', { textEditor: editor, visibleRanges: editor.visibleRanges });
    await settle();
  };
  const moveCursor = async (editor, line, character) => {
    editor.selection = { active: new Position(line, character) };
    fire('selection', { textEditor: editor });
    await settle();
  };
  const edit = async (editor, line, text) => {
    editor.lines[line] = text;
    editor.document.version++;
    fire('document', { document: editor.document, contentChanges: [] });
    await settle();
  };
  const close = (...editors) => {
    for (const e of editors) closedRefs.push(new WeakRef(e));
  };
  /** Hover every line that holds a formula, at a column inside it. */
  const hoverAll = async (editor, column) => {
    for (let i = 0; i < editor.lines.length; i++) {
      const text = editor.lines[i];
      if (text.trim() === '') continue;
      await hover(editor, i, column(text));
    }
  };
  const codeColumn = (text) => {
    const eq = text.search(/[=~]/);
    return Math.min(text.length - 1, eq >= 0 ? eq + 2 : Math.floor(text.length / 2));
  };
  const mathColumn = (text) => {
    const at = text.search(/\$|\\\[|\\begin/);
    return Math.min(text.length - 1, at < 0 ? 0 : at + 3);
  };

  /** One round of use; `k` makes its formulas new. */
  async function round(r) {
    const phase = r % CYCLE;
    const k = r + 1;
    const events = opts.mode === 'day';
    if (events && phase === 0) {
      vscode.window.activeColorTheme = { kind: vscode.window.activeColorTheme.kind === 2 ? 1 : 2 };
      fire('theme', vscode.window.activeColorTheme);
      await settle();
    }
    if (events && phase % 4 === 2) {
      viewer = VARIANTS[(phase - 2) / 4];
      applySettings('mathViewer');
      await settle();
    }
    if (events && phase % 8 === 4) {
      markdown = phase === 4 ? { 'math.macros': { '\\RR': '\\mathbb{R}', '\\vv': 'v_{1}' } } : {};
      applySettings('markdown.math');
      await settle();
    }

    // A: generated lines in one language, B: test lines in another.
    const a = soakEditor(codeDocument(codeLanguages[r % codeLanguages.length], k), codeLanguages[r % codeLanguages.length]);
    const bLanguage = testLanguages[r % testLanguages.length];
    const b = soakEditor(testDocument(bLanguage, k, Math.floor(r / testLanguages.length)), bLanguage);
    const docLanguage = r % 2 ? 'latex' : 'markdown';
    const c = soakEditor(mathDocument(docLanguage, k, events ? phase : -1), docLanguage);
    const lean = soakEditor(leanDocument(k), 'lean4');

    await show([a, c], a);
    await scroll(a, 0);
    await hoverAll(a, codeColumn);
    await moveCursor(a, 2, 6);
    await moveCursor(a, 4, 6);
    await edit(a, 2, distinct(a.lines[2], `${k}e`));
    await scroll(a, 6);

    await show([a, c], c);
    await scroll(c, 0);
    await hoverAll(c, mathColumn);
    await moveCursor(c, 1, 3);
    await scroll(c, 10);
    await edit(c, 1, `Edited line with $u_{${k}} + v_{${k}}$ in it.`);
    await scroll(c, 0);

    close(a);
    await show([c, b], b);
    await scroll(b, 0);
    await hoverAll(b, codeColumn);
    await moveCursor(b, 1, 4);

    close(c);
    await show([b, lean], lean);
    await scroll(lean, 0, 80);
    await hoverAll(lean, (text) => Math.min(text.length - 1, Math.max(0, text.indexOf(':') + 2)));
    await scroll(lean, 20, 40);

    if (events && phase % 8 === 5) {
      // A notebook of three Markdown cells; in one cycle a cell defines a command.
      const cells = [0, 1, 2].map((j) =>
        soakEditor(
          j === 0 && phase === 13
            ? [`\\newcommand{\\w}{w_{${k}}}`, `$$ \\w + ${j} $$`]
            : [`Cell ${j} of round ${k}.`, `$$ c_{${k}} = \\frac{${j} + x_{${k}}}{2} $$`, `and $d_{${k}}^{${j}}$ inline.`],
          'markdown',
          'vscode-notebook-cell'
        )
      );
      fake.setNotebook(cells.map((e) => e.document));
      for (const cell of cells) await hoverAll(cell, mathColumn);
      await show([cells[1]], cells[1]);
      await scroll(cells[1], 0);
      vscode.workspace.notebookDocuments = [];
      close(...cells);
    }

    // A file open all day: scrolled, edited (the edit replaces a line, so the
    // file stays the same size), and hovered.
    const f = fixtures[r % fixtures.length];
    close(b, lean);
    await show([f.editor], f.editor);
    const rows = f.editor.lines.length;
    await scroll(f.editor, (r * 7) % Math.max(1, rows - 20));
    const target = 1 + ((r * 5) % Math.max(1, rows - 2));
    await edit(f.editor, target, distinct(f.original[target], `${k}f`));
    for (let i = 0; i < 3; i++) {
      const line = (target + i) % rows;
      if (f.editor.lines[line].trim()) await hover(f.editor, line, codeColumn(f.editor.lines[line]));
    }

    if (r === 0) {
      // The first round, everything still open.
      await still();
      points.openFirst = heapNow();
    }
    // Everything closed: no editor on screen.
    await show([], undefined);
    // A flat string of that many bytes ('x'.repeat() would share its halves).
    if (opts.injectLeak) leak.push(Buffer.alloc(opts.injectLeak, 97 + (r % 26)).toString('latin1'));
  }

  /** Measure after forced GCs; `i` is the round. */
  async function measure(i) {
    await still();
    // Finalization callbacks run as tasks of their own, after the GC.
    await clock.settle(0);
    // On a busy machine the compiler may need longer; a module that is
    // really held stays through all of these.
    for (let t = 0; t < 10 && pendingRelease.count; t++) {
      measure.retries++;
      await still();
      await clock.settle(0);
    }
    const m = process.memoryUsage();
    samples.heap[i] = m.heapUsed - base.heapUsed;
    samples.heapCode[i] = codeSpaces() - baseCode;
    samples.heapData[i] = samples.heap[i] - samples.heapCode[i];
    samples.external[i] = m.external - base.external;
    samples.arrayBuffers[i] = m.arrayBuffers - base.arrayBuffers;
    const resources = process.getActiveResourcesInfo();
    samples.resources[i] = resources.length;
    samples.children[i] = resources.filter((r) => r === 'ProcessWrap').length;
    samples.fakeTimers[i] = clock.pending;
    samples.listeners[i] = live.listeners;
    samples.objects[i] = live.objects;
    samples.requireCache[i] = Object.keys(require.cache).filter((f) => path.dirname(f) === extDir).length;
    samples.releasedAlive[i] = pendingRelease.count;
    if (process.env.SOAK_SNAPSHOT_AT && process.env.SOAK_SNAPSHOT_AT.split(',').map(Number).includes(i + 1)) {
      process.stderr.write(`snapshot: ${require('v8').writeHeapSnapshot(path.join(process.env.SOAK_SNAPSHOT_DIR, `round-${i + 1}.heapsnapshot`))}\n`);
    }
    if (process.env.SOAK_SNAPSHOT && pendingRelease.count && !measure.snap) {
      measure.snap = true;
      await clock.settle(0);
      process.stderr.write(`snapshot: ${require('v8').writeHeapSnapshot(process.env.SOAK_SNAPSHOT)}\n`);
    }
    if (process.env.SOAK_DEBUG && pendingRelease.count) {
      process.stderr.write(`round ${i + 1}: released and still reachable: ${[...pendingRelease.names].filter(([, n]) => n > 0).map(([k, n]) => `${k} ${n}`).join(', ')}\n`);
    }
    closedRefs = closedRefs.filter((ref) => ref.deref() !== undefined);
    samples.closedAlive[i] = closedRefs.length;
    if (tables.ext) {
      const t = tables.ext;
      samples.render[i] = t.renderCache.size;
      // Summed here from what is stored, not taken from the cache's own count.
      let bytes = 0;
      for (const [key, entry] of t.renderCache.map) bytes += entry.v ? entry.v.length : key.length;
      if (bytes !== t.renderCache.stats.bytes) throw new Error(`render cache counts ${t.renderCache.stats.bytes} bytes, holds ${bytes}`);
      samples.renderBytes[i] = bytes;
      samples.latex[i] = t.latexCache.size;
      samples.hover[i] = t.hoverCache.size;
      samples.scan[i] = t.scanCache.size;
      samples.strikes[i] = t.timeLimitStrikes.size;
      samples.shortStops[i] = t.shortStops.size;
      samples.faults[i] = t.reportedFaults.size;
      const term = tables.term && tables.term.deref();
      samples.term[i] = term ? term.size : 0;
      const dialects = tables.dialects && tables.dialects.deref();
      samples.dialects[i] = dialects ? dialects.size : 0;
    }
    for (const key of WORK) {
      const now = key.startsWith('loads') ? loads[key.slice(5)] : work[key];
      perRound[key][i] = now - (measure.last[key] || 0);
      measure.last[key] = now;
    }
  }
  measure.last = {};
  measure.retries = 0;

  const released = () => !Object.keys(require.cache).some((f) => path.dirname(f) === extDir && path.basename(f) !== 'extension.js');
  /** Eleven idle minutes: the release check fires twice, the second time it releases. */
  async function idleGap() {
    await clock.advance(11 * 60 * 1000);
    if (!released()) throw new Error(`not released after the idle gap: ${Object.keys(require.cache).filter((f) => path.dirname(f) === extDir).map((f) => path.basename(f)).join(', ')}`);
    work.releases++;
    for (const token of loadedNow) {
      if (token.collected) continue;
      token.released = true;
      pendingRelease.count++;
      pendingRelease.names.set(token.name, (pendingRelease.names.get(token.name) || 0) + 1);
    }
    loadedNow = [];
  }

  // ---- the rounds
  const t0 = Date.now();
  for (let r = 0; r < N; r++) {
    await round(r);
    if (opts.mode === 'idle') {
      await idleGap();
    } else {
      // Twenty seconds of reading: the release check fires now and then, and
      // finds the engine in use.
      await clock.advance(20 * 1000);
    }
    await measure(r);
  }
  const ms = Date.now() - t0;
  points.firstRound = samples.heap[0];
  points.lastRound = samples.heap[N - 1];

  // The day closed: the idle delays pass (in the idle variant, once more).
  await idleGap();
  await still();
  const closedIdle = heapNow();
  points.closedIdle = closedIdle;
  // What the held memory is: empty the result caches (instrumented build
  // only), then a last-resort GC. The latter also empties V8's compilation
  // cache, which keeps the compiled code of released modules; the gc()
  // calls here do not take it (it stays through any number of them), and
  // with --no-compilation-cache it is not there. With the extension off the
  // last-resort GC frees about 0.5 MB too: the script's own.
  let afterCaches = closedIdle;
  if (tables.ext) {
    for (const t of Object.values(tables.ext)) t.clear();
    await still();
    afterCaches = heapNow();
    points.cachesHeld = closedIdle - afterCaches;
  }
  global.gc({ type: 'major', execution: 'sync', flavor: 'last-resort' });
  gc(2);
  points.afterLastResort = heapNow();
  points.compiledHeld = afterCaches - points.afterLastResort;
  points.codeLeft = codeSpaces() - baseCode;

  // Deactivation, and VS Code disposing what the extension registered.
  ext.deactivate();
  for (const d of context.subscriptions) d.dispose();
  await still();
  const checks = {
    'listeners all disposed after deactivation': live.listeners === 0,
    'decoration types and channels all disposed after deactivation': live.objects === 0,
    'no timer left after deactivation': clock.pending === 0,
    'no child process': !process.getActiveResourcesInfo().includes('ProcessWrap'),
    'modules released at every idle gap and collected': samples.releasedAlive.every((n) => n === 0) && pendingRelease.count === 0,
    'every round hovered and drew': Array.from(perRound.hoversDrawn).every((n) => n > 0) || !!opts.disable,
    'simulated stops at both limits in every round': opts.disable || (Array.from(perRound.simFull).every((n) => n > 0) && Array.from(perRound.simShort).filter((n) => n > 0).length >= N / 2),
    'real stops at the 250 ms limit': opts.disable || opts.mode === 'idle' || work.realFull > 0
  };
  const neverDrawn = day.languages.filter((id) => !drawnIn.has(id));
  if (process.env.SOAK_DEBUG) process.stderr.write(`measures that waited longer for V8: ${measure.retries}\n`);
  const out = {
    samples: Object.fromEntries(Object.entries(samples).map(([k, v]) => [k, Array.from(v)])),
    work: Object.fromEntries(Object.entries(perRound).map(([k, v]) => [k, Array.from(v)])),
    points,
    checks,
    neverDrawn,
    ms,
    leakKept: leak.length
  };
  process.stdout.write(JSON.stringify(out) + '\n');

  // ------------------------------------------------------------ documents

  /** `text` with one of its names numbered `k`, so that it is a new formula. */
  function distinct(text, k) {
    for (const name of ['y', 'x', 'a', 'b', 'z', 'r', 't', 'u', 'v', 'w', 'p', 'q', 's', 'c', 'd', 'f', 'g', 'h', 'm', 'n', 'Y', 'X', 'A', 'B', 'Z', 'R', 'T']) {
      const re = new RegExp(`(?<![\\w.$@\\\\'])${name}(?![\\w$('])`, 'g');
      if (re.test(text)) return text.replace(new RegExp(re.source, 'g'), `${name}${String(k).replace(/\D/g, '')}`);
    }
    return text;
  }

  function codeDocument(languageId, k) {
    const line = day.base[languageId];
    const filler = day.silentLines[languageId] || [];
    const lines = [];
    for (let j = 0; j < 10; j++) {
      lines.push(distinct(line, `${k}0${j}`));
      if (j % 3 === 2) lines.push(filler.length ? filler[(k + j) % filler.length] : '');
      if (j % 4 === 3) lines.push('');
    }
    return lines;
  }

  function testDocument(languageId, k, turn) {
    const all = day.testLines[languageId];
    const lines = [];
    for (let j = 0; j < Math.min(12, all.length); j++) {
      lines.push(distinct(all[(turn * 12 + j) % all.length], `${k}1${j}`));
      if (j % 4 === 3) lines.push('');
    }
    return lines;
  }

  function mathDocument(languageId, k, phase) {
    const display = (tex) => (languageId === 'markdown' ? `$$ ${tex} $$` : `\\[ ${tex} \\]`);
    const lines = [];
    if (phase === 9) lines.push(display(arrows(20, `r${k}`)));
    for (let j = 0; j < 8; j++) {
      lines.push(display(`\\mathrm{simslow} + s_{${k}}^{${j}}`));
      if (j === 0 && phase === 11) for (let m = 0; m < 2; m++) lines.push(display(matrix(`q${k}${m}`, 2800)));
    }
    for (let j = 0; j < 4; j++) lines.push(`Line ${j} with $x_{${k}}^{${j}} + y$ inline.`);
    for (let j = 0; j < 12; j++) lines.push(display(`\\mathrm{simmid} \\cdot m_{${k}} + ${j}`));
    for (let j = 0; j < 4; j++) {
      lines.push(
        languageId === 'markdown'
          ? display(`E_{${k}} = \\sum_{j=1}^{${j + 2}} a_j x^{j}`)
          : `\\begin{equation} E_{${k}} = \\sum_{j=1}^{${j + 2}} a_j x^{j} \\end{equation}`
      );
    }
    const matrices = phase === 7 ? 6 : 1;
    for (let m = 0; m < matrices; m++) lines.push(display(matrix(`${k}${m}`, 1400)));
    if (languageId === 'markdown') lines.push('Uses $\\RR$ and $\\vv$ when the settings define them.');
    return lines;
  }

  function leanDocument(k) {
    const lines = [];
    for (let j = 0; j < 32; j++) {
      const n = k * 100 + j;
      switch (j % 4) {
        case 0:
          lines.push(`theorem sq${n} (x : ℝ) : x ^ 2 + ${n} = ${n} + x ^ 2 := by`);
          break;
        case 1:
          lines.push(`theorem ab${n} (a b : ℝ) : |a - b| ≤ |a| + |b| + ${n} := by`);
          break;
        case 2:
          lines.push(`theorem half${n} (m : ℕ) : m / ${j + 2} ≤ m + ${n} := by`);
          break;
        default:
          lines.push(`theorem sum${n} (f : ℕ → ℝ) (m : ℕ) : ∑ i ∈ Finset.range m, f i + ${n} = ${n} := by`);
      }
      lines.push('  simp');
    }
    return lines;
  }
}

/** A display matrix of about `size` characters (test/freeze.js). */
function matrix(k, size) {
  const row = Array(14).fill(`x_{${k}}`).join('&');
  let body = '\\begin{matrix}' + Array(200).fill(row).join('\\\\') + '\\end{matrix}';
  while (body.length > size) body = body.replace(/\\\\[^\\]*\\end/, '\\end');
  return body;
}

/** `\xrightarrow` nested `n` deep around `inner` (test/freeze.js): stopped at 250 ms. */
function arrows(n, inner) {
  return n === 0 ? inner : `\\xrightarrow{${arrows(n - 1, inner)}}`;
}

/**
 * The real renderer, with the simulated slow formulas of the header answered
 * at once with its own messages. Made on every load, so an idle release drops
 * it with the module.
 */
function wrapRenderer(real, work) {
  return {
    async renderToDataUri(latex, color, options) {
      work.renders++;
      const quick = !!(options && options.quick);
      if (latex.includes('\\mathrm{simslow}') || (quick && latex.includes('\\mathrm{simmid}'))) {
        if (quick) work.simShort++;
        else work.simFull++;
        throw new Error(quick ? SHORT_STOP : FULL_STOP);
      }
      try {
        const result = await real.renderToDataUri(latex, color, options);
        work.drawn++;
        return result;
      } catch (err) {
        if (err && err.message === FULL_STOP) work.realFull++;
        if (err && err.message === SHORT_STOP) work.realShort++;
        throw err;
      }
    }
  };
}

/**
 * A fake clock for setTimeout and setInterval: nothing waits, and `advance`
 * runs each timer at its due time, in order, letting the work it starts run
 * to the end (immediates are counted, so the wait is exact).
 */
function installClock() {
  const realSetImmediate = global.setImmediate;
  const realClearImmediate = global.clearImmediate;
  const timers = new Map();
  const immediates = new Set();
  let now = 0;
  let order = 0;
  let nextId = 1;
  class FakeTimer {
    constructor(id) {
      this.id = id;
    }
    ref() {
      return this;
    }
    unref() {
      return this;
    }
    hasRef() {
      return false;
    }
    refresh() {
      const t = timers.get(this.id);
      if (t) {
        t.due = now + t.ms;
        t.order = ++order;
      }
      return this;
    }
    [Symbol.toPrimitive]() {
      return this.id;
    }
  }
  const add = (fn, ms, args, repeat) => {
    if (typeof fn !== 'function') throw new TypeError('the callback must be a function');
    const delay = Math.max(0, Number(ms) || 0);
    const id = nextId++;
    timers.set(id, { due: now + delay, order: ++order, fn, args, ms: delay, repeat });
    return new FakeTimer(id);
  };
  const clear = (handle) => {
    if (handle !== undefined && handle !== null) timers.delete(typeof handle === 'object' ? handle.id : Number(handle));
  };
  global.setTimeout = (fn, ms, ...args) => add(fn, ms, args, false);
  global.setInterval = (fn, ms, ...args) => add(fn, ms, args, true);
  global.clearTimeout = clear;
  global.clearInterval = clear;
  global.setImmediate = (fn, ...args) => {
    const handle = realSetImmediate(() => {
      immediates.delete(handle);
      fn(...args);
    });
    immediates.add(handle);
    return handle;
  };
  global.clearImmediate = (handle) => {
    immediates.delete(handle);
    realClearImmediate(handle);
  };
  const turn = () => new Promise((resolve) => realSetImmediate(resolve));
  async function drain() {
    let quiet = 0;
    while (quiet < 2) {
      await turn();
      quiet = immediates.size === 0 ? quiet + 1 : 0;
    }
  }
  async function runUntil(limit) {
    await drain();
    for (;;) {
      let next;
      for (const [id, t] of timers) {
        if (t.due <= limit && (!next || t.due < next.t.due || (t.due === next.t.due && t.order < next.t.order))) next = { id, t };
      }
      if (!next) break;
      now = Math.max(now, next.t.due);
      if (next.t.repeat) {
        next.t.due = now + Math.max(1, next.t.ms);
        next.t.order = ++order;
      } else {
        timers.delete(next.id);
      }
      next.t.fn(...next.t.args);
      await drain();
    }
  }
  return {
    get pending() {
      return timers.size;
    },
    /** Run the timers due within `horizon` ms, and what they start. */
    settle: (horizon) => runUntil(now + horizon),
    /** Let `ms` pass. */
    async advance(ms) {
      const target = now + ms;
      await runUntil(target);
      now = Math.max(now, target);
    }
  };
}
