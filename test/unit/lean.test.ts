/**
 * Lean 4: declaration statements read by the term chunk, end to end.
 *
 * Each case states the LaTeX it expects in full, or that nothing is drawn.
 * The traps are the ones a reader of Lean must not fall into: ℕ subtraction
 * truncates, ℕ division floors, ℤ division rounds, a cast decides where an
 * operation happens, and an unknown type decides nothing.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { Position, changeSettings, fire, makeEditor, registered, settle, vscode } from './fake-vscode';
import { lineFormulas } from '../../src/line';
import { codeOfLine } from '../../src/terms/index';

// eslint-disable-next-line @typescript-eslint/no-var-requires
require('../../src/extension').activate({ subscriptions: [] });

const draw = (source: string): string => lineFormulas('lean4', source).join(' | ');

const MONUS = '\\mathbin{\\dot{-}}';

test('Mathlib statements are drawn with Lean precedences', () => {
  assert.equal(draw('theorem sqrt_div {x : ℝ} (hx : 0 ≤ x) (y : ℝ) : √(x / y) = √x / √y := by'), '\\sqrt{\\frac{x}{y}} = \\frac{\\sqrt{x}}{\\sqrt{y}}');
  assert.equal(draw('theorem sqrt_inv (x : ℝ) : √x⁻¹ = (√x)⁻¹ := by'), '\\sqrt{x^{-1}} = \\left(\\sqrt{x}\\right)^{-1}');
  assert.equal(draw('theorem sq_lt : x ^ 2 < y ↔ -√y < x ∧ x < √y := by'), 'x^{2} < y \\iff -\\sqrt{y} < x \\land x < \\sqrt{y}');
  assert.equal(draw('theorem factorial_succ (n : ℕ) : (n + 1)! = (n + 1) * n ! :='), '\\left(n + 1\\right)! = \\left(n + 1\\right) \\cdot n!');
  assert.equal(
    draw('theorem sum_le_exp_of_nonneg {x : ℝ} (hx : 0 ≤ x) (n : ℕ) : ∑ i ∈ range n, x ^ i / i ! ≤ exp x :='),
    '\\sum_{i=0}^{n - 1} \\frac{x^{i}}{i!} \\le \\operatorname{exp}\\left(x\\right)'
  );
  assert.equal(draw("theorem norm_mul_le' (a b : E) : ‖a * b‖ ≤ ‖a‖ + ‖b‖ := by"), '\\left\\lVert a \\cdot b\\right\\rVert \\le \\left\\lVert a\\right\\rVert + \\left\\lVert b\\right\\rVert');
  assert.equal(draw('theorem t1 (x : ℝ) : ∀ ε > 0, ∃ δ > 0, |x| < δ → |x| < ε := by'), '\\forall \\varepsilon > 0,\\ \\exists \\delta > 0,\\ \\left|x\\right| < \\delta \\to \\left|x\\right| < \\varepsilon');
  assert.equal(draw('theorem t16 (a b : ℝ) : ||a| - |b|| ≤ |a - b| := by'), '\\left|\\left|a\\right| - \\left|b\\right|\\right| \\le \\left|a - b\\right|');
  assert.equal(draw('theorem t7 : ∫ x in (0 : ℝ)..1, x ^ 2 = 1 / 3 := by'), '\\int_{0}^{1} x^{2} \\, dx = \\frac{1}{3}');
  assert.equal(draw('theorem t14 : (fun x : ℝ => x ^ 2) = fun x => x * x := by'), '\\left(x \\mapsto x^{2}\\right) = \\left(x \\mapsto x \\cdot x\\right)');
});

test('a sum body is term:67: what follows a + is outside the sum', () => {
  assert.equal(draw('theorem t2 (f : ℕ → ℝ) (n : ℕ) : ∑ i ∈ Finset.range n, f i + 1 = 0 := by'), '\\left(\\sum_{i=0}^{n - 1} f\\left(i\\right)\\right) + 1 = 0');
  assert.equal(draw('theorem t3 (n : ℕ) : ∑ i ∈ Finset.range (n + 1), (i : ℝ) = n * (n + 1) / 2 := by'), '\\sum_{i=0}^{n} i = \\frac{n \\cdot \\left(n + 1\\right)}{2}');
  assert.equal(draw('theorem s (n : ℕ) : ∑ k ∈ Finset.Icc 1 n, k = n * (n + 1) / 2 := by'), '\\sum_{k=1}^{n} k = \\left\\lfloor \\frac{n \\cdot \\left(n + 1\\right)}{2}\\right\\rfloor');
});

test('ℕ subtraction truncates and ℕ division floors, drawn as such', () => {
  assert.equal(draw('theorem t10 (a b : ℕ) : a - b + b = max a b := by'), `a ${MONUS} b + b = \\max\\left(a,\\;b\\right)`);
  assert.equal(draw('theorem half_le (n : ℕ) : n / 2 ≤ n := by'), '\\left\\lfloor \\frac{n}{2}\\right\\rfloor \\le n');
  assert.equal(draw("theorem mod_lt' (a b : ℕ) (h : 0 < b) : a % b < b := by"), 'a \\bmod b < b');
  assert.equal(draw('theorem bad7 : 7 / 2 = 3 := by decide'), '\\left\\lfloor \\frac{7}{2}\\right\\rfloor = 3');
  // The exponent is elaborated alone, so 1 / 2 is ℕ division.
  assert.equal(draw('theorem pow_half (x : ℝ) : x ^ (1 / 2) = 1 := by'), 'x^{\\left\\lfloor \\frac{1}{2}\\right\\rfloor} = 1');
  assert.equal(draw('theorem pow_pred (x : ℝ) (n : ℕ) : x ^ (n - 1) * x = x ^ n := by'), `x^{n ${MONUS} 1} \\cdot x = x^{n}`);
});

test('a cast or an expected type decides where the operation happens', () => {
  assert.equal(draw('theorem t8 (n : ℕ) : (n / 2 : ℝ) ≤ n := by'), '\\frac{n}{2} \\le n');
  assert.equal(draw('theorem t9 (n : ℕ) : ((n / 2 : ℕ) : ℝ) ≤ n := by'), '\\left\\lfloor \\frac{n}{2}\\right\\rfloor \\le n');
  assert.equal(draw('theorem c (n : ℕ) : ((n - 1 : ℕ) : ℝ) ≤ n := by'), `n ${MONUS} 1 \\le n`);
  assert.equal(draw('theorem r (n : ℕ) : (n - 1 : ℝ) ≤ n := by'), 'n - 1 \\le n');
  assert.equal(draw('theorem s6 (n : ℕ) (x : ℝ) : ↑n / 2 + x ≤ n + x := by'), '\\frac{n}{2} + x \\le n + x');
  assert.equal(draw('def S (n : ℕ) : ℝ := ∑ i ∈ Finset.range n, i / 2'), 'S\\left(n\\right) = \\sum_{i=0}^{n - 1} \\frac{i}{2}');
  assert.equal(draw('def T (n : ℕ) : ℕ := ∑ i ∈ Finset.range n, i / 2'), 'T\\left(n\\right) = \\sum_{i=0}^{n - 1} \\left\\lfloor \\frac{i}{2}\\right\\rfloor');
  assert.equal(draw('theorem e (n : ℕ) : Real.exp (n / 2) ≤ Real.exp n := by'), '\\mathrm{e}^{\\frac{n}{2}} \\le \\mathrm{e}^{n}');
  assert.equal(draw('theorem z (a b : ℕ) : (a - b : ℤ) = a - b := by'), 'a - b = a - b');
});

test('nothing is drawn where the number type is not certain', () => {
  for (const line of [
    'theorem t11 (a b : ℤ) : a / b * b + a % b = a := by', // ℤ division rounds
    'example : (7 : ℤ) / 2 = 3 := by decide',
    'theorem s7 (n : ℕ) : ↑n / 2 ≤ n := by', // the target of ↑ is unification's
    'theorem e (n : ℕ) : exp (n / 2) ≤ exp n := by', // an unqualified exp
    'theorem bad8 (x y : ℝ≥0) : x - y ≤ x := by', // ℝ≥0 is not a type this reader knows
    'theorem n (a b : E) : ‖a - b‖ ≤ ‖a‖ + ‖b‖ := by',
    'theorem choose_two_right (n : ℕ) : choose n 2 = n * (n - 1) / 2 := by',
    'theorem x (x : ℝ) : ∑ i ∈ Finset.range 3, i / 2 = x := by', // a sum's body typed before the cast
    'theorem x (f : ℕ → ℝ) : ∑ x ∈ range f, x = 0 := by', // Set.range, not Finset.range
    'theorem x : ∀ ε > 0, ε / 2 > 0 := by'
  ]) {
    assert.equal(draw(line), '', line);
  }
});

test('lines that are not Lean mathematics draw nothing', () => {
  for (const line of [
    'theorem bad1 (n : ℕ) : n! = n := by', // n! is a name
    'theorem bad2 (p : ℝ × ℝ) : p.1 + p.2 = 0 := by',
    'theorem bad3 (h : a ≤ b) : h.le = h := by',
    'theorem bad4 (x : ℝ) : f(x) = 0 := by', // no space: not an application
    'theorem bad5 (x : ℝ) : ∫ y, f y ∂μ = x := by',
    'theorem bad6 (a b : ℕ) : a != b := by',
    'theorem bad9 (s : Finset ℕ) : s.sum id = 0 := by',
    'theorem bad10 (n : ℕ) : (n + 1).choose 2 = n := by',
    'theorem bad11 : (· + 1) = Nat.succ := by',
    'theorem factorial_pos : ∀ n, 0 < n !', // no := : the statement may go on
    'theorem x11 (x : ℝ) : x ^ -1 = 1 / x := by', // - binds at 75, below ^'s 80
    'theorem s (x : ℝ) : x = "a" := by',
    'theorem p : P x := by', // nothing only mathematics has
    'nlinarith [sq_nonneg (a - b), sq_nonneg (a + b)]',
    'have ha : 0 < ε / (2 * Real.exp a) := by positivity',
    '  ring'
  ]) {
    assert.equal(draw(line), '', line);
  }
});

test('names: Nat.sqrt is not √, look-alike names are refused, primes are kept', () => {
  assert.equal(draw('theorem f {a : ℕ} : ⌊√(a : ℝ)⌋ = Nat.sqrt a := by'), '\\left\\lfloor \\sqrt{a}\\right\\rfloor = \\operatorname{Nat.sqrt}\\left(a\\right)');
  assert.equal(draw('theorem x (x₁ x_1 : ℝ) : x₁ = x_1 := by'), '');
  // A variable spelled pi is not the constant.
  assert.equal(draw('theorem x (pi : ℝ) : pi = π := by'), '\\mathit{pi} = \\pi');
  assert.equal(draw("theorem x (x x' : ℝ) : x' = x + 1 := by"), "x' = x + 1");
  assert.equal(draw('theorem x (a b : ℝ) : Real.logb 2 x = Real.log x / Real.log 2 := by'), '\\operatorname{Real.logb}\\left(2,\\;x\\right) = \\frac{\\ln\\left(x\\right)}{\\ln\\left(2\\right)}');
});

test('statements over several lines, and comments that nest', () => {
  assert.equal(
    draw('theorem add_pow_le (a b : ℝ) (n : ℕ) :\n    (a + b) ^ n ≤ 2 ^ (n - 1) * (a ^ n + b ^ n) := by'),
    `\\left(a + b\\right)^{n} \\le 2^{n ${MONUS} 1} \\cdot \\left(a^{n} + b^{n}\\right)`
  );
  assert.equal(draw('def g2 (x : ℝ) : ℝ :=\n  x * x - 2 * x + 1'), 'g_{2}\\left(x\\right) = x \\cdot x - 2 \\cdot x + 1');
  assert.equal(draw('theorem cmt (x : ℝ) : -- a comment\n    x ^ 2 ≥ 0 := by'), 'x^{2} \\ge 0');
  assert.equal(draw('/- outer /- inner -/ still a comment\ntheorem hidden (x : ℝ) : x ^ 2 ≥ 0 := by\n-/'), '');
  assert.equal(draw('/- outer /- inner -/ -/ theorem shown (x : ℝ) : x ^ 2 + 1 > 0 := by'), 'x^{2} + 1 > 0');
  // Past the span a statement may have, nothing.
  const long = ['theorem long_one (x : ℝ) :', '    x', ...Array.from({ length: 12 }, () => '    + x'), '    = 13 * x := by'];
  assert.equal(draw(long.join('\n')), '');
  // Over the length bound, nothing.
  assert.equal(draw(`theorem w (x : ℝ) : ${Array.from({ length: 120 }, () => 'x').join(' + ')} = 0 := by`), '');
});

test('the comment scanner counts nesting depth and keeps strings', () => {
  assert.deepEqual(codeOfLine('a /- b /- c -/ d -/ e', 0), { code: 'a                   e', state: 0 });
  assert.equal(codeOfLine('a /- b /- c', 0).state, 2);
  assert.equal(codeOfLine('-/ x -/ y', 2).code.trim(), 'y');
  assert.equal(codeOfLine('x -- /- not a comment opener', 0).state, 0);
  assert.equal(codeOfLine('s := "/-" ++ t', 0).state, 0);
});

const token = { isCancellationRequested: false };
const LEAN = [
  'theorem add_pow_le (a b : ℝ) (n : ℕ) :', // 0
  '    (a + b) ^ n ≤', // 1
  '      2 ^ (n - 1) * (a ^ n + b ^ n) := by', // 2
  '  positivity', // 3
  '', // 4
  '/- theorem hidden (x : ℝ) : x ^ 2 ≥ 0 := by -/', // 5
  'theorem shown (x : ℝ) : x ^ 2 + 1 > 0 := by' // 6
];
const DRAWN = `\\left(a + b\\right)^{n} \\le 2^{n ${MONUS} 1} \\cdot \\left(a^{n} + b^{n}\\right)`;

async function hoverLatex(lines: string[], line: number): Promise<string | undefined> {
  const editor = makeEditor(lines, 'lean4');
  const hover = await registered.hover.provideHover(editor.document, new Position(line, 4), token);
  const m = /base64,([A-Za-z0-9+/=]+)/.exec(hover?.contents.value ?? '');
  return m ? Buffer.from(m[1], 'base64').toString() : undefined;
}

test('the hover draws a statement from any of its lines, and nothing below it', async () => {
  changeSettings({});
  for (const line of [0, 1, 2]) assert.equal(await hoverLatex(LEAN, line), DRAWN, `line ${line}`);
  assert.equal(await hoverLatex(LEAN, 3), undefined, 'a tactic line');
  assert.equal(await hoverLatex(LEAN, 4), undefined, 'a blank line');
  assert.equal(await hoverLatex(LEAN, 5), undefined, 'a statement inside a comment');
  assert.equal(await hoverLatex(LEAN, 6), 'x^{2} + 1 > 0');
  const long = ['theorem long_one (x : ℝ) :', '    x', ...Array.from({ length: 12 }, () => '    + x'), '    = 13 * x := by'];
  assert.equal(await hoverLatex(long, 1), undefined, 'a statement past the span');
});

test('the inline preview draws each statement once, on the line that ends it', async () => {
  changeSettings({ debounceMs: 0, inlinePreview: true, inlineScope: 'visibleRange' });
  const editor = makeEditor(LEAN, 'lean4');
  vscode.window.activeTextEditor = editor;
  vscode.window.visibleTextEditors = [editor];
  fire('visible', { textEditor: editor });
  await settle();
  const drawn = editor.decorations.at(-1) as Array<{ range: { start: Position } }>;
  assert.deepEqual(drawn.map((d) => d.range.start.line), [2, 6]);
  changeSettings({});
});

test('a line over the length limit is not scanned, and nothing after it in the window is drawn', async () => {
  changeSettings({});
  const huge = `-- ${'x'.repeat(200_000)}`;
  const lines = [huge, 'theorem after_long (x : ℝ) : x ^ 2 + 1 > 0 := by'];
  assert.equal(await hoverLatex(lines, 1), undefined);
  // Well below it, past the replayed window, statements are drawn again.
  const far = [huge, ...Array.from({ length: 260 }, () => ''), 'theorem far_below (x : ℝ) : x ^ 2 + 1 > 0 := by'];
  assert.equal(await hoverLatex(far, far.length - 1), 'x^{2} + 1 > 0');
  // A statement over the limit draws nothing.
  const wide = [`theorem wide (x : ℝ) : ${Array.from({ length: 120 }, () => 'x').join(' + ')} > 0 := by`];
  assert.equal(await hoverLatex(wide, 0), undefined);
});
