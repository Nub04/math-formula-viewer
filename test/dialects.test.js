'use strict';

// Per-dialect pipeline tests: source text -> statements -> parse -> emit -> LaTeX.
//
// These run against the TypeScript sources through esbuild (see the npm
// script), not against the built bundle, so a failure points at the dialect
// table rather than at the packaging.
//
// Every case states the LaTeX it expects in full. Asserting "something was
// produced" would pass for a formula rendered wrongly, which is the failure
// mode that actually matters here: a wrong table entry still renders, it just
// renders a lie.

const { dialectFor } = require('../src/dialects/index');
const { Parser } = require('../src/parser');
const { toLatex, latexIdent, literalIdent, isMathematical } = require('../src/emit');
const { lineFormulas } = require('../src/line');
const { DEFAULT_LIMITS } = require('../src/types');

let passed = 0;
const failures = [];

/** Render `expr` the way the extension would, for `languageId`. */
function render(languageId, expr) {
  const dialect = dialectFor(languageId);
  if (!dialect) throw new Error(`no dialect for ${languageId}`);
  return toLatex(Parser.parse(expr, dialect, DEFAULT_LIMITS), dialect);
}

function eq(label, actual, expected) {
  if (actual === expected) {
    passed++;
    console.log(`  ok   ${label}`);
  } else {
    failures.push(label);
    console.log(`  FAIL ${label}\n         got      ${actual}\n         expected ${expected}`);
  }
}

/** The whole statement path, as the inline preview drives it. */
function line(label, languageId, source, expected) {
  const formulas = lineFormulas(languageId, source, DEFAULT_LIMITS);
  if (formulas.length === 0) {
    failures.push(label);
    console.log(`  FAIL ${label}\n         nothing drawn from: ${source}`);
    return;
  }
  eq(label, formulas[0], expected);
}

/**
 * A line on which nothing may be drawn: every statement on it either fails to
 * parse or is refused by the mathematical-content gate, which is what both
 * the hover and the inline preview consult before rendering.
 */
function silent(label, languageId, source) {
  eq(label, lineFormulas(languageId, source, DEFAULT_LIMITS).join(' | '), '');
}

/** A parse that must fail, so a non-formula line stays silent. */
function rejects(label, languageId, expr) {
  let threw = false;
  try {
    render(languageId, expr);
  } catch {
    threw = true;
  }
  eq(label, threw, true);
}

console.log('dialects: source -> LaTeX\n');

// ---------------------------------------------------------------- Rust
console.log('rust');
eq('rust method sqrt', render('rust', 'x.sqrt()'), '\\sqrt{x}');
// Multi-character names go through \mathit{}; single characters stay bare.
eq(
  'rust method sqrt on a group',
  render('rust', '(dx * dx + dy * dy).sqrt()'),
  '\\sqrt{\\mathit{dx} \\cdot \\mathit{dx} + \\mathit{dy} \\cdot \\mathit{dy}}'
);
eq('rust powi', render('rust', 'x.powi(2)'), 'x^{2}');
eq('rust hypot receiver promotion', render('rust', 'x.hypot(y)'), '\\sqrt{x^{2}+y^{2}}');
eq('rust free function', render('rust', 'f64::sqrt(x)'), '\\sqrt{x}');
eq('rust consts', render('rust', 'std::f64::consts::PI'), '\\pi');
eq('rust as cast is transparent', render('rust', 'n as f64'), 'n');
eq(
  'rust as inside arithmetic',
  render('rust', 'total as f64 / count as f64'),
  '\\frac{\\mathit{total}}{\\mathit{count}}'
);
// A transparent cast passes its operand's grouping through with it.
eq('rust cast of a sum times c', render('rust', '(a + b) as f64 * c'), '\\left(a + b\\right) \\cdot c');
eq('rust c times a cast sum', render('rust', 'c * (a + b) as f64'), 'c \\cdot \\left(a + b\\right)');
eq('rust minus a cast difference', render('rust', 'x - (a - b) as f64'), 'x - \\left(a - b\\right)');
eq('rust (n - 1) as f64 * h', render('rust', '(n - 1) as f64 * h'), '\\left(n - 1\\right) \\cdot h');
eq('rust cast sum over n', render('rust', '(x - y) as f64 / n'), '\\frac{x - y}{n}');
eq('rust cast sum alone', render('rust', '(a + b) as f64'), 'a + b');
// A cast to an integer type truncates: `x as i32 / 2` is an integer division.
eq('rust as an integer type truncates', render('rust', 'x as i32'), '\\operatorname{trunc}\\left(x\\right)');
line('rust integer cast halved', 'rust', 'let y = x as i32 / 2;', 'y = \\operatorname{trunc}\\left(\\frac{\\operatorname{trunc}\\left(x\\right)}{2}\\right)');
line('rust index from a quotient', 'rust', 'let k = (t / dt) as usize;', 'k = \\operatorname{trunc}\\left(\\frac{t}{\\mathit{dt}}\\right)');
line('rust float casts stay a fraction', 'rust', 'let y = total as f64 / count as f64;', 'y = \\frac{\\mathit{total}}{\\mathit{count}}');
eq('rust reference is transparent', render('rust', '&v'), 'v');
eq('rust mul_add', render('rust', 'a.mul_add(b, c)'), 'a \\cdot b + c');
eq('rust ^ stays xor', render('rust', 'a ^ b'), 'a \\oplus b');
line(
  'rust let statement',
  'rust',
  '    let d = (x * x + y * y).sqrt();',
  'd = \\sqrt{x \\cdot x + y \\cdot y}'
);

// ---------------------------------------------------------------- Java
console.log('java');
eq('java Math.sqrt', render('java', 'Math.sqrt(x)'), '\\sqrt{x}');
eq('java Math.pow', render('java', 'Math.pow(x, 2)'), 'x^{2}');
eq('java Math.PI', render('java', 'Math.PI'), '\\pi');
eq('java Math.hypot', render('java', 'Math.hypot(a, b)'), '\\sqrt{a^{2}+b^{2}}');
eq('java StrictMath', render('java', 'StrictMath.log(x)'), '\\ln\\left(x\\right)');
eq('java floorMod', render('java', 'Math.floorMod(a, b)'), 'a\\bmod b');
eq('java ^ stays xor', render('java', 'a ^ b'), 'a \\oplus b');
line(
  'java assignment',
  'java',
  '        double h = Math.sqrt(a * a + b * b);',
  'h = \\sqrt{a \\cdot a + b \\cdot b}'
);

// ---------------------------------------------------------------- C#
console.log('csharp');
eq('csharp PascalCase Sqrt', render('csharp', 'Math.Sqrt(x)'), '\\sqrt{x}');
eq('csharp PascalCase Pow', render('csharp', 'Math.Pow(x, 3)'), 'x^{3}');
eq('csharp MathF', render('csharp', 'MathF.Abs(v)'), '\\left|v\\right|');
eq('csharp System.Math', render('csharp', 'System.Math.Atan2(y, x)'), '\\operatorname{atan2}\\left(y,\\;x\\right)');
eq('csharp Math.PI', render('csharp', 'Math.PI'), '\\pi');
eq('csharp Log with base', render('csharp', 'Math.Log(x, 2)'), '\\log_{2}\\left(x\\right)');
line(
  'csharp assignment',
  'csharp',
  '            var r = Math.Sqrt(dx * dx + dy * dy);',
  'r = \\sqrt{\\mathit{dx} \\cdot \\mathit{dx} + \\mathit{dy} \\cdot \\mathit{dy}}'
);

// ---------------------------------------------------------------- JavaScript
console.log('javascript');
eq('js Math.sqrt', render('javascript', 'Math.sqrt(x)'), '\\sqrt{x}');
eq('js ** is a power', render('javascript', 'x ** 2'), 'x^{2}');
eq('js ** is right associative', render('javascript', '2 ** 3 ** 2'), '2^{3^{2}}');
// A prefix operator right before `**` is a SyntaxError in JavaScript and
// TypeScript, so the line means nothing and is not drawn.
for (const id of ['javascript', 'javascriptreact', 'typescript', 'typescriptreact']) {
  silent(`${id} -x ** 2 is not drawn`, id, 'const y = -x ** 2;');
  silent(`${id} +a ** 2 is not drawn`, id, 'z = +a ** 2');
}
silent('js ~x ** 2 is not drawn', 'javascript', 'y = ~x ** 2');
silent('js !x ** 2 is not drawn', 'javascript', 'y = !x ** 2');
silent('js a * -x ** 2 is not drawn', 'javascript', 'y = a * -x ** 2');
silent('js 2 ** -x ** 2 is not drawn', 'javascript', 'y = 2 ** -x ** 2');
silent('ts -x! ** 2 is not drawn', 'typescript', 'y = -x! ** 2');
line('js (-x) ** 2 keeps its group', 'javascript', 'y = (-x) ** 2', 'y = \\left(-x\\right)^{2}');
line('js 2 ** -x', 'javascript', 'y = 2 ** -x', 'y = 2^{-x}');
line('js -(x ** 2)', 'javascript', 'y = -(x ** 2)', 'y = -\\left(x^{2}\\right)');
line('js x! ** 2', 'typescript', 'y = x! ** 2', 'y = x^{2}');
eq('js ^ stays xor', render('javascript', 'a ^ b'), 'a \\oplus b');
eq('js Math.PI', render('javascript', 'Math.PI'), '\\pi');
eq('js Math.hypot', render('javascript', 'Math.hypot(a, b)'), '\\sqrt{a^{2}+b^{2}}');
eq('typescript shares the dialect', render('typescript', 'Math.cbrt(v)'), '\\sqrt[3]{v}');
line(
  'js const assignment',
  'javascript',
  '  const area = Math.PI * r ** 2;',
  '\\mathit{area} = \\pi \\cdot r^{2}'
);

// ---------------------------------------------------------------- ++ and --
// An increment or decrement is not two signs: `--x` is x - 1 with a side
// effect, never -(-x), and `x++ + 1` is not x + +(+1). Not drawn.
console.log('increment and decrement');
for (const [id, source] of [
  ['c', 'y = --x;'],
  ['c', 'y = ++x * 2;'],
  ['c', 'y = x++ + 1;'],
  ['cpp', 'double y = x-- * 2;'],
  ['java', 'int y = --x;'],
  ['csharp', 'var y = x-- * 2;'],
  ['javascript', 'const y = ++x ** 2;'],
  ['typescript', 'const y = --x;'],
  ['go', 'y := --x'],
  ['kotlin', 'val y = --x'],
  ['swift', 'let y = --x'],
  ['scala', 'val y = --x'],
  ['dart', 'var y = --x;'],
  ['glsl', 'float y = --x;'],
  ['hlsl', 'float y = --x;'],
  ['wgsl', 'let y = --x;'],
  ['metal', 'float y = --x;']
]) {
  silent(`${id} ${source} is not drawn`, id, source);
}
// Two separate signs are still two signs.
line('c - -x', 'c', 'y = - -x;', 'y = -\\left(-x\\right)');
line('c a - -b', 'c', 'y = a - -b;', 'y = a - -b');
// Where `--x` is two signs, it is drawn as two.
line('python --x', 'python', 'y = --x', 'y = -\\left(-x\\right)');
line('rust --x', 'rust', 'let y = --x;', 'y = -\\left(-x\\right)');

// ---------------------------------------------------------------- HP PPL
console.log('hpppl');
eq('hpppl ^ is exponentiation', render('hpppl', 'X^2'), 'X^{2}');
eq('hpppl ^ is right associative', render('hpppl', '2^3^2'), '2^{3^{2}}');
eq('hpppl SIN', render('hpppl', 'SIN(X)'), '\\sin\\left(X\\right)');
eq('hpppl lower case sin', render('hpppl', 'sin(X)'), '\\sin\\left(X\\right)');
eq('hpppl LN is natural log', render('hpppl', 'LN(X)'), '\\ln\\left(X\\right)');
eq('hpppl LOG is base ten', render('hpppl', 'LOG(X)'), '\\log_{10}\\left(X\\right)');
eq('hpppl pi symbol', render('hpppl', 'π'), '\\pi');
eq('hpppl root symbol', render('hpppl', '√(9)'), '\\sqrt{9}');
// HP PPL's MOD has no confirmed precedence beside * and /: never drawn.
silent('hpppl MOD as a word operator', 'hpppl', 'R := A MOD B;');
eq('hpppl AND as a word operator', render('hpppl', 'A AND B'), 'A \\land B');
eq('hpppl NOT prefix', render('hpppl', 'NOT A'), '\\lnot A');
eq('hpppl COMB', render('hpppl', 'COMB(N,K)'), '\\binom{N}{K}');
line('hpppl := assignment', 'hpppl', '  Y:=π*R^2;', 'Y = \\pi \\cdot R^{2}');
// Symbols inside a longer name are kept, not silently deleted.
eq('hpppl θ1 keeps its theta', render('hpppl', 'θ1 + 1'), '\\theta_{1} + 1');
eq('hpppl Δx/Δt keeps its deltas', render('hpppl', 'Δx/Δt'), '\\frac{\\Delta x}{\\Delta t}');
eq('hpppl σ_x', render('hpppl', 'σ_x'), '\\sigma_{x}');
eq('hpppl πr', render('hpppl', '2*πr'), '2 \\cdot \\pi r');
eq('hpppl xμ', render('hpppl', 'xμ'), 'x \\mu');
eq('hpppl √x is the square root of x', render('hpppl', '√x'), '\\sqrt{x}');
line('hpppl assigned Greek name', 'hpppl', '  Δv:=a*Δt;', '\\Delta v = a \\cdot \\Delta t');
// Built-in names are reached in any case (SIN, sin), but variables keep
// their case: PI and pi, A and a are different names on the Prime.
// Whether HP PPL chains comparisons is not documented: a comparison
// compared again without brackets is not drawn.
silent('hpppl a comparison compared again', 'hpppl', 'y := a < b == c;');
silent('hpppl a chain of two orderings', 'hpppl', 'y := a < b < c;');
line('hpppl bracketed comparisons are drawn', 'hpppl', 'y := (a < b) == c;', 'y = \\left(\\left(a < b\\right) = c\\right)');
line('hpppl one comparison is drawn', 'hpppl', 'y := a < b;', 'y = \\left(a < b\\right)');
line('hpppl a variable PI leaves pi the constant', 'hpppl', 'PI := pi*2;', '\\mathit{PI} = \\pi \\cdot 2');
line('hpppl A and a are two variables', 'hpppl', 'A := a*2;', 'A = a \\cdot 2');
line('python Greek name is drawn as its letter', 'python', 'λ = c / f', '\\lambda = \\frac{c}{f}');
// An assignment's formula includes its label, so a label with a letter
// that has no glyph here (`café`, `µ`, `ß`) leaves the line undrawn rather
// than showing the value alone.
silent('python name cut by a letter outside ASCII renders nothing', 'python', 'café = a * b');
silent('python micro sign name renders nothing', 'python', 'µ = m / n');
silent('c sharp s name renders nothing', 'c', 'ß = a + b;');
silent('csharp Cyrillic name renders nothing', 'csharp', 'var Ж = a / b;');
// An update's label is the same: `µ += m / n` was drawn with a box for µ,
// and `café += a * b` as caf += ab.
silent('python micro sign update renders nothing', 'python', 'µ += m / n');
silent('python update cut by a letter outside ASCII renders nothing', 'python', 'café += a * b');
silent('cpp micro sign update renders nothing', 'cpp', 'µ += m / n;');
silent('python indexed update with a letter outside ASCII renders nothing', 'python', 'µ[i] += m / n');
line('python Greek update is drawn', 'python', 'λ += c / f', '\\lambda \\mathrel{+}= \\frac{c}{f}');
// A Roman numeral or a circled letter has case but is not a letter, and a
// letterlike symbol (ℏ, ℓ, ℝ) is a letter without case: none is read as a
// name, so the line renders nothing rather than a value without its label.
silent('cpp Roman numeral name renders nothing', 'cpp', 'ⅰ = 3 * x');
silent('cpp upper Roman numeral name renders nothing', 'cpp', 'Ⅱ = a - b');
silent('cpp Roman numeral inside a name renders nothing', 'cpp', 'xⅰ = a + b');
silent('cpp Roman numeral index renders nothing', 'cpp', 'y[ⅰ] = a + b');
silent('c circled letter name renders nothing', 'c', 'ⓘ = a * b;');
silent('julia ℏ name renders nothing', 'julia', 'ℏ = h / (2π)');
silent('julia ℓ name renders nothing', 'julia', 'ℓ = 2π * r');

// ---------------------------------------------------------------- Python
console.log('python');
// `**` binds tighter than a unary operator on its left: -x**2 is -(x**2).
eq('python -x**2 negates the power', render('python', '-x**2'), '-\\left(x^{2}\\right)');
eq('python -2**2 negates the power', render('python', '-2**2'), '-\\left(2^{2}\\right)');
silent('python ~x**2, a bitwise complement, is not drawn', 'python', 'y = ~x**2');
eq('python (-x)**2 keeps its group', render('python', '(-x)**2'), '\\left(-x\\right)^{2}');
eq('python 2**-x', render('python', '2**-x'), '2^{-x}');
eq('python 2**-x*y', render('python', '2**-x*y'), '2^{-x} \\cdot y');
eq('python -a*b', render('python', '-a*b'), '-a \\cdot b');
line('python y = -x**2', 'python', 'y = -x**2 + 1', 'y = -\\left(x^{2}\\right) + 1');
// Prefix operators that bind tighter than every infix operator are unchanged.
eq('rust -x as f64', render('rust', '-x as f64'), '-x');
eq('c -a*b', render('c', '-a*b'), '-a \\cdot b');

// ------------------------------------------------- regressions in old dialects
console.log('existing dialects unchanged');
eq('c ^ still xor', render('c', 'a ^ b'), 'a \\oplus b');
eq('c sqrt', render('cpp', 'sqrt(x)'), '\\sqrt{x}');
eq('c log is natural', render('c', 'log(x)'), '\\ln\\left(x\\right)');
eq('python ** power', render('python', 'x ** 2'), 'x^{2}');
eq('python log is natural', render('python', 'math.log(x)'), '\\ln\\left(x\\right)');

// ------------------------------------------------- statement keywords
console.log('statement keywords are not functions');
silent('c if', 'c', '    if (x > 0)');
silent('c while', 'c', '    while (n > 0)');
silent('c switch', 'c', '    switch (a + b)');
silent('c return of a product', 'c', '    return (a + b) * c;');
silent('c return of a group', 'c', '    return (a + b);');
silent('cpp throw', 'cpp', '    throw (x + 1);');
silent('rust return', 'rust', '    return (a + b) * c;');
silent('python return', 'python', '    return (a + b) * c');
silent('javascript await', 'javascript', '    await (a + b);');
eq('a keyword argument does not hide a real call', isMathematical(Parser.parse('sqrt(x)', dialectFor('c'), DEFAULT_LIMITS), dialectFor('c')), true);
line('a name that merely starts with a keyword', 'c', 'y = iffy(x) + returned;', 'y = \\operatorname{iffy}\\left(x\\right) + \\mathit{returned}');

// ------------------------------------------------- generic arguments
console.log('generic arguments are not comparisons');
silent('cpp vector declaration', 'cpp', '    std::vector<int> v;');
silent('java list declaration', 'java', '    List<Double> xs;');
silent('java nested generic', 'java', '    List<List<Integer>> rows;');
line('cpp static_cast', 'cpp', '    double r = static_cast<double>(n) / d;', 'r = \\frac{n}{d}');
silent('rust turbofish-free generic', 'rust', '    let v = Vec<f64> x;');
silent('csharp generic', 'csharp', '    List<double> xs;');
line('c single comparison', 'c', 'ok = a < b;', '\\mathit{ok} = \\left(a < b\\right)');
line('c comparisons joined by a logical operator', 'c', 'ok = a < b && c > d;', '\\mathit{ok} = \\left(a < b \\land c > d\\right)');
// Python chains comparisons, so there a chain is mathematics.
eq('python chained comparison', isMathematical(Parser.parse('0 <= i < n', dialectFor('python'), DEFAULT_LIMITS), dialectFor('python')), true);

// ------------------------------------------------- block colons
console.log('a colon that opens a block is not a type annotation');
line('c case label', 'c', '    case 1: y = a * b; break;', 'y = a \\cdot b');
line('python one-line if', 'python', '    if c: y = a * b', 'y = a \\cdot b');
line('python one-line else', 'python', '    else: y = a * b', 'y = a \\cdot b');
line('python one-line elif', 'python', '    elif c > 0: y = a * b', 'y = a \\cdot b');
line('python case', 'python', '        case 1: y = a * b', 'y = a \\cdot b');
line('python for', 'python', '    for i in r: y = a * b', 'y = a \\cdot b');
// Real annotations still name the variable before the colon.
line('python annotation', 'python', 'total: float = a + b', '\\mathit{total} = a + b');
line('rust annotation', 'rust', '    let v: f64 = a * b;', 'v = a \\cdot b');
line('typescript annotation', 'typescript', '  const area: number = w * h;', '\\mathit{area} = w \\cdot h');
// Modifiers and soft keywords can start an annotated declaration.
line('typescript private field', 'typescript', '  private area: number = w * h;', '\\mathit{area} = w \\cdot h');
line('typescript public field', 'typescript', '  public total: number = a + b;', '\\mathit{total} = a + b');
line('python field named default', 'python', '    default: float = a * b', '\\mathit{default} = a \\cdot b');
// `case` with nothing before its colon is a name too, not a label.
line('python field named case', 'python', '    case: int = a * b', '\\mathit{case} = a \\cdot b');
line('typescript field named case', 'typescript', '  case: number = w * h;', '\\mathit{case} = w \\cdot h');
line('python case wildcard', 'python', '        case _: y = a * b', 'y = a \\cdot b');

// ------------------------------------------------- identifiers
console.log('identifiers');
eq('a_b subscript', latexIdent('a_b'), 'a_{b}');
eq('x1 digit subscript', latexIdent('x1'), 'x_{1}');
// A base that already carries a subscript is braced before it takes another.
eq('x1_new is not a double subscript', latexIdent('x1_new'), '{x_{1}}_{\\mathit{new}}');
eq('dx1_dt is not a double subscript', latexIdent('dx1_dt'), '{\\mathit{dx}_{1}}_{\\mathit{dt}}');
eq('a_b_c nests', latexIdent('a_b_c'), 'a_{b_{c}}');

// ------------------------------------------------- scientific literals
console.log('scientific literals');
// `1 \times 10^{-3}` is a product: raised to a power it needs its own group,
// or TeX sees a double exponent and squares only the ten.
eq('c pow of a scientific literal', render('c', 'pow(1e-3, 2)'), '\\left(1 \\times 10^{-3}\\right)^{2}');
eq('python ** on a scientific literal', render('python', '2.5e3**n'), '\\left(2.5 \\times 10^{3}\\right)^{n}');
eq('python factorial of a scientific literal', render('python', 'factorial(1e3)'), '\\left(1 \\times 10^{3}\\right)!');
// Everywhere else it reads as before.
eq('c negative scientific literal', render('c', '-1e-6'), '-1 \\times 10^{-6}');
eq('c scientific times x', render('c', '1e-3 * x'), '1 \\times 10^{-3} \\cdot x');
eq('c x times scientific', render('c', 'x * 1e-3'), 'x \\cdot 1 \\times 10^{-3}');
eq('c x over scientific', render('c', 'x / 1e3'), '\\frac{x}{1 \\times 10^{3}}');
eq('c x to a scientific power', render('c', 'pow(x, 1e-3)'), 'x^{1 \\times 10^{-3}}');
eq('c plain literal base', render('c', 'pow(2.5, 2)'), '2.5^{2}');

// ------------------------------------------------- modulo
console.log('modulo is grouped where it meets other arithmetic');
// `\bmod` is set with wide spaces and reads looser than `+` and `\cdot`:
// `i \bmod n \cdot s` reads as i mod (n s), the opposite of what C computes.
// C's `%` and `fmod` truncate (the sign follows the dividend), so they are
// drawn as `\operatorname{rem}(a, b)`, which carries its own grouping;
// Python's floored `%` is still `\bmod` and still grouped.
eq('c (i % n) * stride', render('c', '(i % n) * stride'), '\\operatorname{rem}\\left(i,\\;n\\right) \\cdot \\mathit{stride}');
eq('c a * b % c', render('c', 'a * b % c'), '\\operatorname{rem}\\left(a \\cdot b,\\;c\\right)');
eq('c a % b + c', render('c', 'a % b + c'), '\\operatorname{rem}\\left(a,\\;b\\right) + c');
eq('c a + b % c', render('c', 'a + b % c'), 'a + \\operatorname{rem}\\left(b,\\;c\\right)');
eq('c fmod(a, b) * c', render('c', 'fmod(a, b) * c'), '\\operatorname{rem}\\left(a,\\;b\\right) \\cdot c');
eq('python (i % n) * s', render('python', '(i % n) * s'), '\\left(i \\bmod n\\right) \\cdot s');
eq('rust rem_euclid times s', render('rust', 'x.rem_euclid(3) * s'), '\\left(x\\bmod 3\\right) \\cdot s');
silent('hpppl A MOD B * C', 'hpppl', 'R := A MOD B * C;');
// A comparison or a bare assignment needs no group.
eq('c a % b == 0', render('c', 'a % b == 0'), '\\operatorname{rem}\\left(a,\\;b\\right) = 0');
eq('c i % n', render('c', 'i % n'), '\\operatorname{rem}\\left(i,\\;n\\right)');
eq('javascript i % n', render('javascript', 'i % n'), '\\operatorname{rem}\\left(i,\\;n\\right)');
// A fraction, a floor and a power already read as one unit beside the
// modulo; a sign, a scientific literal or another modulo do not.
// C's `%` takes integers only (C11 6.5.5p2), so a division that is its
// operand is an integer division, which truncates: (7 / 2) % 2 is 1.
eq('c a / b % c', render('c', 'a / b % c'), '\\operatorname{rem}\\left(\\operatorname{trunc}\\left(\\frac{a}{b}\\right),\\;c\\right)');
eq('python a // b % c', render('python', 'a // b % c'), '\\left\\lfloor \\frac{a}{b} \\right\\rfloor \\bmod c');
eq('python a % b**2', render('python', 'a % b**2'), 'a \\bmod b^{2}');
eq('python a**2 % b', render('python', 'a**2 % b'), 'a^{2} \\bmod b');
eq('javascript a ** 2 % b', render('javascript', 'a ** 2 % b'), '\\operatorname{rem}\\left(a^{2},\\;b\\right)');
eq('c a % pow(b, 2)', render('c', 'a % pow(b, 2)'), '\\operatorname{rem}\\left(a,\\;b^{2}\\right)');
silent('hpppl A MOD B^2', 'hpppl', 'R := A MOD B^2;');
// Power binds before negation (HP 39g+ manual, 'Algebraic precedence order
// of evaluation': ^ ranks above negation): -2^2 is -4.
eq('hpppl -A^2 negates the power', render('hpppl', '-A^2'), '-\\left(A^{2}\\right)');
eq('hpppl -2^2 negates the power', render('hpppl', '-2^2'), '-\\left(2^{2}\\right)');
eq('hpppl 3*-X^2', render('hpppl', '3*-X^2'), '3 \\cdot -\\left(X^{2}\\right)');
eq('hpppl 2^-3', render('hpppl', '2^-3'), '2^{-3}');
eq('hpppl (-A)^2 keeps its group', render('hpppl', '(-A)^2'), '\\left(-A\\right)^{2}');
silent('hpppl -A MOD B', 'hpppl', 'R := -A MOD B;');
line('hpppl y := -A^2', 'hpppl', 'y := -A^2;', 'y = -\\left(A^{2}\\right)');
eq('c a % (b / c)', render('c', 'a % (b / c)'), '\\operatorname{rem}\\left(a,\\;\\operatorname{trunc}\\left(\\frac{b}{c}\\right)\\right)');
eq('go (a + b / c) % n', render('go', '(a + b / c) % n'), '\\operatorname{rem}\\left(a + \\operatorname{trunc}\\left(\\frac{b}{c}\\right),\\;n\\right)');
// Where `%` also takes floating-point values, a division stays a fraction.
eq('java a / b % c', render('java', 'a / b % c'), '\\operatorname{rem}\\left(\\frac{a}{b},\\;c\\right)');
line('c int remainder of a quotient', 'c', 'int r = a / b % c;', 'r = \\operatorname{rem}\\left(\\operatorname{trunc}\\left(\\frac{a}{b}\\right),\\;c\\right)');
eq('c -a % b', render('c', '-a % b'), '\\operatorname{rem}\\left(-a,\\;b\\right)');
// A floating-point operand of C's `%` does not compile: nothing is drawn.
rejects('c 1e3 % c', 'c', '1e3 % c');
eq('c a % b % c', render('c', 'a % b % c'), '\\operatorname{rem}\\left(\\operatorname{rem}\\left(a,\\;b\\right),\\;c\\right)');
eq('c a % (b * c)', render('c', 'a % (b * c)'), '\\operatorname{rem}\\left(a,\\;b \\cdot c\\right)');

// ------------------------------------------------- arguments inside templates
console.log('compound arguments keep their group inside a template');
eq('python hypot of differences', render('python', 'math.hypot(x - x0, y - y0)'), '\\sqrt{\\left(x - x_{0}\\right)^{2}+\\left(y - y_{0}\\right)^{2}}');
eq('c hypot of a negation', render('c', 'hypot(-x, y)'), '\\sqrt{\\left(-x\\right)^{2}+y^{2}}');
eq('c hypot of names', render('c', 'hypot(dx, dy)'), '\\sqrt{\\mathit{dx}^{2}+\\mathit{dy}^{2}}');
eq('c hypot/3', render('c', 'hypot(a-b, y, z)'), '\\sqrt{\\left(a - b\\right)^{2}+y^{2}+z^{2}}');
eq('c norm3d', render('c', 'norm3d(a-b, y, z)'), '\\sqrt{\\left(a - b\\right)^{2}+y^{2}+z^{2}}');
eq('c rnorm3d', render('c', 'rnorm3d(a-b, y, z)'), '\\frac{1}{\\sqrt{\\left(a - b\\right)^{2}+y^{2}+z^{2}}}');
eq('javascript hypot/4', render('javascript', 'Math.hypot(a+b, c, d, e)'), '\\sqrt{\\left(a + b\\right)^{2}+c^{2}+d^{2}+e^{2}}');
eq('java hypot', render('java', 'Math.hypot(a+b, c)'), '\\sqrt{\\left(a + b\\right)^{2}+c^{2}}');
eq('c fdim of a difference', render('c', 'fdim(a, b-c)'), '\\max\\left(a-\\left(b - c\\right),\\;0\\right)');
eq('rust abs_diff of a difference', render('rust', 'a.abs_diff(b - c)'), '\\left|a-\\left(b - c\\right)\\right|');
// Only what subtraction itself needs: a sum, a difference, a modulo or a
// signed term. A product, a fraction or a power after the minus is already
// read as one term.
eq('c fdim of a product', render('c', 'fdim(a, b*c)'), '\\max\\left(a-b \\cdot c,\\;0\\right)');
eq('c fdim of a fraction', render('c', 'fdim(a, b/c)'), '\\max\\left(a-\\frac{b}{c},\\;0\\right)');
eq('c fdim of a power', render('c', 'fdim(a, pow(b, 2))'), '\\max\\left(a-b^{2},\\;0\\right)');
eq('rust abs_diff of a product', render('rust', 'a.abs_diff(b * c)'), '\\left|a-b \\cdot c\\right|');
eq('c fdim of a negation', render('c', 'fdim(a, -b)'), '\\max\\left(a-\\left(-b\\right),\\;0\\right)');
eq('c fdim of a signed product', render('c', 'fdim(a, -b*c)'), '\\max\\left(a-\\left(-b \\cdot c\\right),\\;0\\right)');
eq('c fdim of a modulo', render('c', 'fdim(a, b % c)'), '\\max\\left(a-\\operatorname{rem}\\left(b,\\;c\\right),\\;0\\right)');
eq('rust abs_diff of a negation', render('rust', 'a.abs_diff(-b)'), '\\left|a-\\left(-b\\right)\\right|');

eq('python sum of a sum', render('python', 'np.sum(a + b)'), '\\textstyle\\sum \\left(a + b\\right)');
eq('python sum of a name', render('python', 'np.sum(x)'), '\\textstyle\\sum x');
// A big operator takes in a product, a power or a factorial written after
// it, so the sum is grouped before one. A sum or a difference after it ends
// it, and a factor or a sign in front of it needs no group.
eq('rust sum times two', render('rust', 'v.sum() * 2'), '\\left(\\textstyle\\sum v\\right) \\cdot 2');
eq('python sum plus one', render('python', 'sum(x) + 1'), '\\textstyle\\sum x + 1');
eq('hpppl PRODUCT of a sum', render('hpppl', 'PRODUCT(A + B)'), '\\textstyle\\prod \\left(A + B\\right)');
eq('python sum of a product', render('python', 'np.sum(a * b)'), '\\textstyle\\sum a \\cdot b');
eq('python sum of a power', render('python', 'np.sum(x**2)'), '\\textstyle\\sum x^{2}');
eq('python sum of a fraction', render('python', 'np.sum(a / b)'), '\\textstyle\\sum \\frac{a}{b}');
eq('python sum of a negation', render('python', 'np.sum(-x)'), '\\textstyle\\sum \\left(-x\\right)');
eq('python two times a sum', render('python', '2 * np.sum(x)'), '2 \\cdot \\textstyle\\sum x');
eq('hpppl two times SUM', render('hpppl', '2 * SUM(A)'), '2 \\cdot \\textstyle\\sum A');
eq('python negated sum', render('python', '-np.sum(x)'), '-\\textstyle\\sum x');
eq('python sum over n', render('python', 'np.sum(x) / n'), '\\frac{\\textstyle\\sum x}{n}');
eq('python sum squared', render('python', 'sum(x)**2'), '\\left(\\textstyle\\sum x\\right)^{2}');
eq('hpppl SUM squared', render('hpppl', 'SUM(A)^2'), '\\left(\\textstyle\\sum A\\right)^{2}');
eq('rust sum powi', render('rust', 'v.sum().powi(2)'), '\\left(\\textstyle\\sum v\\right)^{2}');
eq('python factorial of a sum', render('python', 'math.factorial(sum(x))'), '\\left(\\textstyle\\sum x\\right)!');
eq('python sum times sum', render('python', 'sum(x) * sum(y)'), '\\left(\\textstyle\\sum x\\right) \\cdot \\textstyle\\sum y');
// The sum stays open at the end of a product or after a sign, so a factor
// written after that still needs the sum grouped.
eq('python two times sum times three', render('python', '2 * sum(x) * 3'), '2 \\cdot \\left(\\textstyle\\sum x\\right) \\cdot 3');
eq('python negated sum times y', render('python', '-sum(x) * y'), '-\\left(\\textstyle\\sum x\\right) \\cdot y');
eq('python a times sum times sum', render('python', 'a * sum(x) * sum(y)'), 'a \\cdot \\left(\\textstyle\\sum x\\right) \\cdot \\textstyle\\sum y');
eq('python sum mod n', render('python', 'sum(x) % n'), '\\left(\\textstyle\\sum x\\right) \\bmod n');
eq('python double sum', render('python', 'sum(sum(x))'), '\\textstyle\\sum \\textstyle\\sum x');
// A subscript after a sum is read into it too: `\sum x_{0}` sums x_0.
eq('python sum indexed', render('python', 'sum(x)[0]'), '\\left(\\textstyle\\sum x\\right)_{0}');
eq('python sum indexed times two', render('python', 'sum(x)[i] * 2'), '\\left(\\textstyle\\sum x\\right)_{i} \\cdot 2');
eq('python np.sum indexed', render('python', 'np.sum(x)[0]'), '\\left(\\textstyle\\sum x\\right)_{0}');
eq('python sum indexed twice', render('python', 'sum(x)[0][1]'), '{\\left(\\textstyle\\sum x\\right)_{0}}_{1}');
eq('rust sum indexed', render('rust', 'v.sum()[0]'), '\\left(\\textstyle\\sum v\\right)_{0}');
eq('hpppl SUM indexed', render('hpppl', 'SUM(A)[1]'), '\\left(\\textstyle\\sum A\\right)_{1}');
eq('hpppl PRODUCT indexed', render('hpppl', 'PRODUCT(A)[1]'), '\\left(\\textstyle\\prod A\\right)_{1}');
eq('python transpose of a sum', render('python', 'np.transpose(sum(x))'), '\\left(\\textstyle\\sum x\\right)^{\\mathsf{T}}');
eq('python negated sum indexed', render('python', '(-sum(x))[0]'), '\\left(-\\textstyle\\sum x\\right)_{0}');

// ------------------------------------------------- names that must not be read as more than they say
console.log('a name is never given a meaning it does not have');
// length(x) counts elements in R, MATLAB and Julia; in GLSL it is the norm.
line('r length counts', 'r', 'n <- length(x)', 'n = \\operatorname{length}\\left(x\\right)');
line('matlab length counts', 'matlab', 'n = length(x);', 'n = \\operatorname{length}\\left(x\\right)');
line('julia length counts', 'julia', 'n = length(x)', 'n = \\operatorname{length}\\left(x\\right)');
line('glsl length is the norm', 'glsl', 'float l = length(v);', 'l = \\left\\|v\\right\\|');
// rnorm draws random normals in R; it is not a reciprocal norm.
line('r rnorm is not 1/norm', 'r', 'x <- rnorm(100)', 'x = \\operatorname{rnorm}\\left(100\\right)');
line('cuda rnorm3df is the reciprocal norm', 'cuda-cpp', 'float r = rnorm3df(a, b, c);', 'r = \\frac{1}{\\sqrt{a^{2}+b^{2}+c^{2}}}');
// glm's distance2 is the squared distance, not a two-dimensional one.
line('c distance2 stays a call', 'c', 'double d = distance2(a, b);', 'd = \\operatorname{distance2}\\left(a,\\;b\\right)');
// Fortran: NINT rounds, SIGN(a, b) copies a sign, REAL(z) depends on z.
line('fortran nint rounds', 'FortranFreeForm', 'i = nint(x)', 'i = \\operatorname{round}\\left(x\\right)');
line('fortran sign of two', 'FortranFreeForm', 's = sign(a, b)', 's = \\operatorname{copysign}\\left(a,\\;b\\right)');
// A Fortran `_` opens a kind parameter; it is never a digit separator.
line('fortran integer kind suffix', 'FortranFreeForm', 'x = 7_8 / 2', 'x = \\operatorname{trunc}\\left(\\frac{7}{2}\\right)');
line('fortran real kind number', 'FortranFreeForm', 'x = 1.0_8 / 3', 'x = \\frac{1.0}{3}');
line('fortran named kind', 'FortranFreeForm', 'x = 1.0_dp / 3', 'x = \\frac{1.0}{3}');
line('fortran named integer kind', 'FortranFreeForm', 'n = 12_int64 / 5', 'n = \\operatorname{trunc}\\left(\\frac{12}{5}\\right)');
line('fortran real stays a call', 'FortranFreeForm', 'a = real(z) + 1', 'a = \\operatorname{real}\\left(z\\right) + 1');
line('c sign of two stays a call', 'c', 'double s = sign(a, b);', 's = \\operatorname{sign}\\left(a,\\;b\\right)');
// Parentheses index only a one-letter array; a named function stays a call.
line('matlab index and call', 'matlab', 'y = window(n) .* x(k);', 'y = \\operatorname{window}\\left(n\\right) \\odot x_{k}');
// Integer division is drawn only where the line shows it is one.
line('c int halving truncates', 'c', 'int half = n / 2 * 2;', '\\mathit{half} = \\operatorname{trunc}\\left(\\frac{n}{2}\\right) \\cdot 2');
silent('c int of an unknown division', 'c', 'int i = x / dx * k;');
// Library paths are drawn; the crate's own module paths are not.
line('cpp library special function', 'cpp', 'double j = std::cyl_bessel_j(nu, x);', 'j = \\operatorname{cyl\\_bessel\\_j}\\left(\\nu,\\;x\\right)');
silent('rust crate path', 'rust', 'let back = crate::isosig::to_isosig(&mine);');
silent('rust counter step', 'rust', 'rep.props_checked += 1;');

// ------------------------------------------------- traps a second review confirmed
console.log('traps a second review confirmed');
// `saturate` is HLSL's; in C, C++ and CUDA it is a user function. CUDA's
// own intrinsic `__saturatef` still clamps.
line('cuda saturate is a user function', 'cuda-cpp', 'float sat = saturate(x);', '\\mathit{sat} = \\operatorname{saturate}\\left(x\\right)');
line('cuda __saturatef clamps', 'cuda-cpp', 'float s = __saturatef(x);', 's = \\operatorname{clamp}\\left(x,\\;0,\\;1\\right)');
line('hlsl saturate clamps', 'hlsl', 'float res = saturate(d);', '\\mathit{res} = \\operatorname{clamp}\\left(d,\\;0,\\;1\\right)');

// `x | 0` is the JavaScript idiom for truncating to an integer. On an
// integer, in any language, it is the integer itself, which trunc also is.
line('javascript or-zero truncates', 'javascript', 'const n = (x / y) | 0;', 'n = \\operatorname{trunc}\\left(\\frac{x}{y}\\right)');
eq('typescript zero or-ed in front', render('typescript', '0 | a * b'), '\\operatorname{trunc}\\left(a \\cdot b\\right)');
eq('javascript or of two values stays an or', render('javascript', 'a | b'), 'a \\mathbin{|} b');

// `>>>` is an unsigned shift. `\\ggg` is the relation "very much greater
// than", and the floor of a halving holds only for a non-negative operand,
// which the line cannot show: the shift is drawn as itself.
line('java unsigned shift', 'java', 'int avg = (lo + hi) >>> 1;', '\\mathit{avg} = \\left(\\mathit{lo} + \\mathit{hi}\\right) \\mathbin{>\\!\\!>\\!\\!>} 1');
eq('javascript unsigned shift', render('javascript', 'x >>> 3'), 'x \\mathbin{>\\!\\!>\\!\\!>} 3');

// C's `I` is the imaginary unit only where `complex.h` is certain: a
// declaration of type `double complex` uses that header's macro. Elsewhere
// `I` may be a current.
line('c complex.h I', 'c', 'double complex ce = cexp(I * theta);', '\\mathit{ce} = \\mathrm{e}^{\\mathrm{i} \\cdot \\theta}');
line('c complex impedance', 'c', 'double complex z = r + I * w * l;', 'z = r + \\mathrm{i} \\cdot w \\cdot l');
line('c I without complex is a name', 'c', 'double v = I * R;', 'v = I \\cdot R');
line('c float complex I', 'c', 'float complex z = I * w;', 'z = \\mathrm{i} \\cdot w');
line('c complex double I', 'c', 'complex double z = I * w;', 'z = \\mathrm{i} \\cdot w');
line('c long double complex I', 'c', 'long double complex z = I * w;', 'z = \\mathrm{i} \\cdot w');
// C++ and CUDA have no `I` macro: in `std::complex<double>`, `complex<double>`
// or a bare `complex` (deduced) declaration, `I` is a user's name, a current.
line('cpp std::complex I is a name', 'cpp', 'std::complex<double> V = I * Z;', 'V = I \\cdot Z');
line('cpp complex<double> I is a name', 'cpp', 'complex<double> V = I * Z;', 'V = I \\cdot Z');
line('cpp std::complex impedance I is a name', 'cpp', 'std::complex<double> Z = R + I * w * L;', 'Z = R + I \\cdot w \\cdot L');
line('cpp std::complex exp of I is a name', 'cpp', 'std::complex<double> z = std::exp(I * theta);', 'z = \\mathrm{e}^{I \\cdot \\theta}');
line('cuda-cpp thrust::complex I is a name', 'cuda-cpp', 'thrust::complex<float> v = I * z;', 'v = I \\cdot z');
line('cpp deduced complex I is a name', 'cpp', 'complex V = I * Z;', 'V = I \\cdot Z');

// A division of two integers the line shows to be integers (literals,
// conversions to an integer type) truncates where the language says so.
line('c integer literals divide by truncation', 'c', 'x = 7 / 2;', 'x = \\operatorname{trunc}\\left(\\frac{7}{2}\\right)');
line('c one half of an integer is zero', 'c', 'double h = 1 / 2 * b;', 'h = \\operatorname{trunc}\\left(\\frac{1}{2}\\right) \\cdot b');
line('cpp a truncated value halved', 'cpp', 'double r = static_cast<int>(x) / 2;', 'r = \\operatorname{trunc}\\left(\\frac{\\operatorname{trunc}\\left(x\\right)}{2}\\right)');
line('rust integer literals divide by truncation', 'rust', 'let q = 7 / 2;', 'q = \\operatorname{trunc}\\left(\\frac{7}{2}\\right)');
// The remainder of two integers is an integer, also where `%` takes floats too.
line('java remainder of integers halved', 'java', 'int r = 7 % 3 / 2;', 'r = \\operatorname{trunc}\\left(\\frac{\\operatorname{rem}\\left(7,\\;3\\right)}{2}\\right)');
line('csharp remainder of integers halved', 'csharp', 'var r = 7 % 3 / 2;', 'r = \\operatorname{trunc}\\left(\\frac{\\operatorname{rem}\\left(7,\\;3\\right)}{2}\\right)');
line('rust remainder of integers halved', 'rust', 'let r = 7 % 3 / 2;', 'r = \\operatorname{trunc}\\left(\\frac{\\operatorname{rem}\\left(7,\\;3\\right)}{2}\\right)');
line('kotlin remainder of integers halved', 'kotlin', 'val r = 7 % 3 / 2', 'r = \\operatorname{trunc}\\left(\\frac{\\operatorname{rem}\\left(7,\\;3\\right)}{2}\\right)');
line('scala remainder of integers halved', 'scala', 'val r = 7 % 3 / 2', 'r = \\operatorname{trunc}\\left(\\frac{\\operatorname{rem}\\left(7,\\;3\\right)}{2}\\right)');
line('java remainder of a float halved is a fraction', 'java', 'double r = 7.0 % 3 / 2;', 'r = \\frac{\\operatorname{rem}\\left(7.0,\\;3\\right)}{2}');
// Zig's integer literals are comptime_int, and `/` between them divides
// integers whatever the result is given to; a float literal keeps the fraction.
line('zig integer literals divide by truncation', 'zig', 'const q = 7 / 2;', 'q = \\operatorname{trunc}\\left(\\frac{7}{2}\\right)');
line('zig a float literal keeps the fraction', 'zig', 'const q: f64 = 7.0 / 2.0;', 'q = \\frac{7.0}{2.0}');
line('zig names stay a fraction', 'zig', 'const q = a / b;', 'q = \\frac{a}{b}');
// A leading zero makes an integer octal in the C family, Java, JavaScript,
// Go and the C-like shading languages (`010` is 8), is an error in Python
// and is ten in Rust. Drawn as written it always reads ten, so a literal
// written so is drawn in no language.
silent('c octal literal', 'c', 'int q = 010 / 3;');
silent('c octal literal with a suffix', 'c', 'x = 010u + y;');
silent('javascript legacy octal literal', 'javascript', 'const q = 010 / 3;');
silent('go octal literal', 'go', 'q := 010 + y');
silent('python leading zero literal', 'python', 'q = 010 + y');
line('c leading zero float is decimal', 'c', 'x = 010.5 + y;', 'x = 010.5 + y');
line('c zero alone is zero', 'c', 'x = 0 + y;', 'x = 0 + y');
silent('rust leading zero literal', 'rust', 'let x = 010 + y;');
// The test reads the digits after separators go: `0_10`, `0'10` are octal 010.
silent('java leading zero behind a separator', 'java', 'int q = 0_10 / 3;');
silent('go leading zero behind a separator', 'go', 'q := 0_10 + y');
silent('cpp leading zero behind a quote separator', 'cpp', "int q = 0'10 / 3;");
line('java separated thousands still draw', 'java', 'int q = 1_000 + y;', 'q = 1000 + y');
line('fortran a zero with a kind is zero', 'FortranFreeForm', 'x = 0_8 + y', 'x = 0 + y');
// GLSL, HLSL and WGSL do not state how integer division rounds, so a
// division the line shows to be integer is not drawn there, under `%` or in
// an integer declaration. Swift's and Metal's truncate.
silent('glsl integer quotient under a remainder', 'glsl', 'int r = a / b % c;');
silent('glsl integer declaration of a quotient', 'glsl', 'int r = 7 / 2;');
silent('hlsl integer declaration of a halving', 'hlsl', 'int h = n / 2;');
// Integers divided are an integer division whatever the result is given to.
silent('glsl integers divided into a float', 'glsl', 'float r = 7 / 2;');
silent('hlsl integers divided into a float', 'hlsl', 'float r = 7 / 2;');
silent('wgsl integers divided', 'wgsl', 'let r = 7 / 2;');
silent('glsl integers divided inside a conversion', 'glsl', 'float r = float(7 / 2);');
silent('glsl an integer conversion divided', 'glsl', 'int i = int(x) / 2;');
silent('glsl integers divided in an assignment', 'glsl', 'r = 7 / 2;');
line('glsl float literals divide', 'glsl', 'float r = 7.0 / 2.0;', 'r = \\frac{7.0}{2.0}');
line('glsl a float literal makes the quotient real', 'glsl', 'float r = 7.0 / 2;', 'r = \\frac{7.0}{2}');
line('glsl names stay a fraction', 'glsl', 'float r = a / b;', 'r = \\frac{a}{b}');
line('glsl remainder of names', 'glsl', 'int r = a % c;', 'r = \\operatorname{rem}\\left(a,\\;c\\right)');
line('metal integer quotient under a remainder', 'metal', 'int r = a / b % c;', 'r = \\operatorname{rem}\\left(\\operatorname{trunc}\\left(\\frac{a}{b}\\right),\\;c\\right)');
line('swift integer quotient under a remainder', 'swift', 'let r = a / b % c', 'r = \\operatorname{rem}\\left(\\operatorname{trunc}\\left(\\frac{a}{b}\\right),\\;c\\right)');
line('c a float literal keeps the fraction', 'c', 'double h = 1.0 / 2 * b;', 'h = \\frac{1.0}{2} \\cdot b');
line('python 7 / 2 is a fraction', 'python', 'q = 7 / 2', 'q = \\frac{7}{2}');
// A Swift literal takes its type from context: `let r: Double = 7 / 2` is 3.5.
line('swift 7 / 2 is a fraction', 'swift', 'let r: Double = 7 / 2', 'r = \\frac{7}{2}');
// With nothing to give them a type, Swift's integer literals are Int: an
// unannotated `let r = 7 / 2` is 3. A name beside them, an annotation or a
// plain assignment to a variable of unknown type keeps the fraction.
line('swift unannotated let of literals truncates', 'swift', 'let r = 7 / 2', 'r = \\operatorname{trunc}\\left(\\frac{7}{2}\\right)');
line('swift unannotated var of literals truncates', 'swift', 'var r = (7 + 1) / 3', 'r = \\operatorname{trunc}\\left(\\frac{7 + 1}{3}\\right)');
// Integer literals take their type from context: beside a name, or given to
// a variable of a type the line does not show, 7 / 2 may be 3 or 3.5.
silent('swift literals beside a name are not drawn', 'swift', 'let r = 7 / 2 * x');
line('swift a float literal keeps the fraction', 'swift', 'let r = 7 / 2 + 0.5', 'r = \\frac{7}{2} + 0.5');
silent('swift assignment of literals is not drawn', 'swift', 'r = 7 / 2');
silent('swift literals divided inside a conversion', 'swift', 'let r = Double(7 / 2)');
line('swift an annotated Double of literals', 'swift', 'var r: Double = (7 + 1) / 2', 'r = \\frac{7 + 1}{2}');
// Swift's `as` binds looser than `/`: in `7 as Double / 2` the type operand
// is `Double / 2`, which no reading draws.
silent('swift a cast whose type is an expression', 'swift', 'let r = 7 as Double / 2');
silent('swift a cast to Int whose type is an expression', 'swift', 'let r = x as Int / 2');
line('rust a cast to a type name is still read', 'rust', 'let r = x as f64 / 2.0;', 'r = \\frac{x}{2.0}');
// A type annotation is a declared type too: `let y: i32 = n / 2;` divides integers.
line('rust an annotated integer halves by truncation', 'rust', 'let y: i32 = n / 2;', 'y = \\operatorname{trunc}\\left(\\frac{n}{2}\\right)');
line('kotlin an annotated Int halves by truncation', 'kotlin', 'val q: Int = n / 2', 'q = \\operatorname{trunc}\\left(\\frac{n}{2}\\right)');
line('scala an annotated Int halves by truncation', 'scala', 'val q: Int = n / 2', 'q = \\operatorname{trunc}\\left(\\frac{n}{2}\\right)');
line('go a typed int halves by truncation', 'go', 'var q int = n / 2', 'q = \\operatorname{trunc}\\left(\\frac{n}{2}\\right)');
line('swift an annotated Int of literals truncates', 'swift', 'let r: Int = 7 / 2', 'r = \\operatorname{trunc}\\left(\\frac{7}{2}\\right)');
line('swift a lazy var of literals truncates', 'swift', 'lazy var r = 7 / 2', 'r = \\operatorname{trunc}\\left(\\frac{7}{2}\\right)');
silent('kotlin an annotated Int of two names', 'kotlin', 'val q: Int = a / b');
silent('wgsl an annotated i32 of literals', 'wgsl', 'var r: i32 = 7 / 2;');
silent('wgsl an annotated i32 under a remainder', 'wgsl', 'var r: i32 = a / b % c;');
line('python an int annotation does not change /', 'python', 'x: int = n / 2', 'x = \\frac{n}{2}');
// A conversion to an integer is an integer value, and where a language has
// no mixed arithmetic (Rust, Swift, Go) the other operand is one too.
line('kotlin toInt halved truncates', 'kotlin', 'val q = x.toInt() / 2', 'q = \\operatorname{trunc}\\left(\\frac{\\operatorname{trunc}\\left(x\\right)}{2}\\right)');
// Scala's parenless conversion is the same integer: `x.toInt / 2` truncates.
line('scala parenless toInt halved truncates', 'scala', 'val q = x.toInt / 2', 'q = \\operatorname{trunc}\\left(\\frac{\\operatorname{trunc}\\left(x\\right)}{2}\\right)');
line('scala parenless toDouble halved is a fraction', 'scala', 'val q = x.toDouble / 2', 'q = \\frac{x}{2}');
line('rust an i32 cast divided truncates', 'rust', 'let m = x as i32 / y;', 'm = \\operatorname{trunc}\\left(\\frac{\\operatorname{trunc}\\left(x\\right)}{y}\\right)');
line('swift Int(x) halved truncates', 'swift', 'r = Int(x) / 2', 'r = \\operatorname{trunc}\\left(\\frac{\\operatorname{trunc}\\left(x\\right)}{2}\\right)');
line('go int(x) divided truncates', 'go', 'q := int(x) / y', 'q = \\operatorname{trunc}\\left(\\frac{\\operatorname{trunc}\\left(x\\right)}{y}\\right)');
line('rust a float cast divided stays a fraction', 'rust', 'let m = x as f64 / y;', 'm = \\frac{x}{y}');
line('javascript 7 / 2 is a fraction', 'javascript', 'const q = 7 / 2;', 'q = \\frac{7}{2}');

// A bare name shaped like a constant formula is a variable: `PI_2` and
// `E_1` are not pi over two and e over one. Library spellings still are.
line('c bare PI_2 is a variable', 'c', 'double res = PI_2 + 1;', '\\mathit{res} = \\mathit{PI}_{2} + 1');
line('c bare INF_0 is a variable', 'c', 'double res = INF_0 + 1;', '\\mathit{res} = \\mathit{INF}_{0} + 1');
line('c M_PI_2 is pi over two', 'c', 'double res = M_PI_2 + 1;', '\\mathit{res} = \\frac{\\pi}{2} + 1');
line('rust FRAC_PI_2 is pi over two, E_1 a variable', 'rust', 'let res = FRAC_PI_2 + E_1;', '\\mathit{res} = \\frac{\\pi}{2} + E_{1}');
// JavaScript's global Infinity is the constant.
line('javascript Infinity', 'javascript', 'const res = x / Infinity;', '\\mathit{res} = \\frac{x}{\\infty}');
// A name the line assigns to or indexes is a variable, whatever it spells.
line('julia indexed pi is a variable', 'julia', 'res = pi[k] + 1', '\\mathit{res} = \\mathit{pi}_{k} + 1');
line('julia assigned pi is a variable', 'julia', 'pi = pi + 1', '\\mathit{pi} \\leftarrow \\mathit{pi} + 1');
// `++` is one operator in Julia's parser (a call to ++, at the level of +),
// and `--` is not an operator at all: neither is two signs.
silent('julia a ++ b is not a + +b', 'julia', 'y = a ++ b');
silent('julia a++b is not a + +b', 'julia', 'y = a++b');
silent('julia --x is a parse error', 'julia', 'y = --x');
silent('julia a -- b is a parse error', 'julia', 'y = a -- b');
silent('julia a--b is a parse error', 'julia', 'y = a--b');
line('julia a - -b still has two signs', 'julia', 'y = a - -b', 'y = a - -b');
line('julia - -x still has two signs', 'julia', 'y = - -x', 'y = -\\left(-x\\right)');
line('julia a + +b still has two signs', 'julia', 'y = a + +b', 'y = a + +b');
// Fortran names ignore case: `PI` and `pi` are one variable.
line('fortran assigned PI is the variable pi', 'FortranFreeForm', 'PI = pi + 1', '\\mathit{PI} \\leftarrow \\mathit{pi} + 1');
line('fortran assigned pi is the variable PI', 'FortranFreeForm', 'pi = PI * 2', '\\mathit{pi} \\leftarrow \\mathit{PI} \\cdot 2');
line('fortran assigned pi in one case is a variable', 'FortranFreeForm', 'pi = pi * 2', '\\mathit{pi} \\leftarrow \\mathit{pi} \\cdot 2');
line('python assigned inf is a variable', 'python', 'inf = inf * 2', '\\mathit{inf} \\leftarrow \\mathit{inf} \\cdot 2');

// Traps that caught one of the earlier prototypes, held here for good.
line('rust statrs gamma is the capital Gamma', 'rust', 'let g = statrs::function::gamma::gamma(x) * statrs::function::erf::erf(y);', 'g = \\Gamma\\left(x\\right) \\cdot \\operatorname{erf}\\left(y\\right)');
line('c lgamma is the log of the absolute value', 'c', 'double e = erf(x) - lgamma(x);', 'e = \\operatorname{erf}\\left(x\\right) - \\ln\\left|\\Gamma\\left(x\\right)\\right|');
line('c j0 and y1 are the cylindrical Bessel functions', 'c', 'double j = j0(x) + y1(x);', 'j = J_{0}\\left(x\\right) + Y_{1}\\left(x\\right)');
line('julia right division by a matrix', 'julia', "K = P * H' / (H * P * H' + R)", 'K = P \\cdot H^{\\mathsf{H}} \\, \\left(H \\cdot P \\cdot H^{\\mathsf{H}} + R\\right)^{-1}');
line('matlab mrdivide', 'matlab', "K = P*H'/(H*P*H' + R);", 'K = P \\cdot H^{\\mathsf{H}} \\, \\left(H \\cdot P \\cdot H^{\\mathsf{H}} + R\\right)^{-1}');
line('cuda a label pi stays a name', 'cuda-cpp', 'float pi = CUDART_PI_F * r;', '\\mathit{pi} = \\pi \\cdot r');
// A receiver path is never drawn as an argument: `NextDouble(Shared)` would
// be a call with an argument the source does not pass. (The line is not
// drawn at all today: a call of nothing reads state.)
eq('csharp Random.Shared is never an argument', lineFormulas('csharp', 'var rn = Random.Shared.NextDouble() * 2 - 1;', DEFAULT_LIMITS).join('').includes('Shared'), false);

// ------------------------------------------------- wrapping arithmetic
console.log('wrapping arithmetic');
// Swift's `&+` and Zig's `+%` wrap on overflow: on an unsigned type, the
// operation modulo 2^n, n the width of the type.
line('swift wrapping add', 'swift', 'let res: UInt = a &+ b', '\\mathit{res} = \\left(a + b\\right) \\bmod 2^{n}');
line('zig wrapping product inside a wrapping sum', 'zig', 'const w: u32 = a +% b *% c;', 'w = \\left(a + \\left(\\left(b \\cdot c\\right) \\bmod 2^{n}\\right)\\right) \\bmod 2^{n}');
line('swift wrapping differences group to the left', 'swift', 'let r: UInt8 = x &- y &- z', 'r = \\left(\\left(\\left(x - y\\right) \\bmod 2^{n}\\right) - z\\right) \\bmod 2^{n}');
line('swift a wrapping sum inside a sum', 'swift', 'let r: UInt = x + (a &+ b)', 'r = x + \\left(\\left(a + b\\right) \\bmod 2^{n}\\right)');
// The width n is not a variable n on the same line.
silent('swift a variable n beside the width', 'swift', 'let r: UInt = n &* 3');
// Rust spells the same three operations as methods.
line('rust wrapping_mul', 'rust', 'let w: u64 = a.wrapping_mul(b);', 'w = \\left(a \\cdot b\\right) \\bmod 2^{n}');
line('rust wrapping_add of a product', 'rust', 'let s: u32 = x.wrapping_add(y * z);', 's = \\left(x + y \\cdot z\\right) \\bmod 2^{n}');
silent('rust wrapping_sub on a variable n', 'rust', 'let m: u32 = n.wrapping_sub(k);');
// Other wrapping methods are not these operations modulo 2^n.
silent('rust wrapping_div stays undrawn', 'rust', 'let q = a.wrapping_div(b);');
silent('rust wrapping_neg stays undrawn', 'rust', 'let q = a.wrapping_neg();');

// ------------------------------------------------- relational patterns
console.log('relational patterns');
// C#'s `x is > 0` tests x against a relational pattern: the relation.
line('csharp relational pattern in a conditional', 'csharp', 'double cr = Math.Cos(x) is > 0 ? 1 : 0;', '\\mathit{cr} = \\begin{cases} 1 & \\cos\\left(x\\right) > 0 \\\\ 0 & \\text{otherwise} \\end{cases}');
line('csharp relational pattern as a value', 'csharp', 'bool b = x is >= 0;', 'b = \\left(x \\geq 0\\right)');
// Any other pattern is not drawn: a type, a negation, a combination.
silent('csharp type pattern', 'csharp', 'bool ok = o is double;');
silent('csharp negated pattern', 'csharp', 'bool b = x is not > 0;');
silent('csharp combined pattern', 'csharp', 'bool b = x is > 0 and < 10;');
silent('csharp equality is no pattern', 'csharp', 'bool b = x is == 0;');
// Where comparisons do not chain, a relation compared again is a truth
// value, bracketed: `a < b = c` would read as a < b and b = c.
line('csharp a pattern compared to a flag', 'csharp', 'bool b = x is > 0 == flag;', 'b = \\left(\\left(x > 0\\right) = \\mathit{flag}\\right)');
line('csharp a relation compared to a flag', 'csharp', 'bool b = a < c == flag;', 'b = \\left(\\left(a < c\\right) = \\mathit{flag}\\right)');
line('java a relation compared to a flag', 'java', 'boolean b = a < c == flag;', 'b = \\left(\\left(a < c\\right) = \\mathit{flag}\\right)');
line('c an equality compared again', 'c', 'int r = a == b == c;', 'r = \\left(\\left(a = b\\right) = c\\right)');
line('c a bracketed relation keeps its brackets', 'c', 'int r = (a < b) == flag;', 'r = \\left(\\left(a < b\\right) = \\mathit{flag}\\right)');
line('c++ an inequality on the right', 'cpp', 'bool r = flag != (a <= b);', 'r = \\left(\\mathit{flag} \\neq \\left(a \\leq b\\right)\\right)');
line('c relations joined by a connective stay bare', 'c', 'int r = a < b && c > d;', 'r = \\left(a < b \\land c > d\\right)');
// Python chains them: `a < b == c` is a < b and b = c, drawn as the chain.
line('python a comparison chain stays a chain', 'python', 'r = a < b == c', 'r = \\left(a < b = c\\right)');
line('python a bracketed comparison is no link of a chain', 'python', 'r = flag != (a <= b)', 'r = \\left(\\mathit{flag} \\neq \\left(a \\leq b\\right)\\right)');

// ------------------------------------------------- limits of a float type
console.log('limits of a floating type');
// A floating type's MAX is the largest finite value of its format.
line('rust f64::MAX', 'rust', 'let m = f64::MAX;', 'm = \\left(2-2^{-52}\\right) \\cdot 2^{1023}');
line('java Double.MAX_VALUE in a fraction', 'java', 'double m = Double.MAX_VALUE / 2;', 'm = \\frac{\\left(2-2^{-52}\\right) \\cdot 2^{1023}}{2}');
line('csharp float.MaxValue', 'csharp', 'float m = float.MaxValue;', 'm = \\left(2-2^{-23}\\right) \\cdot 2^{127}');
line('rust f32::MAX squared is grouped', 'rust', 'let m = f32::MAX.powi(2);', 'm = \\left(\\left(2-2^{-23}\\right) \\cdot 2^{127}\\right)^{2}');
// An integer type's MAX, and MIN (the most negative value in Rust, the
// smallest subnormal in Java), are not this.
silent('rust i32::MAX stays undrawn', 'rust', 'let m = i32::MAX;');
silent('rust f64::MIN stays undrawn', 'rust', 'let m = f64::MIN;');
// The function `f64::max` is not the constant `f64::MAX`.
silent('rust the function f64::max', 'rust', 'let f = f64::max;');
eq('rust f64::max folded over is not the largest double', lineFormulas('rust', 'let m = xs.iter().cloned().fold(f64::NEG_INFINITY, f64::max);', DEFAULT_LIMITS).join('').includes('2^{1023}'), false);
// .NET's Epsilon is the smallest subnormal, not the machine epsilon.
line('csharp float.Epsilon', 'csharp', 'float fe = float.Epsilon;', '\\mathit{fe} = 2^{-149}');
line('csharp double.Epsilon times x', 'csharp', 'double eps = double.Epsilon * x;', '\\mathit{eps} = 2^{-1074} \\cdot x');
line('csharp Double.Epsilon', 'csharp', 'double eps = Double.Epsilon;', '\\mathit{eps} = 2^{-1074}');
line('rust f64::EPSILON is still the machine epsilon', 'rust', 'let e = f64::EPSILON;', 'e = \\varepsilon');

// ------------------------------------------------- braced argument lists
console.log('a braced list as the only argument');
// C++'s `std::max({a, b, c})` takes an initializer list: the maximum of its
// elements. Drawn only where the call is then a notation of any arity.
line('cpp max of an initializer list', 'cpp', 'auto mx3 = std::max({a, b, c});', '\\mathit{mx}_{3} = \\max\\left(a,\\;b,\\;c\\right)');
line('cpp min of an initializer list in a sum', 'cpp', 'double m = std::min({x, y * 2, z}) + 1;', 'm = \\min\\left(x,\\;y \\cdot 2,\\;z\\right) + 1');
silent('cpp a braced list to an unknown function', 'cpp', 'auto r = f({a, b});');
silent('cpp a braced list to a constructor', 'cpp', 'auto v = std::vector<double>({a, b});');
silent('cpp a braced list beside another argument', 'cpp', 'auto m = std::max({a, b}, cmp);');
silent('cpp a braced list to a fixed-arity notation', 'cpp', 'auto r = std::sqrt({a});');
silent('cpp a block is still a block', 'cpp', 'if (x) { y = a * b; }');
// In JavaScript `{a, b}` is an object.
silent('javascript a braced argument is an object', 'javascript', 'const m = Math.max({a, b});');

// ------------------------------------------------- generic type arguments
console.log('type arguments between a method and its call');
// Rust's turbofish, `v.sum::<f64>()`: the method is still called.
line('rust turbofish on a method', 'rust', 'let t = v.sum::<f64>() * 2.0;', 't = \\left(\\textstyle\\sum v\\right) \\cdot 2.0');
line('rust turbofish on a method of a call', 'rust', 'let t = a.abs().max::<f64>(b);', 't = \\max\\left(\\left|a\\right|,\\;b\\right)');

// An iterator over a collection holds the same values.
line('rust sum over an iterator', 'rust', 'let s = xs.iter().sum::<f64>();', 's = \\textstyle\\sum \\mathit{xs}');
line('rust sum over an owning iterator', 'rust', 'let s: f64 = xs.into_iter().sum();', 's = \\textstyle\\sum \\mathit{xs}');
silent('rust an iterator alone is not a formula', 'rust', 'let it = xs.iter();');

// ------------------------------------------------- lambdas
console.log('a lambda passed to a call');
// A lambda written as a call's argument is the function it defines,
// params \mapsto body. Its parameters are variables: `e` is not Euler's number.
line('javascript arrow function over an array', 'javascript', 'const p = exps.map((e) => e / sum);', 'p = \\operatorname{exps.map}\\left(e \\mapsto \\frac{e}{\\mathit{sum}}\\right)');
line('typescript map then reduce', 'typescript', 'const y = x.map((xi, i) => xi * w[i]).reduce((a, b) => a + b, 0) + bias;', 'y = \\operatorname{reduce}\\left(\\operatorname{map}\\left(x,\\;\\left(\\xi,\\;i\\right) \\mapsto \\xi \\cdot w_{i}\\right),\\;\\left(a,\\;b\\right) \\mapsto a + b,\\;0\\right) + \\mathit{bias}');
line('javascript a parameter e beside the exponential', 'javascript', 'const r = xs.map((e) => Math.exp(e));', 'r = \\operatorname{xs.map}\\left(e \\mapsto \\exp\\left(e\\right)\\right)');
line('scala sum of a map', 'scala', 'val sm = xs.map(x => math.exp(x - m)).sum', '\\mathit{sm} = \\textstyle\\sum \\operatorname{xs.map}\\left(x \\mapsto \\mathrm{e}^{x - m}\\right)');
line('rust closure through an iterator', 'rust', 'let s: f64 = xs.iter().map(|x| x * x).sum();', 's = \\textstyle\\sum \\operatorname{map}\\left(\\mathit{xs},\\;x \\mapsto x \\cdot x\\right)');
line('rust turbofish on a sum', 'rust', 'let var = xs.iter().map(|x| (x - mean).powi(2)).sum::<f64>() / (n - 1.0);', '\\mathit{var} = \\frac{\\textstyle\\sum \\operatorname{map}\\left(\\mathit{xs},\\;x \\mapsto \\left(x - \\mathit{mean}\\right)^{2}\\right)}{n - 1.0}');
// A lambda that is not a formula, or a form not read, is not drawn.
silent('javascript a field of each element', 'javascript', 'const names = items.map((x) => x.name);');
// `filter` names a mathematical object too, but passed a lambda it is the
// collection's: drawn only for the mathematics in the body, receiver kept.
silent('javascript a filter on a field', 'javascript', 'const done = items.filter(x => x.done);');
line('javascript a map keeps its receiver', 'javascript', 'const r = xs.map(x => x % 2);', 'r = \\operatorname{xs.map}\\left(x \\mapsto \\operatorname{rem}\\left(x,\\;2\\right)\\right)');
// A lambda whose body is a test (a relation, a connective, a negation) is
// a predicate: the call queries a collection (filter, find, some, where)
// and is not a formula.
silent('javascript a filter by a test', 'javascript', 'const ev = xs.filter(x => x % 2 === 0);');
silent('javascript a filter by a field test', 'javascript', 'const adults = people.filter(p => p.age >= 18);');
silent('javascript an index by an equality', 'javascript', 'const i = items.findIndex(x => x.id === target);');
silent('javascript some by a negation', 'javascript', 'const b = items.some(x => !x.done);');
silent('javascript every by a connective', 'javascript', 'const ok = xs.every(x => x > 0 && x < n);');
silent('java a stream filter then count', 'java', 'long n = people.stream().filter(p -> p.age > 18).count();');
silent('dart where then length', 'dart', 'var n = items.where((x) => x.price > 10).length;');
silent('rust a filter in an iterator chain', 'rust', 'let n = xs.iter().filter(|x| x > k).count() * 2;');
silent('javascript typed parameters', 'javascript', 'const ys = xs.map((x: number) => x * 2);');
silent('javascript a lambda with a block body', 'javascript', 'const ys = xs.map((x) => { return x * 2; });');
silent('dart a lambda of nothing', 'dart', 'setState(() => count++);');
silent('rust a closure with a pattern', 'rust', 'let s: f64 = xs.iter().map(|&x| x * x).sum();');
silent('python lambda is not read', 'python', 'ys = map(lambda x: x * 2, xs)');
// A call on anything but a name has no callee to draw: the arguments alone
// would read as the value (`y = (a, b) ↦ a + b` for a fold).
silent('scala a curried fold', 'scala', 'val y = xs.foldLeft(0.0)((a, b) => a + b)');
silent('scala a curried fold without a side', 'scala', 'val y = xs.fold(0.0)((a, b) => a + b)');
silent('scala a curried call', 'scala', 'val y = f(a)(b + 1)');
// A call on a call's result has no callee to draw, in any language.
silent('python a curried call', 'python', 'y = f(a)(b)');
silent('python a call on a notation', 'python', 'y = math.sqrt(a)(b)');
silent('javascript a call on an element', 'javascript', 'const y = fns[i](x + 1);');
silent('javascript a curried call in a product', 'javascript', 'const y = curry(a)(b) * 2;');
silent('rust a call on a field', 'rust', 'let y = (self.f)(x) * 2.0;');
silent('cpp a curried call in a sum', 'cpp', 'auto y = f(a)(b) + 1;');
silent('julia a call on a sum', 'julia', 'y = (a + b)(c + d)');
silent('matlab a call on an element', 'matlab', 'y = a(1)(2) + 1;');
silent('c++ a call on a call', 'cpp', 'double y = f(a)(b + 1);');
silent('python a call on a call', 'python', 'y = f(a)(b + 1)');
silent('javascript a call on an element', 'javascript', 'const y = fs[0](x + 1);');
silent('python a call on an element in a sum', 'python', 'y = fs[0](x) + 1');
silent('c a call on an element in a product', 'c', 'y = table[k](x) * 2;');
silent('javascript a call on an element of an array', 'javascript', 'y = handlers[i](a + b);');
// A callee whose name sanitizes to nothing, or to a shorter name, must not
// lose it: `λ(x)` is drawn with its letter, never as `(x)`, and `café(x)`
// is not drawn as `caf(x)`.
line('python a Greek callee keeps its letter', 'python', 'y = λ(x) + 1', 'y = \\lambda\\left(x\\right) + 1');
line('c a capital Greek callee keeps its letter', 'c', 'double y = Δ(x) * 2;', 'y = \\Delta\\left(x\\right) \\cdot 2');
line('javascript a Greek callee in a sum', 'javascript', 'const y = ψ(a + b) + 1;', 'y = \\psi\\left(a + b\\right) + 1');
silent('python a callee with a letter that has no glyph', 'python', 'y = café(x) + 1');
silent('c a callee with a letter that has no glyph', 'c', 'y = ä(x) * 2;');
silent('javascript a callee named pi', 'javascript', 'const y = π(a + b);');
silent('python a callee named after a constant', 'python', 'y = ∞(x) + 1');
silent('python a method with a letter that has no glyph', 'python', 'y = a.café(x) + 1');
// A lambda is never a notation's operand: `xs.Max(x => x * 2)` is the
// largest f(x) over xs, not the max of xs and a function.
silent('c# max with a selector', 'csharp', 'var y = xs.Max(x => x * 2);');
silent('c# min with a selector', 'csharp', 'var y = xs.Min(x => x * 2);');
silent('c# sum with a selector', 'csharp', 'var y = xs.Sum(x => x * x);');
silent('javascript d3 max with an accessor', 'javascript', 'const y = d3.max(xs, d => d * 2);');
silent('javascript a sum passed a lambda', 'javascript', 'const y = math.sum(x => x * 2);');
silent('julia maximum of a function over a collection', 'julia', 'y = maximum(x -> x^2, xs)');
silent('java max with a comparator', 'java', 'int y = Collections.max(xs, (a, b) -> a - b);');
silent('c# a method notation passed a lambda', 'csharp', 'var y = a.b.Max(x => x * 2);');
// The same calls passed a named function or comparator instead of a lambda:
// still a selector or comparator, never the max of a collection and a function.
silent('c# Max passed a named selector', 'csharp', 'var y = xs.Max(f);');
silent('c# Max passed a library function', 'csharp', 'var y = xs.Max(Math.Abs);');
silent('c# Min passed a named selector', 'csharp', 'var y = xs.Min(f);');
silent('c# Sum passed a named selector', 'csharp', 'var y = xs.Sum(f);');
line('c# Math.Max is still the max', 'csharp', 'var y = Math.Max(a, b);', 'y = \\max\\left(a,\\;b\\right)');
silent('java Collections.max passed a comparator', 'java', 'var y = Collections.max(xs, cmp);');
silent('java Collections.min passed a comparator', 'java', 'var y = Collections.min(xs, cmp);');
line('java Math.max is still the max', 'java', 'double y = Math.max(a, b);', 'y = \\max\\left(a,\\;b\\right)');
silent('javascript d3.max passed an accessor', 'javascript', 'const y = d3.max(xs, f);');
silent('javascript d3.max is not a max of d3 and xs', 'javascript', 'const y = d3.max(xs);');
line('javascript Math.max is still the max', 'javascript', 'const y = Math.max(a, b);', 'y = \\max\\left(a,\\;b\\right)');
silent('julia maximum passed a named function', 'julia', 'y = maximum(abs, xs)');
silent('julia minimum passed a named function', 'julia', 'y = minimum(f, xs)');
line('julia two-argument max is still the max', 'julia', 'y = max(a, b)', 'y = \\max\\left(a,\\;b\\right)');
silent('cpp std::max with a comparator', 'cpp', 'auto y = std::max(a, b, cmp);');
silent('cpp std::min with a comparator', 'cpp', 'auto y = std::min(a, b, cmp);');
line('cpp std::max of two is still the max', 'cpp', 'auto y = std::max(a, b);', 'y = \\max\\left(a,\\;b\\right)');
// Rust's `move` is a keyword: a closure that takes its captures, never a
// variable beside a bitwise or logical OR.
line('rust a move closure through an iterator', 'rust', 'let s: f64 = xs.iter().map(move |x| x * k).sum();', 's = \\textstyle\\sum \\operatorname{map}\\left(\\mathit{xs},\\;x \\mapsto x \\cdot k\\right)');
silent('rust a move closure of nothing', 'rust', 'let y = g(move || a * b);');
silent('rust a move closure as a value', 'rust', 'let f = move |x| x * k;');
silent('rust a move closure of nothing as a value', 'rust', 'let f = move || a * b;');
silent('rust a closure as a value', 'rust', 'let f = |x| x * k;');

// ------------------------------------------------- string options
console.log('a string as the option of a known call');
// A string literal is drawn only as an option of a call the vocabulary
// knows, never its first argument and never an operand: the norm's kind,
// a convolution's mode.
line('python the norm of a kind', 'python', "n = np.linalg.norm(v, ord=1) + np.linalg.norm(M, 'fro')", 'n = \\left\\|v\\right\\|_{1} + \\left\\|M\\right\\|_{\\text{“fro”}}');
line('octave the Frobenius norm over a determinant', 'octave', "n = norm(A, 'fro') / det(A);", 'n = \\frac{\\left\\|A\\right\\|_{\\text{“fro”}}}{\\det\\left(A\\right)}');
line('python a mode keyword', 'python', "y = np.convolve(x, h, mode='same')", 'y = \\operatorname{convolve}\\left(x,\\;h,\\;\\mathit{mode}=\\text{“same”}\\right)');
silent('python a string converted to a number', 'python', "x = float('inf') * 2");
silent('javascript a string as the only argument', 'javascript', 'const r = Math.sqrt("4");');
silent('python a string as an operand', 'python', 's = "a" + b');
silent('python a string option of an unknown call', 'python', "y = foo(x, 'same')");
silent('python a string subscript', 'python', "d = x['key'] * 2");
silent('python a string with an escape', 'python', "y = np.convolve(x, h, mode='sa\\\\me')");
silent('python a formatted string', 'python', "y = np.convolve(x, h, mode=f'{m}')");
silent('python a string in an expression argument', 'python', 'y = np.linalg.norm(M, "fro" + s)');
silent('python an unterminated string', 'python', "y = np.linalg.norm(M, 'fro)");
silent('javascript a template string', 'javascript', 'const y = norm(M, `${k}`);');
// A notation puts its arguments in operand places; a string is drawn there
// only where the notation reads it as a label (a norm's kind). Under the
// generic rule a string is shown as it is, for a mathematical word.
silent('javascript a log call with a message', 'javascript', 'console.log(total, "items");');
silent('python a log base that is text', 'python', 'y = log(x, "e")');
silent('javascript an add call with an event name', 'javascript', 'registry.add(handler, "click");');
silent('javascript a maximum with text', 'javascript', 'const r = Math.max(a, "3");');
line('python a positional mode', 'python', "y = np.convolve(x, h, 'same')", 'y = \\operatorname{convolve}\\left(x,\\;h,\\;\\text{“same”}\\right)');
line('matlab a quote after a value is still the adjoint', 'matlab', "y = A' * x;", 'y = A^{\\mathsf{H}} \\cdot x');

// ------------------------------------------------- several targets
console.log('one call given to several targets');
// A notation draws one value, so a call that hands back several is drawn by
// its name: Go's Lgamma returns ln|Γ(x)| and the sign of Γ(x).
line('go Lgamma into two names', 'go', 'lg, sign := math.Lgamma(x)', '\\left(\\mathit{lg},\\;\\mathit{sign}\\right) = \\operatorname{Lgamma}\\left(x\\right)');
line('python divmod into two names', 'python', 'q, r = divmod(a, b)', '\\left(q,\\;r\\right) = \\operatorname{divmod}\\left(a,\\;b\\right)');
silent('python a sum into two names', 'python', 'a, b = sqrt(x) + 1');

// ------------------------------------------------- two names, two drawings
console.log('two different names on one line are never drawn alike');
// Names are drawn in their usual style. Where two different sources on one
// statement would come out the same (`x0`, `x_0` and `x[0]` are all x
// with 0 below), the names involved are spelled out as written instead.
line('python digit suffix against underscore', 'python', 'res = x0 - x_0', '\\mathit{res} = \\mathit{x0} - \\mathit{x\\_0}');
line('c element against digit suffix', 'c', 'x[0] = x0 + 1;', 'x_{0} = \\mathit{x0} + 1');
line('matlab element against digit suffix', 'matlab', 'res = f0 - f(0);', '\\mathit{res} = \\mathit{f0} - f_{0}');
line('python spelled Greek against the letter', 'python', 'res = alpha - α', '\\mathit{res} = \\mathit{alpha} - \\alpha');
line('python field against underscore', 'python', 'res = v_max - v.max', '\\mathit{res} = \\mathit{v\\_max} - \\mathit{v.max}');
line('python camel accent against underscore accent', 'python', 'res = x_hat - xHat', '\\mathit{res} = \\mathit{x\\_hat} - \\mathit{xHat}');
line('python trailing underscore', 'python', 'res = x - x_', '\\mathit{res} = x - \\mathit{x\\_}');
line('julia subscript digit', 'julia', 'res = x0 - x₀', '\\mathit{res} = \\mathit{x0} - {x}_0');
line('python a variable pi beside the constant', 'python', 'res = pi - math.pi', '\\mathit{res} = \\mathit{pi} - \\pi');
silent('python two spellings of infinity, neither defined by Python', 'python', 'res = inf - INF');
line('cuda a variable e beside an exponential', 'cuda-cpp', 'float e = __expf(-x);', 'e = \\exp\\left(-x\\right)');
// A variable e or i beside the constant: the constant is spelled out.
line('python a variable e beside the constant', 'python', 'res = e - math.e', '\\mathit{res} = e - \\exp\\left(1\\right)');
line('python e raised by the constant', 'python', 'e = math.e ** x', 'e = \\exp\\left(x\\right)');
line('python a variable i beside the imaginary unit', 'python', 'res = i - 2j', '\\mathit{res} = i - 2\\,\\sqrt{-1}');
line('cpp e assigned the constant e', 'cpp', 'auto e = std::numbers::e;', 'e = \\exp\\left(1\\right)');
line('scala a conversion is not a name', 'scala', 'val res = a.toDouble / b', '\\mathit{res} = \\frac{a}{b}');
line('swift a variable pi beside the implicit member', 'swift', 'let res = pi - .pi', '\\mathit{res} = \\mathit{pi} - \\pi');
line('julia a variable e beside the constant', 'julia', 'res = e - ℯ', '\\mathit{res} = e - \\exp\\left(1\\right)');
// Infinity is a constant where the language defines it, a name elsewhere.
line('python Infinity is a name', 'python', 'res = x / Infinity', '\\mathit{res} = \\frac{x}{\\mathit{Infinity}}');
line('c INFINITY is the math.h macro', 'c', 'double res = x / INFINITY;', '\\mathit{res} = \\frac{x}{\\infty}');
line('python a lower-case infinity is a name', 'python', 'res = x / infinity', '\\mathit{res} = \\frac{x}{\\mathit{infinity}}');
line('julia a variable e beside cis', 'julia', 'z = e * cis(t)', 'z = e \\cdot \\exp\\left(\\mathrm{i} t\\right)');
line('python a variable i beside complex', 'python', 'z = i + complex(a, b)', 'z = i + \\left(a + \\sqrt{-1}\\,b\\right)');
// The statements of one line are drawn side by side, so the rule holds
// across them too.
eq('python digit suffix and underscore in two statements', lineFormulas('python', 'a = x0 * 2; b = x_0 * 3', DEFAULT_LIMITS).join(' | '), 'a = \\mathit{x0} \\cdot 2 | b = \\mathit{x\\_0} \\cdot 3');
eq('python the same name in two statements', lineFormulas('python', 'a = x0 * 2; b = x0 * 3', DEFAULT_LIMITS).join(' | '), 'a = x_{0} \\cdot 2 | b = x_{0} \\cdot 3');
silent('zig a drawn variable n beside a wrapping width', 'zig', 'const n = a * 2; const w: u8 = a +% b;');
eq('python a variable e beside the constant in two statements', lineFormulas('python', 'e = a * 2; y = math.e ** 2 + b', DEFAULT_LIMITS).join(' | '), 'e = a \\cdot 2 | y = \\exp\\left(2\\right) + b');
// A statement that is not drawn still names its target on the line, which
// the reader sees beside the formula: `n = 5` is not the width n.
silent('zig an undrawn n beside a wrapping width', 'zig', 'const n = 5; const w = a +% b;');
// Two wrapping widths on one line may differ (u8, u16): one n would be false.
silent('zig two wrapping widths on one line', 'zig', 'const w: u8 = a +% b; const v: u16 = c +% d;');
// A name any statement on the line assigns is a variable in all of them.
eq('python pi assigned by an undrawn statement', lineFormulas('python', 'pi = 2; c = pi * r', DEFAULT_LIMITS).join(' | '), 'c = \\mathit{pi} \\cdot r');
eq('python pi assigned by a drawn statement', lineFormulas('python', 'pi = 4 * atan(a); c = 2 * pi * r', DEFAULT_LIMITS).join(' | '), '\\mathit{pi} = 4 \\cdot \\arctan\\left(a\\right) | c = 2 \\cdot \\mathit{pi} \\cdot r');
silent('python pi assigned after its use: the line changes what it read', 'python', 'c = 2 * pi * r; pi = 3');
eq('python pi alone is still the constant', lineFormulas('python', 'c = 2 * pi * r', DEFAULT_LIMITS).join(' | '), 'c = 2 \\cdot \\pi \\cdot r');
// A name one statement had to spell out is spelled out in every statement.
eq('python a name spelled out in one statement is spelled out in all', lineFormulas('python', 'x0 = a * 2; y = x_0 + x0', DEFAULT_LIMITS).join(' | '), '\\mathit{x0} = a \\cdot 2 | y = \\mathit{x\\_0} + \\mathit{x0}');
// One name, one look. Where case is ignored a name may be written in any
// case, but a Greek letter's case is a different glyph: Pi beside PI is
// spelled out, not drawn as the capital letter Pi.
line('fortran one variable in two cases', 'FortranFreeForm', 'A = a*2', 'A \\leftarrow a \\cdot 2');
line('fortran PI beside Pi', 'FortranFreeForm', 'PI = Pi * 2', '\\mathit{PI} \\leftarrow \\mathit{Pi} \\cdot 2');
line('fortran Delta beside delta', 'FortranFreeForm', 'Delta = delta * 2', '\\mathit{Delta} \\leftarrow \\mathit{delta} \\cdot 2');
line('fortran one variable in one case', 'FortranFreeForm', 'A = A*2', 'A \\leftarrow A \\cdot 2');
line('fortran PI alone is the constant', 'FortranFreeForm', 'x = PI * 2', 'x = \\pi \\cdot 2');
// The same name, or the same constant spelled two ways, is one thing.
line('python the same constant twice', 'python', 'res = np.pi - math.pi', '\\mathit{res} = \\pi - \\pi');
line('python different names stay styled', 'python', 'y = x0 + x1', 'y = x_{0} + x_{1}');
line('python a name against its inverse', 'python', 'res = A_inv - np.linalg.inv(A)', '\\mathit{res} = A_{\\mathit{inv}} - A^{-1}');
line('python underscore against run-together', 'python', 'res = v_max - vmax', '\\mathit{res} = v_{\\mathit{max}} - \\mathit{vmax}');

// A name spelled out as written still passes the filter: no backslash,
// brace, caret or other TeX character of the source reaches the output.
for (const name of ['a\\b', 'a{b}', 'x^2', 'a#b', 'a&b', 'a~b', 'a\\href{x}']) {
  const out = literalIdent(name);
  const inner = out.startsWith('\\mathit{') ? out.slice(8, -1) : out;
  eq(`literal spelling of ${JSON.stringify(name)} carries no TeX`, /[\\{}^#&~]/.test(inner.split('\\_').join('').split('\\%').join('').split('\\$').join('').split('{:}').join('').split('{\\to}').join('')), false);
}

// ------------------------------------------------- prototype-chain safety
console.log('several lines: only the last is read, under what the others leave open');
silent('python a line inside a triple-quoted string', 'python', 's = """\ny = a ** b');
line('python a line after a triple-quoted string', 'python', 's = """\nnote\n"""\ny = a ** b', 'y = a^{b}');
silent('c a line inside a block comment', 'c', '/* old\ny = a * b;');
line('c a line after a block comment', 'c', '/* old */\ny = a * b;', 'y = a \\cdot b');

console.log('stan');
line('stan sampling from a normal takes the standard deviation', 'stan', 'y ~ normal(alpha + beta * x, sigma);', 'y \\sim \\mathcal{N}\\left(\\alpha + \\beta \\cdot x,\\;\\sigma^{2}\\right)');
line('stan multivariate normal takes the covariance', 'stan', 'y ~ multi_normal(mu, Sigma);', 'y \\sim \\mathcal{N}\\left(\\mu,\\;\\Sigma\\right)');
line('stan a distribution out of the table is generic', 'stan', 'y ~ student_t(nu, mu, sigma);', 'y \\sim \\operatorname{student\\_t}\\left(\\nu,\\;\\mu,\\;\\sigma\\right)');
line('stan beta sampled is the distribution', 'stan', 'theta ~ beta(1, 1);', '\\theta \\sim \\operatorname{Beta}\\left(1,\\;1\\right)');
line('stan beta called is the function', 'stan', 'b = beta(p, q) + 1;', 'b = \\mathrm{B}\\left(p,\\;q\\right) + 1');
line('stan normal called is no distribution', 'stan', 'y = normal(a, b) + 1;', 'y = \\operatorname{normal}\\left(a,\\;b\\right) + 1');
line('stan an indexed sample', 'stan', 'x[n] ~ poisson(lambda[n]);', 'x_{n} \\sim \\operatorname{Poisson}\\left(\\lambda_{n}\\right)');
silent('stan a truncated sample', 'stan', 'y ~ normal(0, 1) T[0, ];');
silent('stan a sample of nothing named', 'stan', 'y ~ (a + b);');
line('stan target increment with a conditional density', 'stan', 'target += normal_lpdf(y | mu, sigma);', '\\mathit{target} \\mathrel{+}= \\operatorname{normal\\_lpdf}\\left(y \\mid \\mu,\\;\\sigma\\right)');
line('stan bounds are part of the type', 'stan', 'real<lower=0> s = sqrt(v);', 's = \\sqrt{v}');
line('stan bounds and a size', 'stan', 'vector<lower=0>[N] lambda = exp(eta);', '\\lambda = \\mathrm{e}^{\\eta}');
silent('stan a bounded declaration', 'stan', 'real<lower=0> sigma;');
silent('stan unbalanced bounds', 'stan', 'real<lower=0 s = sqrt(v);');
line('stan power is right associative', 'stan', 'z = 2^3^2;', 'z = 2^{3^{2}}');
line('stan a sign below the power', 'stan', 'y = -x^2;', 'y = -\\left(x^{2}\\right)');
line('stan integer division and remainder truncate', 'stan', 'q = a %/% b + a % b;', 'q = \\operatorname{trunc}\\left(\\frac{a}{b}\\right) + \\operatorname{rem}\\left(a,\\;b\\right)');
line('stan integer literals divide as integers', 'stan', 'q = 7 / 2;', 'q = \\operatorname{trunc}\\left(\\frac{7}{2}\\right)');
line('stan element-wise operators', 'stan', 'C = A .* B + D ./ E;', 'C = A \\odot B + D \\oslash E');
line('stan transpose', 'stan', "S = X' * X;", 'S = X^{\\mathsf{T}} \\cdot X');
line('stan left division', 'stan', 'w = A \\ b;', 'w = A^{-1} b');
line('stan inv is a reciprocal', 'stan', 'v = inv(x) + inverse(M);', 'v = \\frac{1}{x} + M^{-1}');
line('stan constants are calls of nothing', 'stan', 'c = pi() * square(r);', 'c = \\pi \\cdot r^{2}');
silent('stan ln 2 is not log2 of nothing drawn as a call', 'stan', 'r = log2();');
line('stan imaginary literal', 'stan', 'z = 3 + 2i;', 'z = 3 + 2\\,\\mathrm{i}');

console.log('modelica');
const R = String.raw;
line('modelica an equation keeps its left side', 'modelica', 'm*der(v) = F - k*v;', R`m \cdot \frac{\mathrm{d}v}{\mathrm{d}t} = F - k \cdot v`);
line('modelica der on the left', 'modelica', 'der(x) = -a*x + b*u;', R`\frac{\mathrm{d}x}{\mathrm{d}t} = -\left(a \cdot x\right) + b \cdot u`);
line('modelica der on the right', 'modelica', 'i = C*der(v);', R`i = C \cdot \frac{\mathrm{d}v}{\mathrm{d}t}`);
line('modelica der of an element', 'modelica', 'der(x[i]) = -x[i];', R`\frac{\mathrm{d}x_{i}}{\mathrm{d}t} = -x_{i}`);
line('modelica a sum of squares on the left', 'modelica', 'x^2 + y^2 = r^2;', R`x^{2} + y^{2} = r^{2}`);
line('modelica zero on the left', 'modelica', '0 = a*b + c;', R`0 = a \cdot b + c`);
line('modelica component references keep their component', 'modelica', 'i = (p.v - n.v)/R;', R`i = \frac{p_{v} - n_{v}}{R}`);
line('modelica a capitalised component is no namespace', 'modelica', 'v = R1.v - R2.v;', R`v = {R_{1}}_{v} - {R_{2}}_{v}`);
line('modelica the library namespace is dropped', 'modelica', 'y = Modelica.Math.sin(w*t) + Modelica.Constants.pi;', R`y = \sin\left(w \cdot t\right) + \pi`);
line('modelica a parameter binding', 'modelica', 'parameter Real w = 2*pi*f;', R`w = 2 \cdot \pi \cdot f`);
line('modelica a description string is not read', 'modelica', 'parameter Real w = 2*pi*f "angular frequency";', R`w = 2 \cdot \pi \cdot f`);
line('modelica an equation with a description', 'modelica', 'der(x) = v "Newton";', R`\frac{\mathrm{d}x}{\mathrm{d}t} = v`);
line('modelica algorithm assignment', 'modelica', 'y := a*b + c;', R`y = a \cdot b + c`);
line('modelica a sign below the product', 'modelica', 'y = -x^2;', R`y = -\left(x^{2}\right)`);
line('modelica element-wise product', 'modelica', 'y = a .* b + c;', R`y = a \odot b + c`);
line('modelica not equal', 'modelica', 'y = a <> b;', R`y = \left(a \neq b\right)`);
line('modelica div truncates, integer floors', 'modelica', 'q = div(a, b) + mod(a, b) + rem(a, b) + integer(x);', R`q = \operatorname{trunc}\left(\frac{a}{b}\right) + \left(a\bmod b\right) + \operatorname{rem}\left(a,\;b\right) + \left\lfloor x \right\rfloor`);
line('c der is anyone function', 'c', 'y = der(x) * 2;', R`y = \operatorname{der}\left(x\right) \cdot 2`);
line('c ddt is anyone function', 'c', 'y = ddt(x) * 2;', R`y = \operatorname{ddt}\left(x\right) \cdot 2`);
silent('modelica power does not associate', 'modelica', 'y = x^2^3;');
silent('modelica relations do not associate', 'modelica', 'b = a < c < d;');
silent('modelica an if expression', 'modelica', 'y = if x > 0 then x else -x;');
silent('modelica connect', 'modelica', 'connect(a.p, b.n);');
silent('modelica a modifier is no target', 'modelica', 'Real v(start = 0) = a*b;');
silent('modelica a modifier with a string', 'modelica', 'parameter Real k(unit="1/s") = 2 "Gain";');
silent('modelica a declaration with modifiers alone', 'modelica', 'Real x(start=1, fixed=true);');
silent('modelica an annotation on the line', 'modelica', 'parameter Real k = 1 annotation(Dialog(group="a"));');
silent('modelica inside documentation', 'modelica', 'annotation(Documentation(info="<html>\ni = Ids*(exp(v/Vt) - 1);');
silent('modelica inside a description that runs on', 'modelica', '"Diode current\ni = Ids*(exp(v/Vt) - 1);');
silent('modelica inside an annotation that runs on', 'modelica', 'annotation(Icon(graphics={Line(points={{0,0},\n{1,1}})}),\nexperiment(StopTime = 2*a));');
line('modelica after an annotation closed', 'modelica', 'annotation(Icon(\ngraphics={}));\nder(h) = v*k;', R`\frac{\mathrm{d}h}{\mathrm{d}t} = v \cdot k`);
line('modelica a string with parentheses inside an annotation', 'modelica', 'annotation(info="a ) b",\nx=1);\ny = a*b;', R`y = a \cdot b`);

console.log('sage');
line('sage caret is a power', 'sage', 'y = x^2 + 2*x + 1', R`y = x^{2} + 2 \cdot x + 1`);
line('sage caret is right associative', 'sage', 'a = b ^ c ^ d', R`a = b^{c^{d}}`);
line('sage double caret is exclusive or', 'sage', 'z = a^^b', R`z = a \oplus b`);
line('sage a power of a negated exponent', 'sage', 'g = 2^-x', R`g = 2^{-x}`);
line('sage a sign below the power', 'sage', 'q = -x^2', R`q = -\left(x^{2}\right)`);
line('sage log takes the base second', 'sage', 'l = log(x, 2) + ln(x)', R`l = \log_{2}\left(x\right) + \ln\left(x\right)`);
line('sage a callable expression', 'sage', 'f(x) = x^2 + 1', R`f\left(x\right) = x^{2} + 1`);
line('sage a callable of two variables', 'sage', 'g(x, y) = sin(x)*cos(y)', R`g\left(x,\;y\right) = \sin\left(x\right) \cdot \cos\left(y\right)`);
line('sage oo is infinity', 'sage', 'i = integral(exp(-x^2), x, 0, oo)', R`i = \operatorname{integral}\left(\mathrm{e}^{-\left(x^{2}\right)},\;x,\;0,\;\infty\right)`);
line('sage a symbolic sum is generic', 'sage', 's = sum(1/k^2, k, 1, n)', R`s = \operatorname{sum}\left(\frac{1}{k^{2}},\;k,\;1,\;n\right)`);
silent('sage var is not mathematics', 'sage', "x = var('x')");
silent('sage generator syntax', 'sage', 'R.<x> = PolynomialRing(QQ)');
silent('sage no implicit multiplication', 'sage', 'y = 2x');
silent('sage a range', 'sage', 'v = [1..10]');
line('python caret is still exclusive or', 'python', 'y = x^2 + 1', R`y = x \oplus \left(2 + 1\right)`);
silent('python a call is still no target', 'python', 'f(x) = x**2');

console.log('wolfram');
line('wolfram a bracket call', 'wolfram', 'y = Sqrt[x^2 + 1]', R`y = \sqrt{x^{2} + 1}`);
line('wolfram log takes the base first', 'wolfram', 'z = Log[b, x] + Log[x]', R`z = \log_{b}\left(x\right) + \ln\left(x\right)`);
line('wolfram log base 2 written first', 'wolfram', 'z = Log[2, 8]', R`z = \log_{2}\left(8\right)`);
line('wolfram two-argument arc tangent stays generic', 'wolfram', 't = ArcTan[x, y]', R`t = \operatorname{ArcTan}\left(x,\;y\right)`);
line('wolfram side by side multiplies', 'wolfram', 'p = 2 x^2 - 3 x + 1', R`p = 2 x^{2} - 3 x + 1`);
line('wolfram division binds tighter than side by side', 'wolfram', 'q = x/2 y', R`q = \frac{x}{2} y`);
line('wolfram a power binds tighter than side by side', 'wolfram', 'q = x^2y', R`q = x^{2} y`);
line('wolfram a parenthesis after a name multiplies', 'wolfram', 'v = c(x + 1)', R`v = c \cdot \left(x + 1\right)`);
line('wolfram two numbers side by side', 'wolfram', 'y = 2 3', R`y = 2 \cdot 3`);
line('wolfram a number against a name', 'wolfram', 'y = 2x + 3y', R`y \leftarrow 2 x + 3 y`);
line('wolfram a space before a minus subtracts', 'wolfram', 'y = x -y', R`y \leftarrow x - y`);
line('wolfram groups side by side', 'wolfram', 'y = (a + b) (c + d)', R`y = \left(a + b\right) \cdot \left(c + d\right)`);
line('wolfram calls side by side', 'wolfram', 'y = Exp[x] Log[x]', R`y = \mathrm{e}^{x} \ln\left(x\right)`);
line('wolfram the imaginary unit and pi', 'wolfram', 'h = Exp[I Pi] + 1', R`h = \mathrm{e}^{\mathrm{i} \pi} + 1`);
line('wolfram E is the constant', 'wolfram', 'z = E^x', R`z = \mathrm{e}^{x}`);
line('wolfram declared constants', 'wolfram', 'y = Infinity + EulerGamma', R`y = \infty + \gamma`);
line('wolfram lower-case pi is a name', 'wolfram', 'y = pi + e', R`y = \mathit{pi} + e`);
line('wolfram a lower-case sin is a user function', 'wolfram', 'y = sin[x] + Sin[x]', R`y = \operatorname{sin}\left(x\right) + \sin\left(x\right)`);
line('wolfram an upper-case SIN is a user function', 'wolfram', 'y = SIN[x]', R`y = \operatorname{SIN}\left(x\right)`);
line('wolfram e is never an exponent', 'wolfram', 'y = 1.5e-3', R`y = 1.5 e - 3`);
line('wolfram the exponent mark', 'wolfram', 'y = 1.5*^-3 x', R`y = 1.5 \times 10^{-3} x`);
line('wolfram power is right associative', 'wolfram', 'u = 2^3^2', R`u = 2^{3^{2}}`);
line('wolfram Part is an element', 'wolfram', 'y = a[[i]] + b[[i, j]]', R`y = a_{i} + b_{i,j}`);
line('wolfram a definition by pattern', 'wolfram', 'f[x_] := x^2 + 1 (* square *)', R`f\left(x\right) = x^{2} + 1`);
line('wolfram a definition of two variables', 'wolfram', 'g[x_, y_] := Sin[x] Cos[y]', R`g\left(x,\;y\right) = \sin\left(x\right) \cos\left(y\right)`);
line('wolfram a nested comment inside a line', 'wolfram', 'y = (* a (* b *) c *) x^2 + 1', R`y = x^{2} + 1`);
line('wolfram dot', 'wolfram', 'y = a.b + c', R`y = a \cdot b + c`);
line('wolfram length counts', 'wolfram', 'n = Length[v] + 1', R`n = \operatorname{Length}\left(v\right) + 1`);
line('wolfram a semicolon separates statements', 'wolfram', 'x = 1; y = x^2', R`y = x^{2}`);
silent('wolfram a semicolon inside brackets', 'wolfram', 'y = f[a; b]');
silent('wolfram a condition', 'wolfram', 'y = x^2 /; x > 0');
silent('wolfram a span', 'wolfram', 'y = v[[1;;3]]');
silent('wolfram a pattern with a head', 'wolfram', 'h[x_Real] := x^2');
silent('wolfram a sequence pattern', 'wolfram', 'h[x__] := x^2');
silent('wolfram a blank in a value', 'wolfram', 'y = x_1');
silent('wolfram a replacement rule', 'wolfram', 'y = x /. x -> 2');
silent('wolfram a pure function', 'wolfram', 'y = #^2 &');
silent('wolfram a derivative mark', 'wolfram', "y = f'[x]");
silent('wolfram a call on a call', 'wolfram', 'y = f[x][y]');
silent('wolfram If is a statement', 'wolfram', 'k = If[x > 0, x, -x]');
silent('wolfram a list', 'wolfram', 's = Sum[1/k^2, {k, 1, n}]');
// `Sin(x)` is the symbol Sin times x in Wolfram, a common slip, drawn as it is.
line('wolfram a parenthesis never calls', 'wolfram', 'y = Sin(x)', R`y = \mathit{Sin} x`);
silent('wolfram a string option', 'wolfram', 'y = Norm[v, "Frobenius"]');
silent('wolfram inside a nested comment', 'wolfram', '(* old (* inner *)\ny = x^2 + 1');
line('wolfram after a nested comment', 'wolfram', '(* old (* inner *) still *)\ny = x^2 + 1', R`y = x^{2} + 1`);
silent('wolfram inside a string that runs on', 'wolfram', 'Print["a\ny = x^2 + 1');
silent('wolfram no multiplication across a line break', 'wolfram', 'y = (a\nb)');

console.log('prototype safety');
// A plain `table[key]` would find Object.prototype members here and splice
// "undefined" into the TeX, in every dialect.
for (const [lang, name] of [
  ['c', 'constructor'],
  ['python', 'toString'],
  ['rust', 'valueOf'],
  ['javascript', 'hasOwnProperty']
]) {
  const out = render(lang, name);
  eq(`${lang}: '${name}' is an ordinary identifier`, out.includes('undefined'), false);
}
eq(
  'constructor renders as a name',
  render('c', 'constructor'),
  '\\mathit{constructor}'
);
// A word operator must not be inherited from the prototype either.
rejects('rust: toString is not an operator', 'rust', 'a toString b');
rejects('c: word operators do not exist', 'c', 'a as b');

console.log('statements split over lines');
// A statement that is not whole on its line draws nothing on it: a term
// would be dropped (`0.5 m v v` without `+ m g h`) or a fragment drawn.
silent('c declaration without its semicolon', 'c', 'double E = 0.5 * m * v * v');
silent('c line that continues with +', 'c', '    + m * g * h;');
silent('c line that continues with *', 'c', '    * (1 - x);');
silent('javascript line that continues with -', 'javascript', '    - c * d');
silent('lua line that continues with -', 'lua', '    - c * d');
silent('swift line that continues with -', 'swift', '    - c * d');
silent('kotlin line that continues with a member', 'kotlin', '    .map { it * 2 }');
silent('fortran free-form line that begins with &', 'FortranFreeForm', '    & + c * d');
silent('rust let without its semicolon', 'rust', 'let y = a * b');
silent('java assignment without its semicolon', 'java', 'y = a * b');
silent('c second statement without its semicolon', 'c', 'x = a * 2; y = b * 3');
// The line above leaves its statement open: this line is the rest of it.
silent('c line below a declaration without its semicolon', 'c', 'double E = 0.5 * m * v * v\n    + m * g * h;');
silent('matlab line below ...', 'matlab', 'y = a + b ...\n    + c * d;');
silent('fortran line below &', 'FortranFreeForm', 'y = a + b &\n    + c * d');
silent('python line below a backslash', 'python', 'y = a + b \\\n    + c * d');
silent('python line below an open bracket', 'python', 'y = (a + b\n     + c * d)');
silent('c line below a trailing operator, past a blank line', 'c', 'double y = a +\n\n    b * c;');
// Whole statements are still drawn, and a dereference begins an assignment.
line('c whole declaration', 'c', 'double E = 0.5 * m * v * v;', 'E = 0.5 \\cdot m \\cdot v \\cdot v');
line('c line below a whole statement', 'c', 'double F = m * a;\ndouble E = m * g * h;', 'E = m \\cdot g \\cdot h');
line('javascript without a semicolon', 'javascript', 'const y = a * b', 'y = a \\cdot b');
line('python line below a comment that ends in an operator', 'python', '# total =\ny = a * b', 'y = a \\cdot b');

console.log('qualified constants');
// A library fraction such as M_PI_2 is spelled in upper case; a lower-case
// qualified name with a digit is a name (`constants.epsilon_0` is ε₀).
line('modelica qualified epsilon_0 is the name epsilon_0', 'modelica', 'C = Modelica.Constants.epsilon_0*A/d;', 'C = \\frac{\\epsilon_{0} \\cdot A}{d}');
line('python scipy epsilon_0 is no fraction', 'python', 'C = constants.epsilon_0 * A / d', 'C = \\frac{\\epsilon_{0} \\cdot A}{d}');
line('c M_PI_2 is still pi over 2', 'c', 'x = M_PI_2 * r;', 'x = \\frac{\\pi}{2} \\cdot r');

console.log('reductions with a receiver or an axis');
// NumPy's and PyTorch's max and min reduce along an axis: the module is no
// operand and the second argument is no value. Of one array alone, they are
// drawn as the builtin max(x) is.
line('python np.max of one array', 'python', 'y = np.max(x)', R`y = \operatorname{max}\left(x\right)`);
silent('python np.max with an axis keyword', 'python', 'y = np.max(x, axis=0)');
silent('python np.min with a positional axis', 'python', 'y = np.min(x, 1)');
silent('python torch.max with a dim', 'python', 'y = torch.max(x, 1)');
silent('python a.max with an axis', 'python', 'y = a.max(0)');
silent('python max of an expression with an axis', 'python', 'y = (a + b).max(0)');
line('python builtin max is still max', 'python', 'y = max(a, b)', 'y = \\max\\left(a,\\;b\\right)');
line('python np.maximum is the elementwise max', 'python', 'y = np.maximum(a, b)', 'y = \\max\\left(a,\\;b\\right)');
line('sage np.max of one array', 'sage', 'y = np.max(x)', R`y = \operatorname{max}\left(x\right)`);

console.log('random generators');
// A generator's method draws a sample, never the special function.
line('python np.random.binomial is a sample', 'python', 'k = np.random.binomial(n, p)', 'k = \\operatorname{np.random.binomial}\\left(n,\\;p\\right)');
line('python rng.beta is a sample', 'python', 'k = rng.beta(a, b)', 'k = \\operatorname{rng.beta}\\left(a,\\;b\\right)');
line('python np.random.gamma is a sample', 'python', 'k = np.random.gamma(k)', 'k \\leftarrow \\operatorname{np.random.gamma}\\left(k\\right)');
line('python scipy.special.beta is still the Beta function', 'python', 'k = scipy.special.beta(a, b)', 'k = \\mathrm{B}\\left(a,\\;b\\right)');

console.log('norms and polar');
// A norm's second argument is its kind only when written as one.
silent('python scipy norm distribution pdf', 'python', 'y = norm(mu, sigma).pdf(x)');
silent('python stats.norm cdf', 'python', 'y = stats.norm(mu, sigma).cdf(x)');
silent('python cv2.norm of two arrays', 'python', 'y = cv2.norm(a, b)');
silent('python a norm of a named kind', 'python', 'y = np.linalg.norm(x, p)');
line('python a 2-norm', 'python', 'y = np.linalg.norm(x, 2)', 'y = \\left\\|x\\right\\|_{2}');
line('julia an infinity norm', 'julia', 'y = norm(v, Inf)', 'y = \\left\\|v\\right\\|_{\\infty}');
// cmath.polar returns the pair (|z|, arg z).
silent('python cmath.polar', 'python', 'y = cmath.polar(z)');
line('cpp std::polar builds r e^{i theta}', 'cpp', 'auto z = std::polar(r, theta);', 'z = r\\,\\mathrm{e}^{\\mathrm{i} \\theta}');

console.log('gamma by arity');
// Stan's gamma takes a shape and a rate; a two-argument gamma elsewhere is
// the upper incomplete function in some libraries and the lower in others,
// so it is drawn by name, never as the letter gamma.
line('stan gamma sampling is the Gamma distribution', 'stan', 'y ~ gamma(alpha, beta);', 'y \\sim \\operatorname{Gamma}\\left(\\alpha,\\;\\beta\\right)');
line('julia gamma of two arguments by name', 'julia', 'y = gamma(a, x)', 'y = \\operatorname{gamma}\\left(a,\\;x\\right)');
line('sage gamma of two arguments by name', 'sage', 'y = gamma(a, x)', 'y = \\operatorname{gamma}\\left(a,\\;x\\right)');
line('python gamma of two arguments by name', 'python', 'y = gamma(a, x)', 'y = \\operatorname{gamma}\\left(a,\\;x\\right)');
line('python gamma of one argument is still Gamma', 'python', 'y = gamma(x)', 'y = \\Gamma\\left(x\\right)');
line('python a user phi is still phi', 'python', 'y = phi(x)', 'y = \\phi\\left(x\\right)');

console.log('julia div');
// Julia's div truncates toward zero, as ÷ does.
line('julia div truncates', 'julia', 'y = div(a, b)', R`y = \operatorname{trunc}\left(\frac{a}{b}\right)`);

console.log('bigint');
// BigInt arithmetic never mixes with Number: a BigInt operand of / makes
// an integer division, which truncates toward zero (7n / 2n is 3n).
line('javascript BigInt literals divide as integers', 'javascript', 'const y = 7n / 2n;', R`y = \operatorname{trunc}\left(\frac{7}{2}\right)`);
line('javascript a BigInt conversion divides as integers', 'javascript', 'const y = BigInt(a) / 2n;', R`y = \operatorname{trunc}\left(\frac{\operatorname{BigInt}\left(a\right)}{2}\right)`);
line('javascript BigInt arithmetic divides as integers', 'javascript', 'const y = (a * 10n) / 3n + 1n;', R`y = \operatorname{trunc}\left(\frac{a \cdot 10}{3}\right) + 1`);
line('typescript a bigint declaration divides as integers', 'typescript', 'const y: bigint = a / b;', R`y = \operatorname{trunc}\left(\frac{a}{b}\right)`);
line('javascript Number division is still a fraction', 'javascript', 'const y = 7 / 2;', R`y = \frac{7}{2}`);

console.log('rust integer literals');
// A Rust integer literal is never a float, so a / beside one divides integers.
line('rust a midpoint truncates', 'rust', 'let m = (lo + hi) / 2;', R`m = \operatorname{trunc}\left(\frac{\mathit{lo} + \mathit{hi}}{2}\right)`);
line('rust one over n truncates', 'rust', 'let y = 1 / n;', R`y = \operatorname{trunc}\left(\frac{1}{n}\right)`);
line('rust three quarters of x truncates', 'rust', 'let y = x * 3 / 4;', R`y = \operatorname{trunc}\left(\frac{x \cdot 3}{4}\right)`);
line('rust a float literal is a fraction', 'rust', 'let y = x / 2.0;', R`y = \frac{x}{2.0}`);
silent('rust a float beside an integer literal does not compile', 'rust', 'let y = 2.0 * x / 2;');

console.log('matlab integer types');
// MATLAB's integer types round a quotient to the nearest integer.
silent('matlab int32 over int32', 'matlab', 'y = int32(7) / int32(2);');
silent('matlab int32 over a double', 'matlab', 'y = int32(7) / 2;');
silent('octave int32 over a double', 'octave', 'y = int32(7) / 2;');
silent('matlab left division of an int32', 'matlab', 'y = 2 \\ int32(7);');
line('matlab doubles still divide', 'matlab', 'y = 7 / 2;', R`y = \frac{7}{2}`);

console.log('fortran integer powers');
// A power of integers is an integer in Fortran: 2 ** (-1) is 0.
silent('fortran two to the minus one', 'FortranFreeForm', 'y = 2 ** (-1)');
silent('fortran two to the minus two times x', 'FortranFreeForm', 'y = 2 ** (-2) * x');
silent('fortran four to the minus one plus x', 'FortranFreeForm', 'y = 4 ** (-1) + x');
line('fortran a real base keeps its power', 'FortranFreeForm', 'y = 2.0 ** (-1)', R`y = 2.0^{-1}`);
line('python an integer to a negative power is a fraction', 'python', 'y = 2 ** -1', R`y = 2^{-1}`);

console.log('element-wise powers');
// The component-wise power is the Hadamard power, never the matrix power or inverse.
line('matlab element-wise inverse', 'matlab', 'B = A.^-1;', R`B = A^{\circ -1}`);
line('julia element-wise inverse', 'julia', 'B = A .^ -1', R`B = A^{\circ -1}`);
line('matlab element-wise square', 'matlab', 'B = A .^ 2;', R`B = A^{\circ 2}`);
line('modelica element-wise square', 'modelica', 'B = A .^ 2;', R`B = A^{\circ 2}`);
line('matlab matrix square', 'matlab', 'B = A ^ 2;', R`B = A^{2}`);
silent('matlab a number to an element-wise power', 'matlab', 'B = 2 .^ A;');

console.log('real values into integer declarations');
// C converts a real value to an integer declaration by truncation.
line('c a real product into an int truncates', 'c', 'int k = x * 0.5;', R`k = \operatorname{trunc}\left(x \cdot 0.5\right)`);
line('c a square root into an int truncates', 'c', 'int r = sqrt(x);', R`r = \operatorname{trunc}\left(\sqrt{x}\right)`);
line('c Fahrenheit into an int truncates', 'c', 'int f = 9.0 * c / 5 + 32;', R`f = \operatorname{trunc}\left(\frac{9.0 \cdot c}{5} + 32\right)`);
line('c a sine into an int truncates', 'c', 'int s = sin(x) * 100;', R`s = \operatorname{trunc}\left(\sin\left(x\right) \cdot 100\right)`);
line('c a real into an int16_t truncates', 'c', 'int16_t s = x * 32767.0;', R`s = \operatorname{trunc}\left(x \cdot 32767.0\right)`);
line('hlsl a real into an int truncates', 'hlsl', 'int k = x * 0.5;', R`k = \operatorname{trunc}\left(x \cdot 0.5\right)`);
line('c a rounded value into a long is whole', 'c', 'long k = lround(x * 100.0);', R`k = \operatorname{round}\left(x \cdot 100.0\right)`);
line('c names into an int are taken as integers', 'c', 'int n = a + b;', R`n = a + b`);

console.log('lean wrapping types');
// Arithmetic in a Lean type that wraps (Fin n, UInt8, ZMod n) is not drawn.
silent('lean Fin addition wraps', 'lean4', 'theorem b1 (a : Fin 5) : a + 1 > a := by sorry');
silent('lean UInt8 addition wraps', 'lean4', 'theorem b2 (a : UInt8) : a + 1 > a := by sorry');
silent('lean USize product wraps', 'lean4', 'theorem b6 (a b : USize) : a * b = b * a := by sorry');
silent('lean ZMod product wraps', 'lean4', 'theorem b3 (a : ZMod 5) : a * 2 = a + a := by sorry');
line('lean a Fin comparison has no arithmetic', 'lean4', 'theorem b7 (a b : Fin 5) : a < b := by sorry', R`a < b`);
line('lean natural addition is drawn', 'lean4', 'theorem b4 (a : ℕ) : a + 1 > a := by sorry', R`a + 1 > a`);

console.log('euclidean remainder');
// Euclidean remainder and quotient agree with mod and the floor only for a positive divisor.
silent('dart Euclidean % by a negative number', 'dart', 'var r = 7 % -3;');
silent('dart Euclidean % by a name', 'dart', 'final res = a % b;');
line('dart Euclidean % by a positive number', 'dart', 'var r = a % 3;', R`r = a \bmod 3`);
silent('rust div_euclid by a negative number', 'rust', 'let q = 7_i32.div_euclid(-2);');
silent('rust div_euclid by a name', 'rust', 'let r = a.div_euclid(b);');
silent('rust rem_euclid by a name', 'rust', 'let r = a.rem_euclid(m);');
line('rust div_euclid by a positive number', 'rust', 'let q = a.div_euclid(2);', R`q = \left\lfloor \frac{a}{2} \right\rfloor`);
line('rust rem_euclid by two pi', 'rust', 'let r = theta.rem_euclid(2.0 * PI);', R`r = \theta\bmod \left(2.0 \cdot \pi\right)`);

console.log('self-updates');
// An assignment that reads its own target is an update, drawn with a left arrow.
line('c self-update', 'c', 'x = x * 2 + 1;', R`x \leftarrow x \cdot 2 + 1`);
line('python self-update', 'python', 'x = x * 2 + 1', R`x \leftarrow x \cdot 2 + 1`);
line('r self-update', 'r', 'x <- x * 2 + 1', R`x \leftarrow x \cdot 2 + 1`);
line('hp ppl self-update', 'hpppl', 'X := X*2 + 1;', R`X \leftarrow X \cdot 2 + 1`);
line('matlab indexed self-update', 'matlab', 'x(i) = x(i) * 2;', R`x_{i} \leftarrow x_{i} \cdot 2`);
line('python tuple self-update', 'python', 'x, y = y, x + y', R`\left(x,\;y\right) \leftarrow \left(y,\;x + y\right)`);
line('modelica algorithm self-update', 'modelica', 'x := 2*x + 1;', R`x \leftarrow 2 \cdot x + 1`);
line('modelica equation keeps its sign', 'modelica', 'x = 2*x + 1;', R`x = 2 \cdot x + 1`);
line('python an assignment that does not read its target', 'python', 'y = x * 2', R`y = x \cdot 2`);
line('julia a definition is not an update', 'julia', 'f(x) = x^2', R`f\left(x\right) = x^{2}`);

console.log('fortran implicit integers');
// Fixed-form Fortran's implicit typing makes I to N names integers.
silent('fortran fixed N / 2 may truncate', 'FortranFixedForm', '      Y = N / 2');
silent('fortran fixed I / J may truncate', 'FortranFixedForm', '      Y = I / J');
silent('fortran fixed K ** (-1) may be integer', 'FortranFixedForm', '      Y = K ** (-1)');
line('fortran fixed X / 2 is real', 'FortranFixedForm', '      Y = X / 2', R`Y = \frac{X}{2}`);
line('fortran fixed N / 2.0 is real', 'FortranFixedForm', '      Y = N / 2.0', R`Y = \frac{N}{2.0}`);
// Free-form code may rely on implicit typing too, unless IMPLICIT NONE is seen.
silent('fortran free n / 2 may truncate', 'FortranFreeForm', 'y = n / 2');
silent('fortran free n ** (-1) may be integer', 'FortranFreeForm', 'y = n ** (-1)');
line('fortran free x / 2 is real', 'FortranFreeForm', 'y = x / 2', R`y = \frac{x}{2}`);

console.log('shader products');
// A shading language's * between values that may be vectors is not drawn as a dot.
silent('glsl a product of two vectors', 'glsl', 'vec3 y = a * b;');
silent('wgsl a product of two vectors', 'wgsl', 'let y: vec3<f32> = a * b;');
silent('metal a product of two vectors', 'metal', 'float3 y = a * b;');
silent('glsl a product with no type in sight', 'glsl', 'y = a * b;');
line('glsl a number result is a product of numbers', 'glsl', 'float y = a * b;', R`y = a \cdot b`);
line('wgsl a number result is a product of numbers', 'wgsl', 'let y: f32 = a * b;', R`y = a \cdot b`);
line('hlsl a number result is a product of numbers', 'hlsl', 'float y = a * b;', R`y = a \cdot b`);
line('hlsl vectors stay component-wise', 'hlsl', 'float3 y = a * b;', R`y = a \odot b`);
line('glsl a scaling by a literal', 'glsl', 'vec3 y = a * 2.0;', R`y = a \cdot 2.0`);
line('wgsl a product inside a subscript is of numbers', 'wgsl', 'let v = a[row * k + j] + 1.0;', R`v = a_{\mathit{row} \cdot k + j} + 1.0`);

console.log('signed wrapping');
// Wrapping arithmetic is mod 2^n only on an unsigned type; a signed one wraps to negative values.
silent('swift wrapping add of no stated type', 'swift', 'let y = a &+ b');
silent('swift wrapping product on Int', 'swift', 'let y: Int = a &* b');
silent('rust wrapping_add of no stated type', 'rust', 'let y = a.wrapping_add(b);');
silent('rust i32::wrapping_add', 'rust', 'let y = i32::wrapping_add(a, b);');
silent('rust wrapping_sub on i64', 'rust', 'let y: i64 = a.wrapping_sub(b);');
silent('zig wrapping product on i8', 'zig', 'const y: i8 = a *% b;');
line('rust u32::wrapping_add', 'rust', 'let y = u32::wrapping_add(a, b);', R`y = \left(a + b\right) \bmod 2^{n}`);
line('zig wrapping sum on u8', 'zig', 'const y: u8 = a +% b;', R`y = \left(a + b\right) \bmod 2^{n}`);

console.log('reductions over an axis');
// An axis or a dimension changes what a reduction means: drawn as a call with it.
line('python np.sum over an axis', 'python', 'y = np.sum(x, axis=0)', R`y = \operatorname{np.sum}\left(x,\;\mathit{axis}=0\right)`);
line('python np.linalg.norm over an axis', 'python', 'y = np.linalg.norm(A, axis=1)', R`y = \operatorname{np.linalg.norm}\left(A,\;\mathit{axis}=1\right)`);
line('python a.norm over a dimension', 'python', 'y = a.norm(dim=1)', R`y = \operatorname{norm}\left(a,\;\mathit{dim}=1\right)`);
line('fortran sum over a dimension', 'FortranFreeForm', 'y = sum(x, dim=1)', R`y = \operatorname{sum}\left(x,\;\mathit{dim}=1\right)`);
line('python np.sum of everything', 'python', 'y = np.sum(x)', R`y = \textstyle\sum x`);

console.log('upright constants and the imaginary unit');
// The imaginary unit and e are upright; Sage's I is the unit; Octave's I is unclear.
line('python a variable e is italic, the constant upright', 'python', 'y = math.e * x', R`y = \mathrm{e} \cdot x`);
line('python a variable e alone', 'python', 'y = e * x', R`y = e \cdot x`);
line('python an imaginary literal is upright', 'python', 'y = 2 + 3j', R`y = 2 + 3\,\mathrm{i}`);
silent('sage I is the imaginary unit: the line alone does not say', 'sage', 'y = I*x');
line('sage euler_gamma is gamma', 'sage', 'y = euler_gamma + x', R`y = \gamma + x`);
line('sage golden_ratio is phi', 'sage', 'y = golden_ratio * x', R`y = \varphi \cdot x`);
silent('octave I is the imaginary unit where nothing binds it: the line alone does not say', 'octave', 'y = I * x;');
line('matlab an assigned I is a variable', 'matlab', 'I = eye(3) * 2;', R`I = \operatorname{eye}\left(3\right) \cdot 2`);

console.log('bare infinity');
// A bare inf or nan is a constant only where the language defines one.
line('c a bare inf is a variable', 'c', 'double y = inf - x;', R`y = \mathit{inf} - x`);
line('java a bare inf is a variable', 'java', 'double y = inf - x;', R`y = \mathit{inf} - x`);
line('c INFINITY is the constant', 'c', 'double y = INFINITY - x;', R`y = \infty - x`);
line('julia Inf is the constant', 'julia', 'y = Inf - x', R`y = \infty - x`);
line('matlab inf is the constant', 'matlab', 'y = inf - x;', R`y = \infty - x`);
line('r Inf is the constant', 'r', 'y <- Inf - x', R`y = \infty - x`);

console.log('hp ppl, glsl remainder, converted quotients');
// HP PPL's NTHROOT order is not confirmed: not drawn.
silent('hpppl NTHROOT', 'hpppl', 'Y := NTHROOT(3, X);');
silent('hpppl MOD beside a product', 'hpppl', 'Y := A*B MOD N;');
// GLSL leaves % undefined for a negative operand.
silent('glsl remainder of a negative literal', 'glsl', 'int r = -7 % 3;');
silent('glsl remainder by a negative literal', 'glsl', 'int r = a % -3;');
line('glsl remainder of a name', 'glsl', 'int r = a % 3;', R`r = \operatorname{rem}\left(a,\;3\right)`);
silent('hlsl remainder of a negative literal is not defined', 'hlsl', 'int r = -7 % 3;');
// A conversion to a float of a quotient that may be of integers.
silent('go float64 of a quotient', 'go', 'y := float64(n / 2)');
silent('swift Double of a quotient', 'swift', 'let y = Double(n / 2)');
silent('kotlin toDouble of a quotient', 'kotlin', 'val y = (n / 2).toDouble()');
silent('java a cast of a quotient', 'java', 'double y = (double)(a / b);');
silent('rust a quotient as f64', 'rust', 'let y = (a / b) as f64;');
line('go a quotient of a converted value', 'go', 'y := float64(n) / 2', R`y = \frac{n}{2}`);
line('java a cast operand divided', 'java', 'double y = (double) a / b;', R`y = \frac{a}{b}`);

console.log('right division of a transposed dividend');
// A transposed dividend makes / a right division by a matrix.
line("stan b' / A is a right division", 'stan', "vector[N] y = b' / A;", R`y = b^{\mathsf{T}} \, A^{-1}`);
line("matlab b' / A is a right division", 'matlab', "y = b' / A;", R`y = b^{\mathsf{H}} \, A^{-1}`);
line("matlab x' / 2 is a scaling", 'matlab', "y = x' / 2;", R`y = \frac{x^{\mathsf{H}}}{2}`);

console.log('a header, label or doc comment above');
// A trailing `:` opens a block or ends a label: the next line is a statement.
line('python after a header', 'python', 'if x > 0:\n    y = np.sqrt(x)', R`y = \sqrt{x}`);
line('python after a class header', 'python', 'class A:\n    g = 9.81 * 2', R`g = 9.81 \cdot 2`);
line('sage after a for header', 'sage', 'for i in range(n):\n    y = x^2 + 1', R`y = x^{2} + 1`);
line('c after a case label', 'c', 'case 1:\n    y = a * b;', R`y = a \cdot b`);
line('c after default', 'c', 'default:\n  y = a * b;', R`y = a \cdot b`);
line('cpp after an access label', 'cpp', 'public:\n    static constexpr double g = 9.81 * 2;', R`g = 9.81 \cdot 2`);
line('javascript after a case label', 'javascript', 'case 1:\n  y = a * b;', R`y = a \cdot b`);
line('go after a case label', 'go', 'case 1:\n\ty = a * b', R`y = a \cdot b`);
line('swift after a case label', 'swift', 'case 1:\n  y = a * b', R`y = a \cdot b`);
line('c after a closed doc comment', 'c', '/**\n * doc\n */\ndouble y = a * b;', R`y = a \cdot b`);
line('python a starred target', 'python', 'y = a * b + 1', R`y = a \cdot b + 1`);
// Still a continuation: C's ternary left open, and an open bracket.
silent('c ternary left open above', 'c', 'double y = c ? a :\n    b;');
silent('python open bracket above', 'python', 'y = f(a,\n    b)');

console.log('long double is a floating type');
// `long double` is a floating type, not an integer one.
line('c long double keeps a real product', 'c', 'long double y = x * 0.5;', R`y = x \cdot 0.5`);
line('c long double keeps a real quotient', 'c', 'long double y = 1.0 / 3.0;', R`y = \frac{1.0}{3.0}`);
line('cpp long double keeps a root', 'cpp', 'long double y = std::sqrt(x);', R`y = \sqrt{x}`);
line('c long int still truncates', 'c', 'long int k = x * 0.5;', R`k = \operatorname{trunc}\left(x \cdot 0.5\right)`);

console.log('a scalar declared on the line');
// A name the line declares with a scalar type is a scalar in a shader product.
eq('wgsl a product of names declared f32', lineFormulas('wgsl', 'let a: f32 = 2.0; let y = a * a;', DEFAULT_LIMITS).join(' | '), R`y = a \cdot a`);
eq('metal a scalar declared on the line scales', lineFormulas('metal', 'float s = 2.0; auto y = s * r;', DEFAULT_LIMITS).join(' | '), R`y = s \cdot r`);
eq('glsl a scalar declared on the line scales a vector', lineFormulas('glsl', 'float s = 2.0; vec3 y = s * v;', DEFAULT_LIMITS).join(' | '), R`y = s \cdot v`);
// A name declared as a vector is not.
silent('wgsl a product of names declared vec3f', 'wgsl', 'let a: vec3f = v; let y = a * a;');
// Neither operand certainly scalar: still undrawn.
silent('glsl an update of array elements', 'glsl', 'c += w[i] * v[i];');

console.log('scipy constants');
// SciPy's physical constants are the constants, not members of a value.
line('python constants.epsilon_0', 'python', 'eps = constants.epsilon_0 * A / d', R`\mathit{eps} = \frac{\epsilon_{0} \cdot A}{d}`);
line('python scipy.constants.epsilon_0', 'python', 'eps = scipy.constants.epsilon_0 * A / d', R`\mathit{eps} = \frac{\epsilon_{0} \cdot A}{d}`);
line('python constants.h', 'python', 'E = constants.h * f', R`E = h \cdot f`);
silent('python obj.epsilon_0 may be the constant or a field', 'python', 'y = obj.epsilon_0 * 2');

console.log('distributions are not special functions');
// A distribution is never its special function: only a bare call or one
// under a math or special-function module is.
for (const [lang, src] of [['python', 'y = gen.beta(a, b)'], ['python', 'y = nr.beta(a, b)'], ['python', 'y = torch.distributions.Beta(a, b)'], ['python', 'y = stats.beta(a, b)'], ['python', 'k = generator.binomial(n, p)'], ['python', 'k = npr.binomial(n, p)'], ['julia', 'y = Beta(a, b)'], ['julia', 'y = rand(Beta(a, b))'], ['julia', 'k = rand(Binomial(n, p))']]) {
  const got = lineFormulas(lang, src, DEFAULT_LIMITS).join(' | ');
  eq(`${lang} ${src} is no special function`, /\\mathrm\{B\}|\\binom|\\Gamma/.test(got) ? got : 'ok', 'ok');
}
silent('python a distribution density', 'python', 'y = stats.gamma(a).pdf(x)');
silent('python a density of a bare beta', 'python', 'y = beta(a, b).pdf(x)');
line('python math.gamma is the function', 'python', 'y = math.gamma(x)', R`y = \Gamma\left(x\right)`);
line('python scipy.special.beta is the function', 'python', 'y = scipy.special.beta(a, b)', R`y = \mathrm{B}\left(a,\;b\right)`);
line('cpp std::beta is the function', 'cpp', 'double z = std::beta(a, b);', R`z = \mathrm{B}\left(a,\;b\right)`);
line('wolfram Beta is the function', 'wolfram', 'y = Beta[a, b]', R`y = \mathrm{B}\left(a,\;b\right)`);

console.log('a length is an integer');
// A length or count is an integer: divided by an integer it truncates.
line('go len over 2', 'go', 'h := len(xs)/2', R`h = \operatorname{trunc}\left(\frac{\operatorname{len}\left(\mathit{xs}\right)}{2}\right)`);
silent('cpp size() over 2: the member may be of any type', 'cpp', 'auto h = v.size()/2;');
silent('kotlin size over 2: the member may be of any type', 'kotlin', 'val h = xs.size/2');
silent('swift count over 2: the member may be of any type', 'swift', 'let h = xs.count/2');
silent('scala length over 2: the member may be of any type', 'scala', 'val h = xs.length/2');
silent('java length over 2: the member may be of any type', 'java', 'double y = arr.length / 2;');
silent('csharp Length over 2: the member may be of any type', 'csharp', 'double y = xs.Length / 2;');
// `length()` is an int in Java and a float in C#'s System.Numerics.
silent('java length() over 2', 'java', 'double h = s.length() / 2;');
// Python and JavaScript divide exactly.
line('python len over 2', 'python', 'h = len(xs)/2', R`h = \frac{\operatorname{len}\left(\mathit{xs}\right)}{2}`);
line('go len over a float', 'go', 'h := float64(len(xs))/2.0', R`h = \frac{\operatorname{len}\left(\mathit{xs}\right)}{2.0}`);

console.log('matlab power is element-wise');
// MATLAB's power(A, 2) is A.^2, element-wise: never the matrix power.
line('matlab power is drawn by name', 'matlab', 'y = power(A, 2);', R`y = \operatorname{power}\left(A,\;2\right)`);
line('octave power is drawn by name', 'octave', 'y = power(A, 2);', R`y = \operatorname{power}\left(A,\;2\right)`);

console.log('a real value to an integer declaration, residuals');
// A real value given to an integer declaration truncates (T1-9 residuals).
line('c unsigned alone is an integer type', 'c', 'unsigned k = x*0.5;', R`k = \operatorname{trunc}\left(x \cdot 0.5\right)`);
line('c a product with pi truncates', 'c', 'int k = x * M_PI;', R`k = \operatorname{trunc}\left(x \cdot \pi\right)`);
line('c pi alone truncates', 'c', 'int y = M_PI;', R`y = \operatorname{trunc}\left(\pi\right)`);
line('c int32_t of a circle area truncates', 'c', 'int32_t y = M_PI*r*r;', R`y = \operatorname{trunc}\left(\pi \cdot r \cdot r\right)`);
line('c fabs is real', 'c', 'int k = fabs(x);', R`k = \operatorname{trunc}\left(\left|x\right|\right)`);
line('c fmax is real', 'c', 'int y = fmax(a,b);', R`y = \operatorname{trunc}\left(\max\left(a,\;b\right)\right)`);
line('c an epsilon truncates', 'c', 'int y = x*DBL_EPSILON;', R`y = \operatorname{trunc}\left(x \cdot \varepsilon\right)`);
eq('c a declaration earlier on the line', lineFormulas('c', 'int k; k = x*0.5;', DEFAULT_LIMITS).join(' | '), R`k = \operatorname{trunc}\left(x \cdot 0.5\right)`);
line('c int_fast32_t is an integer type', 'c', 'int_fast32_t y = x*0.5;', R`y = \operatorname{trunc}\left(x \cdot 0.5\right)`);
line('cpp wchar_t is an integer type', 'cpp', 'wchar_t w = x*0.5;', R`w = \operatorname{trunc}\left(x \cdot 0.5\right)`);
silent('c a bool of a number', 'c', 'bool b = x*0.5;');
line('c a bool of a comparison', 'c', 'bool b = x < 0.5;', R`b = \left(x < 0.5\right)`);
// Integer constants and integer-keeping calls stay as they are.
line('c abs of an int', 'c', 'int k = abs(n);', R`k = \left|n\right|`);
line('c int max', 'c', 'int k = INT_MAX - n;', R`k = \mathit{INT\_MAX} - n`);

console.log('receiver chains');
// A chain from a one-letter value keeps its receiver.
line('python A.T.conj() @ A', 'python', 'y = A.T.conj() @ A', R`y = \overline{A^{\mathsf{T}}} A`);
line('python A.T.dot(b)', 'python', 'y = A.T.dot(b)', R`y = \left(A^{\mathsf{T}}\right)\cdot b`);
line('python A.T.T', 'python', 'y = A.T.T', R`y = \left(A^{\mathsf{T}}\right)^{\mathsf{T}}`);
line('python A.real.T', 'python', 'y = A.real.T', R`y = A_{\mathit{real}}^{\mathsf{T}}`);
line('python A.T.sum()', 'python', 'y = A.T.sum()', R`y = \textstyle\sum A^{\mathsf{T}}`);

console.log('solve');
// `solve` is a linear solve only under a linear-algebra library, or in R.
silent('python sympy solve', 'python', 'r = sp.solve(x**2 - 1, x)');
silent('python a bare solve', 'python', 'r = solve(x**2 - 1, x)');
silent('sage solve', 'sage', 'r = solve(x^2 == 1, x)');
silent('python sympy.solve', 'python', 'x = sympy.solve(eq, x)');
line('python np.linalg.solve', 'python', 'x = np.linalg.solve(A, b)', R`x = A^{-1} b`);
line('python scipy.linalg.solve', 'python', 'x = scipy.linalg.solve(A, b)', R`x = A^{-1} b`);
line('python torch.linalg.solve', 'python', 'x = torch.linalg.solve(A, b)', R`x = A^{-1} b`);
line('r solve', 'r', 'beta <- solve(A, b)', R`\beta = A^{-1} b`);

console.log('r solve of one argument');
line('r solve of one matrix is its inverse', 'r', 'beta <- solve(t(X) %*% X) %*% t(X) %*% y', R`\beta = \left(X^{\mathsf{T}} X\right)^{-1} X^{\mathsf{T}} y`);

console.log('a field named sum or abs');
// A field named sum or abs is not the reduction: only where a parenless
// member may be a method call (Scala) is it the operator.
for (const [lang, src] of [['typescript', 'const y = obj.sum * 2;'], ['python', 'y = self.sum * 2'], ['c', 'y = s.sum * 2;'], ['go', 'y := s.Sum * 2'], ['csharp', 'double y = s.Sum * 2;'], ['julia', 'y = s.sum * 2'], ['matlab', 'y = s.sum * 2;'], ['r', 'y <- s$sum * 2'], ['kotlin', 'val y = s.sum * 2'], ['swift', 'let y = s.sum * 2'], ['dart', 'var y = s.sum * 2;'], ['python', 'y = p.abs + 1']]) {
  const got = lineFormulas(lang, src, DEFAULT_LIMITS).join(' | ');
  eq(`${lang} ${src} is a field`, /\\textstyle\\sum|\\left\|/.test(got) ? got : 'ok', 'ok');
}
line('scala xs.sum is the sum', 'scala', 'val y = xs.sum * 2', R`y = \left(\textstyle\sum \mathit{xs}\right) \cdot 2`);
line('scala x.abs is the absolute value', 'scala', 'val s = x.abs', R`s = \left|x\right|`);
line('kotlin absoluteValue is the absolute value', 'kotlin', 'val s = x.absoluteValue', R`s = \left|x\right|`);
line('python A.T is still the transpose', 'python', 'y = A.T', R`y = A^{\mathsf{T}}`);

console.log('the declared type decides');
// The declared type decides what an operator does.
silent('cpp Armadillo % is element-wise', 'cpp', 'arma::mat C = A % B;');
silent('cpp a glm vector product is component-wise', 'cpp', 'glm::vec3 c = a * b;');
silent('cpp a string sum is a concatenation', 'cpp', 'std::string y = a + b;');
silent('java a String sum', 'java', 'String y = a + b;');
silent('csharp a string sum', 'csharp', 'string y = a + b;');
silent('typescript a string sum', 'typescript', 'const y: string = a + b;');
silent('rust a String sum', 'rust', 'let y: String = a + &b;');
line('cpp an int remainder', 'cpp', 'int r = a % b;', R`r = \operatorname{rem}\left(a,\;b\right)`);
line('cpp glm::dot is still drawn', 'cpp', 'float d = glm::dot(a, b);', R`d = a\cdot b`);

console.log('radix literals');
// A hexadecimal, binary or octal literal is never 0 times a name.
silent('julia a hex literal', 'julia', 'y = 0x10 * x');
silent('julia a binary literal', 'julia', 'y = 0b101 + x');
silent('julia an octal literal', 'julia', 'y = 0o17 * x');
line('julia 0 times a name still multiplies', 'julia', 'y = 0 * x', R`y = 0 \cdot x`);
line('julia a coefficient', 'julia', 'y = 2x', R`y = 2 x`);

console.log('integer powers that overflow');
// A power of integer literals that overflows its type wraps: not drawn.
silent('julia 2^64 wraps to 0', 'julia', 'y = 2^64');
silent('julia 2^63 wraps', 'julia', 'y = 2^63');
silent('julia 10^19 wraps', 'julia', 'y = 10^19');
line('julia 2^62 fits', 'julia', 'y = 2^62', R`y = 2^{62}`);
line('julia a float power does not wrap', 'julia', 'y = 2.0^64', R`y = 2.0^{64}`);
silent('rust 2u64.pow(64)', 'rust', 'let y = 2u64.pow(64);');
silent('rust 2i32.pow(31)', 'rust', 'let y = 2i32.pow(31);');
silent('rust 2u8.pow(9)', 'rust', 'let y = 2u8.pow(9);');
silent('rust 10u32.pow(10)', 'rust', 'let y = 10u32.pow(10);');
silent('rust 3i64.pow(50)', 'rust', 'let y = 3i64.pow(50);');
line('rust 2u64.pow(10) fits', 'rust', 'let y = 2u64.pow(10);', R`y = 2^{10}`);
silent('fortran 2**31 overflows a default integer', 'FortranFreeForm', 'y = 2**31');
line('fortran 2**30 fits', 'FortranFreeForm', 'y = 2**30', R`y = 2^{30}`);

console.log('a negative value cast to unsigned');
// A negative value cast to an unsigned type wraps: not drawn.
silent('rust -1i32 as u32', 'rust', 'let y = -1i32 as u32;');
silent('rust (-5i64) as u64', 'rust', 'let y = (-5i64) as u64;');
line('rust a floor as usize still truncates', 'rust', 'let i = (x / step).floor() as usize;', R`i = \operatorname{trunc}\left(\left\lfloor \frac{x}{\mathit{step}} \right\rfloor\right)`);

console.log('julia type annotations');
// Julia's `x::T = ...` annotates x with a type.
line('julia an annotated assignment', 'julia', 'x::Float64 = a*2', R`x = a \cdot 2`);
line('julia a local annotated assignment', 'julia', 'local x::Float64 = a*2', R`x = a \cdot 2`);

console.log('kotlin inv');
// Kotlin's Int.inv() is the bitwise complement, not an inverse.
silent('kotlin a.inv()', 'kotlin', 'val y = a.inv()');
silent('kotlin (a + b).inv()', 'kotlin', 'val y = (a + b).inv()');

console.log('distributions inside rand and pdf');
// An argument of rand or pdf is a distribution, never the special function.
silent('julia rand of a lower-case beta', 'julia', 'y = rand(beta(a, b))');
silent('julia pdf of a gamma', 'julia', 'p = pdf(gamma(a), x)');

console.log('bitwise complement');
// The bitwise complement is not drawn.
for (const [lang, src] of [['python', 'y = ~a'], ['c', 'int y = ~a;'], ['julia', 'y = ~a'], ['java', 'int y = ~a;'], ['swift', 'let y = ~a'], ['go', 'y := ^a'], ['go', 'mask := ^x & (x - 1)']]) silent(`${lang} ${src}`, lang, src);

console.log('integer type limits');
// An integer type's limit is not drawn as a bare name: it overflows past itself.
silent('java Integer.MAX_VALUE + 1', 'java', 'int y = Integer.MAX_VALUE + 1;');
silent('kotlin Int.MAX_VALUE + 1', 'kotlin', 'val y = Int.MAX_VALUE + 1');
silent('swift Int.max + 1', 'swift', 'let y = Int.max + 1');
silent('csharp int.MaxValue + 1', 'csharp', 'int y = int.MaxValue + 1;');
silent('java Math.abs(Integer.MIN_VALUE)', 'java', 'int y = Math.abs(Integer.MIN_VALUE);');
line('java a float limit is still drawn', 'java', 'double y = Double.MAX_VALUE / 2;', R`y = \frac{\left(2-2^{-52}\right) \cdot 2^{1023}}{2}`);

console.log('a name read then assigned on one line');
// A later statement that assigns a name an earlier one read changes it:
// side by side, the two would read as simultaneous equations.
silent('c a name read then assigned', 'c', 'y = x + 1; x = y * 2;');
silent('python a swap through a temporary', 'python', 't = a; a = b; b = t');
eq('c a name assigned then read', lineFormulas('c', 'x = a + 1; y = x * 2;', DEFAULT_LIMITS).join(' | '), R`x = a + 1 | y = x \cdot 2`);

console.log('factorization solves');
// A factorization on the left of `\` is not the matrix it factors.
silent('julia qr(A) \\ b', 'julia', 'x = qr(A) \\ b');
silent('julia lu(A) \\ b', 'julia', 'x = lu(A) \\ b');
silent('julia cholesky(A) \\ b', 'julia', 'x = cholesky(A) \\ b');
silent('matlab decomposition(A) \\ b', 'matlab', 'x = decomposition(A) \\ b;');
silent('cpp Eigen ldlt().solve(b)', 'cpp', 'auto x = A.ldlt().solve(b);');
silent('rust nalgebra lu().solve(&b)', 'rust', 'let x = m.lu().solve(&b);');
line('julia A \\ b is still drawn', 'julia', 'x = A \\ b', R`x = A^{-1} b`);

console.log('element-wise multiply');
// An array library's multiply is element-wise.
line('python np.multiply', 'python', 'C = np.multiply(A, B)', R`C = A \odot B`);
line('python torch.mul', 'python', 'C = torch.mul(A, B)', R`C = A \odot B`);
line('python tf.multiply', 'python', 'C = tf.multiply(A, B)', R`C = A \odot B`);
line('python operator.mul is a product', 'python', 'C = operator.mul(a, b)', R`C = a \cdot b`);

console.log('scala **');
// Scala has no `**`: what a library makes it is not known.
silent('scala a ** b', 'scala', 'val y = a ** b');

console.log('c macros');
// An all-caps call in C is a macro whose body is not on the line.
silent('c SQUARE(a + b)', 'c', 'y = SQUARE(a + b);');
silent('c MAX(a, b)', 'c', 'int m = MAX(a, b);');
silent('glsl SQR(x)', 'glsl', 'float y = SQR(x);');
line('c a lower-case call is a function', 'c', 'y = sqrt(a + b);', R`y = \sqrt{a + b}`);
line('fortran SQRT is the square root', 'FortranFreeForm', 'Y = SQRT(A + B)', R`Y = \sqrt{A + B}`);

console.log('c pointers');
// A pointer's dereference or address is not its value.
silent('c a dereference', 'c', 'y = *p * 2;');
silent('c pointer arithmetic', 'c', 'int *q = p + 1;');
silent('cpp an address', 'cpp', 'auto q = &x;');
line('rust a dereference of a reference is its value', 'rust', 'let y = *x * 2.0;', R`y = x \cdot 2.0`);

console.log('small integer types');
// Arithmetic in a small integer type wraps or saturates.
silent('c uint8_t 255 + 1', 'c', 'uint8_t y = 255 + 1;');
silent('c a char sum', 'c', 'char c = a + b;');
silent('go uint8 conversions', 'go', 'y := uint8(200) + uint8(100)');
silent('matlab uint8 saturates', 'matlab', 'y = uint8(250) + 10;');
silent('rust a u8 sum', 'rust', 'let y: u8 = a + b;');
line('c an int sum', 'c', 'int y = a + b;', R`y = a + b`);

console.log('lean division by zero');
// Lean's x / 0 = 0 is a convention of its division, not of the reals.
silent('lean a real divided by zero', 'lean4', 'theorem t (x : ℝ) : x / 0 = 0 := by simp');
line('lean a real divided by two', 'lean4', 'theorem t (x : ℝ) : x / 2 = x * 0.5 := by sorry', R`\frac{x}{2} = x \cdot 0.5`);

console.log('predefined e and i');
// e and i that the language predefines are the constants unless the lines
// in view make them variables; MATLAB's i, whose reuse as a loop variable
// is common, is not drawn without that evidence.
silent('sage e^x: the line alone does not say', 'sage', 'y = e^x');
silent('sage i*x: the line alone does not say', 'sage', 'y = i*x');
silent('octave e^x: the line alone does not say', 'octave', 'y = e^x;');
silent('matlab i*x: the line alone does not say', 'matlab', 'y = i*x;');
silent('hpppl e^X: the line alone does not say', 'hpppl', 'Y := e^X;');
silent('hpppl i*X: the line alone does not say', 'hpppl', 'Y := i*X;');
eq('sage e assigned on the line is a variable', lineFormulas('sage', 'e = 2; y = e^x', DEFAULT_LIMITS).join(' | '), R`y = e^{x}`);

console.log('python bare inf');
// Python has no bare inf: it is numpy's or a variable, which is not on the line.
silent('python a bare inf', 'python', 'y = inf - x');
silent('python a bare nan', 'python', 'y = nan + x');
line('python math.inf is the constant', 'python', 'y = math.inf - x', R`y = \infty - x`);

console.log('hlsl negative remainder');
// HLSL defines % only where both sides have one sign.
silent('hlsl -7 % 3', 'hlsl', 'float y = -7 % 3;');

console.log('float conversions of quotients, residuals');
// A float conversion of a quotient that may be of integers is not drawn.
silent('glsl float(a/b)', 'glsl', 'float y = float(a/b);');
silent('hlsl (float)(a/b)', 'hlsl', 'float y = (float)(a/b);');
silent('rust f64::from(a/b)', 'rust', 'let y = f64::from(a/b);');
line('rust f64::from(n) is a conversion', 'rust', 'let y = f64::from(n) / 2.0;', R`y = \frac{n}{2.0}`);
line('glsl float(a)/b is drawn', 'glsl', 'float y = float(a)/b;', R`y = \frac{a}{b}`);

console.log('stan matrix quotient');
// A quotient declared a matrix is a right division.
silent('stan matrix C = B / A', 'stan', 'matrix[N,N] C = B / A;');
line('stan real y = a / b', 'stan', 'real y = a / b;', R`y = \frac{a}{b}`);

console.log('vector products, residuals');
// A product inside a vector function, or declared a CUDA vector, may be component-wise.
silent('cuda float3 product', 'cuda', 'float3 y = a*b;');
silent('glsl length of a product', 'glsl', 'float y = length(a*b);');
line('glsl length of a scaled vector', 'glsl', 'float y = length(2.0*v);', R`y = \left\|2.0 \cdot v\right\|`);
line('glsl a float product', 'glsl', 'float y = a*b;', R`y = a \cdot b`);
line('cuda a float product', 'cuda', 'float y = a*b;', R`y = a \cdot b`);

console.log('apply and call; one truncation');
// A function's apply, call or bind is how it is invoked, not mathematics.
silent('javascript Math.min.apply', 'javascript', 'const m = Math.min.apply(null, xs);');
silent('javascript Math.max.call', 'javascript', 'const m = Math.max.call(null, a, b);');
silent('typescript f.bind', 'typescript', 'const g = f.bind(null, a);');
// A count over an integer in an integer declaration truncates once.
line('c strlen over 2 into size_t', 'c', 'size_t h = strlen(s)/2;', R`h = \operatorname{trunc}\left(\frac{\operatorname{strlen}\left(s\right)}{2}\right)`);

console.log('a field or size method of unknown type');
// A field or a size()/count() method may hold any type: over an integer it is not drawn.
silent('c a struct field length', 'c', 'double mid = rod.length / 2;');
silent('c a struct field size', 'c', 'double h = box.size / 2;');
silent('csharp a Length property', 'csharp', 'double h = seg.Length / 2;');
silent('cpp a duration count()', 'cpp', 'double s = dt.count() / 1000;');
line('rust len() is a usize', 'rust', 'let h = xs.len() / 2;', R`h = \operatorname{trunc}\left(\frac{\operatorname{len}\left(\mathit{xs}\right)}{2}\right)`);

console.log('scipy elementary charge');
// SciPy's constants.e is the elementary charge, not Euler's number.
line('python constants.e', 'python', 'q = constants.e * V', R`q = e \cdot V`);
line('python scipy.constants.e', 'python', 'q = scipy.constants.e * V', R`q = e \cdot V`);
line('python math.e is still Euler', 'python', 'y = math.e ** x', R`y = \mathrm{e}^{x}`);
line('python constants.pi is pi', 'python', 'y = 2 * constants.pi * r', R`y = 2 \cdot \pi \cdot r`);

console.log('fmod into an int');
// fmod returns a double: given to an int it truncates.
line('c fmod into an int', 'c', 'int r = fmod(x, y);', R`r = \operatorname{trunc}\left(\operatorname{rem}\left(x,\;y\right)\right)`);
line('c an int remainder stays', 'c', 'int r = a % b;', R`r = \operatorname{rem}\left(a,\;b\right)`);

console.log('qualified number types');
// A number type under a namespace is a number type: its % is a remainder.
line('cpp std::size_t remainder', 'cpp', 'std::size_t i = k % n;', R`i = \operatorname{rem}\left(k,\;n\right)`);
line('cpp std::int64_t remainder', 'cpp', 'std::int64_t r = a % b;', R`r = \operatorname{rem}\left(a,\;b\right)`);

console.log('matlab index argument');
// Where parentheses also index, the argument of an unknown name is an index position.
silent('matlab vals(i) in a sum: the line alone does not say', 'matlab', 's = s + vals(i);');
silent('matlab i alone is the imaginary unit: the line alone does not say', 'matlab', 't = i * dt;');

console.log('e and i by evidence');
// MATLAB has no e, I or J constant: they are variables.
line('matlab I is a variable', 'matlab', 'V = I*R;', R`V = I \cdot R`);
line('matlab e with a field', 'matlab', 'd = e.Value * 2;', R`d = e_{\mathit{Value}} \cdot 2`);
line('matlab e assigned above', 'matlab', 'e = 0.1;\ny = x*e;', R`y = x \cdot e`);
line('matlab e.Line', 'matlab', 'first = max(1, e.Line - 3);', R`\mathit{first} = \max\left(1,\;e_{\mathit{Line}} - 3\right)`);
// i and j are variables where the line or the lines above show it.
line('matlab i indexes the target', 'matlab', 'g1(i) = abs(det(J));', R`{g_{1}}_{i} = \left|\det\left(J\right)\right|`);
line('matlab i inside an index', 'matlab', 'X(i + 1) = x(floor(i / 2) + 1);', R`X_{i + 1} = x\left(\left\lfloor \frac{i}{2} \right\rfloor + 1\right)`);
line('matlab i and j index the target', 'matlab', 'A(i,j) = 1/(i + j - 1);', R`A_{i,j} = \frac{1}{i + j - 1}`);
silent('matlab i assigned on the line, j with no evidence', 'matlab', 'i = mod(j - 1, 4) + 1;');
silent('matlab i and j both in loops: the line alone does not say', 'matlab', 'for j = 1:4\n  i = mod(j - 1, 4) + 1;');
silent('matlab for i above: the line alone does not say', 'matlab', 'for i = 1:n\n  z = a*i;');
silent('matlab for i above, i + 1: the line alone does not say', 'matlab', 'for i = 1:n\n  k = i + 1;');
silent('matlab for j above: the line alone does not say', 'matlab', 'for j = 1:n\n  c = a * j;');
silent('matlab i in a field call: the line alone does not say', 'matlab', 'hi = max(br.Alpha(max(i - 1, 1)), br.Alpha(i));');
silent('matlab i with nothing in view is the imaginary unit: the line alone does not say', 'matlab', 'y = exp(i*w*t);');
// Octave, Sage and HP PPL: e (and Sage's and HP PPL's i) are the constants unless assigned in view.
silent('octave e is Euler: the line alone does not say', 'octave', 'y = pi * e;');
silent('octave e assigned above: the line alone does not say', 'octave', 'e = 0.1;\ny = x*e;');
silent('sage e^x: the line alone does not say', 'sage', 'f(x) = x^2 + e^x');
silent('sage e^(-x^2): the line alone does not say', 'sage', 'y = e^(-x^2)');
silent('sage exp(x) + e: the line alone does not say', 'sage', 'y = exp(x) + e');
silent('sage 2*e: the line alone does not say', 'sage', 'y = 2*e');
silent('sage i is the imaginary unit: the line alone does not say', 'sage', 'z = a*i');
silent('sage for i above: the line alone does not say', 'sage', 'for i in range(n):\n    y = x^2 + i');
silent('sage e assigned above: the line alone does not say', 'sage', 'e = 3\ny = 2*e');
silent('hpppl e^(-X): the line alone does not say', 'hpppl', 'Y:=e^(-X);');
silent('hpppl X*e: the line alone does not say', 'hpppl', 'Y:=X*e;');

console.log('numpy out argument');
// An array library's function past its operands takes the output array.
silent('python np.log with an out array', 'python', 'y = np.log(x, y)');
silent('python np.log(x, buf)', 'python', 'y = np.log(x, buf)');
silent('python np.power with an out array', 'python', 'r = np.power(a, b, c)');
silent('python np.maximum with an out array', 'python', 'm = np.maximum(a, b, c)');
line('python math.log keeps its base', 'python', 'y = math.log(x, b)', R`y = \log_{b}\left(x\right)`);
line('python pow keeps its modulus', 'python', 'r = pow(a, b, c)', R`r = a^{b} \bmod c`);
line('python np.power of two', 'python', 'r = np.power(a, b)', R`r = a^{b}`);

console.log('transpose properties');
// NumPy's and torch's transposes are T, mT and mH; a lower-case t, or T outside Python, is a field.
line('python A.mT', 'python', 'C = A.mT @ B', R`C = A^{\mathsf{T}} B`);
line('python A.mH', 'python', 'C = A.mH @ B', R`C = A^{\mathsf{H}} B`);
silent('python A.H may be a field or the adjoint', 'python', 'C = A.H @ B');
line('python obj.t is a field', 'python', 'y = obj.t + 1', R`y = \mathit{obj}_{t} + 1`);
line('javascript obj.T is a field', 'javascript', 'const y = obj.T + 1;', R`y = \mathit{obj}_{T} + 1`);
line('python A.T stays the transpose', 'python', 'y = A.T @ B', R`y = A^{\mathsf{T}} B`);

console.log('count quotients and sympy I');
// A count member in a division whose other side may be an integer: undrawn.
silent('scala sum over size', 'scala', 'val mean = xs.sum / xs.size');
silent('cpp total over size()', 'cpp', 'double m = total / v.size();');
line('cpp a real literal over size()', 'cpp', 'double m = 1.0 / v.size();', R`m = \frac{1.0}{\operatorname{size}\left(v\right)}`);
// SymPy's I is the imaginary unit.
line('python sp.I', 'python', 'z = sp.exp(sp.I * x)', R`z = \mathrm{e}^{\mathrm{i} \cdot x}`);
line('python sympy.I', 'python', 'z = sympy.I * x', R`z = \mathrm{i} \cdot x`);

console.log('eigen array');
// Eigen's array() views make * element-wise.
silent('cpp Eigen array product', 'cpp', 'auto c = A.array() * B.array();');
silent('cpp Eigen typed array product', 'cpp', 'Eigen::ArrayXd c = A.array() * B.array();');

console.log('glm matrices');
// A glm matrix product is an ordinary product; a vector product is component-wise.
line('cpp glm mat4 product', 'cpp', 'glm::mat4 mvp = proj * view * model;', R`\mathit{mvp} = \mathit{proj} \cdot \mathit{view} \cdot \mathit{model}`);
silent('cpp glm vec3 product stays undrawn', 'cpp', 'glm::vec3 c = a * b;');

console.log('borrowed operand');
// A sum with a borrowed operand: Rust's String + &str, C's pointer arithmetic.
silent('rust a + &b', 'rust', 'let y = a + &b;');
line('rust a + b stays', 'rust', 'let y = a + b;', R`y = a + b`);

console.log('constants under an alias');
// A physical constant's spelling under a module alias the line does not show: ε₀ or a field, undrawn.
silent('python sc.epsilon_0', 'python', 'f = sc.epsilon_0 * E');
silent('python sc.mu_0', 'python', 'f = sc.mu_0 * I');
line('python a field h stays a field', 'python', 'w = rect.h * 2', R`w = \mathit{rect}_{h} \cdot 2`);
line('python scipy.constants.mu_0', 'python', 'f = scipy.constants.mu_0 * I', R`f = \mu_{0} \cdot I`);

console.log('np.max of one array');
// An array library's max or min of one array is the largest or smallest element.
line('python np.max of one array, as the builtin', 'python', 'm = np.max(x)', R`m = \operatorname{max}\left(x\right)`);
line('python np.min of one array, as the builtin', 'python', 'm = np.min(x)', R`m = \operatorname{min}\left(x\right)`);
silent('python np.max with an axis stays undrawn', 'python', 'm = np.max(x, 1)');

console.log('julia accents and superscripts');
// Julia's names may carry a combining accent or superscript digits.
line('julia y hat', 'julia', 'ŷ = X * β', R`\hat{y} = X \cdot \beta`);
line('julia combining hat', 'julia', 'x̂ = x / norm(x)', R`\hat{x} = \frac{x}{\left\|x\right\|}`);
line('julia sigma squared', 'julia', 'σ² = var(x)', R`{\sigma}^{2} = \operatorname{var}\left(x\right)`);
line('julia a power of a superscripted name', 'julia', 'z = σ²^2', R`z = \left({\sigma}^{2}\right)^{2}`);
silent('julia an accent over a longer name', 'julia', 'w = ab̂ + 1');

console.log('dereference in a sum');
// A dereference is no borrow: WGSL's *p + 1.0 adds to the value p points at.
line('wgsl a dereference in a sum', 'wgsl', 'let res = *p + 1.0;', R`\mathit{res} = p + 1.0`);

console.log('member of a constant name');
// A name with a member is a variable: Octave's e.Line is no Euler's number.
line('octave e.Line', 'octave', 'first = max(1, e.Line - 3);', R`\mathit{first} = \max\left(1,\;e_{\mathit{Line}} - 3\right)`);
line('sage i.real', 'sage', 'y = i.real + 1', R`y = i_{\mathit{real}} + 1`);

console.log('e and i: constant only where unbound, variable only in scope');
// A: the constant only where nothing in view binds the name.
silent('sage e a parameter: the variable, never the constant: the line alone does not say', 'sage', 'def encrypt(m, e, n):\n    c = m^e % n');
silent('sage power_mod under a parameter e: bound in its function: the line alone does not say', 'sage', 'def encrypt(m, e, n):\n    c = power_mod(m, e, n)');
silent('matlab j inside an unknown call', 'matlab', 'y = fft(exp(j*2*pi*f*t));');
silent('octave e inside an unknown call', 'octave', 's = foo(e^x);');
silent('matlab j inside an unknown call, bound by a loop in its function: the line alone does not say', 'matlab', 'function r = g(n)\n  for j = 1:n\n    y = fft(exp(j*w));');
silent('sage e a parameter, in its function: the line alone does not say', 'sage', 'def f(e):\n    y = e^2 + 1');
silent('sage e a defaulted parameter: the line alone does not say', 'sage', 'def f(x, e=2):\n    y = x*e');
silent('sage a parenthesised loop target, top of the file: the line alone does not say', 'sage', 'for (k, e) in enumerate(L):\n    y = x*e');
silent('sage var(e) declares a variable: the line alone does not say', 'sage', "var('e')\ny = x*e");
silent('octave e a parameter, in its function: the line alone does not say', 'octave', 'function r = scale(x, e)\n  r = x*e;');
silent('octave function y = f(e): the line alone does not say', 'octave', 'function y = f(e)\n  y = e^2;');
silent('octave global e at the top of a script: the line alone does not say', 'octave', 'global e\ny = x*e;');
silent('octave persistent e: the line alone does not say', 'octave', 'persistent e\ny = x*e;');
silent('octave syms e: the line alone does not say', 'octave', 'syms e\ny = x*e;');
silent('octave catch e: the line alone does not say', 'octave', 'try\n  z = 1;\ncatch e\nend\ny = x*e;');
silent('hpppl a sum over i', 'hpppl', 'S:=Σ(X*i,i,1,N);');
silent('hpppl SUM', 'hpppl', 'S:=SUM(X*i,i,1,N);');
silent('hpppl LOCAL e at the top: the line alone does not say', 'hpppl', 'LOCAL e;\nY:=X*e;');
silent('hpppl LOCAL e in its function: the line alone does not say', 'hpppl', 'EXPORT F(X)\nBEGIN\n  LOCAL e;\n  Y:=X*e;');
silent('hpppl EXPORT F(X,i): the line alone does not say', 'hpppl', 'EXPORT F(X,i)\nBEGIN\n  Y:=X*i;');
silent('hpppl a list index: the line alone does not say', 'hpppl', 'Y:=L1(i)*2;');
// B: a variable only with evidence in scope; j has its own.
// Bound in view but outside the line's function, or with no certain scope: not drawn.
silent('sage e a parameter of an earlier function', 'sage', 'def encrypt(m, e, n):\n    return m\nc = m^e % n');
silent('octave global e in an earlier function', 'octave', 'function f()\n  global e\nend\nfunction g(x)\n  y = x*e;');
silent('hpppl LOCAL e in an earlier function', 'hpppl', 'EXPORT F(X)\nBEGIN\n  LOCAL e;\nEND;\nEXPORT G(X)\nBEGIN\n  Y:=X*e;');
silent('matlab j in a loop over i', 'matlab', 'for i = 1:n; z(i) = exp(j*w(i)); end');
silent('matlab j beside an index i', 'matlab', 'H(i) = 1/(1 + j*w(i)*R*C);');
silent('matlab j beside x(i)', 'matlab', 'x(i) = r*cos(t) + j*r*sin(t);');
silent('matlab a loop in an earlier function', 'matlab', 'function a = f(n)\n  for i = 1:n\n    a = i;\n  end\nend\nfunction z = g(w, t)\n  z = exp(i*w*t);');
silent('sage e assigned in an earlier function', 'sage', 'def f():\n    e = 3\n    return e\ny = x^e');
silent('hpppl e assigned in an earlier function', 'hpppl', 'EXPORT F()\nBEGIN\n  e:=3;\nEND;\nY:=X^e;');
silent('matlab %{ %} hides the loop: i is the constant: the line alone does not say', 'matlab', '%{\nfor i = 1:n\n%}\ny = exp(i*w*t);');
line('matlab A(i,j) in loops over both', 'matlab', 'function A = hilb2(n)\n  for i = 1:n\n    for j = 1:n\n      A(i,j) = 1/(i + j - 1);', R`A_{i,j} = \frac{1}{i + j - 1}`);
silent('sage f with no binding of e: the line alone does not say', 'sage', 'f(x) = x^2 + e^x');
silent('hpppl e with nothing binding it: the line alone does not say', 'hpppl', 'Y:=e^(-X);');

console.log('hp sums');
// HP PPL's Σ and SUM bind their index: not drawn.
silent('hpppl Σ over k', 'hpppl', 'S:=Σ(X*K,K,1,N);');
silent('hpppl SUM over k', 'hpppl', 'S:=SUM(X^K,K,0,N);');

console.log('julia superscripted names in a power');
// A power of a superscripted name keeps the name whole: (x²)³.
line('julia a power of x²', 'julia', 'y = x²^3', R`y = \left({x}^{2}\right)^{3}`);
silent('julia a²b is one name', 'julia', 'z = a²b + 1');
line('julia x² times y', 'julia', 'z = x² * y', R`z = {x}^{2} \cdot y`);

console.log('count members over a real conversion');
// A count member over a value converted to a real: a real division.
line('java a cast sum over length', 'java', 'double y = (double) sum / xs.length;', R`y = \frac{\mathit{sum}}{\mathit{xs}_{\mathit{length}}}`);
line('kotlin toDouble over size', 'kotlin', 'val avg = sum.toDouble() / xs.size', R`\mathit{avg} = \frac{\mathit{sum}}{\mathit{xs}_{\mathit{size}}}`);
line('cpp static_cast over size()', 'cpp', 'double m = static_cast<double>(sum) / v.size();', R`m = \frac{\mathit{sum}}{\operatorname{size}\left(v\right)}`);
line('c a cast over a field count', 'c', 'double m = (double)total / s.count;', R`m = \frac{\mathit{total}}{s_{\mathit{count}}}`);
line('swift Double() over count', 'swift', 'let m = Double(total) / Double(xs.count)', R`m = \frac{\mathit{total}}{\mathit{xs}_{\mathit{count}}}`);

console.log('torch.pow third argument');
silent('python torch.pow with a third argument', 'python', 'r = torch.pow(a, b, c)');

console.log('shader matrix quotient');
// A shading language's matrix / divides component by component.
silent('glsl mat4 quotient', 'glsl', 'mat4 m = a / b;');
silent('hlsl float4x4 quotient', 'hlsl', 'float4x4 m = a / b;');
line('glsl a float quotient stays', 'glsl', 'float m = a / b;', R`m = \frac{a}{b}`);

console.log('js number formatting');
// Number formatting gives a string, not a value to draw.
silent('javascript Math.E.toFixed', 'javascript', 'const s = Math.E.toFixed(2);');
silent('javascript x.toFixed', 'javascript', 'const s = x.toFixed(2);');
silent('typescript toPrecision', 'typescript', 'const s = y.toPrecision(3);');

console.log('adversarial view cases');
{
  // Every binding form of e, i, j, E and I, with the use 1, 5 and 50 lines
  // below (see view-cases.js); renderLine draws the use line with the lines
  // above it as context and alone, which must agree.
  const { viewCases, judge } = require('./view-cases');
  const { renderLine } = require('../src/line');
  const cases = viewCases();
  const wrong = [];
  const drawn = { constant: 0, variable: 0, silent: 0 };
  for (const c of cases) {
    const latex = renderLine(c.lang, c.lines.join('\n'), DEFAULT_LIMITS) ?? undefined;
    const alone = renderLine(c.lang, c.lines[c.use], DEFAULT_LIMITS) ?? undefined;
    drawn[!latex ? 'silent' : /\\mathrm\{[eij]\}|\\sqrt\{-1\}/.test(latex) ? 'constant' : 'variable']++;
    const why = judge(c, latex, alone);
    if (why) wrong.push(`${c.id}: ${why}: ${latex}`);
  }
  for (const w of wrong.slice(0, 40)) console.log(`  FAIL ${w}`);
  if (wrong.length) failures.push(`${wrong.length} of ${cases.length} adversarial view cases`);
  else passed++;
  console.log(`  ${cases.length} cases, ${wrong.length} wrong; drawn ${JSON.stringify(drawn)}`);
}

console.log('long lines in view');
// A line over the length limit above may bind anything: the constant is not drawn.
silent('matlab a long line above', 'matlab', 'x = [' + '1, '.repeat(3000) + '1];\ny = exp(i*w*t);');

console.log('matlab block comments alone on a line');
// MATLAB's %{ and %} open and close a block only alone on their line.
line('matlab %{ after code is a line comment', 'matlab', 'y = a*b; %{ note\nz = c*d;', R`z = c \cdot d`);
line('matlab %{ with text is a line comment', 'matlab', '%{ text }\nz = c*d;', R`z = c \cdot d`);
silent('matlab inside a block', 'matlab', '%{\nz = c*d;');
line('octave after a block', 'octave', '%{\nfor e = 1:n\n%}\nz = c*d;', R`z = c \cdot d`);

console.log('sage targets and call arguments');
// Sage: a name left of = is bound (R.<e> = ...); a part of an unknown call's argument is a value.
silent('sage polynomial generators bind e: the line alone does not say', 'sage', 'R.<x,e> = PolynomialRing(QQ)\ny = x*e');
silent('sage e inside an unknown call above is a value: the line alone does not say', 'sage', 'q = foo(e^x)\ny = x*e');
silent('sage e a whole argument of an unknown call above', 'sage', 'show(f(e))\ny = x*e');

console.log('e, i and j by the line alone');
// e, i and j are decided by the line alone: a variable where the line shows one, else nothing.
line('matlab a loop and its index on one line', 'matlab', 'for i = 1:n; z(i) = i^2; end', R`z_{i} = i^{2}`);
silent('matlab j beside a loop over i on one line', 'matlab', 'for i = 1:n; z(i) = exp(j*w(i)); end');
silent('matlab a right-hand x(i) is no proof', 'matlab', 'y = x(i) + 1;');
silent('matlab k = i + 1 under a loop above', 'matlab', 'for i = 1:n\n  k = i + 1;');
silent('sage e^x', 'sage', 'f(x) = x^2 + e^x');
silent('matlab exp(i*w*t)', 'matlab', 'y = exp(i*w*t);');
line('matlab 1i is the imaginary unit', 'matlab', 'y = 1i*x;', R`y = \mathrm{i} \cdot x`);
line('octave 1i is the imaginary unit', 'octave', 'y = 1i*x;', R`y = \mathrm{i} \cdot x`);
line('matlab I is a variable', 'matlab', 'V = I*R;', R`V = I \cdot R`);
line('matlab e is a variable', 'matlab', 'y = e^x;', R`y = e^{x}`);
line('octave a field of e', 'octave', 'd = e.Value * 2;', R`d = e_{\mathit{Value}} \cdot 2`);
line('sage sp.I stays the imaginary unit', 'sage', 'z = sp.exp(sp.I*x)', R`z = \mathrm{e}^{\mathrm{i} \cdot x}`);
silent('sage a parameter above proves nothing', 'sage', 'def f(x, e):\n    y = x*e');

console.log('unclear names called, indexed or as labels');
// Called, indexed or a keyword's label, an unclear name is still not drawn.
silent('octave e(2) builds a matrix of e', 'octave', 'y = e(2)*x;');
silent('matlab i(2)', 'matlab', 'y = i(2) + x;');
silent('hpppl e(2)', 'hpppl', 'Y:=e(2)*X;');
silent('sage e[0]', 'sage', 'y = e[0]*x');
silent('sage a keyword named i', 'sage', 'y = g(x, i=3)');
line('matlab I(2) is an element of a variable', 'matlab', 'y = I(2)*x;', R`y = I_{2} \cdot x`);
line('matlab x(i) = 2*i', 'matlab', 'x(i) = 2*i;', R`x_{i} = 2 \cdot i`);
silent('matlab nested block comments', 'matlab', '%{\n%{\nnote\n%}\ny = a*b;');
line('matlab after a block comment', 'matlab', '%{\nnote\n%}\ny = a*b;', R`y = a \cdot b`);

console.log('inf and nan as keyword labels');
// A keyword named inf or nan is a label, drawn as before.
line('python nan_to_num with keywords', 'python', 'vals = nan_to_num(1, nan=10, posinf=20, neginf=30)', R`\mathit{vals} = \operatorname{nan\_to\_num}\left(1,\;\mathit{nan}=10,\;\mathit{posinf}=20,\;\mathit{neginf}=30\right)`);
line('python a keyword named inf', 'python', 'y = f(x, inf=2)', R`y = f\left(x,\;\mathit{inf}=2\right)`);
line('sage a keyword named nan', 'sage', 'y = f(x, nan=2)', R`y = f\left(x,\;\mathit{nan}=2\right)`);

console.log('');
if (failures.length) {
  console.log(`dialects: ${passed} passed, ${failures.length} FAILED`);
  for (const f of failures) console.log(`  - ${f}`);
  process.exit(1);
}
console.log(`dialects: ${passed} passed, 0 failed`);
