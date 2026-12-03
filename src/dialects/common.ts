/**
 * Tables shared by the brace languages.
 *
 * Rust, Java, C# and JavaScript all inherit C's operator set and all reach
 * elementary mathematics through a single namespace (`Math.`, `f64::`), so the
 * operator tables and the bulk of the function table live here once instead of
 * four times. A language module imports what it needs, spreads its own
 * additions over the top, and stays a readable list of what makes it different.
 *
 * Data only: no logic runs at import time beyond building the tables.
 *
 * Template placeholders inside a `latex` string:
 *   `#n`    raw child; the template itself supplies whatever grouping it needs
 *   `#(n)`  child parenthesized unless it is atomic
 *   `#[n]`  child parenthesized by the ordinary precedence rule
 *   `#<n>`  child parenthesized only as a term after a minus sign needs:
 *           when it is a sum, a difference or a signed term
 *   `#{n}`  child parenthesized unless it reads as one unit: an atom, a
 *           power, or a fraction or floor
 */

import type { ConstSpec, FuncSpec, OpSpec } from '../types';

/** Prefix operators common to the brace languages. */
export const bracePrefix: Record<string, OpSpec> = {
  '-': { prec: 70, latex: '-#(1)' },
  '+': { prec: 70, latex: '+#(1)' },
  '!': { prec: 70, latex: '\\lnot #(1)' },
  '~': { prec: 70, latex: '\\sim #(1)' }
};

/**
 * Infix operators common to the brace languages, at C's own precedences.
 *
 * `^` is bitwise XOR in every language here — Rust, Java, C# and JavaScript
 * all spell exponentiation some other way — so it maps to `\oplus` and must
 * never be "corrected" to a power. The one language in this extension where
 * `^` really is exponentiation is HP PPL, which overrides it.
 */
export const braceInfix: Record<string, OpSpec> = {
  '||': { prec: 10, assoc: 'left', latex: '#[1] \\lor #[2]' },
  '&&': { prec: 12, assoc: 'left', latex: '#[1] \\land #[2]' },
  '|': { prec: 13, assoc: 'left', latex: '#[1] \\mathbin{|} #[2]' },
  '^': { prec: 14, assoc: 'left', latex: '#[1] \\oplus #[2]' },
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

/**
 * The elementary function set, spelled the way Java and JavaScript spell it.
 *
 * Keys are `"name/arity"`. C# spells the same functions in PascalCase and Rust
 * reaches most of them in method position; both are handled by running this
 * table through {@link withCaseVariants} or by the emitter's receiver-promotion
 * rule rather than by duplicating the table.
 */
export const elementary: Record<string, FuncSpec> = {
  'abs/1': { latex: '\\left|#1\\right|' },
  'sqrt/1': { latex: '\\sqrt{#1}' },
  'cbrt/1': { latex: '\\sqrt[3]{#1}' },
  'hypot/2': { latex: '\\sqrt{#(1)^{2}+#(2)^{2}}' },
  'hypot/3': { latex: '\\sqrt{#(1)^{2}+#(2)^{2}+#(3)^{2}}' },
  'pow/2': { latex: '#(1)^{#2}', prec: 60 },
  'exp/1': { latex: 'e^{#1}', prec: 60 },
  'expm1/1': { latex: 'e^{#1}-1', prec: 20 },
  'log/1': { latex: '\\ln\\left(#1\\right)' },
  'log/2': { latex: '\\log_{#2}\\left(#1\\right)' },
  'log2/1': { latex: '\\log_{2}\\left(#1\\right)' },
  'log10/1': { latex: '\\log_{10}\\left(#1\\right)' },
  'log1p/1': { latex: '\\ln\\left(1+#1\\right)' },
  'ceil/1': { latex: '\\left\\lceil #1 \\right\\rceil' },
  'floor/1': { latex: '\\left\\lfloor #1 \\right\\rfloor' },
  'round/1': { latex: '\\operatorname{round}\\left(#1\\right)' },
  'rint/1': { latex: '\\operatorname{round}\\left(#1\\right)' },
  'trunc/1': { latex: '\\operatorname{trunc}\\left(#1\\right)' },
  // NOT `truncate/1`. Only C# spells the mathematical operation that way
  // (`Math.Truncate`), and it is registered in the C# dialect for that reason.
  // Everywhere else `truncate` shortens a collection: Rust's `v.truncate(k)`
  // resolved against this entry and rendered as `trunc(k)` — the receiver
  // dropped and the new *length* passed off as the operand.
  'sign/1': { latex: '\\operatorname{sgn}\\left(#1\\right)' },
  'signum/1': { latex: '\\operatorname{sgn}\\left(#1\\right)' },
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
  'min/2': { latex: '\\min\\left(#1,\\;#2\\right)' },
  'max/2': { latex: '\\max\\left(#1,\\;#2\\right)' },
  'fma/3': { latex: '#(1) \\cdot #(2) + #3', prec: 20 },
  'toRadians/1': { latex: '#(1)\\cdot\\frac{\\pi}{180}', prec: 30 },
  'toDegrees/1': { latex: '#(1)\\cdot\\frac{180}{\\pi}', prec: 30 }
};

/** Split `"name/arity"` into its two halves. */
function splitKey(key: string): { name: string; arity: string } {
  const slash = key.lastIndexOf('/');
  return slash < 0
    ? { name: key, arity: '' }
    : { name: key.slice(0, slash), arity: key.slice(slash) };
}

/** Every spelling of `name` this extension is willing to answer to. */
function spellings(name: string): string[] {
  return [
    name,
    name.toLowerCase(),
    name.toUpperCase(),
    name.charAt(0).toUpperCase() + name.slice(1)
  ];
}

/**
 * Register every entry under its lower-case, UPPER-CASE and Capitalized
 * spellings as well as its own.
 *
 * This is what lets one table serve `Math.sqrt` (Java, JavaScript),
 * `Math.Sqrt` (C#) and `SQRT` (HP PPL) without three copies of it. The
 * resolver is an exact-match lookup by design — case folding it there would
 * make every miss cost three extra probes in the hot path, whereas doing it
 * here costs a handful of extra keys once at import.
 */
export function withCaseVariants<T>(table: Record<string, T>): Record<string, T> {
  const out: Record<string, T> = {};
  for (const key of Object.keys(table)) {
    const { name, arity } = splitKey(key);
    for (const spelling of spellings(name)) {
      out[spelling + arity] = table[key];
    }
  }
  return out;
}

/** The `Math.` constants, in the spellings Java, C# and JavaScript use. */
export const mathConstants: Record<string, ConstSpec> = {
  PI: { latex: '\\pi' },
  E: { latex: 'e' },
  TAU: { latex: '\\tau' },
  LN2: { latex: '\\ln 2' },
  LN10: { latex: '\\ln 10' },
  LOG2E: { latex: '\\log_{2} e' },
  LOG10E: { latex: '\\log_{10} e' },
  SQRT2: { latex: '\\sqrt{2}' },
  SQRT1_2: { latex: '\\frac{1}{\\sqrt{2}}' },
  Infinity: { latex: '\\infty' },
  NaN: { latex: '\\mathrm{NaN}' }
};
