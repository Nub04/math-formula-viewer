/**
 * The Python dialect.
 *
 * Data only: no logic lives here. The parser reads `prefix` and `infix` to
 * drive its Pratt loop, and the emitter reads `functions` and `constants` to
 * turn resolved calls and identifiers into LaTeX.
 *
 * Template placeholders inside a `latex` string:
 *   `#n`    raw child; the template itself supplies whatever grouping it needs
 *   `#(n)`  child parenthesized unless it is atomic
 *   `#[n]`  child parenthesized by the ordinary precedence rule
 *   `#<n>`  child parenthesized only as a term after a minus sign needs:
 *           when it is a sum, a difference or a signed term
 *   `#{n}`  child parenthesized unless it reads as one unit: an atom, a
 *           power, or a fraction or floor
 *
 * Deliberate, do not "correct":
 *   - `^` is bitwise XOR in Python too, so it maps to `\oplus`. Exponentiation
 *     is `**`, which is the only right-associative operator in the table.
 *   - `log/1` is the natural logarithm; Python additionally has the two
 *     argument form `log/2`, whose second argument is the base.
 *   - `*` always renders as `\cdot`; there is no type information available to
 *     decide between a scalar product and an elementwise product.
 */

import type { ConstSpec, Dialect, FuncSpec, OpSpec } from '../types';

/**
 * The Python function table, keyed by `"name/arity"`.
 *
 * It covers `math`/`cmath` plus the NumPy spellings of the inverse
 * trigonometric functions (`arcsin`, `arccos`, `arctan`, `arctan2`) and a
 * small linear-algebra group at the end. Module prefixes such as `math.` and
 * `np.` are stripped by the resolver before lookup, so `np.arctan2(y, x)` and
 * `arctan2(y, x)` both land on `"arctan2/2"`.
 */
export const pythonFunctions: Record<string, FuncSpec> = {
  'abs/1': { latex: '\\left|#1\\right|' },
  'sqrt/1': { latex: '\\sqrt{#1}' },
  'cbrt/1': { latex: '\\sqrt[3]{#1}' },
  'hypot/2': { latex: '\\sqrt{#(1)^{2}+#(2)^{2}}' },
  'pow/2': { latex: '#(1)^{#2}', prec: 60 },
  'exp/1': { latex: 'e^{#1}', prec: 60 },
  'exp2/1': { latex: '2^{#1}', prec: 60 },
  'expm1/1': { latex: 'e^{#1}-1', prec: 20 },
  'log/1': { latex: '\\ln\\left(#1\\right)' },
  'log/2': { latex: '\\log_{#2}\\left(#1\\right)' },
  'log2/1': { latex: '\\log_{2}\\left(#1\\right)' },
  'log10/1': { latex: '\\log_{10}\\left(#1\\right)' },
  'log1p/1': { latex: '\\ln\\left(1+#1\\right)' },
  'sin/1': { latex: '\\sin\\left(#1\\right)' },
  'cos/1': { latex: '\\cos\\left(#1\\right)' },
  'tan/1': { latex: '\\tan\\left(#1\\right)' },
  'asin/1': { latex: '\\arcsin\\left(#1\\right)' },
  'acos/1': { latex: '\\arccos\\left(#1\\right)' },
  'atan/1': { latex: '\\arctan\\left(#1\\right)' },
  'arcsin/1': { latex: '\\arcsin\\left(#1\\right)' },
  'arccos/1': { latex: '\\arccos\\left(#1\\right)' },
  'arctan/1': { latex: '\\arctan\\left(#1\\right)' },
  'atan2/2': { latex: '\\operatorname{atan2}\\left(#1,\\;#2\\right)' },
  'arctan2/2': { latex: '\\operatorname{atan2}\\left(#1,\\;#2\\right)' },
  'sinh/1': { latex: '\\sinh\\left(#1\\right)' },
  'cosh/1': { latex: '\\cosh\\left(#1\\right)' },
  'tanh/1': { latex: '\\tanh\\left(#1\\right)' },
  'erf/1': { latex: '\\operatorname{erf}\\left(#1\\right)' },
  'gamma/1': { latex: '\\Gamma\\left(#1\\right)' },
  'lgamma/1': { latex: '\\ln\\Gamma\\left(#1\\right)' },
  'factorial/1': { latex: '#(1)!', prec: 60 },
  'floor/1': { latex: '\\left\\lfloor #1 \\right\\rfloor' },
  'ceil/1': { latex: '\\left\\lceil #1 \\right\\rceil' },
  'fmod/2': { latex: '#(1)\\bmod #(2)', prec: 19 },
  'min/2': { latex: '\\min\\left(#1,\\;#2\\right)' },
  'max/2': { latex: '\\max\\left(#1,\\;#2\\right)' },
  'sum/1': { latex: '\\textstyle\\sum #<1>', open: true },
  'mean/1': { latex: '\\overline{#1}' },
  'dot/2': { latex: '#(1)\\cdot #(2)', prec: 30 },
  'cross/2': { latex: '#(1)\\times #(2)', prec: 30 },
  'norm/1': { latex: '\\left\\|#1\\right\\|' },
  'transpose/1': { latex: '#(1)^{\\mathsf{T}}', prec: 60 },
  'inv/1': { latex: '#(1)^{-1}', prec: 60 },
  'det/1': { latex: '\\det\\left(#1\\right)' },
  'trace/1': { latex: '\\operatorname{tr}\\left(#1\\right)' }
};

/**
 * Prefix operators. `assoc` is meaningless for these, so it is omitted.
 *
 * They sit below `**` (60) and above `*` (30): Python binds a power tighter
 * than a sign on its left, so `-x**2` is `-(x**2)`.
 */
const pythonPrefix: Record<string, OpSpec> = {
  '-': { prec: 50, latex: '-#(1)' },
  '+': { prec: 50, latex: '+#(1)' },
  '~': { prec: 50, latex: '\\sim #(1)' }
};

/**
 * Infix operators. `@` is the matrix-multiplication operator and renders as
 * bare juxtaposition; `//` is floor division and renders inside floor
 * brackets; `**` is the sole right-associative entry.
 */
const pythonInfix: Record<string, OpSpec> = {
  '^': { prec: 14, assoc: 'left', latex: '#[1] \\oplus #[2]' },
  '==': { prec: 16, assoc: 'left', latex: '#[1] = #[2]' },
  '!=': { prec: 16, assoc: 'left', latex: '#[1] \\neq #[2]' },
  '<': { prec: 17, assoc: 'left', latex: '#[1] < #[2]' },
  '>': { prec: 17, assoc: 'left', latex: '#[1] > #[2]' },
  '<=': { prec: 17, assoc: 'left', latex: '#[1] \\leq #[2]' },
  '>=': { prec: 17, assoc: 'left', latex: '#[1] \\geq #[2]' },
  '+': { prec: 20, assoc: 'left', latex: '#[1] + #[2]' },
  '-': { prec: 20, assoc: 'left', latex: '#[1] - #[2]' },
  '*': { prec: 30, assoc: 'left', latex: '#[1] \\cdot #[2]' },
  '@': { prec: 30, assoc: 'left', latex: '#[1] #[2]' },
  '/': { prec: 30, assoc: 'left', delimited: true, latex: '\\frac{#1}{#2}' },
  '//': { prec: 30, assoc: 'left', delimited: true, latex: '\\left\\lfloor \\frac{#1}{#2} \\right\\rfloor' },
  '%': { prec: 30, bindsAs: 19, assoc: 'left', latex: '#{1} \\bmod #{2}' },
  '**': { prec: 60, assoc: 'right', latex: '#(1)^{#2}' }
};

/** The `math` module constants recognised as bare identifiers. */
const pythonConstants: Record<string, ConstSpec> = {
  pi: { latex: '\\pi' },
  e: { latex: 'e' },
  tau: { latex: '\\tau' },
  inf: { latex: '\\infty' },
  nan: { latex: '\\mathrm{NaN}' }
};

/** The Python dialect. */
export const pythonDialect: Dialect = {
  id: 'python',
  languages: ['python'],
  lineComment: ['#'],
  blockComment: [],
  stringDelims: ['"', "'"],
  docMarkers: ['"""', "'''"],
  namespaces: ['math.', 'np.', 'numpy.', 'cmath.', 'torch.', 'jnp.', 'sp.', 'scipy.', 'linalg.'],
  prefix: pythonPrefix,
  infix: pythonInfix,
  functions: pythonFunctions,
  constants: pythonConstants,
  chainsComparisons: true
};
