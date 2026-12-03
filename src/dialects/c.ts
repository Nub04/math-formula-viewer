/**
 * The C / C++ / CUDA dialect.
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
 *   - `^` is bitwise XOR in C, so it maps to `\oplus`, never to exponentiation.
 *   - `log` is the natural logarithm, so it renders as `\ln`.
 *   - `*` always renders as `\cdot`; there is no type information available to
 *     decide between a scalar product, a dot product and a cross product.
 */

import type { ConstSpec, Dialect, FuncSpec, OpSpec } from '../types';

/**
 * The C function table, keyed by `"name/arity"`.
 *
 * The tail of the table is the CUDA device-intrinsic set (`__fdividef`,
 * `__sinf`, `__saturatef`, `norm3d`, `rnorm3d`, ...). The leading double
 * underscore is significant: the float-suffix stripper in the emitter's
 * resolver skips any name starting with `__`, so `__expf` resolves as itself
 * rather than being rewritten to `__exp`.
 */
export const cFunctions: Record<string, FuncSpec> = {
  'abs/1': { latex: '\\left|#1\\right|' },
  'fabs/1': { latex: '\\left|#1\\right|' },
  'labs/1': { latex: '\\left|#1\\right|' },
  'llabs/1': { latex: '\\left|#1\\right|' },
  'cabs/1': { latex: '\\left|#1\\right|' },
  'sqrt/1': { latex: '\\sqrt{#1}' },
  'cbrt/1': { latex: '\\sqrt[3]{#1}' },
  'rsqrt/1': { latex: '\\frac{1}{\\sqrt{#1}}' },
  'hypot/2': { latex: '\\sqrt{#(1)^{2}+#(2)^{2}}' },
  'hypot/3': { latex: '\\sqrt{#(1)^{2}+#(2)^{2}+#(3)^{2}}' },
  'pow/2': { latex: '#(1)^{#2}', prec: 60 },
  'exp/1': { latex: 'e^{#1}', prec: 60 },
  'exp2/1': { latex: '2^{#1}', prec: 60 },
  'exp10/1': { latex: '10^{#1}', prec: 60 },
  'expm1/1': { latex: 'e^{#1}-1', prec: 20 },
  'ldexp/2': { latex: '#(1)\\cdot 2^{#2}', prec: 30 },
  'log/1': { latex: '\\ln\\left(#1\\right)' },
  'log2/1': { latex: '\\log_{2}\\left(#1\\right)' },
  'log10/1': { latex: '\\log_{10}\\left(#1\\right)' },
  'log1p/1': { latex: '\\ln\\left(1+#1\\right)' },
  'ceil/1': { latex: '\\left\\lceil #1 \\right\\rceil' },
  'floor/1': { latex: '\\left\\lfloor #1 \\right\\rfloor' },
  'trunc/1': { latex: '\\operatorname{trunc}\\left(#1\\right)' },
  'round/1': { latex: '\\operatorname{round}\\left(#1\\right)' },
  'lround/1': { latex: '\\operatorname{round}\\left(#1\\right)' },
  'llround/1': { latex: '\\operatorname{round}\\left(#1\\right)' },
  'sin/1': { latex: '\\sin\\left(#1\\right)' },
  'cos/1': { latex: '\\cos\\left(#1\\right)' },
  'tan/1': { latex: '\\tan\\left(#1\\right)' },
  'asin/1': { latex: '\\arcsin\\left(#1\\right)' },
  'acos/1': { latex: '\\arccos\\left(#1\\right)' },
  'atan/1': { latex: '\\arctan\\left(#1\\right)' },
  'atan2/2': { latex: '\\operatorname{atan2}\\left(#1,\\;#2\\right)' },
  'sinh/1': { latex: '\\sinh\\left(#1\\right)' },
  'cosh/1': { latex: '\\cosh\\left(#1\\right)' },
  'tanh/1': { latex: '\\tanh\\left(#1\\right)' },
  'asinh/1': { latex: '\\operatorname{arsinh}\\left(#1\\right)' },
  'acosh/1': { latex: '\\operatorname{arcosh}\\left(#1\\right)' },
  'atanh/1': { latex: '\\operatorname{artanh}\\left(#1\\right)' },
  'erf/1': { latex: '\\operatorname{erf}\\left(#1\\right)' },
  'erfc/1': { latex: '\\operatorname{erfc}\\left(#1\\right)' },
  'tgamma/1': { latex: '\\Gamma\\left(#1\\right)' },
  'lgamma/1': { latex: '\\ln\\Gamma\\left(#1\\right)' },
  'fmod/2': { latex: '#(1)\\bmod #(2)', prec: 19 },
  'remainder/2': { latex: '#(1)\\bmod #(2)', prec: 19 },
  'fmin/2': { latex: '\\min\\left(#1,\\;#2\\right)' },
  'fmax/2': { latex: '\\max\\left(#1,\\;#2\\right)' },
  'fma/3': { latex: '#(1) \\cdot #(2) + #3', prec: 20 },
  'fdim/2': { latex: '\\max\\left(#1-#<2>,\\;0\\right)' },
  'copysign/2': { latex: '\\operatorname{sgn}\\left(#2\\right)\\left|#1\\right|' },
  '__fdividef/2': { latex: '\\frac{#1}{#2}' },
  '__sinf/1': { latex: '\\sin\\left(#1\\right)' },
  '__cosf/1': { latex: '\\cos\\left(#1\\right)' },
  '__tanf/1': { latex: '\\tan\\left(#1\\right)' },
  '__expf/1': { latex: 'e^{#1}', prec: 60 },
  '__exp10f/1': { latex: '10^{#1}', prec: 60 },
  '__logf/1': { latex: '\\ln\\left(#1\\right)' },
  '__log2f/1': { latex: '\\log_{2}\\left(#1\\right)' },
  '__log10f/1': { latex: '\\log_{10}\\left(#1\\right)' },
  '__powf/2': { latex: '#(1)^{#2}', prec: 60 },
  '__saturatef/1': { latex: '\\operatorname{clamp}\\left(#1,\\;0,\\;1\\right)' },
  'norm3d/3': { latex: '\\sqrt{#(1)^{2}+#(2)^{2}+#(3)^{2}}' },
  'rnorm3d/3': { latex: '\\frac{1}{\\sqrt{#(1)^{2}+#(2)^{2}+#(3)^{2}}}' }
};

/** Prefix operators. `assoc` is meaningless for these, so it is omitted. */
const cPrefix: Record<string, OpSpec> = {
  '-': { prec: 70, latex: '-#(1)' },
  '+': { prec: 70, latex: '+#(1)' },
  '!': { prec: 70, latex: '\\lnot #(1)' },
  '~': { prec: 70, latex: '\\sim #(1)' }
};

/**
 * Infix operators. Precedences follow C's own ordering
 * (`||` 10 < `&&` 12 < `|` 13 < `^` 14 < `&` 15 < comparisons < shifts <
 * additive < multiplicative); the declaration order below is the bundle's and
 * is not itself significant.
 */
const cInfix: Record<string, OpSpec> = {
  '||': { prec: 10, assoc: 'left', latex: '#[1] \\lor #[2]' },
  '&&': { prec: 12, assoc: 'left', latex: '#[1] \\land #[2]' },
  '^': { prec: 14, assoc: 'left', latex: '#[1] \\oplus #[2]' },
  '|': { prec: 13, assoc: 'left', latex: '#[1] \\mathbin{|} #[2]' },
  '&': { prec: 15, assoc: 'left', latex: '#[1] \\mathbin{\\&} #[2]' },
  '==': { prec: 16, assoc: 'left', latex: '#[1] = #[2]' },
  '!=': { prec: 16, assoc: 'left', latex: '#[1] \\neq #[2]' },
  '<': { prec: 17, assoc: 'left', latex: '#[1] < #[2]' },
  '>': { prec: 17, assoc: 'left', latex: '#[1] > #[2]' },
  '<=': { prec: 17, assoc: 'left', latex: '#[1] \\leq #[2]' },
  '>=': { prec: 17, assoc: 'left', latex: '#[1] \\geq #[2]' },
  '<<': { prec: 18, assoc: 'left', latex: '#[1] \\ll #[2]' },
  '>>': { prec: 18, assoc: 'left', latex: '#[1] \\gg #[2]' },
  '+': { prec: 20, assoc: 'left', latex: '#[1] + #[2]' },
  '-': { prec: 20, assoc: 'left', latex: '#[1] - #[2]' },
  '*': { prec: 30, assoc: 'left', latex: '#[1] \\cdot #[2]' },
  '/': { prec: 30, assoc: 'left', delimited: true, latex: '\\frac{#1}{#2}' },
  '%': { prec: 30, bindsAs: 19, assoc: 'left', latex: '#{1} \\bmod #{2}' }
};

/** The `<math.h>` / `<cmath>` / CUDA constants recognised as bare identifiers. */
const cConstants: Record<string, ConstSpec> = {
  M_PI: { latex: '\\pi' },
  M_E: { latex: 'e' },
  M_SQRT2: { latex: '\\sqrt{2}' },
  M_LN2: { latex: '\\ln 2' },
  M_LN10: { latex: '\\ln 10' },
  INFINITY: { latex: '\\infty' },
  NAN: { latex: '\\mathrm{NaN}' },
  CUDART_PI_F: { latex: '\\pi' }
};

/** The C / C++ / CUDA dialect. */
export const cDialect: Dialect = {
  id: 'c',
  languages: ['c', 'cpp', 'cuda', 'cuda-cpp'],
  lineComment: ['//'],
  blockComment: [['/*', '*/']],
  stringDelims: ['"', "'"],
  docMarkers: ['///', '/**', '//!'],
  namespaces: ['std::', 'cuda::', '::'],
  prefix: cPrefix,
  infix: cInfix,
  functions: cFunctions,
  constants: cConstants
};
