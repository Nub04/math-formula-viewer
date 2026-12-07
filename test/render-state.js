#!/usr/bin/env node
'use strict';

// The renderer keeps one MathJax pipeline for as long as dist/render.js is
// loaded. Nothing one formula does may change how a later one is drawn:
// document math (Markdown, LaTeX) is raw TeX from the file, and a
// definition in one document must not reach a C++ hover or another
// document. Each formula below tries to leave state behind; after it, every
// canary must render exactly as it did in a fresh copy of the module.
//
// Run after a production build:  node test/render-state.js

const path = require('path');

const RENDER = path.join(__dirname, '..', 'dist', 'render.js');
const COLOR = '#cccccc';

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

function freshRenderer() {
  delete require.cache[require.resolve(RENDER)];
  return require(RENDER);
}

/**
 * The SVG, or the error message: what a caller would see. MathJax numbers
 * the glyph ids of each formula it draws (`MJX-1-...`, `MJX-2-...`), so the
 * number is taken out before two drawings are compared.
 */
async function outcome(renderer, latex, options) {
  try {
    const { dataUri } = await renderer.renderToDataUri(latex, COLOR, options);
    const svg = Buffer.from(dataUri.slice(dataUri.indexOf(',') + 1), 'base64').toString('utf8');
    return svg.replace(/MJX-\d+-/g, 'MJX-n-');
  } catch (err) {
    return `error: ${err && err.message}`;
  }
}

const CANARIES = [
  'a \\cdot b',
  'x \\times y',
  'a \\div b',
  '\\vec{v} + \\hat{x}',
  '\\foo + 1',
  '\\operatorname{tr} A',
  'x = 1',
  '\\begin{aligned} a &= b \\end{aligned}',
  '\\left( x \\right)'
];

/** Formulas that try to leave something behind; some of them also fail. */
const ATTACKS = [
  '\\newcommand{\\foo}{x}\\foo',
  '\\renewcommand{\\cdot}{+} a',
  '\\def\\cdot{+} a',
  '\\def\\foo{y} \\foo',
  '\\let\\cdot+ a',
  '\\let\\times\\div x',
  '\\DeclareMathOperator{\\foo}{bar} x',
  '\\DeclareMathOperator{\\vec}{bar} x',
  '\\DeclareMathOperator*{\\hat}{baz} x',
  '\\newenvironment{aligned}{(}{)} x',
  '\\newcommand{\\left}{z} x',
  '\\begingroup \\renewcommand{\\cdot}{+} \\endgroup x',
  '\\endgroup \\renewcommand{\\cdot}{+} x',
  '\\newcommand{\\foo}{q} \\undefinedcontrolsequence',
  '\\def\\cdot{+} \\left(',
  '\\label{eq:a} x = 1',
  '\\tag{7} x = 1',
  '\\begin{equation} x \\label{eq:b} \\end{equation}',
  '\\global\\def\\foo{w} x',
  '\\require{physics} x'
];

/**
 * One render is stopped at the renderer's limit while it runs. Each level of
 * a nested `\xrightarrow` about doubled the cost: depth 22, 309 characters,
 * took about 18 s, and the old check ran only once the render had returned.
 * A render stopped part way may leave MathJax in any state, so these are
 * also attacks: after each, every canary must render as in a fresh renderer.
 */
const LIMIT_MS = 250;
/** The limit of a short first try (`{ quick: true }`), and its message. */
const QUICK_LIMIT_MS = 20;
const QUICK_MESSAGE = 'render exceeded the short time limit';
/** How far past the limit a stopped render may run before it throws. */
const MARGIN_MS = 100;
const arrows = (n, inner = 'x') => (n === 0 ? inner : `\\xrightarrow{${arrows(n - 1, inner)}}`);
const arrowsBelow = (n, inner = 'x') => (n === 0 ? inner : `\\xleftarrow[{${arrowsBelow(n - 1, inner)}}]{}`);
const SLOW = [
  ['nested \\xrightarrow, depth 22', arrows(22)],
  ['nested \\xleftarrow[{...}], depth 22', arrowsBelow(22)],
  ['a definition, then nested \\xrightarrow', `\\DeclareMathOperator{\\vec}{bar} \\vec{v} ${arrows(22, 'y')}`],
  ['a label and a tag, then nested \\xrightarrow', `\\label{eq:slow} \\tag{9} ${arrows(22, 'z')}`]
];

async function main() {
  console.log('render state: dist/render.js');
  const fresh = freshRenderer();
  const baseline = [];
  for (const c of CANARIES) baseline.push(await outcome(fresh, c));

  const renderer = freshRenderer();
  for (const c of CANARIES) await outcome(renderer, c);
  for (const attack of ATTACKS) {
    await outcome(renderer, attack);
    const changed = [];
    for (let i = 0; i < CANARIES.length; i++) {
      if ((await outcome(renderer, CANARIES[i])) !== baseline[i]) changed.push(CANARIES[i]);
    }
    check(`after ${JSON.stringify(attack)} every canary renders as in a fresh renderer`, changed.length === 0, `changed: ${changed.join(' | ')}`);
  }

  for (const [what, latex] of SLOW) {
    const started = Date.now();
    const result = await outcome(renderer, latex);
    const ms = Date.now() - started;
    check(
      `${what} (${latex.length} characters) is stopped at the time limit, within ${LIMIT_MS + MARGIN_MS} ms`,
      result === 'error: render exceeded time budget' && ms <= LIMIT_MS + MARGIN_MS,
      `${ms} ms: ${result.slice(0, 60)}`
    );
    // Each canary is the first formula after its own stop: the next render
    // after the one that resets would hide what the stop left behind.
    const changed = [];
    for (let i = 0; i < CANARIES.length; i++) {
      if (i > 0) await outcome(renderer, latex);
      if ((await outcome(renderer, CANARIES[i])) !== baseline[i]) changed.push(CANARIES[i]);
    }
    check(`after ${what} every canary renders as in a fresh renderer`, changed.length === 0, `changed: ${changed.join(' | ')}`);
  }

  // A short first try stops a slow formula at QUICK_LIMIT_MS, at another
  // point inside MathJax than the full limit does. The same holds after it.
  for (const [what, latex] of SLOW) {
    const started = Date.now();
    const result = await outcome(renderer, latex, { quick: true });
    const ms = Date.now() - started;
    check(
      `on a short first try, ${what} is stopped within ${QUICK_LIMIT_MS + MARGIN_MS} ms, with its own message`,
      result === `error: ${QUICK_MESSAGE}` && ms <= QUICK_LIMIT_MS + MARGIN_MS,
      `${ms} ms: ${result.slice(0, 60)}`
    );
    const changed = [];
    for (let i = 0; i < CANARIES.length; i++) {
      if (i > 0) await outcome(renderer, latex, { quick: true });
      if ((await outcome(renderer, CANARIES[i])) !== baseline[i]) changed.push(CANARIES[i]);
    }
    check(`after a short first try of ${what} every canary renders as in a fresh renderer`, changed.length === 0, `changed: ${changed.join(' | ')}`);
  }
  // An ordinary formula passes its short first try, drawn as it is without one.
  for (let i = 0; i < CANARIES.length; i++) {
    const quick = await outcome(renderer, CANARIES[i], { quick: true });
    check(`${JSON.stringify(CANARIES[i])} draws the same on a short first try`, quick === baseline[i], quick.slice(0, 60));
  }

  // A label is not a definition the user can see, but MathJax remembers it:
  // the same formula drawn twice (a theme change, a second editor) must not
  // fail the second time.
  for (const latex of ['\\label{eq:twice} x = 1', '\\begin{equation} y \\label{eq:twice2} \\end{equation}']) {
    const first = await outcome(renderer, latex);
    const second = await outcome(renderer, latex);
    check(`${JSON.stringify(latex)} renders the same the second time`, first === second, `${first.slice(0, 60)} / ${second.slice(0, 60)}`);
  }

  // The renderer itself defines nothing: a definition that reached it is a
  // failure, not a drawing.
  for (const latex of ['\\newcommand{\\foo}{x}\\foo', '\\def\\foo{x}\\foo', '\\let\\foo\\cdot \\foo', '\\newenvironment{e}{}{} x']) {
    const result = await outcome(renderer, latex);
    check(`${JSON.stringify(latex)} does not render`, result.startsWith('error:'), result.slice(0, 60));
  }

  // \mmlToken sets attributes such as style, whose url(...) points off the
  // drawing. Whatever the URL, it must not survive, as data or as an error.
  for (const url of ['x', 'http://x.org/a', '//x.org/a', "'x'", ' "x" ', '&quot;x&quot;']) {
    for (const attr of ['style="background:url(URL)"', 'mathbackground="url(URL)"', 'mathcolor="url(URL)"']) {
      const latex = `\\mmlToken{mi}[${attr.replace('URL', url)}]{x}`;
      const result = await outcome(renderer, latex);
      check(`${latex} leaves no url( in the SVG`, !/url\(/i.test(result), result.slice(0, 120));
    }
  }
  // A CSS escape spells url( without the letters; no style attribute survives at all.
  const escaped = await outcome(renderer, '\\mmlToken{mi}[style="background:\\75 rl(x)"]{x}');
  check('a style attribute does not reach the SVG', !/\sstyle\s*=/i.test(escaped), escaped.slice(0, 120));

  // An undefined control sequence is a failure, not a red name.
  const undefinedMacro = await outcome(renderer, '\\foo + 1');
  check('an undefined control sequence does not render', undefinedMacro.startsWith('error:'), undefinedMacro.slice(0, 60));

  console.log('');
  if (failures.length) {
    console.log(`render state: ${passed} passed, ${failures.length} FAILED`);
    process.exit(1);
  }
  console.log(`render state: ${passed} passed, 0 failed`);
}

main().catch((err) => {
  console.error('render state harness crashed:', err);
  process.exit(1);
});
