/**
 * The Rust dialect.
 *
 * Data only: no logic lives here.
 *
 * Rust reaches almost all of its mathematics in method position — `x.sqrt()`,
 * `(dx * dx + dy * dy).sqrt()`, `x.powi(2)` — so most entries below are keyed
 * at one arity higher than the call site shows. That is not a mistake: the
 * emitter's resolver retries a qualified name at `arity + 1` and promotes the
 * receiver to argument one, so `x.hypot(y)` lands on `"hypot/2"` with `x` as
 * `#1`. Free-function spellings (`f64::sqrt(x)`) reach the same entries by
 * namespace stripping.
 *
 * Deliberate, do not "correct":
 *   - `'` is NOT a string delimiter here. In Rust it opens a lifetime far more
 *     often than a char literal (`&'a str`), and treating those as strings
 *     would leave the scanner with an unterminated quote and mis-classify the
 *     rest of the line.
 *   - `as` is an identifier to the lexer, not an operator, so it is registered
 *     as an infix whose template emits only its left side: the cast is noise
 *     in a rendered formula, but it must be *parsed* or `x as f64 / n as f64`
 *     fails wholesale.
 *   - `&` and `*` are transparent prefixes, so `&v` and `*p` render as `v`
 *     and `p` rather than blocking the parse.
 */

import type { ConstSpec, Dialect, FuncSpec, OpSpec } from '../types';
import { bracePrefix, braceInfix, elementary, mathConstants } from './common';

/** Method-position and free-function spellings unique to Rust. */
const rustFunctions: Record<string, FuncSpec> = {
  ...elementary,
  'ln/1': { latex: '\\ln\\left(#1\\right)' },
  'ln_1p/1': { latex: '\\ln\\left(1+#1\\right)' },
  'exp_m1/1': { latex: 'e^{#1}-1', prec: 20 },
  'exp2/1': { latex: '2^{#1}', prec: 60 },
  'powi/2': { latex: '#(1)^{#2}', prec: 60 },
  'powf/2': { latex: '#(1)^{#2}', prec: 60 },
  'recip/1': { latex: '\\frac{1}{#1}' },
  'sqrt/1': { latex: '\\sqrt{#1}' },
  'mul_add/3': { latex: '#(1) \\cdot #(2) + #3', prec: 20 },
  'rem_euclid/2': { latex: '#(1)\\bmod #(2)', prec: 19 },
  'div_euclid/2': { latex: '\\left\\lfloor \\frac{#1}{#2} \\right\\rfloor' },
  'clamp/3': { latex: '\\operatorname{clamp}\\left(#1,\\;#2,\\;#3\\right)' },
  'to_radians/1': { latex: '#(1)\\cdot\\frac{\\pi}{180}', prec: 30 },
  'to_degrees/1': { latex: '#(1)\\cdot\\frac{180}{\\pi}', prec: 30 },
  'norm/1': { latex: '\\left\\|#1\\right\\|' },
  'dot/2': { latex: '#(1)\\cdot #(2)', prec: 30 },
  'cross/2': { latex: '#(1)\\times #(2)', prec: 30 },
  'sum/1': { latex: '\\textstyle\\sum #<1>', open: true },
  'abs_diff/2': { latex: '\\left|#1-#<2>\\right|' }
};

/** `&` and `*` join the shared set as transparent prefixes. */
const rustPrefix: Record<string, OpSpec> = {
  ...bracePrefix,
  '&': { prec: 70, latex: '#(1)' },
  '*': { prec: 70, latex: '#(1)' }
};

/**
 * `as` binds tighter than any arithmetic operator, matching Rust, so
 * `x as f64 / n as f64` groups as `(x as f64) / (n as f64)`.
 */
const rustInfix: Record<string, OpSpec> = {
  ...braceInfix,
  as: { prec: 50, assoc: 'left', latex: '#1' }
};

/** `std::f64::consts` plus the float associated constants. */
const rustConstants: Record<string, ConstSpec> = {
  ...mathConstants,
  SQRT_2: { latex: '\\sqrt{2}' },
  FRAC_1_SQRT_2: { latex: '\\frac{1}{\\sqrt{2}}' },
  FRAC_PI_2: { latex: '\\frac{\\pi}{2}' },
  FRAC_PI_3: { latex: '\\frac{\\pi}{3}' },
  FRAC_PI_4: { latex: '\\frac{\\pi}{4}' },
  FRAC_PI_6: { latex: '\\frac{\\pi}{6}' },
  FRAC_1_PI: { latex: '\\frac{1}{\\pi}' },
  LN_2: { latex: '\\ln 2' },
  LN_10: { latex: '\\ln 10' },
  LOG2_E: { latex: '\\log_{2} e' },
  LOG10_E: { latex: '\\log_{10} e' },
  INFINITY: { latex: '\\infty' },
  NEG_INFINITY: { latex: '-\\infty' },
  NAN: { latex: '\\mathrm{NaN}' }
};

/** The Rust dialect. */
export const rustDialect: Dialect = {
  id: 'rust',
  languages: ['rust'],
  lineComment: ['//'],
  blockComment: [['/*', '*/']],
  stringDelims: ['"'],
  docMarkers: ['///', '//!', '/**'],
  namespaces: [
    'std::f64::consts::',
    'std::f32::consts::',
    'core::f64::consts::',
    'f64::consts::',
    'f32::consts::',
    'std::cmp::',
    'f64::',
    'f32::',
    'i64::',
    'u64::',
    'std::',
    'core::'
  ],
  prefix: rustPrefix,
  infix: rustInfix,
  functions: rustFunctions,
  constants: rustConstants
};
