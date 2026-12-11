/**
 * Document math: which regions of a LaTeX or Markdown document are math,
 * and the TeX each one hands to the renderer after the document's own
 * macros are expanded. No renderer here; test/render-state.js and
 * test/docmath.js check what MathJax does with the result.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

import { displayFormulas, expansionWork, formulaAt, formulasIn, PHYSICS_CHANGED, PHYSICS_POWERS, type DocKind, type ScanOptions } from '../../src/texmath';
import { MATHJAX_COMMANDS } from '../../src/builtins';

function doc(text: string) {
  const lines = text.split('\n');
  return { lineCount: lines.length, lineAt: (n: number) => ({ text: lines[n] ?? '' }) };
}

/** Every formula's TeX, in document order. */
function all(kind: DocKind, text: string, options?: ScanOptions): string[] {
  const d = doc(text);
  return formulasIn(d, kind, 0, d.lineCount - 1, options).map((f) => f.tex.trim());
}

// ------------------------------------------------------------------ LaTeX

test('latex: the four delimiters and the math environments are math', () => {
  assert.deepEqual(all('latex', 'a $x+1$ b \\(y\\) c'), ['x+1', 'y']);
  assert.deepEqual(all('latex', 'show\n\\[ z^2 \\]\nand $$ w $$'), ['z^2', 'w']);
  assert.deepEqual(all('latex', '\\begin{align*}\na &= b \\\\\nc &= d\n\\end{align*}'), ['\\begin{align*}\na &= b \\\\\nc &= d\n\\end{align*}']);
  assert.deepEqual(all('latex', '\\begin{displaymath} q \\end{displaymath}'), ['q']);
});

test('latex: display regions are marked display, inline ones are not', () => {
  const d = doc('a $x$ b\n\\[ y \\]');
  assert.deepEqual(formulasIn(d, 'latex', 0, 1).map((f) => f.display), [false, true]);
});

test('latex: comments, escaped signs and verbatim are not math', () => {
  assert.deepEqual(all('latex', '% $a$\nprice \\$5 and \\$6 $b$'), ['b']);
  assert.deepEqual(all('latex', '\\begin{verbatim}\n$c$\n\\end{verbatim}\n$d$'), ['d']);
  assert.deepEqual(all('latex', '\\verb|$e$| \\url{x%$} \\lstinline{$f$} \\mintinline{c}{$g$} $h$'), ['h']);
  // A comment inside math is dropped from the TeX.
  assert.deepEqual(all('latex', '$a % note\n+ b$'), ['a \n+ b']);
});

test('latex: a malformed region renders nothing for the rest of its paragraph', () => {
  assert.deepEqual(all('latex', 'a $x {$ and $y$\n\nnext $z$'), ['z']);
  assert.deepEqual(all('latex', 'open $x\n\n$w$'), ['w']);
  // An unclosed \verb leaves the rest of its paragraph unrendered.
  assert.deepEqual(all('latex', '\\verb|a $x$\n\n$y$'), ['y']);
});

test('latex: \\newcommand with arguments and a default, \\DeclareMathOperator and \\def', () => {
  const text = [
    '\\newcommand{\\norm}[2][x]{\\lVert #2 \\rVert_{#1}}',
    '\\DeclareMathOperator{\\tr}{tr}',
    '\\def\\pair#1#2{(#1, #2)}',
    '$\\norm{v} + \\norm[2]{w} = \\tr A + \\pair ab$'
  ].join('\n');
  assert.deepEqual(all('latex', text), ['\\lVert v \\rVert_{x} + \\lVert w \\rVert_{2} = \\operatorname{tr} A + (a, b)']);
});

test('latex: an expansion never glues onto a following letter', () => {
  assert.deepEqual(all('latex', '\\newcommand{\\q}{q}\n$a \\le\\q b$'), ['a \\le q b']);
  assert.deepEqual(all('latex', '\\newcommand{\\n}[1]{\\lVert #1\\rVert}\n$\\n{x}y$'), ['\\lVert x\\rVert y']);
});

test('an argument never glues onto a control word of the body, nor the body onto it', () => {
  // TeX reads a body as tokens: `\to#1` with `p` is `\to p`, never `\top`.
  // (`\tt` is built in, so it is renewed.)
  assert.deepEqual(all('latex', '\\renewcommand\\tt[1]{\\to#1}\n$\\tt p$'), ['\\to p']);
  assert.deepEqual(all('latex', '\\newcommand\\s[1]{\\sin#1}\n$\\s h$'), ['\\sin h']);
  assert.deepEqual(all('markdown', '$\\def\\tt#1{\\to#1}$ $\\tt p$'), ['\\to p']);
  assert.deepEqual(all('markdown', '$\\tt p$', { settingsMacros: { '\\tt': '\\to#1' } }), ['\\to p']);
  // An argument that ends in a control word, before a letter of the body.
  assert.deepEqual(all('latex', '\\newcommand\\f[1]{#1x}\n$\\f\\alpha$'), ['\\alpha x']);
  // An empty argument leaves a seam between two pieces of the body.
  assert.deepEqual(all('latex', '\\newcommand\\f[1]{\\to#1x}\n$\\f{}$'), ['\\to x']);
  // A nested expansion keeps its seam: `\\i h` is `\\sin h`, not `\\sinh`.
  assert.deepEqual(all('latex', '\\newcommand\\i[1]{\\s#1}\n\\newcommand\\s{\\sin}\n$\\i h$'), ['\\sin h']);
  assert.deepEqual(all('markdown', '$\\def\\s{\\sin}$ $\\def\\i#1{\\s#1}$ $\\i h$'), ['\\sin h']);
  // Inside \\text the argument is joined to the words with no space added.
  assert.deepEqual(all('latex', '\\newcommand\\w[1]{\\text{a#1b}}\n$\\w{c}$'), ['\\text{acb}']);
  // Two arguments side by side.
  assert.deepEqual(all('latex', '\\newcommand\\p[2]{#1#2}\n$\\p\\alpha b$'), ['\\alpha b']);
  // A glued name is never formed, so nothing reaches the renderer as \mmlToken.
  for (const tex of all('latex', '\\newcommand\\m[1]{\\mml#1}\n$\\m{Token}{mi}{x}$')) assert.ok(!tex.includes('mmlToken'), tex);
});

test('\\# in a body is a character, not a parameter', () => {
  assert.deepEqual(all('latex', '\\newcommand\\h{\\#1}\n$\\h$'), ['\\#1']);
  assert.deepEqual(all('markdown', '$\\h x$', { settingsMacros: { '\\h': '\\#1' } }), ['\\#1 x']);
});

test('dropping \\label or a definition never glues the text around it', () => {
  assert.deepEqual(all('latex', '$\\alpha\\label{x}b$'), ['\\alpha b']);
  assert.deepEqual(all('latex', '$\\alpha\\def\\q{y}b$'), ['\\alpha b']);
});

test('latex: a definition inside math is local to that formula', () => {
  assert.deepEqual(all('latex', '$\\newcommand{\\foo}{x} \\foo$ then $\\foo$'), ['x', '\\foo']);
  assert.deepEqual(all('latex', '$\\renewcommand{\\cdot}{+} a \\cdot b$ $a \\cdot b$'), ['a + b', 'a \\cdot b']);
});

test('latex: a definition in a group ends with the group', () => {
  assert.deepEqual(all('latex', '{\\renewcommand{\\vec}[1]{\\mathbf{#1}} $\\vec v$}\n\n$\\vec v$'), ['\\mathbf{v}', '\\vec v']);
  assert.deepEqual(all('latex', '\\begin{proof}\\renewcommand\\vec{\\mathbf} $\\vec v$\\end{proof}\n$\\vec v$'), ['\\mathbf v', '\\vec v']);
  assert.deepEqual(all('latex', '\\begingroup\\renewcommand\\vec{\\mathbf}\\endgroup $\\vec v$'), ['\\vec v']);
  assert.deepEqual(all('latex', 'a {b {\\def\\q{1}} $\\q$} $\\q$'), ['\\q', '\\q']);
  // \begin{document} opens no group: its definitions hold to the end.
  assert.deepEqual(all('latex', '\\begin{document}\n\\renewcommand\\vec{\\mathbf}\n\\begin{itemize}\\end{itemize}\n$\\vec v$'), ['\\mathbf v']);
});

test('latex: \\gdef, \\xdef and \\global reach past every group, in math too', () => {
  assert.deepEqual(all('latex', '\\[\\gdef\\vec{\\mathbf}\\]\n\n$\\vec v$'), ['\\mathbf v']);
  assert.deepEqual(all('latex', '{\\gdef\\vec{\\mathbf}} $\\vec v$'), ['\\mathbf v']);
  assert.deepEqual(all('latex', '{\\global\\def\\vec{\\mathbf}} $\\vec v$'), ['\\mathbf v']);
  // The formula that holds \global renders nothing; the definition still holds after it.
  assert.deepEqual(all('latex', '$\\global\\def\\vec{\\mathbf}$ $\\vec v$'), ['\\mathbf v']);
  assert.deepEqual(all('latex', '$\\xdef\\vec{\\mathbf}$ $\\vec v$ $w$'), ['w']);
  // A global definition wins over a local one of the same name in an open group.
  assert.deepEqual(all('latex', '{\\def\\q{1}{\\gdef\\q{2}}$\\q$}'), ['2']);
});

test('latex: a definition in braces that may be an argument renders nothing after them', () => {
  // \AtBeginDocument{...} runs at the top level, \textbf{...} in a group:
  // which one is not known here.
  assert.deepEqual(all('latex', '\\AtBeginDocument{\\renewcommand\\vec{\\mathbf}}\n$\\vec v$ $w$'), ['w']);
  assert.deepEqual(all('latex', '\\foo\n  {\\gdef\\vec{\\mathbf}}\n$\\vec v$ $w$'), ['w']);
  assert.deepEqual(all('latex', '\\foo{a}{\\def\\vec{\\mathbf}}\n$\\vec v$ $w$'), ['w']);
});

test('latex: groups nest at most 100 deep; deeper, nothing renders', () => {
  assert.deepEqual(all('latex', `${'{'.repeat(99)}$x$`), ['x']);
  assert.deepEqual(all('latex', `${'{'.repeat(101)}$x$`), []);
});

test('a definition inside braces in math is local to them', () => {
  assert.deepEqual(all('latex', '$a {\\renewcommand\\cdot{+}} \\cdot b$'), []);
  assert.deepEqual(all('markdown', '${\\renewcommand\\vec{\\mathbf}}$ then $\\vec v$ $w$'), ['{}', 'w']);
  assert.deepEqual(all('markdown', '${\\gdef\\vec{\\mathbf}}$ then $\\vec v$').slice(-1), ['\\mathbf v']);
});

test('latex: \\iffalse ... \\fi is skipped, and a definition under any other conditional renders nothing', () => {
  assert.deepEqual(all('latex', '\\iffalse\n\\renewcommand{\\vec}[1]{\\mathbf{#1}}\n\\fi\n\n$\\vec v$'), ['\\vec v']);
  assert.deepEqual(all('latex', '\\iffalse $a$ \\fi $b$'), ['b']);
  assert.deepEqual(all('latex', '\\iffalse \\ifx\\a\\b \\renewcommand\\vec{\\mathbf} \\fi $x$ \\fi $\\vec v$'), ['\\vec v']);
  // Unclosed: the rest of the document is skipped, as TeX does.
  assert.deepEqual(all('latex', '\\iffalse $a$\n\n$b$'), []);
  // Which branch runs is not known here: the name renders nothing.
  assert.deepEqual(all('latex', '\\ifdefined\\vec \\renewcommand\\vec{\\mathbf}\\fi\n$\\vec v$ $w$'), ['w']);
  assert.deepEqual(all('latex', '\\iffalse \\def\\q{1} \\else \\def\\q{2} \\fi $\\q$ $w$'), ['w']);
  // After \fi definitions hold again.
  assert.deepEqual(all('latex', '\\ifx\\a\\b\\fi \\def\\q{1} $\\q$'), ['1']);
  // Not conditionals: \iff, a macro with braced arguments, the name after \newif.
  assert.deepEqual(all('latex', '$p \\iff q$ \\def\\q{1} $\\q$'), ['p \\iff q', '1']);
  assert.deepEqual(all('latex', '\\ifdef{\\x}{a}{b} \\def\\q{1} $\\q$'), ['1']);
  assert.deepEqual(all('latex', '\\newif\\ifdraft \\def\\q{1} $\\q$'), ['1']);
  // In math too.
  assert.deepEqual(all('latex', '$\\iffalse \\gdef\\vec{\\mathbf} \\fi$ $\\vec v$ $w$'), ['w']);
  assert.deepEqual(all('markdown', '$\\iffalse \\def\\vec{\\mathbf} \\fi$ $\\vec v$ $w$'), ['w']);
});

test('latex: \\let, \\edef and unknown definers make their name unrenderable', () => {
  assert.deepEqual(all('latex', '\\let\\vect\\mathbf\n$\\vect{v}$ $w$'), ['w']);
  assert.deepEqual(all('latex', '$\\let\\foo\\bar x$ $\\edef\\foo{abc} x$ $y$'), ['y']);
});

test('spaces after \\def, \\let and a control-word name are skipped, as TeX does', () => {
  assert.deepEqual(all('latex', '\\def \\epsilon {\\varepsilon}\n\n$\\epsilon$'), ['\\varepsilon']);
  assert.deepEqual(all('latex', '\\def\\pair #1#2{(#1, #2)}\n$\\pair ab$'), ['(a, b)']);
  assert.deepEqual(all('latex', '\\gdef\n\\epsilon{\\varepsilon}\n$\\epsilon$'), ['\\varepsilon']);
  assert.deepEqual(all('markdown', '$\\def \\tt #1{\\to#1}$ $\\tt p$'), ['\\to p']);
  // \let is not modelled: its name renders nothing, with or without spaces or `=`.
  assert.deepEqual(all('latex', '\\let \\vec\\mathbf\n\n$\\vec v$ $w$'), ['w']);
  assert.deepEqual(all('latex', '\\let\\vec = \\mathbf\n$\\vec v$ $w$'), ['w']);
  // A space after a parameter is a delimiter: not modelled, so the name renders nothing.
  assert.deepEqual(all('latex', '\\def\\x#1 {#1}\n$\\x a$ $w$'), ['w']);
});

test('an environment the document defines renders nothing, nor its command form', () => {
  for (const def of ['\\renewenvironment{pmatrix}{\\begin{bmatrix}}{\\end{bmatrix}}', '\\RenewDocumentEnvironment{pmatrix}{}{x}{y}']) {
    assert.deepEqual(all('latex', def + '\n\n$\\begin{pmatrix}a\\end{pmatrix}$ $\\pmatrix{a}$ $w$'), ['w'], def);
    assert.deepEqual(all('markdown', '$' + def + '$ $\\begin {pmatrix}a\\end{pmatrix}$ $w$'), ['w'], def);
  }
  assert.deepEqual(all('latex', '\\renewenvironment{equation}{x}{y}\n\\begin{equation} a \\end{equation} $w$'), ['w']);
  // Local to a group, like any definition.
  assert.deepEqual(all('latex', '{\\renewenvironment{pmatrix}{x}{y}}\n$\\begin{pmatrix}a\\end{pmatrix}$'), ['\\begin{pmatrix}a\\end{pmatrix}']);
});

test('latex: \\usepackage{physics} makes the built-ins it changes render nothing', () => {
  const text = '$\\div \\vec E$ $\\sin x$ $\\sin(x)$ $\\sin[2](x)$ $\\log [n] x$ $\\det(A)$ $w$';
  const kept = ['\\sin x', '\\sin(x)', '\\det(A)', 'w'];
  assert.deepEqual(all('latex', '\\usepackage{physics}\n' + text), kept);
  assert.deepEqual(all('latex', '\\usepackage[arrowdel]{amsmath, %\n  physics}\n' + text), kept);
  assert.deepEqual(all('latex', '\\RequirePackage{physics}\n' + text), kept);
  // Without it, the built-ins.
  assert.equal(all('latex', '\\usepackage{amsmath}\n' + text).length, 7);
  // The document's own definition still wins.
  assert.deepEqual(all('latex', '\\usepackage{physics}\\renewcommand\\div{D}\n$\\div$'), ['D']);
});

test('the physics lists are what MathJax physics changes in base and ams', () => {
  // Derived from MathJax's own physics package: \div becomes a vector
  // operator (nabla dot); an `Expression` with an optional argument reads
  // `[n]` as a power. The rest of the overlap (\det, \Pr, \exp, \Re, \Im)
  // only sizes its fences or spells the operator, which is the same formula.
  const req = createRequire(__filename);
  const root = 'mathjax-full/js/input/tex/';
  req(root + 'base/BaseConfiguration.js');
  req(root + 'ams/AmsConfiguration.js');
  req(root + 'physics/PhysicsConfiguration.js');
  const { MapHandler } = req(root + 'MapHandler.js');
  const { ConfigurationHandler } = req(root + 'Configuration.js');
  const methods = req(root + 'physics/PhysicsMethods.js').default;
  const builtIn = (name: string) =>
    ['base', 'ams'].some((pkg) => ConfigurationHandler.get(pkg).handler.macro.some((m: string) => MapHandler.getMap(m)?.lookup(name)));
  const changed: string[] = [];
  const powers: string[] = [];
  for (const mapName of ConfigurationHandler.get('physics').handler.macro) {
    const map = MapHandler.getMap(mapName);
    for (const name of map.map.keys()) {
      if (!builtIn(name)) continue;
      const entry = map.lookup(name);
      if (entry.func === methods.VectorOperator) changed.push(`\\${name}`);
      else if (entry.func === methods.Expression && entry.args[0] !== false) powers.push(`\\${name}`);
    }
  }
  assert.deepEqual([...PHYSICS_CHANGED].sort(), changed.sort());
  assert.deepEqual([...PHYSICS_POWERS].sort(), powers.sort());
});

test('definers outside the modelled few are known by their shape, and their name renders nothing', () => {
  for (const def of [
    '\\RenewDocumentCommand{\\vec}{m}{\\mathbf{#1}}',
    '\\NewDocumentCommand\\vec{m}{\\mathbf{#1}}',
    '\\DeclarePairedDelimiter\\vec{\\lvert}{\\rvert}',
    '\\NewCommandCopy\\vec\\mathbf',
    '\\renewrobustcmd{\\vec}{\\mathbf}',
    '\\mathchardef\\vec="2202',
    '\\expandafter\\def\\csname vec\\endcsname{\\mathbf}',
    '\\expandafter\\newcommand\\csname vec\\endcsname{\\mathbf}',
    // Run when \setup is used, which this scanner does not follow.
    '\\newcommand\\setup{\\renewcommand\\vec{\\mathbf}} \\setup'
  ]) {
    assert.deepEqual(all('latex', def + '\n$\\vec v$ $w$'), ['w'], def);
    assert.deepEqual(all('markdown', '$' + def + '$ $\\vec v$ $w$'), ['w'], def);
  }
  assert.deepEqual(all('markdown', '$\\vec v$ $w$', { settingsMacros: { '\\setup': '\\renewcommand\\vec{\\mathbf}' } }), ['w']);
  // In a formula, such a definer makes the formula render nothing.
  assert.deepEqual(all('latex', '$\\RenewDocumentCommand{\\q}{m}{x} a$'), []);
  // Commands with the same prefixes that define nothing in math are left alone.
  assert.deepEqual(
    all('latex', '\\newline\\newpage\\DeclareMathAlphabet{\\mathcal}{OMS}{cmsy}{m}{n}\n$\\mathcal{A}$ $a \\newline b$'),
    ['\\mathcal{A}', 'a \\newline b']
  );
});

test('latex: \\providecommand of a name the document has not defined is unrenderable', () => {
  // A built-in of that name would win in LaTeX, and which names are built in
  // is not known here.
  assert.deepEqual(all('latex', '\\providecommand{\\vec}[1]{\\mathbf{#1}}\n$\\vec{v}$ $u$'), ['u']);
  assert.deepEqual(all('latex', '\\newcommand{\\R}{\\mathbb{R}}\\providecommand{\\R}{X}\n$\\R$'), ['\\mathbb{R}']);
});

test('\\newcommand of a name already defined is not applied: LaTeX and KaTeX keep the old meaning', () => {
  for (const kind of ['latex', 'markdown'] as DocKind[]) {
    // A definition: in the preamble for LaTeX, in a formula of its own for Markdown.
    const def = (d: string, use: string): string[] => all(kind, `${kind === 'latex' ? d : `$${d}$`}\n\n${use}`);
    // A built-in: an error in both, which keep the arrow; nothing renders.
    assert.deepEqual(def('\\newcommand{\\vec}[1]{\\mathbf{#1}}', '$\\vec{v}$ $u$'), ['u'], kind);
    assert.deepEqual(def('\\newcommand*\\frac[2]{#1/#2}', '$\\frac ab$ $u$'), ['u'], kind);
    // \providecommand of a built-in keeps the built-in, which this scanner
    // does not model: nothing renders either.
    assert.deepEqual(def('\\providecommand{\\vec}[1]{\\mathbf{#1}}', '$\\vec{v}$ $u$'), ['u'], kind);
    // Defined twice in the document: the first stays in LaTeX.
    assert.deepEqual(def('\\newcommand{\\R}{A}\\newcommand{\\R}{B}', '$\\R$ $u$'), ['u'], kind);
    // \DeclareMathOperator of a built-in is the same error.
    assert.deepEqual(def('\\DeclareMathOperator{\\sin}{SIN}', '$\\sin x$ $u$'), ['u'], kind);
    // A new name still works, and \renewcommand of a built-in replaces it.
    assert.deepEqual(def('\\newcommand{\\myv}[1]{\\mathbf{#1}}', '$\\myv{v}$'), ['\\mathbf{v}'], kind);
    assert.deepEqual(def('\\renewcommand{\\vec}[1]{\\mathbf{#1}}', '$\\vec{v}$'), ['\\mathbf{v}'], kind);
  }
  // In Markdown, a name from markdown.math.macros is already defined too.
  assert.deepEqual(all('markdown', '$\\newcommand{\\R}{B}$\n\n$\\R$ $u$', { settingsMacros: { '\\R': 'A' } }), ['u']);
});

test('the built-in command list is MathJax base and ams, the packages the renderer loads', () => {
  const req = createRequire(__filename);
  const root = 'mathjax-full/js/input/tex/';
  req(root + 'base/BaseConfiguration.js');
  req(root + 'ams/AmsConfiguration.js');
  const { MapHandler } = req(root + 'MapHandler.js');
  const { ConfigurationHandler } = req(root + 'Configuration.js');
  const names = new Set<string>();
  for (const pkg of ['base', 'ams']) {
    for (const kind of ['macro', 'delimiter']) {
      for (const mapName of ConfigurationHandler.get(pkg).handler[kind]) {
        const map = MapHandler.getMap(mapName);
        for (const key of map?.map?.keys() ?? []) {
          const name = key.startsWith('\\') ? key.slice(1) : key;
          if (/^[A-Za-z]+$/.test(name)) names.add(name);
        }
      }
    }
  }
  assert.deepEqual([...MATHJAX_COMMANDS].sort(), [...names].sort());
});

test('latex: \\label is dropped, and commands that touch renderer state refuse the formula', () => {
  assert.deepEqual(all('latex', '\\begin{equation} E = mc^2 \\label{eq:e} \\end{equation}'), ['\\begin{equation} E = mc^2  \\end{equation}']);
  for (const word of ['begingroup', 'endgroup', 'global', 'require{x}', 'mmlToken{mi}[href="x"]{y}', 'ref{a}', 'eqref{a}']) {
    assert.deepEqual(all('latex', `$\\${word} x$`), [], word);
  }
  // Also when a macro body produces one.
  assert.deepEqual(all('latex', '\\newcommand{\\mk}{\\newcommand{\\z}{1}}\n$\\mk \\z$'), []);
});

test('latex: a definition body is read to its end, however long, and what is in it is not text', () => {
  const long = 'a'.repeat(1100);
  // Too long to keep: the name renders nothing, and the body is still skipped.
  assert.deepEqual(all('latex', `\\newcommand\\x{${long} $y$ \\[ u \\]}\n$\\x$ $z$`), ['z']);
  assert.deepEqual(all('latex', `\\def\\x{${long} $y$}\n$z$`), ['z']);
  assert.deepEqual(all('latex', `\\DeclareMathOperator{\\x}{${long} $y$}\n$z$`), ['z']);
  assert.deepEqual(all('latex', `\\newcommand\\x[1][${long} $y$]{b}\n$z$`), ['z']);
  // Unclosed: TeX reads the rest of the file as the body.
  assert.deepEqual(all('latex', '\\def\\a{ $x$\n\n$y$'), []);
  assert.deepEqual(all('latex', '\\newcommand{\\a}{ $x$\n\n$y$'), []);
});

test('latex: recursive and exploding macros render nothing', () => {
  assert.deepEqual(all('latex', '\\newcommand{\\loop}{\\loop x}\n$\\loop$ $y$'), ['y']);
  assert.deepEqual(all('latex', '\\def\\a{\\b\\b}\\def\\b{\\c\\c}\\def\\c{\\d\\d}\\def\\d{\\e\\e}\\def\\e{xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx}\n$\\a\\a\\a\\a\\a\\a\\a\\a\\a\\a\\a\\a\\a\\a\\a\\a$ $y$'), ['y']);
});

test('latex: the expansion budget is shared by every formula of one call', () => {
  // 40 formulas of 100 expansions each: well inside the per-formula budget,
  // far beyond what one call may spend in total.
  const defs = '\\newcommand{\\o}{o}';
  const formula = '$' + '\\o'.repeat(100) + '$';
  const texts = all('latex', [defs, ...Array.from({ length: 40 }, () => formula)].join('\n'));
  assert.ok(texts.length > 0 && texts.length < 40, `${texts.length} formulas`);
});

/** The renderer's input cap (MAX_TEX in src/texmath.ts). */
const MAX_TEX = 4000;
/**
 * The most characters one step of the expansion budget may build or read
 * again (see `expansionWork`): a substitution stops once it passes the room
 * left under the cap, by at most one argument, itself under the cap; what
 * follows the macro is rebuilt once; the text before it is moved out once;
 * and the seam after the expansion looks back at most over it.
 */
const STEP_WORK = 5 * MAX_TEX;
/** A body of 500 `#1`: all the 1,000-character body cap holds. */
const REPEAT = '#1'.repeat(500);

/** What `fn` returns, and the characters it built or read again in taking out definitions and expanding. */
function measured<T>(fn: () => T): { result: T; work: number } {
  expansionWork.chars = 0;
  const result = fn();
  return { result, work: expansionWork.chars };
}

// 500 copies of 2,900 letters: 1.45 million characters were built before the
// cap was checked, and each seam walked back over the letters, about 1.2 s
// for one such formula on every hover and every inline pass.
const REPEATED = `\\x{${'a'.repeat(2900)}}`;
const ROUTES: Array<[string, DocKind, string, number, ScanOptions | undefined]> = [
  ['a \\newcommand in Markdown', 'markdown', `$\\newcommand{\\x}[1]{${REPEAT}}$\n\n$$${REPEATED}$$`, 2, undefined],
  ['a LaTeX preamble', 'latex', `\\newcommand{\\x}[1]{${REPEAT}}\n\\[${REPEATED}\\]`, 1, undefined],
  ['markdown.math.macros', 'markdown', `$$${REPEATED}$$`, 0, { settingsMacros: { '\\x': REPEAT } }]
];
// Each bound below: the steps the formulas may spend, and reading the
// document's formulas once more to take out their definitions.
for (const [route, kind, text, line, options] of ROUTES) {
  test(`a macro from ${route} that repeats a long argument stops building at the cap`, () => {
    const d = doc(text);
    const hover = measured(() => formulaAt(d, kind, line, 3, options));
    assert.equal(hover.result, undefined);
    assert.ok(hover.work <= STEP_WORK + text.length, `the hover built ${hover.work} characters`);
    const pass = measured(() => displayFormulas(d, kind, 0, d.lineCount - 1, 60, options));
    assert.deepEqual(pass.result, []);
    assert.ok(pass.work <= STEP_WORK + text.length, `the inline pass built ${pass.work} characters`);
  });
}

test('an optional argument whose default the body repeats stops at the cap, formula by formula', () => {
  // A default of 1,000 letters, 500 times, for a formula of two characters:
  // about 0.5 s each, and a line of them spent the call's budget one by one.
  const text = `$\\newcommand{\\x}[1][${'a'.repeat(1000)}]{${REPEAT}}$\n\n${Array(50).fill('$\\x$').join(' ')}`;
  const { result, work } = measured(() => formulaAt(doc(text), 'markdown', 2, 2));
  assert.equal(result, undefined);
  assert.ok(work <= 50 * STEP_WORK + text.length, `50 formulas built ${work} characters`);
});

test('dropping a \\label rebuilds only what follows it, and spends no step', () => {
  // A macro of 110 `\label{}a` that ends by calling itself, after 2,000
  // letters: each label dropped rebuilt the formula and walked back over the
  // letters, so 400 of these took about 0.9 s a hover.
  const self = `\\newcommand{\\L}{${'\\label{}a'.repeat(110)}\\L}`;
  const text = `$${self}$\n\n${Array(40).fill(`$${'a'.repeat(2000)}\\L$`).join(' ')}`;
  const { result, work } = measured(() => formulaAt(doc(text), 'markdown', 2, 2));
  assert.equal(result, undefined);
  assert.ok(work <= 1000 * STEP_WORK + text.length, `the call built ${work} characters`);
  // A label is no expansion: five macros of 124 labels are five steps, as before.
  const labels = `\\newcommand{\\M}{${'\\label{}'.repeat(124)}}\n`;
  assert.deepEqual(all('latex', `${labels}$\\M\\M\\M\\M\\M x$`), ['x']);
  // What a label leaves joins as before, after a macro too.
  assert.deepEqual(all('latex', `${labels}$\\to\\label{a}p\\M\\alpha\\label{b}x$`), ['\\to p\\alpha x']);
});

test('taking the definitions out of a formula reads it once, however many it holds', () => {
  // 1,400 letters, then 175 definitions each followed by a letter: taking
  // each one out walked back over the letters before it. In Markdown, while
  // a formula held only braces before its definitions, each one read them
  // all again. Every formula above the cursor is read on a hover: 330 of
  // either kind took about 0.3 s and 0.14 s.
  const walk = `$${'a'.repeat(1400)}${'\\def\\q{}a'.repeat(175)}$`;
  const braces = `$${'{\\def\\q{}}'.repeat(299)}$`;
  for (const [kind, region] of [['markdown', walk], ['latex', walk], ['markdown', braces]] as const) {
    const text = `${Array(20).fill(region).join('\n')}\n$x$`;
    const { result, work } = measured(() => formulaAt(doc(text), kind, 20, 1));
    assert.equal(result?.tex, 'x');
    assert.ok(work <= 3 * text.length, `${kind}: ${work} characters for a document of ${text.length}`);
  }
});

test('latex: a command inside deep groups is looked up without walking out through them', () => {
  // 99 groups that each define something, then formulas of 1,450 `\,`:
  // each lookup walked out through every group's table, and 340 such
  // formulas on a line took about 0.3 s, on every hover and inline pass.
  const deep = Array.from({ length: 99 }, (_, k) => `{\\def\\z${String.fromCharCode(97 + (k % 26))}{1}`).join('');
  const formula = '\\,'.repeat(1450);
  const text = `${deep}\n${Array(20).fill(`\\[${formula}\\]`).join(' ')}`;
  expansionWork.tables = 0;
  assert.equal(formulaAt(doc(text), 'latex', 1, 2)?.tex, formula);
  assert.equal(expansionWork.tables, 0, `lookups walked out through ${expansionWork.tables} tables`);
  // Each group still sees its own definition, and the one outside it once it
  // closes; a global one replaces them all.
  assert.deepEqual(all('latex', '{\\def\\q{1}{\\def\\q{2}{\\def\\q{3}$\\q$}$\\q$}$\\q$}$\\q$'), ['3', '2', '1', '\\q']);
  assert.deepEqual(all('latex', '{\\def\\q{1}{\\def\\q{2}{\\gdef\\q{3}}$\\q$}$\\q$}$\\q$'), ['3', '3', '3']);
  assert.deepEqual(all('latex', '{\\def\\q{1}{\\gdef\\q{2}\\def\\q{3}$\\q$}$\\q$}$\\q$'), ['3', '2', '2']);
  // A global definition clears the open groups, and a redefinition in the
  // same group ends with it.
  assert.deepEqual(all('latex', '{\\def\\q{1}\\gdef\\q{2}\\def\\q{3}$\\q$}$\\q$'), ['3', '2']);
  assert.deepEqual(all('latex', '\\def\\q{0}{\\def\\q{1}\\def\\q{2}$\\q$}$\\q$'), ['2', '0']);
});

/**
 * Substitution as it was before it stopped at the cap: every seam joined by
 * walking back over what was built. The oracle for the test below.
 */
function substituteBefore(body: string, args: string[]): string {
  const isLetter = (c: number): boolean => (c >= 65 && c <= 90) || (c >= 97 && c <= 122);
  const endsInControlWord = (s: string): boolean => {
    let k = s.length - 1;
    while (k >= 0 && isLetter(s.charCodeAt(k))) k--;
    if (k === s.length - 1 || k < 0 || s.charCodeAt(k) !== 92) return false;
    let back = k - 1;
    while (back >= 0 && s.charCodeAt(back) === 92) back--;
    return (k - back) % 2 === 1;
  };
  if (body.indexOf('#') < 0) return body;
  let out = '';
  let seam = false;
  for (let i = 0; i < body.length; i++) {
    const c = body.charCodeAt(i);
    const d = body.charCodeAt(i + 1);
    let piece: string;
    let arg = false;
    if (c === 92) {
      piece = body.slice(i, i + 2);
      i++;
    } else if (c === 35 && d >= 49 && d <= 57) {
      piece = args[d - 49] ?? '';
      arg = true;
      i++;
    } else if (c === 35 && d === 35) {
      piece = '#';
      i++;
    } else {
      piece = body[i];
    }
    out = (seam || arg) && isLetter(piece.charCodeAt(0)) && endsInControlWord(out) ? `${out} ${piece}` : out + piece;
    seam = arg || (seam && piece === '');
  }
  return out;
}

test('expansion under the cap is what it was: seeded bodies and arguments against the old substitution', () => {
  let seed = 20261208;
  const pick = <T>(list: readonly T[]): T => {
    seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
    return list[(seed >>> 8) % list.length];
  };
  const BODY = ['a', 'p', 'x', ' ', '1', '^', '\\to', '\\sin', '\\alpha', '\\\\', '\\\\\\to', '\\#', '\\,', '#1', '#2', '#1', '#2', '##', '{#1}', '{a#2b}', '\\to#1'];
  const ARG = ['', 'p', 'h', 'xy', '1', ' ', ' q', '\\alpha', '\\to', '\\\\', '\\,', '{z}', '\\#', 'a'.repeat(700)];
  let compared = 0;
  for (let n = 0; n < 2000; n++) {
    const body = Array.from({ length: 1 + (n % 24) }, () => pick(BODY)).join('');
    const args = [pick(ARG) + pick(ARG), pick(ARG)];
    const expected = substituteBefore(body, args);
    const want = expected.trim().length > 0 && expected.length <= MAX_TEX ? [expected.trim()] : [];
    assert.deepEqual(all('latex', `\\newcommand{\\m}[2]{${body}}\n$\\m{${args[0]}}{${args[1]}}$`), want, `body ${body}, args ${JSON.stringify(args)}`);
    if (want.length) compared++;
  }
  assert.ok(compared > 1000, `${compared} expansions compared`);
  // Exactly at the cap a formula renders; one character past it, nothing.
  const def = `\\newcommand{\\x}[1]{${REPEAT}}\n`;
  assert.deepEqual(all('latex', `${def}$\\x{aaaaaaaa}$`), ['a'.repeat(MAX_TEX)]);
  assert.deepEqual(all('latex', `${def}$\\x{aaaaaaaa}1$`), []);
  assert.deepEqual(all('latex', `${def}$\\x{aaaaaaaaa}$`), []);
});

/** A distinct run of lower-case letters for each `i`: a, b, ..., z, ba, bb, ... */
function letters(i: number): string {
  let out = '';
  do {
    out = 'abcdefghijklmnopqrstuvwxyz'[i % 26] + out;
    i = Math.floor(i / 26);
  } while (i > 0);
  return out;
}

test('latex: the definition table is bounded', () => {
  const many = Array.from({ length: 2100 }, (_, i) => `\\let\\x${letters(i)}\\relax`).join('\n');
  assert.deepEqual(all('latex', `${many}\n$y$`), []);
  const bodies = Array.from({ length: 250 }, (_, i) => `\\newcommand{\\m${'abcdefghijklmnopqrstuvwxyz'[i % 26]}${'abcdefghijklmnopqrstuvwxyz'[Math.floor(i / 26)]}}{q}`).join('\n');
  // Past 200 real definitions a name is recorded as unrenderable.
  assert.deepEqual(all('latex', `${bodies}\n$\\maa$ $\\mzi$ $\\mpj$`), ['q']);
});

test('latex: a region is bounded in characters and lines', () => {
  assert.deepEqual(all('latex', `$${'x'.repeat(3100)}$ $y$`), []);
  assert.deepEqual(all('latex', `\\[${'\nx'.repeat(90)}\n\\] $y$`), []);
});

// ------------------------------------------------------------------ Markdown

test('markdown: dollar rules follow the preview', () => {
  assert.deepEqual(all('markdown', 'price $5 and $6 here'), []);
  assert.deepEqual(all('markdown', 'word$x$ and $y$word and $z$.'), ['z']);
  assert.deepEqual(all('markdown', 'escaped \\$a$ and $b\\$c$ ok'), ['b\\$c']);
  assert.deepEqual(all('markdown', 'inline $$x^2$$ block'), ['x^2']);
  assert.deepEqual(all('markdown', 'brackets \\[x\\] and \\(y\\) are text'), []);
});

test('markdown: code is not math', () => {
  assert.deepEqual(all('markdown', 'code `$a$` and ``$b$ ` $c$`` then $d$'), ['d']);
  assert.deepEqual(all('markdown', '```python\nx = $a$\n```\n$e$'), ['e']);
  assert.deepEqual(all('markdown', 'para\n\n    $indented$\n\n$f$'), ['f']);
  assert.deepEqual(all('markdown', '<!-- $g$ -->\n$h$ <!-- $i$ --> $j$'), ['h', 'j']);
});

test('markdown: link destinations, autolinks, bare URLs and HTML tags are not math', () => {
  assert.deepEqual(all('markdown', 'see [here](http://x.org/$y$) ok $w$'), ['w']);
  assert.deepEqual(all('markdown', '[$a$](u) and $b$'), ['a', 'b']);
  assert.deepEqual(all('markdown', '[a](<x $y$ z>) $w$'), ['w']);
  assert.deepEqual(all('markdown', '<http://x.org/$y$> $w$'), ['w']);
  assert.deepEqual(all('markdown', 'at http://x.org/$y$ and $w$'), ['w']);
  assert.deepEqual(all('markdown', '<a href="$x$" title=\'$z$\'>t</a> $w$'), ['w']);
  // Not tags: the attributes do not parse, so the preview reads math.
  assert.deepEqual(all('markdown', 'a < b and $x$ > c'), ['x']);
  assert.deepEqual(all('markdown', 'if a<b and $x$ c>d'), ['x']);
});

test('markdown: right after an opening HTML tag the plugin reads no inline math', () => {
  // Its rule returns false when the last token is an opening tag that
  // matches /^<\w+.+[^/]>$/, until another token (a tag, a code span, a
  // line break, a link) comes.
  assert.deepEqual(all('markdown', '<span>$x$</span> $w$'), ['w']);
  assert.deepEqual(all('markdown', '<span>text $x$'), []);
  assert.deepEqual(all('markdown', '<span class="a">$x$ `c` $y$'), ['y']);
  assert.deepEqual(all('markdown', '<span>\n$x$'), ['x']);
  // Too short for the pattern, self-closing, or a closing tag: math as usual.
  assert.deepEqual(all('markdown', '<b>$x$ <br/>$y$ </span>$z$'), ['x', 'y', 'z']);
  // $$...$$ is another rule, which does not look.
  assert.deepEqual(all('markdown', '<span>$$x$$'), ['x']);
});

test('markdown: $$ blocks and math fences are display math', () => {
  const d = doc('$$\na^2 + b^2\n$$\n\n```math\nc^2\n```\n\n$$d$$');
  const found = formulasIn(d, 'markdown', 0, d.lineCount - 1);
  assert.deepEqual(found.map((f) => [f.tex.trim(), f.display]), [['a^2 + b^2', true], ['c^2', true], ['d', true]]);
});

test('markdown: an unclosed $$ block swallows the rest of the document, as in the preview', () => {
  assert.deepEqual(all('markdown', '$$\na\n\nlater $b$'), []);
});

test('markdown: a heading or a new block ends inline math', () => {
  assert.deepEqual(all('markdown', '# Title $\\alpha$\n$after$ heading'), ['\\alpha', 'after']);
  assert.deepEqual(all('markdown', 'open $a\n- item b$'), []);
});

test('markdown: definitions persist to later formulas (KaTeX globalGroup)', () => {
  assert.deepEqual(all('markdown', '$$\\newcommand{\\RR}{\\mathbb{R}}$$\n\nthen $\\RR^n$'), ['\\mathbb{R}^n']);
});

test('markdown: \\let, \\edef, \\xdef and \\futurelet in math make their name unrenderable for later formulas', () => {
  // The preview's KaTeX runs them with globalGroup, so they persist; they are
  // not modelled, so the name renders nothing rather than its built-in meaning.
  assert.deepEqual(all('markdown', '$\\let\\vec\\mathbf$\n\nthen $\\vec{v}$ $w$'), ['w']);
  assert.deepEqual(all('markdown', '$\\let\\vec=\\mathbf$ then $\\vec{v}$ $w$'), ['w']);
  assert.deepEqual(all('markdown', '$\\edef\\vec{\\mathbf}$\n\nthen $\\vec{v}$ $w$'), ['w']);
  assert.deepEqual(all('markdown', '$\\xdef\\vec#1{\\mathbf{#1}}$ then $\\vec{v}$ $w$'), ['w']);
  assert.deepEqual(all('markdown', '$\\futurelet\\vec\\a\\b$ then $\\vec{v}$ $w$'), ['w']);
  // A later definition in the same formula is still read.
  assert.deepEqual(all('markdown', '$\\let\\a\\b \\renewcommand\\vec{\\mathbf}$\n\nthen $\\vec{v}$'), ['\\mathbf{v}']);
  // After a definition that cannot be read, later ones in the formula render nothing.
  assert.deepEqual(all('markdown', '$\\newcommand\\x[a]{y} \\renewcommand\\vec{\\mathbf}$ then $\\vec{v}$ $w$'), ['w']);
});

test('markdown: a definition after other math in its formula renders nothing later', () => {
  // KaTeX stops at the first error, so whether it reached the definition
  // depends on whether what came before it rendered, which is not known here.
  assert.deepEqual(all('markdown', '$\\def\\g#1{\\glo#1}$ $\\g{bal}\\def\\cdot{X}$ $a\\cdot b$'), ['\\glo bal']);
  assert.deepEqual(all('markdown', '$x \\newcommand\\R{\\mathbb R}$ $\\R$'), ['x']);
  // Definitions first, or only braces before them, are read as usual.
  assert.deepEqual(all('markdown', '$\\newcommand\\R{\\mathbb R} x$ $\\R$'), ['x', '\\mathbb R']);
  assert.deepEqual(all('markdown', '$\\def\\a{1} \\def\\b{2}$ ${ \\gdef\\c{3}}$ $\\a\\b\\c$').slice(-1), ['123']);
});

test('markdown: settings macros are used, and bounded', () => {
  assert.deepEqual(all('markdown', '$\\RR \\f{x}$', { settingsMacros: { '\\RR': '\\mathbb{R}', '\\f': 'f(#1)' } }), ['\\mathbb{R} f(x)']);
  // A name that is not a control sequence is ignored.
  assert.deepEqual(all('markdown', '$a$', { settingsMacros: { a: 'b', '\\a b': 'c' } }), ['a']);
  // Too many: the document renders nothing rather than some of them.
  const many: Record<string, string> = {};
  for (let i = 0; i < 300; i++) many[`\\m${'abcdefghijklmnopqrstuvwxyz'[i % 26]}${'abcdefghijklmnopqrstuvwxyz'[Math.floor(i / 26)]}`] = 'x';
  assert.deepEqual(all('markdown', '$a$', { settingsMacros: many }), []);
});

test('notebook markdown cells also take a bare \\begin block after a blank line', () => {
  const text = 'cell\n\n\\begin{align}\na &= b\n\\end{align}';
  assert.deepEqual(all('markdown', text), []);
  assert.deepEqual(all('notebook-markdown', text), ['\\begin{align}\na &= b\n\\end{align}']);
});

// ------------------------------------------------------------------ positions and bounds

test('formulaAt finds the region under the cursor only', () => {
  const d = doc('text $a+b$ more\n$$\nc\n$$');
  assert.equal(formulaAt(d, 'markdown', 0, 7)?.tex, 'a+b');
  assert.equal(formulaAt(d, 'markdown', 0, 2), undefined);
  assert.equal(formulaAt(d, 'markdown', 2, 0)?.tex.trim(), 'c');
});

test('a document over a million characters renders nothing', () => {
  const big = `$a$\n${'x'.repeat(1_000_001)}`;
  assert.deepEqual(all('markdown', big), []);
  assert.deepEqual(all('latex', big), []);
});

test('the inline preview takes display formulas only, one per line, at most max', () => {
  const d = doc('$a$ and $$b$$ and $$c$$\n\\[ d \\]\n\\[ e \\]\n\\[ f \\]');
  assert.deepEqual(displayFormulas(d, 'latex', 0, 3, 3), [
    { line: 0, latex: 'b' },
    { line: 1, latex: ' d ' },
    { line: 2, latex: ' e ' }
  ]);
  // A formula that ends below the range is not drawn in it.
  assert.deepEqual(displayFormulas(doc('\\[ x\ny \\]'), 'latex', 0, 0, 10), []);
});

test('latex: after a file this scan cannot read, a formula with a command renders nothing', () => {
  const text = '$\\div F$ $x + y$ $\\frac{a}{b}$';
  // Before the file is read, everything; after it, only what uses no command.
  assert.deepEqual(all('latex', `${text}\n\\input{macros}\n${text}`), ['\\div F', 'x + y', '\\frac{a}{b}', 'x + y']);
  assert.deepEqual(all('latex', `\\include{defs}\n${text}`), ['x + y']);
  assert.deepEqual(all('latex', `\\usepackage{mydefs}\n${text}`), ['x + y']);
  assert.deepEqual(all('latex', `\\usepackage{amsmath, mydefs}\n${text}`), ['x + y']);
  assert.deepEqual(all('latex', `\\documentclass{mythesis}\n${text}`), ['x + y']);
  // Known packages and classes leave the built-ins alone.
  assert.equal(all('latex', `\\documentclass[11pt]{article}\n\\usepackage{amsmath,amssymb}\n${text}`).length, 3);
});
