/**
 * The one shared notation vocabulary.
 *
 * Every language reaches this table; no language has a function table of its
 * own. An entry exists only where mathematics has a notation with its own
 * typography (a root, a floor, a binomial, a norm, a named special function).
 * Everything else, user functions and library functions alike, is drawn by
 * the generic rule `\operatorname{name}(args)` in `emit.ts`.
 *
 * Keys are SQUASHED spellings: lower case with every `_` removed, so
 * `log_gamma`, `logGamma` and `LogGamma` all read `loggamma`. The
 * spellings themselves are reached through `names.ts`, which strips
 * namespaces, case, type suffixes, intrinsic decorations and method position
 * by rule. Only spellings that no rule can derive (`fabs`, `tgamma`,
 * `nchoosek`) are listed as aliases here.
 *
 * Template placeholders are those of `ops.ts`; `#n` is the n-th argument.
 */

import { INFIX_NOTATION, P } from './ops';
import type { FuncSpec } from './types';

/** Where in the source a notation may be reached from. */
export interface Notation {
  /** Templates by arity. A function of the arity builds variadic ones. */
  at: Record<number, FuncSpec> | ((arity: number) => FuncSpec | undefined);
  /** Reachable as `recv.name(args)` with the receiver as argument one. Default true. */
  method?: boolean;
  /** Reachable as a parenless member `recv.name`. Default false. */
  property?: boolean;
  /** Reachable as a free call `name(args)`. Default true. */
  free?: boolean;
  /**
   * Namespace segments under which this spelling means something else:
   * C++ `std::norm(z)` is |z|^2, not the norm.
   */
  notUnder?: string[];
  /** Namespace segments under which this spelling is another entry: C++ `std::norm` is `abs2`. */
  under?: Record<string, string>;
  /**
   * Reached only through a language's convention, never by its own
   * spelling: a `ddt(x)` in C is anyone's function.
   */
  byConvention?: boolean;
}

const fn = (latex: string, prec?: number, open?: boolean): FuncSpec => {
  const spec: FuncSpec = { latex };
  if (prec !== undefined) spec.prec = prec;
  if (open) spec.open = true;
  return spec;
};

/** `\name\left(#1\right)` for a LaTeX operator such as `\sin`. */
const op1 = (command: string): FuncSpec => fn(`${command}\\left(#1\\right)`);
/** `\operatorname{name}\left(#1, ...\right)`. */
const opn = (name: string, arity: number): FuncSpec =>
  fn(`\\operatorname{${name}}\\left(${args(arity)}\\right)`);
/** `#1,\;#2,\;...` */
function args(arity: number): string {
  const out: string[] = [];
  for (let i = 1; i <= arity; i++) out.push(`#${i}`);
  return out.join(',\\;');
}
/** `\sqrt{#(1)^{2}+...}` over `arity` arguments. */
function rootSumSquares(arity: number): FuncSpec | undefined {
  if (arity < 2 || arity > 9) return undefined;
  const terms: string[] = [];
  for (let i = 1; i <= arity; i++) terms.push(`#(${i})^{2}`);
  return fn(`\\sqrt{${terms.join('+')}}`);
}
/** A variadic `\min`/`\max`/`\gcd` style operator over two or more arguments. */
const variadic = (command: string) => (arity: number): FuncSpec | undefined =>
  arity >= 2 && arity <= 9 ? fn(`${command}\\left(${args(arity)}\\right)`) : undefined;

const ATAN2 = fn('\\operatorname{atan2}\\left(#1,\\;#2\\right)');

const N: Record<string, Notation> = {
  // Roots and powers.
  sqrt: { at: { 1: fn('\\sqrt{#1}') } },
  cbrt: { at: { 1: fn('\\sqrt[3]{#1}') } },
  nthroot: { at: { 2: fn('\\sqrt[#2]{#1}') } },
  hypot: { at: rootSumSquares },
  pow: { at: { 2: fn('#(1)^{#2}', 60), 3: fn('#(1)^{#2} \\bmod #(3)', 19) } },
  square: { at: { 1: fn('#(1)^{2}', 60) } },
  exp: { at: { 1: fn('\\mathrm{e}^{#1}', 60) } },
  exp2: { at: { 1: fn('2^{#1}', 60) } },
  exp10: { at: { 1: fn('10^{#1}', 60) } },
  expm1: { at: { 1: fn('\\mathrm{e}^{#1}-1', 20) } },
  recip: { at: { 1: fn('\\frac{1}{#1}') } },

  // Logarithms. `log/2` reads (value, base); a language whose library
  // puts the base first says so in its conventions.
  log: { at: { 1: op1('\\ln'), 2: fn('\\log_{#2}\\left(#1\\right)') } },
  ln: { at: { 1: op1('\\ln') } },
  log2: { at: { 1: op1('\\log_{2}') } },
  log10: { at: { 1: op1('\\log_{10}') } },
  log1p: { at: { 1: fn('\\ln\\left(1+#1\\right)') } },
  /** The binary exponent: `logb`, `ilogb`, Java `getExponent`. Not a log to base b. */
  logb: { at: { 1: fn('\\left\\lfloor \\log_{2}\\left|#1\\right| \\right\\rfloor') } },

  // Absolute value, sign, rounding.
  abs: { at: { 1: fn('\\left|#1\\right|') }, property: true },
  /** Rust's `a.abs_diff(b)`. */
  absdiff: { at: { 2: fn('\\left|#1-#<2>\\right|') } },
  sign: { at: { 1: op1('\\operatorname{sgn}') } },
  // Not sgn(b)|a|: that is 0 at b = 0, where copysign(a, 0.0) is |a|.
  copysign: { at: { 2: fn('\\operatorname{copysign}\\left(#1,\\;#2\\right)') } },
  floor: { at: { 1: fn('\\left\\lfloor #1 \\right\\rfloor') } },
  ceil: { at: { 1: fn('\\left\\lceil #1 \\right\\rceil') } },
  round: { at: { 1: op1('\\operatorname{round}') } },
  trunc: { at: { 1: op1('\\operatorname{trunc}') } },
  floordiv: { at: { 2: fn('\\left\\lfloor \\frac{#1}{#2} \\right\\rfloor') } },
  ceildiv: { at: { 2: fn('\\left\\lceil \\frac{#1}{#2} \\right\\rceil') } },
  truncdiv: { at: { 2: fn('\\operatorname{trunc}\\left(\\frac{#1}{#2}\\right)') } },
  /** Floored modulo, the mathematical `mod`. */
  mod: { at: { 2: fn('#(1)\\bmod #(2)', 19) } },
  /**
   * Euclidean remainder and quotient (Rust `rem_euclid`, `div_euclid`): the
   * same as the floored ones for a positive divisor, and drawn only for one
   * written as a positive number; `7.div_euclid(-2)` is -3, not ⌊-3.5⌋.
   */
  remeuclid: { at: { 2: { ...fn('#(1)\\bmod #(2)', 19), positiveArg: 2 } } },
  diveuclid: { at: { 2: { ...fn('\\left\\lfloor \\frac{#1}{#2} \\right\\rfloor'), positiveArg: 2 } } },
  /** Remainder truncated toward zero: C `fmod`, Lua `math.fmod`, Swift `truncatingRemainder`. */
  rem: { at: { 2: opn('rem', 2) } },

  // Order.
  min: { at: variadic('\\min') },
  max: { at: variadic('\\max') },
  clamp: { at: { 3: opn('clamp', 3) } },
  /** Clamped to [0, 1]: HLSL/CUDA `saturate`, Unity `Clamp01`. */
  saturate: { at: { 1: fn('\\operatorname{clamp}\\left(#1,\\;0,\\;1\\right)') } },
  midpoint: { at: { 2: fn('\\frac{#1 + #2}{2}') } },
  /** Positive difference. */
  fdim: { at: { 2: fn('\\max\\left(#1-#<2>,\\;0\\right)') } },
  /** Scaling by a power of two: `ldexp`, `scalbn`, `Math.scalb`. */
  ldexp: { at: { 2: fn('#(1) \\cdot 2^{#2}', 30) } },

  // Fused and spelled-out arithmetic (CUDA `__fadd_rn`, Java `multiplyExact`).
  fma: { at: { 3: fn('#(1) \\cdot #(2) + #3', 20) } },
  add: { at: { 2: fn('#1 + #2', 20) }, method: false },
  sub: { at: { 2: fn('#1 - #<2>', 20) }, method: false },
  // An array library's multiply is element-wise: `np.multiply(A, B)` is A ⊙ B.
  mul: { at: { 2: fn('#(1) \\cdot #(2)', 30) }, method: false, under: { np: 'hadamard', numpy: 'hadamard', torch: 'hadamard', tf: 'hadamard', jnp: 'hadamard', cp: 'hadamard', cupy: 'hadamard' } },
  hadamard: { at: { 2: fn('#(1) \\odot #(2)', 30) }, method: false, byConvention: true },
  div: { at: { 2: fn('\\frac{#1}{#2}') }, method: false },
  negate: { at: { 1: fn('-#(1)', 50) }, method: false },

  // Wrapping arithmetic, Rust's `a.wrapping_mul(b)`: the operation modulo
  // 2^n, as Swift's `&*` and Zig's `*%` (see `ops.ts`). Not the other
  // `wrapping_` methods, which are not these operations reduced.
  wrappingadd: { at: { 2: { ...fn(INFIX_NOTATION.wadd.latex, P.MOD), unsignedOnly: true } } },
  wrappingsub: { at: { 2: { ...fn(INFIX_NOTATION.wsub.latex, P.MOD), unsignedOnly: true } } },
  wrappingmul: { at: { 2: { ...fn(INFIX_NOTATION.wmul.latex, P.MOD), unsignedOnly: true } } },

  // Special functions.
  gamma: { at: { 1: op1('\\Gamma') } },
  lgamma: { at: { 1: fn('\\ln\\left|\\Gamma\\left(#1\\right)\\right|') } },
  digamma: { at: { 1: op1('\\psi') } },
  beta: { at: { 2: fn('\\mathrm{B}\\left(#1,\\;#2\\right)') } },
  lbeta: { at: { 2: fn('\\ln\\mathrm{B}\\left(#1,\\;#2\\right)') } },
  erf: { at: { 1: op1('\\operatorname{erf}') } },
  erfc: { at: { 1: op1('\\operatorname{erfc}') } },
  normcdf: { at: { 1: op1('\\Phi') } },
  zeta: { at: { 1: op1('\\zeta') } },
  factorial: { at: { 1: fn('#(1)!', 60) } },
  binomial: { at: { 2: fn('\\binom{#1}{#2}') } },
  gcd: { at: variadic('\\gcd') },
  lcm: { at: variadic('\\operatorname{lcm}') },
  sigmoid: { at: { 1: op1('\\sigma') } },

  // Sums, means.
  sum: { at: { 1: fn('\\textstyle\\sum #<1>', undefined, true) }, property: true },
  prod: { at: { 1: fn('\\textstyle\\prod #<1>', undefined, true) }, property: true },
  mean: { at: { 1: fn('\\overline{#1}') } },

  // Vectors and matrices.
  dot: { at: { 2: fn('#(1)\\cdot #(2)', 30) } },
  cross: { at: { 2: fn('#(1)\\times #(2)', 30) } },
  // The second argument is the norm's kind, a label: `norm(A, 'fro')`.
  norm: { at: { 1: fn('\\left\\|#1\\right\\|'), 2: { latex: '\\left\\|#1\\right\\|_{#2}', textArg: 2 } }, under: { std: 'abs2' } },
  /** The squared modulus: C++ `std::norm(z)`, Julia `abs2`. */
  abs2: { at: { 1: fn('\\left|#1\\right|^{2}', 60) } },
  // Bessel functions of integer order (POSIX `j0`, `y1`, `jn`; Fortran
  // `bessel_j0`). The general-order spellings take their arguments in
  // different orders across libraries and stay generic.
  j0: { at: { 1: fn('J_{0}\\left(#1\\right)') }, method: false },
  j1: { at: { 1: fn('J_{1}\\left(#1\\right)') }, method: false },
  y0: { at: { 1: fn('Y_{0}\\left(#1\\right)') }, method: false },
  y1: { at: { 1: fn('Y_{1}\\left(#1\\right)') }, method: false },
  jn: { at: { 2: fn('J_{#1}\\left(#2\\right)') }, method: false },
  yn: { at: { 2: fn('Y_{#1}\\left(#2\\right)') }, method: false },
  /** The Euclidean length of a vector. A method `.length()` is a count, so free calls only. */
  length: { at: { 1: fn('\\left\\|#1\\right\\|') }, method: false },
  /**
   * Methods that hand back the same value: an Option unwrapped, a copy, an
   * Eigen expression evaluated, an iterator over a collection's values.
   * Drawn as their receiver, and never by themselves a reason to draw a line.
   */
  unwrap: { at: { 1: fn('#1') }, free: false },
  clone: { at: { 1: fn('#1') }, free: false },
  cloned: { at: { 1: fn('#1') }, free: false },
  copied: { at: { 1: fn('#1') }, free: false },
  toowned: { at: { 1: fn('#1') }, free: false },
  eval: { at: { 1: fn('#1') }, free: false },
  iter: { at: { 1: fn('#1') }, free: false },
  intoiter: { at: { 1: fn('#1') }, free: false },
  distance: { at: { 2: fn('\\left\\|#1-#<2>\\right\\|') } },
  normalize: { at: { 1: fn('\\frac{#1}{\\left\\|#1\\right\\|}') } },
  transpose: { at: { 1: fn('#(1)^{\\mathsf{T}}', 60) } },
  /** numpy's `a.T`: a property only, since a free `t(x)` is anyone's function. */
  t: { at: { 1: fn('#(1)^{\\mathsf{T}}', 60) }, free: false, method: false, property: true },
  adjoint: { at: { 1: fn('#(1)^{\\mathsf{H}}', 60) } },
  inverse: { at: { 1: fn('#(1)^{-1}', 60) } },
  solve: { at: { 2: fn('#(1)^{-1} #(2)', 30) } },
  det: { at: { 1: op1('\\det') } },
  trace: { at: { 1: op1('\\operatorname{tr}') } },
  outer: { at: { 2: fn('#(1)\\,#(2)^{\\mathsf{T}}', 30) } },
  matmul: { at: { 2: fn('#(1)\\,#(2)', 30) } },

  // Complex numbers.
  real: { at: { 1: op1('\\operatorname{Re}') } },
  imag: { at: { 1: op1('\\operatorname{Im}') } },
  arg: { at: { 1: op1('\\arg') } },
  conj: { at: { 1: fn('\\overline{#1}') } },
  polar: { at: { 2: fn('#(1)\\,\\mathrm{e}^{\\mathrm{i} #(2)}', 30) } },
  cis: { at: { 1: fn('\\mathrm{e}^{\\mathrm{i} #(1)}', 60) } },
  complex: { at: { 2: fn('#1 + \\mathrm{i}\\,#(2)', 20) } },

  // Angles.
  radians: { at: { 1: fn('#(1)\\cdot\\frac{\\pi}{180}', 30) } },
  degrees: { at: { 1: fn('#(1)\\cdot\\frac{180}{\\pi}', 30) } },

  // Two-argument arctangent.
  atan2: { at: { 2: ATAN2 } },

  /** The time derivative, Modelica's `der(x)`. */
  ddt: { at: { 1: fn('\\frac{\\mathrm{d}#(1)}{\\mathrm{d}t}') }, method: false, byConvention: true }
};

/** Spellings no rule derives, mapped to their entry (filled below). */
const ALIASES: Record<string, string> = {};

// The trigonometric and hyperbolic families, by rule: forward, inverse
// (`a` or `arc` prefix), hyperbolic (`h` suffix), inverse hyperbolic, and
// the `pi` forms that take their argument in half-turns (`sinpi(x)` is
// sin(pi x)). LaTeX has commands for some and not others.
const LATEX_TRIG = new Set(['sin', 'cos', 'tan', 'sec', 'csc', 'cot', 'sinh', 'cosh', 'tanh', 'coth', 'arcsin', 'arccos', 'arctan']);
const trigCommand = (name: string): string => (LATEX_TRIG.has(name) ? `\\${name}` : `\\operatorname{${name}}`);
for (const base of ['sin', 'cos', 'tan', 'sec', 'csc', 'cot']) {
  N[base] = { at: { 1: op1(trigCommand(base)) } };
  N[`a${base}`] = { at: { 1: op1(trigCommand(`arc${base}`)) } };
  N[`${base}h`] = { at: { 1: op1(trigCommand(`${base}h`)) } };
  N[`a${base}h`] = { at: { 1: op1(trigCommand(`ar${base}h`)) } };
  N[`${base}pi`] = { at: { 1: fn(`${trigCommand(base)}\\left(\\pi #(1)\\right)`) } };
  // `arcsin` (numpy, Fortran), `arcsinh`, `arsinh`: the same inverses.
  ALIASES[`arc${base}`] = `a${base}`;
  ALIASES[`arc${base}h`] = `a${base}h`;
  ALIASES[`ar${base}h`] = `a${base}h`;
}
// Two-argument `atan(y, x)` (GLSL, Julia, Lua) is atan2.
N.atan = { at: { 1: op1('\\arctan'), 2: ATAN2 } };

/**
 * Spellings no rule derives, mapped to their entry. Squashed, like the keys.
 * `arc` prefixes, case, `_`, type suffixes and decorations are NOT listed:
 * `names.ts` derives them.
 */
Object.assign(ALIASES, {
  squareroot: 'sqrt',
  clamp01: 'saturate',
  nint: 'round',
  scalbn: 'ldexp',
  scalbln: 'ldexp',
  scalb: 'ldexp',
  scaleb: 'ldexp',
  besselj0: 'j0',
  besselj1: 'j1',
  bessely0: 'y0',
  bessely1: 'y1',
  besseljn: 'jn',
  besselyn: 'yn',
  power: 'pow',
  powr: 'pow',
  powi: 'pow',
  powf: 'pow',
  powermod: 'pow',
  pow10: 'exp10',
  ln1p: 'log1p',
  lnp1: 'log1p',
  rcp: 'recip',
  reciprocal: 'recip',
  fabs: 'abs',
  labs: 'abs',
  llabs: 'abs',
  cabs: 'abs',
  absolutevalue: 'abs',
  magnitude: 'abs',
  signum: 'sign',
  sgn: 'sign',
  ceiling: 'ceil',
  rint: 'round',
  nearbyint: 'round',
  lround: 'round',
  llround: 'round',
  truncate: 'trunc',
  ilogb: 'logb',
  getexponent: 'logb',
  floormod: 'mod',
  modulo: 'mod',
  fmod: 'rem',
  truncatingremainder: 'rem',
  fmin: 'min',
  fmax: 'max',
  minimum: 'min',
  maximum: 'max',
  clip: 'clamp',
  muladd: 'fma',
  fusedmultiplyadd: 'fma',
  mad: 'fma',
  multiply: 'mul',
  divide: 'div',
  subtract: 'sub',
  tgamma: 'gamma',
  loggamma: 'lgamma',
  gammaln: 'lgamma',
  lngamma: 'lgamma',
  logbeta: 'lbeta',
  riemannzeta: 'zeta',
  comb: 'binomial',
  choose: 'binomial',
  nchoosek: 'binomial',
  expit: 'sigmoid',
  fsum: 'sum',
  product: 'prod',
  dotproduct: 'dot',
  crossproduct: 'cross',
  dist: 'distance',
  normalized: 'normalize',
  inv: 'inverse',
  tryinverse: 'inverse',
  determinant: 'det',
  tr: 'trace',
  ctranspose: 'adjoint',
  creal: 'real',
  cimag: 'imag',
  carg: 'arg',
  angle: 'arg',
  phase: 'arg',
  conjugate: 'conj',
  cmplx: 'complex',
  rect: 'polar',
  toradians: 'radians',
  deg2rad: 'radians',
  todegrees: 'degrees',
  rad2deg: 'degrees',
  arctan2: 'atan2',
  divfloor: 'floordiv',
  divtrunc: 'truncdiv',
  divexact: 'div'
});

/**
 * Words that are mathematics but have no typography of their own. They are
 * drawn by the generic rule like any user function; listing them only lets a
 * line that consists of nothing else (`x = np.clip(v, 0, 1)` aside, which is
 * `clamp`) count as a formula.
 */
export const MATH_WORDS: ReadonlySet<string> = new Set([
  'softmax',
  'logsumexp',
  'relu',
  'sinc',
  'frac',
  'fract',
  'lerp',
  'mix',
  'smoothstep',
  'step',
  'std',
  'var',
  'median',
  'ulp',
  'remainder',
  'ieeeremainder',
  'nextafter',
  'nextup',
  'erfcx',
  'besselj',
  'bessely',
  'reflect',
  'fft',
  'ifft',
  'convolve',
  'filter',
]);

/** The notation for a squashed spelling, or undefined. Own properties only. */
export function notation(squashed: string): Notation | undefined {
  const key = Object.prototype.hasOwnProperty.call(ALIASES, squashed) ? ALIASES[squashed] : squashed;
  return Object.prototype.hasOwnProperty.call(N, key) ? N[key] : undefined;
}

/** The canonical key a squashed spelling reaches, or undefined. */
export function canonical(squashed: string): string | undefined {
  const key = Object.prototype.hasOwnProperty.call(ALIASES, squashed) ? ALIASES[squashed] : squashed;
  return Object.prototype.hasOwnProperty.call(N, key) ? key : undefined;
}

/** True for a notation of any number of arguments (`min`, `max`, `gcd`, `hypot`). */
export function isVariadic(n: Notation): boolean {
  return typeof n.at === 'function';
}

/** The template of `notation` at `arity`. */
export function templateAt(n: Notation, arity: number): FuncSpec | undefined {
  if (typeof n.at === 'function') return n.at(arity);
  return Object.prototype.hasOwnProperty.call(n.at, arity) ? n.at[arity] : undefined;
}

/**
 * Probability distributions, by name and number of parameters: drawn only
 * on the right of a sampling statement (`y ~ normal(mu, sigma)`), never as
 * a function, so the Beta function `beta(a, b)` stays B(a, b). A closed
 * table; a name not here is drawn by the generic rule. Each entry fixes its
 * parameters' meaning: Stan's `normal` takes the standard deviation, so the
 * variance is its square.
 */
const DISTRIBUTIONS: Readonly<Record<string, FuncSpec>> = {
  'normal/2': fn('\\mathcal{N}\\left(#1,\\;#(2)^{2}\\right)'),
  'multinormal/2': fn('\\mathcal{N}\\left(#1,\\;#2\\right)'),
  'uniform/2': fn('\\mathcal{U}\\left(#1,\\;#2\\right)'),
  'bernoulli/1': fn('\\operatorname{Bernoulli}\\left(#1\\right)'),
  'binomial/2': fn('\\operatorname{Binomial}\\left(#1,\\;#2\\right)'),
  'poisson/1': fn('\\operatorname{Poisson}\\left(#1\\right)'),
  'beta/2': fn('\\operatorname{Beta}\\left(#1,\\;#2\\right)'),
  // Shape and rate, as Stan's `gamma` takes them.
  'gamma/2': fn('\\operatorname{Gamma}\\left(#1,\\;#2\\right)'),
  'cauchy/2': fn('\\operatorname{Cauchy}\\left(#1,\\;#2\\right)'),
  'dirichlet/1': fn('\\operatorname{Dir}\\left(#1\\right)')
};

/** The notation of a distribution written with `arity` parameters, by its squashed name, or undefined. */
export function distribution(squashed: string, arity: number): FuncSpec | undefined {
  const key = `${squashed}/${arity}`;
  return Object.prototype.hasOwnProperty.call(DISTRIBUTIONS, key) ? DISTRIBUTIONS[key] : undefined;
}

/**
 * Named constants, by rule.
 *
 * A constant name is read as a small grammar over these atoms rather than
 * looked up whole: `M_PI_2` is PI over 2, `FRAC_1_SQRT_2` and `M_SQRT1_2`
 * are 1 over SQRT2, `inv_sqrtpi` is 1 over SQRTPI, `CUDART_PI_F` is PI with
 * its library prefix and float suffix stripped. Keys are upper case without
 * `_`.
 */
export const CONSTANT_ATOMS: Readonly<Record<string, string>> = {
  PI: '\\pi',
  TAU: '\\tau',
  E: '\\mathrm{e}',
  SQRT2: '\\sqrt{2}',
  SQRT3: '\\sqrt{3}',
  SQRTPI: '\\sqrt{\\pi}',
  LN2: '\\ln 2',
  LN10: '\\ln 10',
  LOG2E: '\\log_{2} \\mathrm{e}',
  LOG10E: '\\log_{10} \\mathrm{e}',
  EGAMMA: '\\gamma',
  EULERGAMMA: '\\gamma',
  PHI: '\\varphi',
  GOLDENRATIO: '\\varphi',
  INF: '\\infty',
  INFINITY: '\\infty',
  OO: '\\infty',
  POSITIVEINFINITY: '\\infty',
  HUGE: '\\infty',
  HUGEVAL: '\\infty',
  NEGATIVEINFINITY: '-\\infty',
  NAN: '\\mathrm{NaN}',
  EPSILON: '\\varepsilon',
  IMAGINARYONE: '\\mathrm{i}',
  DEG2RAD: '\\frac{\\pi}{180}',
  RAD2DEG: '\\frac{180}{\\pi}'
};

/** An IEEE 754 binary format's limits, as drawn. */
export interface FloatFormat {
  /** The largest finite value. */
  max: string;
  /** The smallest positive (subnormal) value. */
  subnormal: string;
}

const BINARY64: FloatFormat = { max: '\\left(2-2^{-52}\\right) \\cdot 2^{1023}', subnormal: '2^{-1074}' };
const BINARY32: FloatFormat = { max: '\\left(2-2^{-23}\\right) \\cdot 2^{127}', subnormal: '2^{-149}' };

/**
 * The floating types whose static members name a format's limits
 * (`f64::MAX`, `Double.MAX_VALUE`, `float.MaxValue`), by the type's name.
 */
export const FLOAT_FORMATS: Readonly<Record<string, FloatFormat>> = {
  f64: BINARY64,
  double: BINARY64,
  Double: BINARY64,
  float64: BINARY64,
  Float64: BINARY64,
  Number: BINARY64,
  f32: BINARY32,
  float: BINARY32,
  Float: BINARY32,
  float32: BINARY32,
  Float32: BINARY32,
  Single: BINARY32
};

/**
 * The member spellings of a format's largest finite value, exactly as
 * written: Rust's function `f64::max` is not the constant `f64::MAX`.
 */
export const FORMAT_MAX: ReadonlySet<string> = new Set(['MAX', 'MAX_VALUE', 'MaxValue', 'greatestFiniteMagnitude']);
