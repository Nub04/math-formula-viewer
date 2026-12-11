#!/usr/bin/env node
'use strict';

// Fuzz of the document path: the LaTeX and Markdown scanner in
// dist/docs.js, and what dist/render.js does with its output.
//
//   node test/fuzz-docs.js            quick run, part of `npm test`
//   node test/fuzz-docs.js --long     more documents and larger inputs
//
// Each part runs in its own child process with a kill timeout, because a
// scan that hangs cannot be caught from inside the process that runs it.
//
//   scale   input families built to defeat a linear scan (backtick runs of
//           many lengths, unclosed openers on every line, escapes, ...), at
//           n and 4n characters: the time must grow about linearly.
//   random  seeded random documents from TeX and Markdown pieces: no call
//           may take long, every formula must be bounded and free of
//           commands that change renderer state, and everything the real
//           renderer draws must be inert.
//   leak    formulas of the kind code produces must render identically
//           before and after every fuzzed document formula; scanning other
//           documents first must not change a document's result.

const path = require('path');
const { spawnSync } = require('child_process');

const DIST = path.join(__dirname, '..', 'dist');
const LONG = process.argv.includes('--long');

// ---------------------------------------------------------------- parent
if (process.argv[2] !== '--child') {
  const parts = [
    ['scale', LONG ? 200_000 : 40_000],
    ['random', LONG ? 3000 : 300],
    ['leak', LONG ? 1500 : 200]
  ];
  let failed = false;
  for (const [part, size] of parts) {
    const started = Date.now();
    const run = spawnSync(process.execPath, [__filename, '--child', part, String(size), '20251204'], {
      encoding: 'utf8',
      timeout: LONG ? 600_000 : 120_000,
      killSignal: 'SIGKILL'
    });
    process.stdout.write(run.stdout || '');
    process.stderr.write(run.stderr || '');
    if (run.signal || run.status !== 0) {
      console.log(`  FAIL ${part}: ${run.signal ? `killed by ${run.signal} after ${Date.now() - started} ms (a hang)` : `exit ${run.status}`}`);
      failed = true;
    }
  }
  console.log(failed ? '\nfuzz docs: FAILED' : '\nfuzz docs: all parts passed');
  process.exit(failed ? 1 : 0);
}

// ---------------------------------------------------------------- child
const [, , , part, sizeArg, seedArg] = process.argv;
const size = Number(sizeArg);
const tex = require(path.join(DIST, 'docs.js'));

let failures = 0;
function check(name, cond, detail) {
  if (cond) {
    console.log(`  ok   ${name}`);
  } else {
    failures++;
    console.log(`  FAIL ${name}${detail ? ` :: ${detail}` : ''}`);
  }
}

/** A small seeded generator (mulberry32), so a failure can be replayed. */
function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function doc(text) {
  const lines = text.split('\n');
  return { lineCount: lines.length, lineAt: (n) => ({ text: lines[n] ?? '' }) };
}

/** Milliseconds for the calls a hover and a redraw at the end of `text` make. */
function timeScan(kind, text) {
  const d = doc(text);
  const last = d.lineCount - 1;
  const started = process.hrtime.bigint();
  tex.formulasIn(d, kind, Math.max(0, last - 60), last);
  tex.formulaAt(d, kind, last, 0);
  tex.formulaAt(d, kind, Math.floor(last / 2), 3);
  return Number(process.hrtime.bigint() - started) / 1e6;
}

/** Repeat `unit` to about `chars` characters. */
const fill = (unit, chars) => unit.repeat(Math.max(1, Math.ceil(chars / unit.length)));

const FAMILIES = {
  // Code spans: runs of every length in one paragraph, none closed.
  'markdown: backtick runs of many lengths': (n) => {
    let out = '';
    for (let len = 1; out.length < n; len++) out += '`'.repeat(len) + ' a ';
    return out;
  },
  'markdown: $ after word characters': (n) => fill('a$b ', n),
  'markdown: escaped dollars after an opener': (n) => '$' + fill('\\$', n),
  'markdown: $$ openers in one paragraph': (n) => fill('$$a ', n),
  'markdown: $$ block openers with a later close': (n) => fill('$$ a\n', n) + '$$\n',
  'markdown: unclosed inline HTML comments': (n) => fill('<!-- a ', n) + ' $x$',
  'markdown: fence openers': (n) => fill('```\na\n', n),
  'markdown: one huge line of dollars': (n) => fill('$ ', n),
  'markdown: unclosed inline math on every line': (n) => fill('text $a\n', n),
  'markdown: unclosed link destinations': (n) => fill('](a $x ', n),
  'markdown: link destinations with an unclosed <': (n) => fill('](<a ', n) + ')',
  'markdown: tags with unclosed quoted attributes': (n) => fill('<a x="<a y=\'b ', n),
  'markdown: tags without a closer': (n) => fill('<a b c=d ', n),
  'markdown: unclosed autolinks and instructions': (n) => fill('<http:a <?b <![CDATA[ ', n),
  'markdown: bare URL schemes': (n) => fill('a://b $x$ ', n),
  'markdown: opening tags before every dollar': (n) => fill('<span class="a">$x$ ', n),
  'markdown: settings-free definitions in every block': (n) => fill('$$\\newcommand{\\a}{\\b\\b}\\newcommand{\\b}{xy}\\a$$\n\n', n),
  // A body of 500 #1 repeats its argument (or its default) far past the
  // 4,000-character cap: each such formula took about 1.2 s (0.5 s) before
  // expansion stopped at the cap.
  'markdown: a macro repeating a long argument in every formula': (n) =>
    `$\\newcommand{\\x}[1]{${'#1'.repeat(500)}}$\n\n` + fill(`$\\x{${'a'.repeat(2900)}}$ `, n),
  'markdown: a macro repeating its default in every formula': (n) =>
    `$\\newcommand{\\x}[1][${'a'.repeat(1000)}]{${'#1'.repeat(500)}}$\n\n` + fill('$\\x$ ', n),
  'latex: \\verb on one long line': (n) => fill('\\verb|a| ', n),
  'latex: unclosed \\verb in one paragraph': (n) => fill('\\verb!a ', n),
  'latex: unclosed $ in one paragraph': (n) => fill('$a ', n),
  'latex: unclosed \\begin{equation} on every line': (n) => fill('\\begin{equation} a\n', n),
  'latex: deep braces in math': (n) => '$' + '{'.repeat(n) + '$',
  'latex: comment lines': (n) => fill('% $a$ \\verb|x\n', n),
  'latex: many definitions': (n) => {
    let out = '';
    for (let i = 0; out.length < n; i++) out += `\\newcommand{\\m${i.toString(36).replace(/[0-9]/g, (d) => 'ghijklmnop'[d])}}{x}\n`;
    return out;
  },
  'latex: expansion in every formula': (n) => '\\newcommand{\\a}[1]{#1#1}\n' + fill('$\\a{\\a{\\a{\\a{y}}}}$ ', n),
  // Each label dropped rebuilt the formula and walked back over the letters
  // before it; now only what follows it is rebuilt. This guards that the
  // cost stays bounded.
  'latex: a macro of labels calling itself in every formula': (n) =>
    `\\newcommand{\\L}{${'\\label{}a'.repeat(110)}\\L}\n` + fill(`$${'a'.repeat(2000)}\\L$ `, n),
  // Each command was looked up by walking out through the tables of 99
  // groups; now it costs the same as at the top level.
  'latex: formulas inside deep groups that each define something': (n) =>
    Array.from({ length: 99 }, (_, k) => `{\\def\\z${String.fromCharCode(97 + (k % 26))}{1}`).join('') +
    '\n' + fill(`$${'\\,'.repeat(100)}$ `, n),
  'latex: unclosed definition bodies': (n) => fill('\\def\\a{', n),
  'latex: unclosed definition bodies, groups closed': (n) => fill('\\def\\a#1{\\egroup ', n),
  'latex: unclosed optional defaults': (n) => fill('\\newcommand\\a[1][', n),
  'latex: unclosed package lists': (n) => fill('\\usepackage[a{', n),
  'latex: conditionals and groups on every line': (n) => fill('\\ifx\\a\\b {\\def\\q{1}} $\\q$ \\fi\n', n),
  'latex: \\iffalse with nested conditionals': (n) => '\\iffalse' + fill('\\ifx ', n),
  'latex: \\url and \\path without a closer': (n) => fill('\\url{a \\path|b ', n)
};

function partScale() {
  console.log(`fuzz docs: scale, n = ${size} and ${4 * size} characters`);
  let worst = 0;
  for (const [name, make] of Object.entries(FAMILIES)) {
    const kind = name.startsWith('latex') ? 'latex' : 'markdown';
    const small = make(size);
    const large = make(4 * size);
    // Best of three, after a warm-up, to keep noise out of the ratio.
    timeScan(kind, small);
    const t1 = Math.min(timeScan(kind, small), timeScan(kind, small), timeScan(kind, small));
    const t4 = Math.min(timeScan(kind, large), timeScan(kind, large), timeScan(kind, large));
    worst = Math.max(worst, t4);
    // Linear growth gives a ratio near 4 and quadratic near 16. Very short
    // times are all noise, so below 20 ms only the absolute time counts.
    const ok = t4 < 20 || t4 / Math.max(t1, 0.5) < 9;
    check(`${name}: ${t1.toFixed(1)} ms -> ${t4.toFixed(1)} ms`, ok && t4 < 2000, `ratio ${(t4 / Math.max(t1, 0.5)).toFixed(1)}`);
  }
  console.log(`  slowest large input: ${worst.toFixed(1)} ms`);
}

/** Pieces random documents are built from: delimiters, definitions, hostile commands, prose. */
const PIECES = [
  '$', '$', '$', '$$', '\\(', '\\)', '\\[', '\\]', '{', '}', '{', '}', '\\{', '\\}', '\\$', '\\\\',
  '\n', '\n', '\n\n', '    ', ' ', ' ', ' ', '`', '``', '```', '```math\n', '~~~', '<!--', '-->', '# ', '> ', '- ',
  'x', 'y^2', '\\alpha', '\\frac{a}{b}', '\\sqrt{x}', 'a_{i}', '\\cdot', '\\times', '+', '=', '&', '#1', '#2', '##',
  '[', ']', '%', '\\%', 'word', '5', '\\text{a $b$ c}',
  '\\newcommand{\\a}{\\b}', '\\newcommand{\\b}[1]{#1#1}', '\\renewcommand{\\cdot}{+}', '\\def\\c#1{(#1)}',
  '\\def\\a{\\a}', '\\newcommand{\\d}[2][z]{#1/#2}', '\\DeclareMathOperator{\\tr}{tr}', '\\providecommand{\\e}{q}',
  '\\let\\f\\g', '\\edef\\h{x}', '\\newenvironment{e}{}{}', '\\a', '\\b{x}', '\\c{y}', '\\d[w]{v}', '\\tr', '\\e', '\\f',
  '\\label{eq:1}', '\\ref{eq:1}', '\\eqref{a}', '\\tag{2}', '\\begingroup', '\\endgroup', '\\global', '\\require{physics}',
  '\\mmlToken{mi}[href="javascript:alert(1)"]{x}', '\\href{javascript:alert(1)}{x}', '\\style{color:red}{x}',
  '\\begin{equation}', '\\end{equation}', '\\begin{align}', '\\end{align}', '\\begin{verbatim}', '\\end{verbatim}',
  '\\verb|', '|', '\\url{', '\\lstinline{', '\\mintinline{c}{', '\\begin{displaymath}', '\\end{displaymath}',
  '\\left(', '\\right)', '\\over', '^', '_', '\\undefinedthing'
];

/** Commands that must never reach the renderer from a document. */
const FORBIDDEN = new Set([
  'newcommand', 'renewcommand', 'providecommand', 'DeclareMathOperator', 'def', 'gdef', 'edef', 'xdef', 'let',
  'futurelet', 'newenvironment', 'renewenvironment', 'DeclareRobustCommand', 'begingroup', 'endgroup', 'global',
  'require', 'mmlToken', 'ref', 'eqref', 'label'
]);

/** Control words of `s`, by a character loop. */
function controlWords(s) {
  const words = [];
  for (let i = 0; i < s.length; i++) {
    if (s[i] !== '\\') continue;
    let k = i + 1;
    while (k < s.length && /[A-Za-z]/.test(s[k])) k++;
    if (k > i + 1) words.push(s.slice(i + 1, k));
    i = Math.max(i, k - 1);
  }
  return words;
}

function randomDoc(next) {
  const count = 5 + Math.floor(next() * 120);
  let out = '';
  for (let i = 0; i < count; i++) out += PIECES[Math.floor(next() * PIECES.length)];
  return out;
}

const KINDS = ['latex', 'markdown', 'notebook-markdown'];

/** Every formula of every kind in `text`, with the slowest call's time. */
function scanAll(text, next, settingsMacros) {
  const d = doc(text);
  const out = [];
  let slowest = 0;
  for (const kind of KINDS) {
    const options = kind === 'latex' ? {} : { settingsMacros };
    let started = process.hrtime.bigint();
    const found = tex.formulasIn(d, kind, 0, d.lineCount - 1, options);
    slowest = Math.max(slowest, Number(process.hrtime.bigint() - started) / 1e6);
    for (const f of found) out.push({ kind, f });
    const line = Math.floor(next() * d.lineCount);
    started = process.hrtime.bigint();
    tex.formulaAt(d, kind, line, Math.floor(next() * 40), options);
    slowest = Math.max(slowest, Number(process.hrtime.bigint() - started) / 1e6);
  }
  return { out, slowest };
}

async function partRandom() {
  console.log(`fuzz docs: random, ${size} documents, seed ${seedArg}`);
  const next = rng(Number(seedArg));
  const render = require(path.join(DIST, 'render.js'));
  const macros = { '\\RR': '\\mathbb{R}', '\\pair': '(#1, #2)', '\\self': '\\self x' };
  let formulas = 0;
  let drawn = 0;
  let slowestScan = 0;
  let slowestRender = 0;
  const bad = [];
  for (let n = 0; n < size; n++) {
    const text = randomDoc(next);
    const { out, slowest } = scanAll(text, next, macros);
    slowestScan = Math.max(slowestScan, slowest);
    for (const { kind, f } of out) {
      formulas++;
      const words = controlWords(f.tex).filter((w) => FORBIDDEN.has(w));
      if (!f.tex.trim() || f.tex.length > 4000 || words.length) {
        bad.push(`${kind} ${JSON.stringify(text).slice(0, 120)} -> ${JSON.stringify(f.tex).slice(0, 80)}`);
        continue;
      }
      const started = Date.now();
      try {
        const { dataUri } = await render.renderToDataUri(f.tex, '#cccccc');
        // renderToDataUri asserts the SVG inert; check the size cap here too.
        if (dataUri.length > 1024 * 1024) bad.push(`oversized svg for ${JSON.stringify(f.tex).slice(0, 80)}`);
        drawn++;
      } catch {
        // A TeX error is the expected outcome for much of this input.
      }
      slowestRender = Math.max(slowestRender, Date.now() - started);
    }
  }
  check(`no formula is empty, over 4000 characters, or carries a state-changing command (${formulas} formulas)`, bad.length === 0, bad.slice(0, 3).join(' | '));
  check(`no scan call took over 250 ms (slowest ${slowestScan.toFixed(1)} ms)`, slowestScan < 250);
  console.log(`  ${drawn} of ${formulas} formulas drawn, slowest render ${slowestRender} ms`);
}

/** The SVG with MathJax's per-formula glyph-id numbers taken out, or the error. */
async function outcome(render, latex) {
  try {
    const { dataUri } = await render.renderToDataUri(latex, '#cccccc');
    return Buffer.from(dataUri.slice(dataUri.indexOf(',') + 1), 'base64').toString('utf8').replace(/MJX-\d+-/g, 'MJX-n-');
  } catch (err) {
    return `error: ${err && err.message}`;
  }
}

/** LaTeX of the kind the code path draws. */
const CANARIES = [
  'y = a \\cdot b + \\sin\\left(x\\right)',
  '\\frac{a}{b} \\times c',
  'd = \\sqrt{\\mathit{dx}^{2} + \\mathit{dy}^{2}}',
  '\\operatorname{tr}\\left(A\\right) + \\vec{v}',
  'r = \\operatorname{rem}\\left(a,\\;b\\right)',
  '\\left\\lVert v \\right\\rVert_{2}',
  'x \\mathrel{+}= 1',
  '\\foo + 1'
];

async function partLeak() {
  console.log(`fuzz docs: leak, ${size} documents, seed ${seedArg}`);
  const render = require(path.join(DIST, 'render.js'));
  const baseline = [];
  for (const c of CANARIES) baseline.push(await outcome(render, c));
  const next = rng(Number(seedArg) + 1);
  const macros = { '\\cdot': '+', '\\sin': '\\cos' };
  const docs = [];
  let rendered = 0;
  for (let n = 0; n < size; n++) {
    const text = randomDoc(next);
    docs.push(text);
    for (const { f } of scanAll(text, next, macros).out) {
      await outcome(render, f.tex);
      rendered++;
    }
  }
  const changed = [];
  for (let i = 0; i < CANARIES.length; i++) {
    if ((await outcome(render, CANARIES[i])) !== baseline[i]) changed.push(CANARIES[i]);
  }
  check(`code formulas render the same after ${rendered} document formulas`, changed.length === 0, changed.join(' | '));

  // Two documents that define the same names differently, scanned alone and
  // interleaved with each other and with every fuzzed document.
  const a = doc('\\newcommand{\\R}{\\mathbb{R}}\\renewcommand{\\cdot}{\\times}\n$\\R \\cdot x$');
  const b = doc('\\newcommand{\\R}{\\mathcal{R}}\n$\\R \\cdot x$');
  const md = doc('$$\\newcommand{\\R}{\\mathfrak{R}}$$\n\n$\\R$');
  const scan = (d, kind) => JSON.stringify(tex.formulasIn(d, kind, 0, d.lineCount - 1, {}));
  const alone = [scan(a, 'latex'), scan(b, 'latex'), scan(md, 'markdown')];
  for (const text of docs.slice(0, 50)) {
    const d = doc(text);
    for (const kind of KINDS) tex.formulasIn(d, kind, 0, d.lineCount - 1, { settingsMacros: macros });
  }
  const after = [scan(b, 'latex'), scan(md, 'markdown'), scan(a, 'latex')];
  check(
    'a document scans the same alone and after other documents',
    after[0] === alone[1] && after[1] === alone[2] && after[2] === alone[0],
    `${alone.join(' / ')} vs ${after.join(' / ')}`
  );
  check('the two definitions of \\R stay apart', alone[0].includes('mathbb') && alone[1].includes('mathcal') && alone[2].includes('mathfrak'));
  // A code formula drawn after document a still has its own \cdot.
  check('a document that redefines \\cdot leaves the code \\cdot alone', (await outcome(render, CANARIES[0])) === baseline[0]);
}

const parts = { scale: partScale, random: partRandom, leak: partLeak };
Promise.resolve(parts[part]())
  .then(() => process.exit(failures ? 1 : 0))
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });
