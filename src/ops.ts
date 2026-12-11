/**
 * What an operator MEANS, shared by every language.
 *
 * A language's syntax table only says which spelling parses at which
 * precedence and which of these meanings it carries (`^` is `xor` in C and
 * `pow` in Lua). The LaTeX for a meaning, and the precedence that LaTeX is
 * read at, live here once.
 *
 * `rprec` is the precedence of the notation as a reader of mathematics binds
 * it, not as the language parses it. The emitter groups by `rprec` alone, so
 * Go's `a ^ b + c` (xor at the level of `+` in Go) still comes out as
 * `\left(a \oplus b\right) + c`: whatever the source precedence, a child is
 * grouped whenever the drawn formula would otherwise be read differently.
 *
 * Template placeholders:
 *   `#n`    raw child; the template itself supplies whatever grouping it needs
 *   `#(n)`  child parenthesized unless it is atomic
 *   `#[n]`  child parenthesized by the ordinary precedence rule
 *   `#<n>`  child parenthesized only as a term after a minus sign needs
 *   `#{n}`  child parenthesized unless it reads as one unit
 */

/** One meaning's notation. */
export interface OpNotation {
  /** LaTeX template. */
  latex: string;
  /** Precedence the drawn notation binds at. */
  rprec: number;
  /** The template encloses every operand in its own shape (`\frac`, a floor). */
  delimited?: boolean;
}

/** Render precedences, named for readability. */
export const P = {
  SIM: 5,
  LOR: 10,
  LAND: 12,
  BOR: 13,
  XOR: 14,
  BAND: 15,
  EQ: 16,
  REL: 17,
  SHIFT: 18,
  MOD: 19,
  ADD: 20,
  MUL: 30,
  PREFIX: 50,
  POW: 60,
  ATOM: 100
} as const;

const op = (latex: string, rprec: number, delimited?: boolean): OpNotation =>
  delimited ? { latex, rprec, delimited } : { latex, rprec };

/**
 * Infix meanings.
 *
 * Meanings deliberately absent: string concatenation, channel send, array
 * repetition, saturating arithmetic. A language table maps those spellings
 * to `refuse`, and a line that uses one is not drawn.
 */
export const INFIX_NOTATION: Readonly<Record<string, OpNotation>> = {
  lor: op('#[1] \\lor #[2]', P.LOR),
  land: op('#[1] \\land #[2]', P.LAND),
  lxor: op('#[1] \\veebar #[2]', P.XOR),
  bor: op('#[1] \\mathbin{|} #[2]', P.BOR),
  xor: op('#[1] \\oplus #[2]', P.XOR),
  band: op('#[1] \\mathbin{\\&} #[2]', P.BAND),
  eq: op('#[1] = #[2]', P.EQ),
  ne: op('#[1] \\neq #[2]', P.EQ),
  lt: op('#[1] < #[2]', P.REL),
  gt: op('#[1] > #[2]', P.REL),
  le: op('#[1] \\leq #[2]', P.REL),
  ge: op('#[1] \\geq #[2]', P.REL),
  shl: op('#[1] \\ll #[2]', P.SHIFT),
  shr: op('#[1] \\gg #[2]', P.SHIFT),
  /**
   * Unsigned shift, drawn as itself: `\\ggg` is a relation, and the floor of
   * a halving is right only for a non-negative operand.
   */
  ushr: op('#[1] \\mathbin{>\\!\\!>\\!\\!>} #[2]', P.SHIFT),
  add: op('#[1] + #[2]', P.ADD),
  sub: op('#[1] - #[2]', P.ADD),
  mul: op('#[1] \\cdot #[2]', P.MUL),
  /** Numeric-literal coefficient (Julia `2x`): written as juxtaposition. */
  coef: op('#[1] #[2]', P.MUL),
  /** Matrix product operator (`@`, `%*%`): juxtaposition. */
  matmul: op('#[1] #[2]', P.MUL),
  /** Component-wise product. With a numeric literal on either side it is plain scaling; see the emitter. */
  had: op('#[1] \\odot #[2]', P.MUL),
  /** Component-wise division. */
  hdiv: op('#[1] \\oslash #[2]', P.MUL),
  /**
   * A shading language's `*`: a product of numbers, a scaling, a matrix
   * product or a component-wise product, by the operands' types. Drawn as a
   * product only where the line shows a number on one side or a number as
   * the result (see the emitter); otherwise not drawn, since \\cdot between
   * two vectors would read as their dot product.
   */
  vmul: op('#[1] \\cdot #[2]', P.MUL),
  dotp: op('#[1] \\cdot #[2]', P.MUL),
  cross: op('#[1] \\times #[2]', P.MUL),
  div: op('\\frac{#1}{#2}', P.MUL, true),
  /** Left division `A \ b`: the solution of `A x = b`. */
  ldiv: op('#(1)^{-1} #[2]', P.MUL),
  floordiv: op('\\left\\lfloor \\frac{#1}{#2} \\right\\rfloor', P.MUL, true),
  truncdiv: op('\\operatorname{trunc}\\left(\\frac{#1}{#2}\\right)', P.ATOM),
  /**
   * Wrapping arithmetic (Swift `&+`, Zig `+%`): the operation modulo 2^n,
   * n the width of the type. Exact for an unsigned type; for a signed one
   * the drawn value is the residue the two's complement result stands for.
   */
  wadd: op('\\left(#<1> + #<2>\\right) \\bmod 2^{n}', P.MOD),
  wsub: op('\\left(#<1> - #<2>\\right) \\bmod 2^{n}', P.MOD),
  wmul: op('\\left(#(1) \\cdot #(2)\\right) \\bmod 2^{n}', P.MOD),
  /** Floored modulo: the mathematical `mod`. */
  mod: op('#{1} \\bmod #{2}', P.MOD),
  /**
   * Euclidean modulo (Dart `%`): the remainder in [0, |b|). The same as
   * `mod` for a positive divisor, and drawn only for one written as a
   * positive number: Dart `7 % -3` is 1 where Python's is -2.
   */
  emod: op('#{1} \\bmod #{2}', P.MOD),
  /** Remainder truncated toward zero, which `\bmod` would misstate for a negative dividend. */
  rem: op('\\operatorname{rem}\\left(#1,\\;#2\\right)', P.ATOM),
  /**
   * The same remainder where the language takes integers only (C, Go, Swift,
   * GLSL, Metal): a division that is an operand is an integer division.
   */
  irem: op('\\operatorname{rem}\\left(#1,\\;#2\\right)', P.ATOM),
  pow: op('#(1)^{#2}', P.POW),
  /** Component-wise (Hadamard) power, MATLAB's and Julia's `.^`: never the matrix power. */
  hpow: op('#(1)^{\\circ #2}', P.POW),
  /** A cast or type ascription: renders its left operand alone. */
  cast: op('#1', P.ATOM),
  /**
   * A sampling statement, Stan's `y ~ normal(mu, sigma)`: the left side is
   * distributed as the right, which the emitter reads against the closed
   * table of distributions (`vocab.ts`), never the function vocabulary.
   */
  sim: op('#1 \\sim #2', P.SIM),
  /** The bar of a conditional density, Stan's `normal_lpdf(y | mu, sigma)`. */
  given: op('#1 \\mid #2', P.SIM)
};

/** Prefix meanings. */
export const PREFIX_NOTATION: Readonly<Record<string, OpNotation>> = {
  neg: op('-#(1)', P.PREFIX),
  pos: op('+#(1)', P.PREFIX),
  not: op('\\lnot #(1)', P.PREFIX),
  bnot: op('\\sim #(1)', P.PREFIX),
  /** Borrow, address-of, dereference: no mathematical content. */
  ref: op('#(1)', P.PREFIX),
  sqrt: op('\\sqrt{#1}', P.ATOM),
  cbrt: op('\\sqrt[3]{#1}', P.ATOM),
  /** Swift's implicit member `.pi`: the member itself. */
  implicit: op('#1', P.ATOM)
};

/** Postfix meanings. */
export const POSTFIX_NOTATION: Readonly<Record<string, OpNotation>> = {
  /** Conjugate transpose (MATLAB and Julia `'`). */
  adjoint: op('#(1)^{\\mathsf{H}}', P.POW),
  transpose: op('#(1)^{\\mathsf{T}}', P.POW),
  /** TypeScript `x!`, Kotlin `x!!`: a non-null assertion, no mathematics. */
  assert: op('#1', P.ATOM),
  factorial: op('#(1)!', P.POW)
};

/** Meanings that make a line not mathematics at all. */
export const REFUSE = 'refuse';

/**
 * A word that tests its left operand against a pattern (C#'s `is`). Only a
 * relational pattern, `x is > 0`, is drawn, as that relation; any other
 * pattern makes the line not mathematics.
 */
export const PATTERN = 'pattern';
