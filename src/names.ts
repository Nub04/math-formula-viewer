/**
 * Name intelligence: from any language's spelling of a function or constant
 * to the shared vocabulary, by rule.
 *
 * No language has a list of its own functions. A callee such as
 * `std::sqrt`, `Math.Sqrt`, `SQRT`, `sqrtf`, `__fsqrt_rn`, `@sqrt`,
 * `x.squareRoot()` or `(dx*dx).sqrt()` is decomposed into
 *
 *   qualifier path  `std::`, `Math.`, `np.linalg.`  (dropped, except where it
 *                   is a receiver, see the emitter)
 *   decorations     `@` (Zig builtin), `__f…_rn` (CUDA intrinsic),
 *                   a trailing C type suffix `f`/`l`, `Exact`, `Estimate`
 *   case and `_`    folded away: `log_gamma` = `logGamma` = `LOGGAMMA`
 *   modifiers       `r` (reciprocal), `i` (integer floor), `pi` (argument in
 *                   half turns), `inv` (functional inverse), `squared`, a
 *                   dimension `3d` that fixes the arity
 *
 * and only the stem is looked up. Every rewrite is a modifier with a meaning
 * or a decoration that is a no-op; nothing is peeled off just because what is
 * left happens to match. Candidates are tried least-stripped first, so an
 * exact name always beats a derived one (`erf` is never `er` + `f`).
 */

import { syntaxError } from './lexer';
import type { Dialect, FuncSpec } from './types';
import { CONSTANT_ATOMS, FLOAT_FORMATS, FORMAT_MAX, MATH_WORDS, canonical, notation, templateAt, type Notation } from './vocab';

/**
 * True when a qualifier names a mathematics module: any path segment that
 * spells `math` (`Math`, `Mathf`, `MathF`, `std::math`, `kotlin.math`).
 * A call under one is mathematics even when the function is unknown.
 */
export function isMathNamespace(path: readonly string[]): boolean {
  return path.some((seg) => squash(seg).includes('math'));
}

/** True for a one-letter lower-case qualifier: a variable (`d.Round`, `p.phi`), never a module. */
export function isValueQualifier(path: readonly string[]): boolean {
  return path.length === 1 && /^[a-z]$/.test(path[0]);
}

/** Lower case, `_` removed: the form vocabulary keys are written in. */
export function squash(name: string): string {
  let out = '';
  for (let i = 0; i < name.length; i++) {
    const c = name.charCodeAt(i);
    if (c === 95) continue; // '_'
    out += c >= 65 && c <= 90 ? String.fromCharCode(c + 32) : name[i];
  }
  return out;
}

/** Where a name was written. */
export type Position = 'free' | 'method' | 'property';

/** A qualified name split into its path and its last segment. */
export interface Split {
  /** Path segments before the last one (`['std', 'numbers']`). */
  path: string[];
  /** The last segment. */
  last: string;
}

/** Split `a::b.c` at every member separator the language uses. */
export function splitPath(name: string, dialect?: Dialect): Split {
  const seps = dialect?.member ?? ['.', '::'];
  const parts: string[] = [];
  let from = 0;
  let i = 0;
  while (i < name.length) {
    const sep = seps.find((s) => name.startsWith(s, i));
    if (sep && i > from) {
      parts.push(name.slice(from, i));
      i += sep.length;
      from = i;
      continue;
    }
    i++;
  }
  parts.push(name.slice(from));
  return { path: parts.slice(0, -1), last: parts[parts.length - 1] };
}

/**
 * Spellings whose last letter looks like a C type suffix but belongs to the
 * name: `modf` (fraction and integer part, not `mod`) and its float form.
 */
const WORDS_ENDING_IN_SUFFIX_LETTER: ReadonlySet<string> = new Set(['modf', 'frexpf']);

/** Stems whose digit suffix is an argument count: `norm3d`, `rnorm4d`, Metal's `max3`. */
const DIMENSIONED: ReadonlySet<string> = new Set(['norm', 'rnorm', 'max', 'min']);

/** One way of reading a decorated name: its stem and what the decoration means. */
interface Candidate {
  stem: string;
  /** A dimension suffix (`norm3d`, `max3`) that fixes the arity. */
  dim?: number;
  /**
   * A vendor intrinsic (`__saturatef`): its meaning is the vendor's, so a
   * language's `generic` override of the plain spelling does not reach it.
   */
  intrinsic?: boolean;
}

/**
 * The stems a spelling may stand for, least-stripped first.
 *
 * Decorations recognised, all meaningless for the mathematics:
 *  - a leading `@` (Zig builtins);
 *  - the CUDA intrinsic form `__[f|d]name[f][_rn|_rz|_ru|_rd]`;
 *  - a trailing C type letter `f` or `l` (`sqrtf`, `sqrtl`);
 *  - `Exact`, `Estimate`, `Checked` suffixes (Java `absExact`, .NET
 *    `ReciprocalEstimate`): the same value or an error.
 */
function candidates(last: string): Candidate[] {
  let name = last.startsWith('@') ? last.slice(1) : last;
  const out: Candidate[] = [];
  let intrinsic = false;
  const push = (stem: string): void => {
    if (stem.length === 0) return;
    const s = squash(stem);
    if (!out.some((c) => c.stem === s)) out.push(intrinsic ? { stem: s, intrinsic } : { stem: s });
    // A dimension suffix: `norm3d`, `rnorm4d`, `max3`. Only where the
    // suffix is known to count arguments: glm's `distance2` is squared.
    const m = /^(.*[a-z])([2-9])d?$/.exec(s);
    if (m && DIMENSIONED.has(m[1]) && !out.some((c) => c.stem === m[1] && c.dim === Number(m[2]))) out.push({ stem: m[1], dim: Number(m[2]) });
  };

  for (const suffix of ['Exact', 'Estimate', 'Checked']) {
    if (name.endsWith(suffix) && name.length > suffix.length) {
      name = name.slice(0, -suffix.length);
      break;
    }
  }

  if (name.startsWith('__') && name.length > 2) {
    // CUDA intrinsics: `__fsqrt_rn`, `__fmaf_rn`, `__expf`, `__dsqrt_rn`.
    let inner = name.slice(2);
    intrinsic = true;
    const rounding = /_r[nzud]$/.exec(inner);
    if (rounding) inner = inner.slice(0, -3);
    push(inner);
    if (inner.endsWith('f')) push(inner.slice(0, -1));
    if (inner[0] === 'f' || inner[0] === 'd') {
      const typed = inner.slice(1);
      push(typed);
      if (typed.endsWith('f')) push(typed.slice(0, -1));
    }
    return out;
  }

  push(name);
  // A C float or long-double variant: `sqrtf`, `atan2f`, `normcdff`. Not
  // where the letter is part of the word: `modf` splits off the fraction.
  if (
    name.length >= 3 &&
    (name.endsWith('f') || name.endsWith('l')) &&
    /[a-z0-9]$/.test(name.slice(0, -1)) &&
    !WORDS_ENDING_IN_SUFFIX_LETTER.has(squash(name))
  ) {
    push(name.slice(0, -1));
  }
  return out;
}

/** What a resolved call renders as. */
export interface Resolved {
  spec: FuncSpec;
  /** The canonical vocabulary key reached, for diagnostics and the gate. */
  key: string;
}

/** True when a notation may be reached from `pos`. */
function reachable(n: Notation, pos: Position): boolean {
  if (pos === 'free') return n.free !== false;
  if (pos === 'method') return n.method !== false;
  return n.property === true;
}

/** Wrap a template's whole output. */
const wrap = (spec: FuncSpec, before: string, after: string, prec?: number): FuncSpec => ({
  latex: `${before}${spec.latex}${after}`,
  prec: prec ?? 100
});

/**
 * Modifiers: a prefix or suffix that turns one notation into another. Each
 * applies only to the bases listed, which are the only ones where the
 * combined spelling is known to carry that meaning.
 */
interface Modifier {
  /** Prefix or suffix spelling, squashed. */
  affix: string;
  at: 'prefix' | 'suffix';
  bases: ReadonlySet<string>;
  apply(spec: FuncSpec, base: string): FuncSpec;
}

const MODIFIERS: Modifier[] = [
  // Reciprocal: `rsqrt`, `rcbrt`, `rhypot`, `inversesqrt`,
  // `ReciprocalSqrtEstimate`; CUDA's `rnorm3d` arrives here as `rhypot`
  // through its dimension suffix. Not a bare `rnorm`, which in R draws
  // random normals.
  ...['r', 'inverse', 'reciprocal', 'recip'].map(
    (affix): Modifier => ({
      affix,
      at: 'prefix',
      bases: new Set(['sqrt', 'cbrt', 'hypot']),
      apply: (spec) => wrap(spec, '\\frac{1}{', '}')
    })
  ),
  // Integer part: `isqrt` is the floor of the square root, `ilog2` the
  // floor of log2.
  {
    affix: 'i',
    at: 'prefix',
    bases: new Set(['sqrt', 'log2', 'log10', 'cbrt']),
    apply: (spec) => wrap(spec, '\\left\\lfloor ', ' \\right\\rfloor')
  },
  // Functional inverse: `erfinv`, `erfcinv`, `normcdfinv`.
  {
    affix: 'inv',
    at: 'suffix',
    bases: new Set(['erf', 'erfc', 'normcdf']),
    apply: (_spec, base) =>
      base === 'normcdf'
        ? { latex: '\\Phi^{-1}\\left(#1\\right)' }
        : { latex: `\\operatorname{${base}}^{-1}\\left(#1\\right)` }
  },
  // Squared: `squaredNorm`, `length_squared`, `norm_sq`, `abs2`.
  ...['squared', 'sq'].flatMap((affix): Modifier[] =>
    (['prefix', 'suffix'] as const).map((at) => ({
      affix,
      at,
      bases: new Set(['norm', 'length', 'abs', 'magnitude']),
      apply: (spec) => ({ latex: `{${spec.latex}}^{2}`, prec: 60 })
    }))
  ),
  // C99 complex functions: `csqrt`, `cexp`, `clog`, `cpow`, `csin`. The
  // same function on a complex argument.
  {
    affix: 'c',
    at: 'prefix',
    bases: new Set(['sqrt', 'exp', 'log', 'pow', 'sin', 'cos', 'tan', 'asin', 'acos', 'atan', 'sinh', 'cosh', 'tanh', 'asinh', 'acosh', 'atanh', 'abs', 'conj', 'real', 'imag', 'arg']),
    apply: (spec) => spec
  },
  // Floor/ceiling/truncation in front of a division or modulo:
  // `floorDiv`, `ceilDiv`, `floorMod`.
  {
    affix: 'floor',
    at: 'prefix',
    bases: new Set(['div', 'mod']),
    apply: (spec, base) => (base === 'div' ? { latex: '\\left\\lfloor \\frac{#1}{#2} \\right\\rfloor' } : spec)
  },
  {
    affix: 'ceil',
    at: 'prefix',
    bases: new Set(['div']),
    apply: () => ({ latex: '\\left\\lceil \\frac{#1}{#2} \\right\\rceil' })
  }
];

/** Look one stem up directly, honouring the language's conventions. */
function direct(stem: string, arity: number, pos: Position, path: string[], dialect: Dialect | undefined, intrinsic = false): Resolved | undefined {
  // An override reads the language's own spelling, never a vendor intrinsic.
  const convention = intrinsic ? undefined : dialect?.conventions?.[`${stem}/${arity}`];
  if (convention === 'generic') return undefined;
  if (convention === 'refuse') throw syntaxError('a function passed to a notation');
  if (convention === 'base-first' && canonical(stem) === 'log' && arity === 2) {
    return { spec: { latex: '\\log_{#1}\\left(#2\\right)' }, key: 'log' };
  }
  // A constant the library spells as a call of nothing: Stan's `pi()`.
  if (convention === 'constant') {
    const tex = arity === 0 ? atom(stem.toUpperCase()) : undefined;
    return tex ? { spec: { latex: tex }, key: 'constant' } : undefined;
  }
  let key = convention ?? stem;
  let n = notation(key);
  if (!n || !reachable(n, pos) || (n.byConvention && !convention)) return undefined;
  if (n.notUnder && path.some((seg) => n!.notUnder!.includes(squash(seg)))) return undefined;
  const other = n.under ? path.map((seg) => n!.under![squash(seg)]).find((k) => k !== undefined) : undefined;
  if (other) {
    key = other;
    n = notation(other);
    if (!n) return undefined;
  }
  const spec = templateAt(n, arity);
  return spec ? { spec, key: canonical(key)! } : undefined;
}

/** Try `stem` as `affix + base` or `base + affix` for every modifier. */
function modified(stem: string, arity: number, pos: Position, path: string[], dialect: Dialect | undefined): Resolved | undefined {
  for (const m of MODIFIERS) {
    let base: string | undefined;
    if (m.at === 'prefix' && stem.startsWith(m.affix)) base = stem.slice(m.affix.length);
    if (m.at === 'suffix' && stem.endsWith(m.affix)) base = stem.slice(0, -m.affix.length);
    if (!base) continue;
    const key = canonical(base);
    if (!key || !m.bases.has(key)) continue;
    const inner = direct(base, arity, pos, path, dialect);
    if (inner) return { spec: m.apply(inner.spec, key), key: inner.key };
  }
  return undefined;
}

/**
 * Resolve a function name written at `pos` with `arity` arguments (the
 * receiver counted, for a method) against the shared vocabulary.
 */
export function resolveName(name: string, arity: number, pos: Position, dialect?: Dialect): Resolved | undefined {
  const { path, last } = splitPath(name, dialect);
  if (!last) return undefined;
  // Built-ins spelled exactly (Wolfram's `Sin`, `ArcTan`): the spelling is
  // the stem, with no decoration or modifier read into it.
  if (dialect?.exactNames) return builtinCased(last) ? direct(squash(last), arity, pos, path, dialect) : undefined;
  for (const cand of candidates(last)) {
    if (cand.dim !== undefined) {
      // `norm3d(a, b, c)` and `rnorm4d` are hypot; `max3(a, b, c)` is max.
      if (cand.dim !== arity) continue;
      const base = cand.stem === 'norm' ? 'hypot' : cand.stem === 'rnorm' ? 'rhypot' : cand.stem;
      const hit = direct(base, arity, pos, path, dialect) ?? modified(base, arity, pos, path, dialect);
      if (hit) return hit;
      continue;
    }
    const hit = direct(cand.stem, arity, pos, path, dialect, cand.intrinsic) ?? modified(cand.stem, arity, pos, path, dialect);
    if (hit) return hit;
  }
  return undefined;
}

/**
 * The name to print for a function drawn by the generic rule: decorations
 * that only say how it is computed (`__` intrinsics, a C `f` suffix) are
 * dropped when what is left is a known mathematical word, so CUDA's
 * `erfcxf` prints as `erfcx`.
 */
export function displayName(last: string): string {
  let name = last.startsWith('@') ? last.slice(1) : last;
  if (name.startsWith('__') && name.length > 2) name = name.slice(2);
  if (/[fl]$/.test(name) && MATH_WORDS.has(squash(name.slice(0, -1)))) name = name.slice(0, -1);
  return name;
}

/**
 * True for a built-in's spelling where built-ins are capitalised: a capital
 * first, then lower case somewhere (`Sin`, `ArcTan`, `Log10`), or one
 * capital (`D`). `sin` and `SIN` are a user's names.
 */
function builtinCased(name: string): boolean {
  const c = name.charCodeAt(0);
  if (!(c >= 65 && c <= 90)) return false;
  if (name.length === 1) return true;
  for (let i = 1; i < name.length; i++) {
    const d = name.charCodeAt(i);
    if (d >= 97 && d <= 122) return true;
  }
  return false;
}

/** True when a name, once decorations are stripped, is a known mathematical word. */
export function isMathWord(name: string, dialect?: Dialect): boolean {
  const { last } = splitPath(name, dialect);
  if (dialect?.exactNames) return builtinCased(last) && MATH_WORDS.has(squash(last));
  return candidates(last).some((c) => MATH_WORDS.has(c.stem));
}

// ------------------------------------------------------------------ constants

/** Library prefixes and suffixes around a constant's name. */
const CONSTANT_PREFIXES = ['CUDART_', 'M_', 'DBL_', 'FLT_', 'LDBL_', 'MATH_'];
const CONSTANT_SUFFIXES = ['_F', '_f', '_V', '_v', '_L'];

/** True when every cased letter of `s` is upper case. */
const isUpper = (s: string): boolean => s === s.toUpperCase() && s !== s.toLowerCase();
/** True when every cased letter of `s` is lower case. */
const isLower = (s: string): boolean => s === s.toLowerCase();

/** A constant atom by its upper-case, `_`-free spelling. */
function atom(key: string): string | undefined {
  return Object.prototype.hasOwnProperty.call(CONSTANT_ATOMS, key) ? CONSTANT_ATOMS[key] : undefined;
}

/** `\frac{a}{b}` for two constant operands, each an atom or a positive integer. */
function operand(part: string): string | undefined {
  if (/^[0-9]+$/.test(part)) return part;
  return atom(part);
}

/**
 * Read a constant name by the constant grammar, or return undefined.
 *
 * Forms, on the name with its library prefix and suffix stripped and split
 * at `_`:
 *   ATOM               PI, TAU, LN2, SQRT2, EPSILON
 *   ATOM N             PI_2, PI_4 (over N)
 *   N ATOM             1_PI, 2_SQRTPI (N over)
 *   INV ATOM           inv_pi, inv_sqrtpi
 *   FRAC X Y           FRAC_PI_2, FRAC_1_SQRT_2, FRAC_2_SQRT_PI
 *   SQRT1 2            M_SQRT1_2: the square root of one half
 */
function constantGrammar(body: string, bare: boolean): string | undefined {
  const upper = body === body.toUpperCase();
  const parts = body.split('_').filter((p) => p.length > 0).map((p) => p.toUpperCase());
  if (parts.length === 0) return undefined;
  const joined = parts.join('');
  const whole = atom(joined);
  if (whole) return whole;
  if (parts[0] === 'FRAC' && parts.length >= 3) {
    // FRAC_X_Y where X and Y may themselves be split (`SQRT_2`, `SQRT_PI`).
    for (let cut = 2; cut < parts.length; cut++) {
      const num = operand(parts.slice(1, cut).join(''));
      const den = operand(parts.slice(cut).join(''));
      if (num && den) return `\\frac{${num}}{${den}}`;
    }
    return undefined;
  }
  if (parts[0] === 'INV' && parts.length >= 2) {
    const den = atom(parts.slice(1).join(''));
    return den ? `\\frac{1}{${den}}` : undefined;
  }
  if (parts.length === 2 && parts[0] === 'SQRT1' && parts[1] === '2') return '\\frac{1}{\\sqrt{2}}';
  // `PI_2` over a number reads as a fraction only in a library's spelling,
  // which is upper case (`M_PI_2`, `math.PI_2`): a bare `PI_2` or `E_1` is a
  // variable, and `constants.epsilon_0` is the permittivity ε₀, a name.
  if (parts.length === 2 && !bare && upper) {
    const [a, b] = parts;
    if (/^[0-9]+$/.test(b) && b !== '0' && atom(a)) return `\\frac{${atom(a)}}{${b}}`;
    if (/^[0-9]+$/.test(a) && atom(b)) return `\\frac{${a}}{${atom(b)}}`;
  }
  return undefined;
}

/**
 * A limit of a floating type's format, named by a static member of the
 * type: `f64::MAX`, `Double.MAX_VALUE` and `float.MaxValue` are the largest
 * finite value. A member the language's overrides call `subnormal` (C#'s
 * `double.Epsilon`) is the smallest positive value. Not `MIN`, which is the
 * most negative value in Rust and the smallest subnormal in Java.
 */
function formatLimit(path: string[], last: string, dialect: Dialect | undefined): string | undefined {
  if (path.length !== 1 || !Object.prototype.hasOwnProperty.call(FLOAT_FORMATS, path[0])) return undefined;
  const format = FLOAT_FORMATS[path[0]];
  if (FORMAT_MAX.has(last)) return format.max;
  if (dialect?.conventions && Object.prototype.hasOwnProperty.call(dialect.conventions, last) && dialect.conventions[last] === 'subnormal') return format.subnormal;
  return undefined;
}

/**
 * True when a constant's spelling can only be the library's (`math.pi`,
 * `std::numbers::e`, `.pi`, `M_PI`, `CUDART_PI_F`), never a variable's.
 */
export function isLibrarySpelling(name: string, dialect?: Dialect): boolean {
  if (name.startsWith('.')) return true;
  const { path, last } = splitPath(name, dialect);
  return path.length > 0 || CONSTANT_PREFIXES.some((prefix) => last.startsWith(prefix) && last.length > prefix.length);
}

/**
 * The LaTeX for an identifier that names a mathematical constant, or
 * undefined for an ordinary variable.
 *
 * A bare name is a constant only in the forms no one uses for a variable:
 * `pi`/`PI`/`Pi`, `π`, `ℯ`, the infinities and NaN, and library-decorated
 * names (`M_PI_2`, `CUDART_PI_F`, `FRAC_PI_2`, `DBL_EPSILON`). A qualified
 * name (`math.e`, `Math.E`, `std::numbers::inv_pi`, `.pi`) is a constant
 * when its last segment reads by the grammar. Bare `e`, `E` and `i` are
 * variables: an error signal, an array, a current.
 *
 * `EPSILON` counts only in upper case: .NET's `double.Epsilon` is the
 * smallest subnormal, not the machine epsilon.
 */
export function constantLatex(name: string, dialect?: Dialect): string | undefined {
  // Where built-ins are spelled exactly, a constant is only a name the
  // language declares one, as written (`Pi`, `E`, `Infinity`).
  if (dialect?.exactNames) {
    return Object.prototype.hasOwnProperty.call(dialect.conventions ?? {}, name) && dialect.conventions![name] === 'constant' ? atom(name.toUpperCase()) : undefined;
  }
  // A spelling the language's library gives another meaning (SciPy's
  // `constants.e`, the elementary charge): a name.
  if (dialect?.conventions?.[name] === 'name') return undefined;
  if (name === 'π') return '\\pi';
  if (name === 'ℯ') return '\\mathrm{e}';
  if (name === '∞') return '\\infty';
  // Swift's implicit member `.pi` is qualified by the type it is read as.
  const { path, last } = splitPath(name.startsWith('.') ? name.slice(1) : name, dialect);
  if (!last || !/^[A-Za-z0-9_]+$/.test(last)) return undefined;
  if (isValueQualifier(path)) return undefined; // `p.phi` is a field, not the golden ratio
  const qualified = path.length > 0 || name.startsWith('.');
  const limit = formatLimit(path, last, dialect);
  if (limit) return limit;

  let body = last;
  let decorated = false;
  for (const prefix of CONSTANT_PREFIXES) {
    if (body.startsWith(prefix) && body.length > prefix.length) {
      body = body.slice(prefix.length);
      decorated = true;
      break;
    }
  }
  for (const suffix of CONSTANT_SUFFIXES) {
    if (body.endsWith(suffix) && body.length > suffix.length && (decorated || path.length > 0)) {
      body = body.slice(0, -suffix.length);
      break;
    }
  }
  // Case: all upper (`M_PI`, `LN_2`), all lower (`inv_sqrtpi`, `math.inf`),
  // or PascalCase when qualified (Go `math.Sqrt2`, C# `Math.Tau`).
  const upper = isUpper(body);
  const lower = isLower(body);
  const pascal = !upper && !lower && /^[A-Z][a-z0-9]*(?:[A-Z][a-z0-9]*)*$/.test(body);
  // A bare `pi` is π everywhere; a bare `inf` or `nan` only where the
  // language defines it (`declared` below): in C it is a variable.
  const plain = squash(body) === 'pi';
  // A bare name the language itself defines as a constant (JavaScript's
  // `Infinity`, C's `INFINITY`): one of its overrides.
  const declared = !qualified && !decorated && dialect?.conventions?.[last] === 'constant';
  if (!upper && !lower && !(pascal && (qualified || plain || declared))) return undefined;
  if (!upper && squash(body) === 'epsilon') return undefined;

  const tex = constantGrammar(body, !qualified && !decorated);
  if (!tex) return undefined;
  if (qualified || decorated) return tex;
  // Bare: only the unmistakable ones, and decorated grammar forms such as
  // Rust's imported `FRAC_PI_2` or `LN_2`.
  const key = squash(body);
  if (plain || declared) return tex;
  if (upper && (body.includes('_') || key === 'tau') && key !== 'e') return tex;
  return undefined;
}
