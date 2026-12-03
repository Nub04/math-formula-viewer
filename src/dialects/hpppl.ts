/**
 * The HP Prime Programming Language (HP PPL) dialect.
 *
 * Data only: no logic lives here. HP PPL differs from every other dialect in
 * this extension in four ways, and each one is handled by data rather than by
 * a special case in the engine:
 *
 *   - `^` really is exponentiation, not bitwise XOR. This is the only dialect
 *     that overrides the shared `^`.
 *   - Built-ins are conventionally written in upper case (`SIN`, `LN`) but the
 *     language accepts other casings, so the whole table is run through
 *     {@link withCaseVariants}.
 *   - `AND`, `OR`, `NOT`, `XOR` and `MOD` are words, not punctuation. The
 *     lexer classifies them as identifiers, and the parser looks identifiers
 *     up in the operator tables, so they are registered here like any other
 *     operator.
 *   - Source routinely contains `π` and `√` as literal characters, which no
 *     ASCII identifier rule would accept. `identExtra` widens the lexer's
 *     identifier alphabet for this dialect only.
 *
 * Deliberate, do not "correct": `LOG` is base 10 on an HP Prime and `LN` is
 * the natural logarithm — the opposite of the C convention used by the other
 * dialects in this extension.
 */

import type { ConstSpec, Dialect, FuncSpec, OpSpec } from '../types';
import { withCaseVariants } from './common';

/** The HP Prime built-in mathematics, keyed by `"name/arity"`. */
const hpFunctions: Record<string, FuncSpec> = {
  'ABS/1': { latex: '\\left|#1\\right|' },
  'SQRT/1': { latex: '\\sqrt{#1}' },
  '√/1': { latex: '\\sqrt{#1}' },
  'ROOT/2': { latex: '\\sqrt[#2]{#1}' },
  'SQ/1': { latex: '#(1)^{2}', prec: 60 },
  'EXP/1': { latex: 'e^{#1}', prec: 60 },
  'ALOG/1': { latex: '10^{#1}', prec: 60 },
  'LN/1': { latex: '\\ln\\left(#1\\right)' },
  'LOG/1': { latex: '\\log_{10}\\left(#1\\right)' },
  'LOGB/2': { latex: '\\log_{#2}\\left(#1\\right)' },
  'SIN/1': { latex: '\\sin\\left(#1\\right)' },
  'COS/1': { latex: '\\cos\\left(#1\\right)' },
  'TAN/1': { latex: '\\tan\\left(#1\\right)' },
  'ASIN/1': { latex: '\\arcsin\\left(#1\\right)' },
  'ACOS/1': { latex: '\\arccos\\left(#1\\right)' },
  'ATAN/1': { latex: '\\arctan\\left(#1\\right)' },
  'SINH/1': { latex: '\\sinh\\left(#1\\right)' },
  'COSH/1': { latex: '\\cosh\\left(#1\\right)' },
  'TANH/1': { latex: '\\tanh\\left(#1\\right)' },
  'FLOOR/1': { latex: '\\left\\lfloor #1 \\right\\rfloor' },
  'CEILING/1': { latex: '\\left\\lceil #1 \\right\\rceil' },
  'IP/1': { latex: '\\left\\lfloor #1 \\right\\rfloor' },
  'FP/1': { latex: '\\operatorname{frac}\\left(#1\\right)' },
  'ROUND/1': { latex: '\\operatorname{round}\\left(#1\\right)' },
  'ROUND/2': { latex: '\\operatorname{round}\\left(#1,\\;#2\\right)' },
  'TRUNCATE/1': { latex: '\\operatorname{trunc}\\left(#1\\right)' },
  'SIGN/1': { latex: '\\operatorname{sgn}\\left(#1\\right)' },
  'MIN/2': { latex: '\\min\\left(#1,\\;#2\\right)' },
  'MAX/2': { latex: '\\max\\left(#1,\\;#2\\right)' },
  'MOD/2': { latex: '#(1)\\bmod #(2)', prec: 19 },
  'COMB/2': { latex: '\\binom{#1}{#2}' },
  'PERM/2': { latex: '\\operatorname{P}\\left(#1,\\;#2\\right)' },
  'SUM/1': { latex: '\\textstyle\\sum #<1>', open: true },
  'PRODUCT/1': { latex: '\\textstyle\\prod #<1>', open: true },
  'DOT/2': { latex: '#(1)\\cdot #(2)', prec: 30 },
  'CROSS/2': { latex: '#(1)\\times #(2)', prec: 30 },
  'DET/1': { latex: '\\det\\left(#1\\right)' },
  'TRN/1': { latex: '#(1)^{\\mathsf{T}}', prec: 60 },
  'INV/1': { latex: '#(1)^{-1}', prec: 60 },
  'NORM/1': { latex: '\\left\\|#1\\right\\|' }
};

/** Prefix operators, including the word form `NOT`. */
const hpPrefix: Record<string, OpSpec> = {
  '-': { prec: 70, latex: '-#(1)' },
  '+': { prec: 70, latex: '+#(1)' },
  '!': { prec: 70, latex: '\\lnot #(1)' },
  NOT: { prec: 70, latex: '\\lnot #(1)' },
  not: { prec: 70, latex: '\\lnot #(1)' }
};

/**
 * Infix operators. `^` is exponentiation and right-associative, so
 * `2^3^2` is `2^{3^{2}}` exactly as the calculator evaluates it.
 */
const hpInfix: Record<string, OpSpec> = {
  OR: { prec: 10, assoc: 'left', latex: '#[1] \\lor #[2]' },
  or: { prec: 10, assoc: 'left', latex: '#[1] \\lor #[2]' },
  XOR: { prec: 11, assoc: 'left', latex: '#[1] \\oplus #[2]' },
  AND: { prec: 12, assoc: 'left', latex: '#[1] \\land #[2]' },
  and: { prec: 12, assoc: 'left', latex: '#[1] \\land #[2]' },
  '==': { prec: 16, assoc: 'left', latex: '#[1] = #[2]' },
  '!=': { prec: 16, assoc: 'left', latex: '#[1] \\neq #[2]' },
  '<': { prec: 17, assoc: 'left', latex: '#[1] < #[2]' },
  '>': { prec: 17, assoc: 'left', latex: '#[1] > #[2]' },
  '<=': { prec: 17, assoc: 'left', latex: '#[1] \\leq #[2]' },
  '>=': { prec: 17, assoc: 'left', latex: '#[1] \\geq #[2]' },
  '+': { prec: 20, assoc: 'left', latex: '#[1] + #[2]' },
  '-': { prec: 20, assoc: 'left', latex: '#[1] - #[2]' },
  '*': { prec: 30, assoc: 'left', latex: '#[1] \\cdot #[2]' },
  '/': { prec: 30, assoc: 'left', delimited: true, latex: '\\frac{#1}{#2}' },
  MOD: { prec: 40, bindsAs: 19, assoc: 'left', latex: '#{1} \\bmod #{2}' },
  mod: { prec: 40, bindsAs: 19, assoc: 'left', latex: '#{1} \\bmod #{2}' },
  '^': { prec: 60, assoc: 'right', latex: '#(1)^{#2}' }
};

/** Constants, including the symbols the calculator inserts directly. */
const hpConstants: Record<string, ConstSpec> = {
  'π': { latex: '\\pi' },
  pi: { latex: '\\pi' },
  PI: { latex: '\\pi' },
  e: { latex: 'e' },
  '∞': { latex: '\\infty' },
  'θ': { latex: '\\theta' },
  'α': { latex: '\\alpha' },
  'β': { latex: '\\beta' },
  'γ': { latex: '\\gamma' },
  'Δ': { latex: '\\Delta' },
  'σ': { latex: '\\sigma' },
  'μ': { latex: '\\mu' }
};

/** The HP Prime Programming Language dialect. */
export const hppplDialect: Dialect = {
  id: 'hpppl',
  // The HP Prime community extensions do not agree on one language id, so the
  // plausible spellings are all claimed. An id nothing registers simply never
  // matches; it costs nothing to list.
  languages: ['hpppl', 'hp-ppl', 'hpprime', 'hpprgm'],
  lineComment: ['//'],
  blockComment: [['/*', '*/']],
  stringDelims: ['"'],
  docMarkers: [],
  namespaces: [],
  prefix: hpPrefix,
  infix: hpInfix,
  functions: withCaseVariants(hpFunctions),
  constants: hpConstants,
  identExtra: 'π√∞θαβγΔσμ',
  // Nothing in HP PPL is spelled with angle brackets, so a chain there can
  // only be a comparison and is drawn as written.
  chainsComparisons: true
};
