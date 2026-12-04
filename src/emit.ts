/**
 * AST -> LaTeX.
 *
 * One pass over the tree; every node is rendered exactly once. Each node
 * yields an {@link Emitted} pair of `{ tex, prec }`, and the parent decides
 * from `prec` whether the child's LaTeX needs parentheses. `prec` is always
 * the precedence the DRAWN notation binds at (see `ops.ts`), never the
 * source language's, so grouping is decided by how a reader of mathematics
 * reads the formula.
 *
 * Nothing here ever passes source text through to LaTeX unfiltered:
 * identifiers go through {@link latexIdent}, numbers through
 * {@link latexNumber}, and a generic callee through {@link calleeTex}. That is
 * the whole of the injection defence.
 */

import { stripDigitSeparators, stripNumericSuffix, syntaxError } from './lexer';
import { constantLatex, displayName, isLibrarySpelling, isMathNamespace, isMathWord, isValueQualifier, resolveName, splitPath, squash, type Resolved } from './names';
import { INFIX_NOTATION, P } from './ops';
import type { Dialect, Emitted, FuncSpec, NamedArg, Node, OpSpec } from './types';
import { canonical, distribution, isVariadic, notation } from './vocab';

// ---------------------------------------------------------------- identifiers

/**
 * Identifier spellings that map onto a LaTeX Greek command of the same name.
 * Lower case first, then the capitals that actually exist in LaTeX.
 */
export const GREEK_LETTERS = new Set<string>([
  'alpha', 'beta', 'gamma', 'delta', 'epsilon', 'varepsilon', 'zeta', 'eta', 'theta', 'vartheta',
  'iota', 'kappa', 'lambda', 'mu', 'nu', 'xi', 'rho', 'sigma', 'tau', 'upsilon',
  'phi', 'varphi', 'chi', 'psi', 'omega',
  'Gamma', 'Delta', 'Theta', 'Lambda', 'Xi', 'Sigma', 'Phi', 'Psi', 'Omega', 'Pi'
]);

/**
 * The non-ASCII letters a language can admit into an identifier, each with
 * the fixed LaTeX it stands for. Anything else outside ASCII is deleted by
 * {@link latexIdent}.
 */
const SYMBOL_LETTERS: ReadonlyMap<string, string> = new Map([
  ['α', '\\alpha'], ['β', '\\beta'], ['γ', '\\gamma'], ['δ', '\\delta'], ['ε', '\\varepsilon'],
  ['ζ', '\\zeta'], ['η', '\\eta'], ['θ', '\\theta'], ['ι', '\\iota'], ['κ', '\\kappa'],
  ['λ', '\\lambda'], ['μ', '\\mu'], ['ν', '\\nu'], ['ξ', '\\xi'], ['π', '\\pi'], ['ρ', '\\rho'],
  ['σ', '\\sigma'], ['ς', '\\varsigma'], ['τ', '\\tau'], ['υ', '\\upsilon'], ['φ', '\\varphi'],
  ['χ', '\\chi'], ['ψ', '\\psi'], ['ω', '\\omega'], ['Γ', '\\Gamma'], ['Δ', '\\Delta'],
  ['Θ', '\\Theta'], ['Λ', '\\Lambda'], ['Ξ', '\\Xi'], ['Π', '\\Pi'], ['Σ', '\\Sigma'],
  ['Φ', '\\Phi'], ['Ψ', '\\Psi'], ['Ω', '\\Omega'], ['∇', '\\nabla'], ['∂', '\\partial'],
  ['∞', '\\infty'], ['ℯ', 'e'], ['√', '\\surd'], ['′', "'"],
  ['₀', '_0'], ['₁', '_1'], ['₂', '_2'], ['₃', '_3'], ['₄', '_4'], ['₅', '_5'], ['₆', '_6'], ['₇', '_7'], ['₈', '_8'], ['₉', '_9'],
  // Superscript digits (Julia's `σ²`) and combining accents (`x̂`, and `ŷ` once decomposed).
  ['⁰', '^0'], ['¹', '^1'], ['²', '^2'], ['³', '^3'], ['⁴', '^4'], ['⁵', '^5'], ['⁶', '^6'], ['⁷', '^7'], ['⁸', '^8'], ['⁹', '^9'],
  ['\u0302', '\\hat'], ['\u0304', '\\bar'], ['\u0305', '\\bar'], ['\u0307', '\\dot'], ['\u0308', '\\ddot'], ['\u0303', '\\tilde'], ['\u20D7', '\\vec']
]);

/** The marks {@link SYMBOL_LETTERS} draws over the letter before them. */
const COMBINING_ACCENTS: ReadonlySet<string> = new Set(['\u0302', '\u0304', '\u0305', '\u0307', '\u0308', '\u0303', '\u20D7']);

/** True for a character {@link latexIdent} renders as a symbol, such as `Δ`. */
export const isSymbolLetter = (ch: string): boolean => SYMBOL_LETTERS.has(ch);

/** True when every character of a name can be drawn: ASCII name characters and the symbol letters. */
export function isDrawableName(name: string): boolean {
  name = name.normalize('NFD');
  for (let i = 0; i < name.length; i++) {
    // An accent or a superscript sits on something before it.
    if ((COMBINING_ACCENTS.has(name[i]) || SYMBOL_LETTERS.get(name[i])?.startsWith('^')) && (i === 0 || COMBINING_ACCENTS.has(name[i - 1]))) return false;
    // Superscript digits end a name: Julia's `a²b` is one name, not a² b.
    if (SYMBOL_LETTERS.get(name[i])?.startsWith('^') && i + 1 < name.length && !SYMBOL_LETTERS.get(name[i + 1])?.startsWith('^')) return false;
    // An accent over one letter only: `x̂`, `θ̂`, `x_ŷ`, not `ab̂`.
    if (COMBINING_ACCENTS.has(name[i]) && i >= 2 && name[i - 2] !== '_' && !SYMBOL_LETTERS.has(name[i - 2])) return false;
    const c = name.charCodeAt(i);
    if (c >= 128 && !SYMBOL_LETTERS.has(name[i])) return false;
  }
  return true;
}

function hasSymbol(name: string): boolean {
  name = name.normalize('NFD');
  for (let i = 0; i < name.length; i++) {
    if (name.charCodeAt(i) >= 128 && SYMBOL_LETTERS.has(name[i])) return true;
  }
  return false;
}

/**
 * {@link latexIdent} for a name that mixes symbols and ASCII, such as `Δx`,
 * `θ1` or Julia's `∇L`. Each symbol becomes its command; a run of digits or
 * a `_` run straight after a symbol is its subscript.
 */
function latexSymbolIdent(name: string): string {
  name = name.normalize('NFD');
  const parts: string[] = [];
  let afterSymbol = false;
  let i = 0;
  while (i < name.length) {
    const symbol = SYMBOL_LETTERS.get(name[i]);
    if (symbol) {
      if (COMBINING_ACCENTS.has(name[i]) && parts.length > 0) {
        // Over one letter (see isDrawableName): `x̂` is \hat{x}.
        parts[parts.length - 1] = `${symbol}{${parts[parts.length - 1]}}`;
        i++;
        continue;
      }
      if (symbol.startsWith('^') && parts.length > 0) {
        // The name ends here (see isDrawableName); a power of it is
        // parenthesised by its precedence (see emitNameAs).
        let digits = symbol.slice(1);
        while (i + 1 < name.length && SYMBOL_LETTERS.get(name[i + 1])?.startsWith('^')) digits += SYMBOL_LETTERS.get(name[++i])!.slice(1);
        parts[parts.length - 1] = `{${parts[parts.length - 1]}}^{${digits}}`;
        afterSymbol = false;
        i++;
        continue;
      }
      if (symbol.startsWith('_') && parts.length > 0) parts[parts.length - 1] = `{${parts[parts.length - 1]}}${symbol}`;
      else if (symbol === "'" && parts.length > 0) parts[parts.length - 1] += "'";
      else if (!symbol.startsWith('_') && symbol !== "'") parts.push(symbol);
      afterSymbol = !symbol.startsWith('_');
      i++;
      continue;
    }
    let j = i;
    while (j < name.length && !SYMBOL_LETTERS.has(name[j])) j++;
    const run = name.slice(i, j);
    i = j;
    const sub = run.startsWith('_') ? run.slice(1) : /^[0-9]+$/.test(run) ? run : undefined;
    if (afterSymbol && sub) {
      parts[parts.length - 1] += `_{${latexIdent(sub)}}`;
    } else {
      const tex = latexIdent(run);
      if (tex !== '\\square') parts.push(tex);
    }
    afterSymbol = false;
  }
  return parts.join(' ') || '\\square';
}

/** Accents a name may carry as a `_hat` part or a camel-case `Hat` suffix. */
const ACCENTS: Readonly<Record<string, string>> = {
  hat: '\\hat',
  bar: '\\bar',
  dot: '\\dot',
  ddot: '\\ddot',
  vec: '\\vec',
  tilde: '\\tilde'
};

/** An accent word, matched case-insensitively. */
function accentOf(word: string): string | undefined {
  const key = word.toLowerCase();
  return Object.prototype.hasOwnProperty.call(ACCENTS, key) ? ACCENTS[key] : undefined;
}

/** True when `tex` is one letter, or one Greek command: something an accent fits over. */
const isSingleSymbol = (tex: string): boolean => /^(?:[A-Za-z]|\\[A-Za-z]+)$/.test(tex);

/**
 * Render an identifier as LaTeX, by rule.
 *
 *  - Every character outside `[A-Za-z0-9_]` (and the symbol letters) is
 *    deleted first: that single step is what keeps a backslash or brace in
 *    the source from reaching TeX.
 *  - An all-capitals name of several words (`MAX_SAFE_INTEGER`) is one
 *    word: its `_` are word breaks, not subscripts.
 *  - `x_hat`, `x_bar`, `x_dot`, `x_vec`, `x_tilde` and the camel-case
 *    `xHat`, `thetaDot` put the accent over the base.
 *  - Any other interior `_` makes the rest a subscript: `e_prev`, `V_rms`.
 *  - A Greek name becomes its letter; a trailing digit run is a subscript
 *    (`x1`, `theta0`); one letter is set bare and a longer name upright-free
 *    italic as one word (`\mathit{dt}`).
 */
export function latexIdent(name: string): string {
  if (hasSymbol(name)) return latexSymbolIdent(name);
  const cleaned = name.replace(/[^A-Za-z0-9_]/g, '');
  if (!cleaned) return '\\square';

  const words = cleaned.split('_').filter((w) => w.length > 0);
  if (words.length >= 2 && cleaned === cleaned.toUpperCase() && words.filter((w) => /[A-Z]{2,}/.test(w)).length >= 2) {
    return `\\mathit{${words.join('\\_')}}`;
  }

  const underscore = cleaned.indexOf('_');
  if (underscore > 0 && underscore < cleaned.length - 1) {
    const baseName = cleaned.slice(0, underscore);
    const rest = cleaned.slice(underscore + 1);
    const base = latexIdent(baseName);
    const accent = accentOf(rest);
    if (accent && isSingleSymbol(base)) return `${accent}{${base}}`;
    return `${base.includes('_') ? `{${base}}` : base}_{${latexIdent(rest)}}`;
  }

  const bare = cleaned.replace(/_/g, '');
  if (!bare) return '\\square';
  if (GREEK_LETTERS.has(bare)) return `\\${bare}`;

  // Camel-case accent: `yHat`, `thetaDot`, `xBar`.
  const camel = /^([a-z]+|[A-Z])(Hat|Bar|Dot|Ddot|Vec|Tilde)$/.exec(bare);
  if (camel) {
    const base = latexIdent(camel[1]);
    if (isSingleSymbol(base)) return `${ACCENTS[camel[2].toLowerCase()]}{${base}}`;
  }

  const trailingDigits = /^([A-Za-z]+)([0-9]+)$/.exec(bare);
  return trailingDigits
    ? `${latexIdent(trailingDigits[1])}_{${trailingDigits[2]}}`
    : bare.length === 1
      ? bare
      : `\\mathit{${bare}}`;
}

/**
 * The name of a function drawn by the generic rule. One letter, a Greek name
 * or a letter with digits is set as a mathematical function name (`f`,
 * `\phi`, `g_{2}`); anything longer is an upright operator name with its
 * `_` kept: `\operatorname{kalman\_gain}`.
 */
export function calleeTex(name: string): string {
  // A name with a letter that has no glyph here would be drawn cut short.
  if (!isDrawableName(name)) return '';
  if (hasSymbol(name)) return symbolCallee(name);
  const cleaned = (name.includes('.') ? name.replace(/^@/, '') : displayName(name)).replace(/[^A-Za-z0-9_.]/g, '');
  if (!cleaned) return '';
  if (/^[A-Za-z][0-9]*$/.test(cleaned) || GREEK_LETTERS.has(cleaned)) return latexIdent(cleaned);
  return `\\operatorname{${cleaned.replace(/_/g, '\\_')}}`;
}

/**
 * The callee drawn for a name with a symbol letter: one letter, ASCII or
 * Greek, with digits, subscript digits or primes after it (`λ`, `Δ`, `f₁`,
 * `ψ2`), drawn as that letter. Anything else, including a constant's sign
 * (`π`, `∞`, `ℯ`), has no callee to draw: `''`, and the call is not drawn.
 */
function symbolCallee(name: string): string {
  const first = name[0];
  const lead = SYMBOL_LETTERS.get(first);
  const letter = (first >= 'a' && first <= 'z') || (first >= 'A' && first <= 'Z') || (lead !== undefined && lead !== '\\pi' && GREEK_LETTERS.has(lead.slice(1)));
  if (!letter) return '';
  for (let i = 1; i < name.length; i++) {
    const c = name[i];
    const symbol = SYMBOL_LETTERS.get(c);
    if (!((c >= '0' && c <= '9') || (symbol !== undefined && (symbol[0] === '_' || symbol === "'")))) return '';
  }
  return latexIdent(name);
}

/**
 * A literal's digits: its kind parameter cut off where `_` opens one
 * (Fortran's `7_8`, `1.0_dp`), then its digit separators removed (`1_000`).
 */
function literalDigits(text: string, dialect?: Dialect): string {
  const kind = dialect?.numSuffix.includes('_*') ? text.indexOf('_') : -1;
  return stripDigitSeparators(kind > 0 ? text.slice(0, kind) : text);
}

/**
 * Render a numeric literal as LaTeX.
 *
 * Digit separators and type suffixes go, an imaginary suffix becomes `i`
 * (`2im` is `2\,i`, `1j` is `i`), a Fortran kind (`1.0_dp`) and exponent
 * letter (`1.5D-3`) are read as such, and `1.5e-3` becomes
 * `1.5 \times 10^{-3}`. An input that sanitises away to nothing renders as `0`.
 */
export function latexNumber(text: string, dialect?: Dialect): string {
  let stripped = literalDigits(text, dialect);
  let imaginary = false;
  if (dialect) {
    const imag = (dialect.imagSuffix ?? []).filter((s) => stripped.endsWith(s)).sort((a, b) => b.length - a.length)[0];
    if (imag && /[0-9.]$/.test(stripped.slice(0, -imag.length))) {
      stripped = stripped.slice(0, -imag.length);
      imaginary = true;
    } else {
      const suffix = dialect.numSuffix.filter((s) => s !== '_*' && stripped.endsWith(s)).sort((a, b) => b.length - a.length)[0];
      if (suffix && /[0-9.]$/.test(stripped.slice(0, -suffix.length))) stripped = stripped.slice(0, -suffix.length);
    }
    // Wolfram's `1.5*^-3` is 1.5e-3.
    if (dialect.starExponent) stripped = stripped.split('*^').join('e');
    const exp = `eE${dialect.expLetters ?? ''}`;
    const m = new RegExp(`^([0-9.]+)[${exp}]([+-]?[0-9]+)$`).exec(stripped);
    if (m) stripped = `${m[1]}e${m[2]}`;
  } else {
    stripped = stripNumericSuffix(stripped);
  }
  const scientific = /^([0-9.]+)[eE]([+-]?[0-9]+)$/.exec(stripped);
  let tex = scientific
    ? Number(scientific[2]) === 0
      ? scientific[1]
      : `${scientific[1]} \\times 10^{${scientific[2].replace(/^\+/, '')}}`
    : stripped.replace(/[^0-9.]/g, '') || '0';
  if (imaginary) tex = tex === '1' ? 'i' : `${tex}\\,i`;
  return tex;
}

// ---------------------------------------------------------------- grouping

/** Wrap `tex` in scaling parentheses. */
export const paren = (tex: string): string => `\\left(${tex}\\right)`;

/** A child's LaTeX, parenthesized unless it is atomic (`prec === 100`). */
export const atomOrParen = (child: Emitted): string => (child.prec < 100 ? paren(child.tex) : child.tex);

/** A child as the operand after a minus sign needs it. */
export const termOrParen = (child: Emitted): string =>
  child.prec <= P.ADD || child.tex.startsWith('-') || child.tex.startsWith('+') ? paren(child.tex) : child.tex;

/** A child as the operand of a loosely set operator such as `\bmod`. */
export const unitOrParen = (child: Emitted): string =>
  child.prec === 100 || child.prec === P.POW || child.delimited ? child.tex : paren(child.tex);

/** A trailing placeholder: the template's last child. */
const TRAILING_PLACEHOLDER = /#(?:\((\d+)\)|\[(\d+)\]|<(\d+)>|\{(\d+)\}|(\d))$/;

function trailingChild(template: string): { child: number; form: number } | undefined {
  const m = TRAILING_PLACEHOLDER.exec(template);
  if (!m) return undefined;
  const group = [1, 2, 3, 4, 5].find((g) => m[g] !== undefined) ?? 5;
  return { child: Number(m[group]) - 1, form: group % 5 };
}

function openForm(template: string, children: Emitted[], forms: string[][]): string | undefined {
  const tail = trailingChild(template);
  if (!tail) return undefined;
  const child = children[tail.child];
  if (child?.open === undefined || forms[tail.form][tail.child] !== child.tex) return undefined;
  const open = child.open;
  const [raw, parened, prec, term, unit] = forms.map((form) =>
    form.map((text, j) => (j === tail.child && text === child.tex ? open : text))
  );
  return applyTemplate(template, raw, parened, prec, term, unit);
}

/**
 * Expand a template against five pre-rendered forms of the children (raw,
 * atom-guarded, precedence-guarded, term-guarded, unit-guarded). An index
 * that names a child which was not supplied expands to the empty string.
 */
export function applyTemplate(
  template: string,
  raw: string[],
  parenForm: string[],
  prec: string[],
  term: string[],
  unit: string[]
): string {
  let out = '';
  for (let i = 0; i < template.length; i++) {
    if (template[i] !== '#') {
      out += template[i];
      continue;
    }
    const marker = template[i + 1];
    const closer = marker === '(' ? ')' : marker === '[' ? ']' : marker === '<' ? '>' : marker === '{' ? '}' : '';
    if (closer) {
      const close = template.indexOf(closer, i);
      const index = Number(template.slice(i + 2, close)) - 1;
      const form = marker === '(' ? parenForm : marker === '[' ? prec : marker === '<' ? term : unit;
      out += form[index] ?? '';
      i = close;
    } else {
      out += raw[Number(marker) - 1] ?? '';
      i++;
    }
  }
  return out;
}

// ---------------------------------------------------------------- names

/** True when a qualifier names a type, module or class rather than a value. */
function isNamespacePath(path: string[], sep: string, dialect: Dialect): boolean {
  if (sep === '::') return true;
  // A built-in type's static member: `double.Epsilon`, `f64.MAX`.
  if (path.length === 1 && castOf(path[0], dialect)) return true;
  // A root may be a dotted path (`scipy.constants`): its segments lead the path.
  if (dialect.namespaceRoots?.some((root) => isLeadingPath(root, path))) return true;
  if (dialect.dotIsValue) return false;
  // One letter is a variable whatever its case: `K.T`, `A.T`, `p.x`, and
  // so is a chain from one: `A.T.T`, `A.real.T`.
  if (path[0]?.length === 1) return false;
  return /^[A-Z]/.test(path[0] ?? '');
}

/** True when the `.`-separated segments of `root` are the first segments of `path`. */
function isLeadingPath(root: string, path: string[]): boolean {
  const parts = root.split('.');
  return parts.length <= path.length && parts.every((p, i) => p === path[i]);
}

/** The separator a qualified name was written with, at its last split. */
function lastSeparator(name: string, dialect: Dialect): string {
  let best = '';
  let at = -1;
  for (const sep of dialect.member) {
    const i = name.lastIndexOf(sep);
    if (i > at) {
      at = i;
      best = sep;
    }
  }
  return best;
}

// ------------------------------------------------- what a statement draws

/** The key a name is recorded under: the name as the language identifies it. */
/** A name as the language compares names: folded to lower case where case is ignored (`PI` is `pi` in Fortran). */
export const foldCase = (name: string, dialect: Dialect): string => (dialect.caseInsensitive && !dialect.caseSensitiveNames ? name.toLowerCase() : name);

const nameKey = (name: string, dialect: Dialect): string => `v:${foldCase(name, dialect)}`;

/** Record that `key` was drawn as `tex`, when the statement is keeping count. */
export function noteDrawn(dialect: Dialect, key: string, tex: string): void {
  dialect.drawn?.push([key, tex]);
}

/**
 * A name spelled out as written, through the same filter as
 * {@link latexIdent}: ASCII letters and digits kept, `_` and member
 * separators escaped, every other character deleted. A name with a symbol
 * letter (`α`, `x₀`) is already spelled out by {@link latexIdent}.
 */
export function literalIdent(name: string): string {
  if (hasSymbol(name)) return latexIdent(name);
  let out = '';
  for (let i = 0; i < name.length; i++) {
    const c = name[i];
    if ((c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9')) out += c;
    else if (c === '_') out += '\\_';
    else if (c === '.') out += '.';
    else if (c === ':') out += '{:}';
    else if (c === '%') out += '\\%';
    else if (c === '$') out += '\\$';
    else if (c === '-' && name[i + 1] === '>') {
      out += '{\\to}';
      i++;
    }
  }
  if (!out) return '\\square';
  return out.length === 1 ? out : `\\mathit{${out}}`;
}

/** The imaginary unit: `i`, or `\sqrt{-1}` where a variable named i is also drawn. */
/**
 * The imaginary unit and Euler's number, upright as constants are in ISO
 * 80000-2, so that a variable named i or e (italic) never looks like them.
 */
const IMAGINARY_UNIT = '\\mathrm{i}';
const EULER = '\\mathrm{e}';

function imaginaryUnit(dialect: Dialect): Emitted {
  if (dialect.literal?.has('k:i')) return { tex: '\\sqrt{-1}', prec: 100 };
  noteDrawn(dialect, 'k:i', IMAGINARY_UNIT);
  return { tex: IMAGINARY_UNIT, prec: 100 };
}

/** A plain identifier (a label, a parameter), recorded and spelled out when it must be. */
export function identTex(name: string, dialect: Dialect): string {
  const key = nameKey(name, dialect);
  const tex = dialect.literal?.has(key) ? literalIdent(name) : latexIdent(name);
  noteDrawn(dialect, key, tex);
  return tex;
}

/**
 * Render a (possibly qualified) name that is not being called. A name the
 * statement assigns to, or `asVariable` (an indexed array), is never a
 * constant.
 */
function emitName(name: string, dialect: Dialect, asVariable = false): Emitted {
  // A name with a letter that has no glyph here (`café`) would be drawn cut
  // short, as another name. Nothing is drawn instead.
  if (!isDrawableName(name)) throw syntaxError('undrawable name');
  const variable = asVariable || dialect.variables?.has(foldCase(name, dialect)) === true;
  if (!variable && dialect.imagNames?.includes(name)) return imaginaryUnit(dialect);
  if (!variable && dialect.unclearNames?.includes(name)) throw syntaxError('a name whose meaning depends on the implementation');
  const constant = variable ? undefined : constantLatex(name, dialect);
  // `sc.epsilon_0`: a physical constant's spelling under a module alias the
  // line does not show, the constant or a field named so.
  if (!variable && !constant && dialect.namespaceRoots?.length) {
    const { path, last } = splitPath(name, dialect);
    if (path.length === 1 && path[0].length > 1 && SCIPY_GREEK_CONSTANTS.has(last) && !isNamespacePath(path, lastSeparator(name, dialect), dialect)) {
      throw syntaxError('a constant under an unknown module');
    }
  }
  // A library's spelling is the constant itself, recorded by its value, so
  // `np.pi` and `math.pi` are one thing; a bare `pi` may be a variable.
  const key = constant && isLibrarySpelling(name, dialect) ? `k:${constant}` : nameKey(name, dialect);
  if (constant && dialect.literal?.has(key)) {
    // The constant e beside a variable of the same look is `\exp(1)`; any
    // other bare spelling that may be a variable is spelled out as written.
    if (constant === EULER) return { tex: '\\exp\\left(1\\right)', prec: 100, euler: true };
    if (key.startsWith('v:')) {
      const tex = literalIdent(name);
      noteDrawn(dialect, key, tex);
      return { tex, prec: 100 };
    }
  }
  if (constant) {
    noteDrawn(dialect, key, constant);
    // A constant written as a product (a format's largest value) binds as one.
    const prec = constant.startsWith('-') ? P.PREFIX : constant.includes('\\cdot') ? P.MUL : 100;
    return { tex: constant, prec, delimited: constant.startsWith('\\frac') };
  }
  const { path, last } = splitPath(name, dialect);
  const recvSep = path.length ? lastSeparator(name, dialect) : '';
  const recv = path.join(recvSep);
  if (path.length > 0 && !isNamespacePath(path, recvSep, dialect)) {
    // A parenless member that is a conversion (`a.toDouble`) or a notation
    // (`x.abs`, `xs.sum`, `a.T`) is an expression of its receiver, not a name.
    const conversion = castOf(last, dialect);
    if (conversion) return emitCast(conversion, emitName(recv, dialect));
    const prop = propertyOf(last, dialect);
    if (prop) return emitCall(prop, [emitName(recv, dialect)], dialect);
  }
  if (dialect.literal?.has(key)) {
    const tex = literalIdent(name);
    noteDrawn(dialect, key, tex);
    return { tex, prec: 100 };
  }
  const out = emitNameAs(name, path, last, recv, recvSep, dialect);
  noteDrawn(dialect, key, out.tex);
  return out;
}

function emitNameAs(name: string, path: string[], last: string, recv: string, recvSep: string, dialect: Dialect): Emitted {
  if (path.length === 0) {
    const tex = latexIdent(name);
    // `σ²` drawn {σ}^{2}: a power of it needs parentheses, (σ²)³.
    return { tex, prec: tex.includes('}^{') ? 99 : 100 };
  }
  if (!isNamespacePath(path, recvSep, dialect)) {
    // Field access keeps its object: `blockIdx.x` is blockIdx with x below.
    // An object with a field is a variable: Octave's `e.Line` is no constant.
    const base = emitName(recv, dialect, !recv.includes('.') && !recv.includes(':'));
    const baseTex = base.prec < 100 ? paren(base.tex) : base.tex.includes('_') || base.tex.includes('^') ? `{${base.tex}}` : base.tex;
    return { tex: `${baseTex}_{${latexIdent(last)}}`, prec: 100 };
  }
  // An integer type's member whose value is not known (`Integer.MAX_VALUE`,
  // `Int.max`): the bare member would lose the type, and `+ 1` past it wraps.
  if (path.length === 1 && (castOf(path[0], dialect) === 'int' || INTEGER_CLASSES.has(path[0]))) throw syntaxError('an integer type member whose value is not known');
  // A static member of a class or a namespace: the member alone.
  return { tex: latexIdent(last), prec: 100 };
}

/** Spellings that are a reduction or an operator called without parentheses, and otherwise a field. */
const PARENLESS_OPERATORS: ReadonlySet<string> = new Set(['sum', 'prod', 'abs']);

/**
 * The notation a parenless member is (`a.T`, Kotlin's `x.absoluteValue`).
 * `obj.sum` and `p.abs` are fields named so, except where a parenless
 * member may be a method call (Scala's `xs.sum`).
 */
function propertyOf(name: string, dialect: Dialect): ReturnType<typeof resolveName> {
  if (!dialect.parenlessCalls && PARENLESS_OPERATORS.has(name.toLowerCase())) return undefined;
  // NumPy's and torch's `A.T`, `A.mT` and `A.mH`, in Python only and as
  // spelled; `obj.t` and JavaScript's `obj.T` are fields. `A.H` is the
  // adjoint of a torch tensor or a NumPy matrix, and anyone's field `H`.
  const transpose = Object.prototype.hasOwnProperty.call(ARRAY_TRANSPOSES, name) ? ARRAY_TRANSPOSES[name] : undefined;
  if (dialect.arrayTransposes && transpose === 'refuse') throw syntaxError('a field or the adjoint');
  if (dialect.arrayTransposes && transpose) return resolveName(transpose, 1, 'free', dialect);
  if (canonical(name.toLowerCase()) === 't') return undefined;
  return resolveName(name, 1, 'property', dialect);
}

/** Python's array transposes, by spelling. */
const ARRAY_TRANSPOSES: Readonly<Record<string, string>> = { T: 'transpose', mT: 'transpose', mH: 'adjoint', H: 'refuse' };

/** Calls that return a factorization of a matrix, not the matrix: Julia's `qr(A)`, MATLAB's `decomposition(A)`. */
const FACTORIZATIONS: ReadonlySet<string> = new Set(['qr', 'lu', 'cholesky', 'ldlt', 'svd', 'eigen', 'schur', 'hessenberg', 'lq', 'bunchkaufman', 'factorize', 'decomposition']);

/** True for a call that returns a factorization, possibly bracketed. */
function isFactorization(node: Node, dialect: Dialect): boolean {
  if (node.t === 'group') return isFactorization(node.inner, dialect);
  if (node.t === 'call') return FACTORIZATIONS.has(splitPath(node.name, dialect).last.toLowerCase());
  if (node.t === 'method') return FACTORIZATIONS.has(node.name.toLowerCase());
  return false;
}

/**
 * The language inside a subscript. A subscript is a number: in a shading
 * language, a product there is one of numbers.
 */
export function subscriptDialect(dialect: Dialect): Dialect {
  let within = dialect.infix['*']?.sem === 'vmul' && !dialect.scalarResult ? { ...dialect, scalarResult: true } : dialect;
  return within;
}

/** Shader functions that take vectors and return a number. */
const VECTOR_REDUCERS: ReadonlySet<string> = new Set(['length', 'distance', 'dot', 'determinant', 'any', 'all']);

/** Integer types spelled as classes: Java's `Integer`, Swift's and Kotlin's `Int`, .NET's `Int32`. */
const INTEGER_CLASSES: ReadonlySet<string> = new Set(['Integer', 'Long', 'Short', 'Byte', 'Int', 'UInt', 'Int8', 'Int16', 'Int32', 'Int64', 'UInt8', 'UInt16', 'UInt32', 'UInt64', 'BigInteger']);

/** The conversion a name performs, if it is one of the language's numeric types. */
function castOf(name: string, dialect: Dialect): 'float' | 'int' | undefined {
  if (dialect.floatTypes?.includes(name)) return 'float';
  if (dialect.intTypes?.includes(name)) return 'int';
  return undefined;
}

/**
 * Throw for a conversion to a float of a quotient whose operands the line
 * does not show to be floats, where integer division truncates: Go's
 * `float64(n / 2)`, Kotlin's `(n / 2).toDouble()` and Java's
 * `(double)(a / b)` divide first, perhaps as integers, then convert.
 */
function castOfQuotient(to: 'float' | 'int', arg: Node, dialect: Dialect): void {
  // Where integer division truncates, or rounds as the language does not say (GLSL, HLSL, WGSL).
  if (to === 'float' && (truncatesIntegers(dialect) || dialect.unstatedQuotient === true) && holdsBareQuotient(arg, dialect)) {
    throw syntaxError('a conversion of a quotient that may be of integers');
  }
}

/** True for a float literal, or a value converted to a float. */
function isFloatSide(node: Node, dialect: Dialect): boolean {
  if (node.t === 'group') return isFloatSide(node.inner, dialect);
  if (node.t === 'cast') return node.to === 'float';
  return hasFloatOperand(node, dialect);
}

/** True when a value holds a division neither side of which is shown to be a float. */
function holdsBareQuotient(node: Node, dialect: Dialect): boolean {
  switch (node.t) {
    case 'group':
      return holdsBareQuotient(node.inner, dialect);
    case 'unary':
      return holdsBareQuotient(node.arg, dialect);
    case 'binary': {
      if (infixSpec(node.op, dialect)?.sem === 'div' && !isFloatSide(node.l, dialect) && !isFloatSide(node.r, dialect)) return true;
      return holdsBareQuotient(node.l, dialect) || holdsBareQuotient(node.r, dialect);
    }
    default:
      return false;
  }
}

function emitCast(to: 'float' | 'int', arg: Emitted): Emitted {
  return to === 'float' ? arg : { tex: `\\operatorname{trunc}\\left(${arg.tex}\\right)`, prec: 100 };
}

// ---------------------------------------------------------------- calls

/** Keyword arguments that only restate an argument position. */
const POSITIONAL_KEYWORDS: ReadonlySet<string> = new Set(['base', 'ord', 'p', 'dividingBy', 'x', 'y']);
/** Keyword arguments that carry no mathematics (a kind, a dtype). An axis or a dimension does: `np.sum(x, axis=0)` is a sum per column. */
const NEUTRAL_KEYWORDS: ReadonlySet<string> = new Set(['kind', 'keepdims', 'dtype', 'out']);

/** Every argument of a call as the vocabulary sees it, or undefined if a keyword changes its meaning. */
function vocabularyArgs(args: Node[], named: NamedArg[] | undefined): Node[] | undefined {
  const out = [...args];
  for (const kw of named ?? []) {
    if (POSITIONAL_KEYWORDS.has(kw.name)) out.push(kw.value);
    else if (!NEUTRAL_KEYWORDS.has(kw.name)) return undefined;
  }
  return out;
}

/** Leading arguments that are type names (Zig `std.math.pow(f64, x, 2)`, `@mulAdd(f64, a, b, c)`). */
function dropTypeArgs(args: Node[], dialect: Dialect): Node[] {
  let i = 0;
  while (dialect.typeArgsFirst && i < args.length - 1 && args[i].t === 'name' && castOf((args[i] as { v: string }).v, dialect)) i++;
  return i ? args.slice(i) : args;
}

/**
 * Record the constants a template draws, e (`e^{x}`), i (`cis`,
 * `complex`) and the width n of a wrapping operation, so that a variable
 * of the same look on the statement is found; where one is, spell e and i
 * `\exp(x)` and `\sqrt{-1}` (a variable n beside the width is not drawn).
 */
function templateConstants(latex: string, dialect: Dialect): string {
  let out = latex;
  if (out.includes('2^{n}')) noteDrawn(dialect, 'k:n', 'n');
  if (out.includes(`{${IMAGINARY_UNIT} `) || out.includes(` ${IMAGINARY_UNIT}\\,`)) {
    if (dialect.literal?.has('k:i')) out = out.split(`{${IMAGINARY_UNIT} `).join('{\\sqrt{-1}\\, ').split(` ${IMAGINARY_UNIT}\\,`).join(' \\sqrt{-1}\\,');
    else noteDrawn(dialect, 'k:i', IMAGINARY_UNIT);
  }
  const at = out.indexOf(`${EULER}^{`);
  if (at >= 0 && (at === 0 || out[at - 1] === ',')) {
    if (!dialect.literal?.has('k:e')) {
      noteDrawn(dialect, 'k:e', EULER);
      return out;
    }
    const open = at + EULER.length + 1;
    let depth = 0;
    let end = open;
    for (; end < out.length; end++) {
      if (out[end] === '{') depth++;
      else if (out[end] === '}' && --depth === 0) break;
    }
    out = `${out.slice(0, at)}\\exp\\left(${out.slice(open + 1, end)}\\right)${out.slice(end + 1)}`;
  }
  return out;
}

/** Render a call from a resolved notation. */
export function emitCall(resolved: Resolved | { spec: FuncSpec }, args: Emitted[], dialect?: Dialect): Emitted {
  let { latex } = resolved.spec;
  if (latex === '#(1)^{#2}' && args[0]?.euler && args.length === 2) return { tex: `\\exp\\left(${args[1].tex}\\right)`, prec: 100 };
  if (dialect) latex = templateConstants(latex, dialect);
  const last = trailingChild(latex)?.child;
  const raw = args.map((arg) => arg.tex);
  const guarded = args.map((arg, i) =>
    arg.prec < 100 ? paren(arg.tex) : i !== last && arg.open !== undefined ? arg.open : arg.tex
  );
  const forms = [raw, guarded, guarded, args.map(termOrParen), args.map(unitOrParen)];
  const tex = applyTemplate(latex, forms[0], forms[1], forms[2], forms[3], forms[4]);
  return {
    tex,
    prec: resolved.spec.prec ?? 100,
    open: resolved.spec.open ? paren(tex) : openForm(latex, args, forms),
    delimited: latex.startsWith('\\frac') || latex.startsWith('\\left\\lfloor')
  };
}

/** The generic rule: `\operatorname{name}(args)`, every argument kept. */
function emitGeneric(nameTex: string, args: Emitted[], named: Array<{ name: string; value: Emitted }>): Emitted {
  const parts = args.map((a) => a.tex);
  for (const kw of named) parts.push(`${latexIdent(kw.name)}=${kw.value.tex}`);
  return { tex: `${nameTex}\\left(${parts.join(',\\;')}\\right)`, prec: 100 };
}

/**
 * True for an argument that reads as an array index: an integer literal,
 * a conventional index name (`i`, `j`, `k`, `n`, `k1`, `idx`, `row`,
 * `col`, `end`) or a sum or difference of those (`i - 1`, `k + 1`).
 */
function isIndexLike(node: Node): boolean {
  if (node.t === 'num') return /^[0-9]+$/.test(node.v);
  if (node.t === 'name') return /^(?:[ijklmn][0-9]?|ii|jj|kk|idx|row|col|end)$/.test(node.v);
  if (node.t === 'binary') return (node.op === '+' || node.op === '-') && isIndexLike(node.l) && isIndexLike(node.r);
  if (node.t === 'group') return isIndexLike(node.inner);
  return false;
}

/** The number of arguments the vocabulary sees: type arguments dropped, positional keywords counted. */
function callArity(args: Node[], named: NamedArg[] | undefined, dialect: Dialect): number {
  const typed = dropTypeArgs(args, dialect);
  return (vocabularyArgs(typed, named) ?? typed).length;
}

/** The type a `T::new(...)` constructor builds, or the name unchanged. */
function constructorName(name: string): string {
  return name.endsWith('::new') ? name.slice(0, -5) : name;
}

/**
 * A call drawn by its name alone, `\operatorname{name}(args)`, whatever the
 * vocabulary knows of it: for a call that hands back several values, which
 * no notation draws. A namespace (`math.`) is dropped; `undefined` for a call
 * on a value, or one passed a string, a lambda or a braced list.
 */
export function namedCallTex(node: Node, dialect: Dialect): string | undefined {
  if (node.t !== 'call' || !node.name || node.spread || node.named?.length) return undefined;
  if (node.args.some((a) => a.t === 'str' || a.t === 'lambda')) return undefined;
  const { path, last } = splitPath(constructorName(node.name), dialect);
  // Only a function of a namespace (`math.Lgamma`, `std::frexp`), never a method on a value.
  const namespace = isNamespacePath(path, lastSeparator(node.name, dialect), dialect) || (!dialect.dotIsValue && isMathNamespace(path));
  if (path.length && !namespace) return undefined;
  const head = genericCallee(last);
  if (!head || castOf(last, dialect)) return undefined;
  return emitGeneric(head, dropTypeArgs(node.args, dialect).map((a) => emitNode(a, dialect)), []).tex;
}

/** True when a call passes a string literal. */
function passesString(args: Node[], named: NamedArg[] | undefined): boolean {
  return args.some((a) => a.t === 'str') || (named ?? []).some((kw) => kw.value.t === 'str');
}

/**
 * Throw unless a notation's arguments are all its operands or labels: every
 * string sits where the notation reads a label (`norm(A, 'fro')`), for
 * elsewhere it would be an operand, `\log_{\text{“items”}}` for
 * `console.log(total, "items")`; and no argument is a lambda, which makes
 * the call a selector or a comparator (`xs.Max(x => x * 2)` is the largest
 * f(x) over xs, not the max of xs and a function).
 * `offset` is 1 when the receiver is argument one.
 */
function notationArgs(spec: FuncSpec, args: Node[], offset: number, dialect: Dialect): void {
  args.forEach((a, i) => {
    if (a.t === 'str' && spec.textArg !== i + 1 + offset) throw syntaxError('string');
    if (a.t === 'lambda') throw syntaxError('lambda passed to a notation');
    // A label is written as one: `norm(x, 2)`, `norm(A, 'fro')`,
    // `norm(v, Inf)`. A name or an expression there may be anything:
    // `norm(mu, sigma)` is SciPy's normal distribution, `cv2.norm(a, b)`
    // the distance between a and b.
    if (spec.textArg === i + 1 + offset && !isLabel(a)) throw syntaxError('a label that is not written as one');
    if (spec.positiveArg === i + 1 + offset && !isPositive(a, dialect)) throw syntaxError('a divisor not written as a positive number');
  });
  if (spec.unsignedOnly && !dialect.unsignedResult) throw syntaxError('wrapping arithmetic on a type not shown to be unsigned');
}

/** Shading functions whose value is always a number: `dot`, `length`, `distance`, `determinant`. */
const SCALAR_CALLS: ReadonlySet<string> = new Set(['dot', 'length', 'distance', 'determinant']);

/**
 * True for a value the line shows to be a number, never a vector: a
 * literal, a constant (`M_PI_F`), a conversion to a number type (`f32(k)`,
 * `float(i)`), `dot`, `length`, `distance` or `determinant`, and arithmetic
 * of those.
 */
function isScalarValue(node: Node, dialect: Dialect): boolean {
  switch (node.t) {
    case 'num':
      return true;
    case 'name':
      return constantLatex(node.v, dialect) !== undefined || dialect.scalarNames?.has(node.v) === true;
    case 'group':
      return isScalarValue(node.inner, dialect);
    case 'unary':
      return isScalarValue(node.arg, dialect);
    case 'cast':
      return true;
    case 'call': {
      const last = splitPath(node.name, dialect).last;
      return SCALAR_CALLS.has(last) || (node.args.length === 1 && [...(dialect.floatTypes ?? []), ...(dialect.intTypes ?? [])].includes(last));
    }
    case 'binary': {
      const sem = dialect.infix[node.op]?.sem;
      return (sem === 'add' || sem === 'sub' || sem === 'vmul' || sem === 'mul' || sem === 'div' || sem === 'irem') && isScalarValue(node.l, dialect) && isScalarValue(node.r, dialect);
    }
    default:
      return false;
  }
}

/** True for a value written with a leading minus: `-7`, `-(a + b)`. */
function isWrittenNegative(node: Node, dialect: Dialect): boolean {
  if (node.t === 'group') return isWrittenNegative(node.inner, dialect);
  if (node.t === 'unary') return dialect.prefix[node.op]?.sem === 'neg';
  if (node.t === 'num') return node.v.startsWith('-');
  return false;
}

/** True for a name an implicit type makes an integer: one beginning with I to N. */
function isImplicitInteger(node: Node, dialect: Dialect): boolean {
  if (node.t !== 'name' || constantLatex(node.v, dialect) !== undefined) return false;
  const first = node.v[0]?.toUpperCase();
  return first !== undefined && first >= 'I' && first <= 'N' && !node.v.includes('%');
}

/** True for a value made of integer literals and implicitly integer names alone. */
function implicitlyIntegral(node: Node, dialect: Dialect): boolean {
  switch (node.t) {
    case 'num':
      return isIntegerValue(node, dialect);
    case 'name':
      return isImplicitInteger(node, dialect);
    case 'group':
      return implicitlyIntegral(node.inner, dialect);
    case 'unary':
      return implicitlyIntegral(node.arg, dialect);
    case 'binary': {
      const sem = dialect.infix[node.op]?.sem;
      return (sem === 'add' || sem === 'sub' || sem === 'mul' || sem === 'div' || sem === 'pow') && implicitlyIntegral(node.l, dialect) && implicitlyIntegral(node.r, dialect);
    }
    default:
      return false;
  }
}

/** True when a value holds a name an implicit type makes an integer. */
function holdsImplicitInteger(node: Node, dialect: Dialect): boolean {
  if (isImplicitInteger(node, dialect)) return true;
  if (node.t === 'group') return holdsImplicitInteger(node.inner, dialect);
  if (node.t === 'unary') return holdsImplicitInteger(node.arg, dialect);
  if (node.t === 'binary') return holdsImplicitInteger(node.l, dialect) || holdsImplicitInteger(node.r, dialect);
  return false;
}

/**
 * True for a value written as positive: a number other than zero (`3`,
 * `2.5`, `4_u32`), π, and sums, products and quotients of them (`2.0 * PI`).
 */
function isPositive(node: Node, dialect: Dialect): boolean {
  if (node.t === 'group') return isPositive(node.inner, dialect);
  if (node.t === 'binary') {
    const sem = dialect.infix[node.op]?.sem;
    return (sem === 'add' || sem === 'mul' || sem === 'div' || sem === 'coef') && isPositive(node.l, dialect) && isPositive(node.r, dialect);
  }
  if (node.t === 'name') return constantLatex(node.v, dialect) === '\\pi';
  if (node.t !== 'num') return false;
  // The digits before any exponent or type suffix; one of them not zero.
  for (const ch of node.v) {
    if (ch >= '1' && ch <= '9') return true;
    if (ch !== '0' && ch !== '.' && ch !== '_') return false;
  }
  return false;
}

/** A string, a number, or an infinity: what a norm's kind is written as. */
function isLabel(node: Node): boolean {
  if (node.t === 'str' || node.t === 'num') return true;
  if (node.t === 'unary') return node.arg.t === 'num';
  if (node.t !== 'name') return false;
  const last = node.v.slice(node.v.lastIndexOf('.') + 1).toLowerCase();
  return last === 'inf' || last === 'infinity';
}

/**
 * Throw unless a call drawn by the generic rule may show its strings: only
 * a known mathematical word does (`np.convolve(x, h, mode='same')`).
 */
function stringsInGeneric(name: string, args: Node[], named: NamedArg[] | undefined, dialect: Dialect): void {
  if (passesString(args, named) && !isMathWord(name, dialect)) throw syntaxError('string');
}

/**
 * Throw for a call the language's conventions mark `refuse`: one whose
 * arguments include a function the line cannot show to be one (a selector,
 * a comparator, an accessor), so no notation can draw it. Keys name the
 * call as written, `Collections.max/2`, or with any receiver, `.Max/1`.
 */
function refusedCall(recvName: string, sep: string, last: string, arity: number, dialect: Dialect): void {
  const conventions = dialect.conventions;
  if (!conventions) return;
  // A free call: `Σ/*` refuses HP PPL's `Σ(X*K, K, 1, N)`, `SUM/4` its SUM of four.
  if (!recvName) {
    for (const key of [`${last}/${arity}`, `${last}/*`]) {
      if (Object.prototype.hasOwnProperty.call(conventions, key) && conventions[key] === 'refuse') throw syntaxError('a call that binds its argument');
    }
    return;
  }
  // `.apply/*`: refused with any number of arguments.
  for (const key of [`${recvName}${sep}${last}/${arity}`, `${sep}${last}/${arity}`, `${sep}${last}/*`]) {
    if (Object.prototype.hasOwnProperty.call(conventions, key) && conventions[key] === 'refuse') throw syntaxError('a function passed to a notation');
  }
}

/**
 * Throw for a one-letter name of {@link SyntaxSpec.unclearNames} (e, i, j,
 * I, J) the line does not show to be a variable, wherever it stands: called
 * or indexed (Octave's `e(2)`, Sage's `e[0]`) or a keyword argument's label
 * (`g(x, i=3)`). Longer names (`inf`, `nan`) keep their reading there:
 * `nan_to_num(x, nan=10)` names a keyword.
 */
function unclearUse(names: ReadonlyArray<string>, dialect: Dialect): void {
  for (const name of names) {
    if (name.length === 1 && dialect.unclearNames?.includes(name) && dialect.variables?.has(foldCase(name, dialect)) !== true) throw syntaxError('a name whose meaning depends on the implementation');
  }
}

function emitCallNode(name: string, args: Node[], named: NamedArg[] | undefined, dialect: Dialect, written = args.length): Emitted {
  // A string first is the value itself (`float('inf')`, `Math.sqrt("4")`).
  if (args[0]?.t === 'str') throw syntaxError('string');
  name = constructorName(name);
  unclearUse([name, ...(named ?? []).map((kw) => kw.name)], dialect);
  // A number from a vector (`float y = length(a * b)`): the declared number
  // says nothing of the argument, which is a vector.
  if (dialect.scalarResult && VECTOR_REDUCERS.has(splitPath(name, dialect).last)) dialect = { ...dialect, scalarResult: undefined };
  const typed = dropTypeArgs(args, dialect);
  const vargs = vocabularyArgs(typed, named);
  const { path, last } = splitPath(name, dialect);
  const sep = path.length ? lastSeparator(name, dialect) : '';
  const valueReceiver = path.length > 0 && !isNamespacePath(path, sep, dialect);
  // Certainly a value: `.` always selects from one in this language, or the
  // qualifier is a one-letter variable.
  const surelyValue = valueReceiver && (dialect.dotIsValue === true || isValueQualifier(path));
  const recvName = path.join(sep);
  // `np.max(x)`: the largest element, drawn as the builtin `max(x)` is; the
  // module is no operand.
  if (path.length === 1 && ARRAY_MODULES.has(path[0]) && (last === 'max' || last === 'min') && typed.length === 1 && !named?.length) {
    return emitGeneric(headOf(last), [emitNode(typed[0], dialect)], []);
  }
  refusedCall(recvName, sep, last, written, dialect);
  // A random generator's method draws a sample: `np.random.binomial(n, p)`
  // and `rng.beta(a, b)` are a Binomial and a Beta variate, never the
  // binomial coefficient or the Beta function. Drawn by name only.
  if (path.some(isSamplerName)) {
    stringsInGeneric(last, args, named, dialect);
    if (!isDrawableName(name)) throw syntaxError('a receiver that cannot be drawn');
    const emittedNamed = (named ?? []).map((kw) => ({ name: kw.name, value: emitNode(kw.value, dialect) }));
    return emitGeneric(headOf(name), typed.map((a) => emitNode(a, dialect)), emittedNamed);
  }
  // `SQUARE(a + b)`: a macro, whose body may be anything.
  if (dialect.macroCalls && path.length === 0 && last.length > 1 && last === last.toUpperCase() && last !== last.toLowerCase()) throw syntaxError('a macro call');
  distributionCall(path, last, dialect);
  // `np.log(x, out)`, `np.power(a, b, out)`: past its operands, an array
  // library's element-wise function takes the array to write into.
  if (path.length > 0 && ARRAY_MODULES.has(path[0]) && typed.length > (UNARY_UFUNCS.has(last) ? 1 : BINARY_UFUNCS.has(last) ? 2 : Infinity)) throw syntaxError('an output array');
  if (SAMPLING_WORDS.has(last.toLowerCase()) && typed.some((a) => isDistributionCall(a, dialect))) throw syntaxError('a distribution passed to a sampler');
  symbolicSolve(path, last, args.length, dialect);

  // Rust's `f64::from(n)`: a conversion to the type.
  if (path.length === 1 && last === 'from' && typed.length === 1 && !named?.length && castOf(path[0], dialect)) {
    const to = castOf(path[0], dialect)!;
    castOfQuotient(to, typed[0], dialect);
    return emitCast(to, emitNode(typed[0], dialect));
  }

  // `n.toDouble()`, `x.toInt()`: a conversion of the receiver.
  if (valueReceiver && args.length === 0 && !named?.length) {
    const conversion = castOf(last, dialect);
    if (conversion) return emitCast(conversion, emitName(recvName, dialect));
  }

  if (vargs) {
    // A value receiver (`x.sqrt()`, `a.dot(b)`) is argument one; a namespace
    // (`np.sqrt`, `Math.Sqrt`, `std::sqrt`) is dropped. Where `.` can be
    // either, the free reading is tried first.
    if (!surelyValue) {
      const free = resolveName(name, vargs.length, 'free', dialect);
      if (free) {
        // `u32::wrapping_add(a, b)`: the namespace is the type.
        const ofType = path.length === 1 && (dialect.unsignedTypes ?? []).includes(path[0]) ? { ...dialect, unsignedResult: true } : dialect;
        notationArgs(free.spec, vargs, 0, ofType);
        return emitCall(free, vargs.map((a) => emitNode(a, dialect)), dialect);
      }
    }
    if (valueReceiver) {
      const method = resolveName(last, vargs.length + 1, 'method', dialect);
      if (method) {
        notationArgs(method.spec, vargs, 1, dialect);
        return emitCall(method, [emitName(recvName, dialect), ...vargs.map((a) => emitNode(a, dialect))], dialect);
      }
    }
  }
  stringsInGeneric(last, args, named, dialect);

  // Where parentheses also index (MATLAB, Fortran), `x(k)` and `f(i - 1)`
  // with integer-like arguments are array elements: `x_k`.
  // Only a one-letter array name (`x(k)`, `h1(i)`): `window(n)`, `fib(k)`
  // and `sinc(n)` stay function calls.
  if (dialect.indexParens && path.length === 0 && /^[A-Za-z][0-9]*$/.test(name) && !named?.length && args.length > 0 && args.every(isIndexLike)) {
    return emitNode({ t: 'index', target: { t: 'name', v: name }, args }, dialect);
  }

  const emittedNamed = (named ?? []).map((kw) => ({ name: kw.name, value: emitNode(kw.value, dialect) }));
  // `vals(i)` where parentheses also index: an element or a call, the
  // argument sits where an index may (see `subscriptDialect`).
  const argDialect = dialect.indexParens && path.length === 0 && !named?.length && !isMathWord(last, dialect) && args.length > 0 && args.every(isIndexLike) ? subscriptDialect(dialect) : dialect;
  const emittedArgs = typed.map((a) => emitNode(a, argDialect));
  if (surelyValue) {
    // An unknown method on a value: its receiver is argument one.
    return emitGeneric(headOf(last), [emitName(recvName, dialect), ...emittedArgs], emittedNamed);
  }
  if (valueReceiver) {
    // A lower-case qualifier that may be a module or an object keeps it:
    // `\operatorname{np.foo}(x)` is right in either reading.
    // A known mathematical word (`np.std`, `torch.relu`) is a module's
    // function, unless it is passed a lambda (`xs.filter(x => x > 0)`).
    const moduleWord = isMathWord(last, dialect) && !args.some((a) => a.t === 'lambda');
    if (!isDrawableName(recvName)) throw syntaxError('a receiver that cannot be drawn');
    const head = moduleWord ? headOf(last) : headOf(`${recvName.replace(/[^A-Za-z0-9_.]/g, '')}.${last}`);
    return emitGeneric(head, emittedArgs, emittedNamed);
  }
  return emitGeneric(headOf(last), emittedArgs, emittedNamed);
}

/**
 * Names that are both a special function and a probability distribution:
 * `beta(a, b)` is the Beta function, `stats.beta(a, b)` and Julia's
 * `Beta(a, b)` the Beta distribution, `gen.binomial(n, p)` a sample.
 */
const DISTRIBUTION_WORDS: ReadonlySet<string> = new Set(['beta', 'gamma', 'binomial']);

/**
 * The last qualifier segments, lower-cased, under which those names are the
 * special function: a math or special-function library.
 */
const SPECIAL_FUNCTION_MODULES: ReadonlySet<string> = new Set(['math', 'cmath', 'special', 'std', 'sympy', 'sp', 'mpmath', 'numerics', 'specialfunctions', 'gamma', 'beta', 'combinatorics']);

/**
 * Throw for a call that may be a distribution and not the special function
 * of the same name: one qualified by anything but a math library
 * (`stats.beta`, `torch.distributions.Beta`, `gen.binomial`), or a bare
 * capitalised spelling where built-ins are lower case (Julia's
 * `Beta(a, b)`, a Distributions.jl type).
 */
function distributionCall(path: string[], last: string, dialect: Dialect): void {
  if (!DISTRIBUTION_WORDS.has(last.toLowerCase())) return;
  if (path.length > 0 && !SPECIAL_FUNCTION_MODULES.has(path[path.length - 1].toLowerCase())) throw syntaxError('a name that may be a distribution');
  if (path.length === 0 && !dialect.exactNames && last[0] !== last[0].toLowerCase()) throw syntaxError('a capitalised name that may be a distribution');
}

/** Qualifier segments of a linear-algebra library, where `solve(A, b)` is A^{-1} b. */
const LINEAR_ALGEBRA_MODULES: ReadonlySet<string> = new Set(['linalg', 'LinearAlgebra']);

/**
 * Throw for a `solve` that may be symbolic: SymPy's and Sage's
 * `solve(x**2 - 1, x)` find roots, and a factorization's `.solve(b)`
 * (Eigen, nalgebra) is A^{-1} b of a matrix the call does not show. Only a
 * linear-algebra library's (`np.linalg.solve`) or a language's own, by its
 * convention (R's `solve`), is the linear solve.
 */
function symbolicSolve(path: string[], last: string, arity: number, dialect: Dialect): void {
  if (last.toLowerCase() !== 'solve') return;
  if (path.some((seg) => LINEAR_ALGEBRA_MODULES.has(seg))) return;
  if (path.length === 0 && dialect.conventions?.[`${last}/${arity}`] !== undefined) return;
  throw syntaxError('a solve that may be symbolic');
}

/** Calls whose argument is a distribution: `rand(Beta(a, b))`, `pdf(Gamma(a), x)`. */
/** Array libraries whose element-wise functions take an output array after their operands. */
const ARRAY_MODULES: ReadonlySet<string> = new Set(['np', 'numpy', 'cp', 'cupy', 'jnp', 'torch']);
/** NumPy's element-wise functions of one operand. */
const UNARY_UFUNCS: ReadonlySet<string> = new Set(['log', 'log2', 'log10', 'log1p', 'exp', 'exp2', 'expm1', 'sqrt', 'cbrt', 'square', 'sin', 'cos', 'tan', 'arcsin', 'arccos', 'arctan', 'sinh', 'cosh', 'tanh', 'arcsinh', 'arccosh', 'arctanh', 'abs', 'absolute', 'fabs', 'floor', 'ceil', 'trunc', 'rint', 'sign', 'negative', 'positive', 'reciprocal', 'degrees', 'radians', 'deg2rad', 'rad2deg', 'conj', 'conjugate']);
/** NumPy's element-wise functions of two operands. */
const BINARY_UFUNCS: ReadonlySet<string> = new Set(['power', 'pow', 'float_power', 'maximum', 'minimum', 'fmax', 'fmin', 'arctan2', 'hypot', 'mod', 'fmod', 'remainder', 'add', 'subtract', 'multiply', 'divide', 'true_divide', 'floor_divide', 'logaddexp', 'logaddexp2', 'copysign', 'ldexp', 'gcd', 'lcm', 'heaviside']);

const SAMPLING_WORDS: ReadonlySet<string> = new Set(['rand', 'sample', 'pdf', 'cdf', 'ccdf', 'logpdf', 'logcdf', 'pmf', 'quantile', 'cquantile']);

/** True for a call or method call of a name that is also a distribution (`beta(a, b)`). */
function isDistributionCall(node: Node, dialect: Dialect): boolean {
  if (node.t === 'call') return DISTRIBUTION_WORDS.has(splitPath(node.name, dialect).last.toLowerCase());
  if (node.t === 'method') return DISTRIBUTION_WORDS.has(node.name.toLowerCase());
  return false;
}

/** True for a qualifier that names a random generator (`random`, `np.random`, `rng`, `Random`). */
function isSamplerName(segment: string): boolean {
  const lower = segment.toLowerCase();
  return lower.includes('random') || lower.includes('rng');
}

/**
 * The callee of a call no notation draws. A special function's name that is
 * also a Greek letter is not that letter there: `gamma(a, x)` is the upper
 * incomplete function in Julia and SageMath, which \gamma(a, x) would read as
 * the lower one, and Stan's `gamma(alpha, beta)` is the Gamma distribution.
 */
function genericCallee(name: string): string {
  if (GREEK_LETTERS.has(name) && canonical(name.toLowerCase()) !== undefined) return `\\operatorname{${name}}`;
  return calleeTex(name);
}

/**
 * The generic callee of a call, or a throw: a name that has no callee to
 * draw (`café`, `π`) leaves the call undrawn, never drawn as its argument
 * list alone or under another name.
 */
function headOf(name: string): string {
  const head = genericCallee(name);
  if (!head) throw syntaxError('a callee that cannot be drawn');
  return head;
}

function emitMethodNode(node: Extract<Node, { t: 'method' }>, dialect: Dialect): Emitted {
  // A method of `beta(a, b)` (`.pdf(x)`, `.rvs()`) shows it is a
  // distribution object, not the Beta function's value.
  if (isDistributionCall(node.recv, dialect)) throw syntaxError('a method of a distribution');
  symbolicSolve(['()'], node.name, node.args.length + 1, dialect);
  const recv = emitNode(node.recv, dialect);
  if (node.paren === false) {
    const conversion = castOf(node.name, dialect);
    if (conversion) {
      castOfQuotient(conversion, node.recv, dialect);
      return emitCast(conversion, recv);
    }
    const prop = propertyOf(node.name, dialect);
    if (prop) return emitCall(prop, [recv], dialect);
    const base = recv.prec < 100 ? paren(recv.tex) : recv.tex.includes('_') || recv.tex.includes('^') ? `{${recv.tex}}` : recv.tex;
    return { tex: `${base}_{${latexIdent(node.name)}}`, prec: 100 };
  }
  // A method the language refuses on any receiver (`.max/1` in Python).
  refusedCall('()', dialect.member[0] ?? '.', node.name, node.args.length, dialect);
  if (node.args.length === 0 && !node.named?.length) {
    const conversion = castOf(node.name, dialect);
    if (conversion) {
      castOfQuotient(conversion, node.recv, dialect);
      return emitCast(conversion, recv);
    }
  }
  const vargs = vocabularyArgs(node.args, node.named);
  if (vargs) {
    const method = resolveName(node.name, vargs.length + 1, 'method', dialect);
    if (method) {
      notationArgs(method.spec, vargs, 1, dialect);
      if (method.key === 'pow' && vargs.length === 1) overflowingPower(node.recv, vargs[0], dialect);
      return emitCall(method, [recv, ...vargs.map((a) => emitNode(a, dialect))], dialect);
    }
  }
  stringsInGeneric(node.name, node.args, node.named, dialect);
  unclearUse((node.named ?? []).map((kw) => kw.name), dialect);
  const named = (node.named ?? []).map((kw) => ({ name: kw.name, value: emitNode(kw.value, dialect) }));
  return emitGeneric(headOf(node.name), [recv, ...node.args.map((a) => emitNode(a, dialect))], named);
}

// ---------------------------------------------------------------- operators

/**
 * A sampling statement, `y ~ normal(mu, sigma)`: the right side is a
 * distribution, read against the closed table of distributions and
 * otherwise drawn by the generic rule, never against the function
 * vocabulary (`beta(a, b)` there is the Beta distribution, not B(a, b)).
 */
function emitSampling(l: Node, r: Node, spec: OpSpec, dialect: Dialect): Emitted {
  if (r.t !== 'call' || r.named?.length || r.args.some((a) => a.t === 'str' || a.t === 'lambda')) throw syntaxError('a sampling statement that is not a distribution');
  const { path, last } = splitPath(r.name, dialect);
  if (path.length) throw syntaxError('a qualified distribution');
  const left = emitNode(l, dialect);
  const args = r.args.map((a) => emitNode(a, dialect));
  const known = distribution(squash(last), args.length);
  const right = known
    ? { tex: applyTemplate(known.latex, args.map((a) => a.tex), args.map(atomOrParen), args.map((a) => a.tex), args.map(termOrParen), args.map(unitOrParen)), prec: 100 }
    : emitGeneric(headOf(last), args, []);
  return { tex: applyTemplate(spec.latex, [left.tex, right.tex], [], [], [], []), prec: spec.rprec };
}

/** The notation of the invisible-times node the parser builds for `2x`. */
const COEF: OpSpec = { prec: 59, assoc: 'left', sem: 'coef', latex: INFIX_NOTATION.coef.latex, rprec: INFIX_NOTATION.coef.rprec };
const MUL: OpSpec = { prec: 30, assoc: 'left', sem: 'mul', latex: INFIX_NOTATION.mul.latex, rprec: INFIX_NOTATION.mul.rprec };
const DIV: OpSpec = { prec: 30, assoc: 'left', sem: 'div', latex: INFIX_NOTATION.div.latex, rprec: INFIX_NOTATION.div.rprec, delimited: true };
const RDIV: OpSpec = { prec: 30, assoc: 'left', sem: 'rdiv', latex: '#[1] \\, #(2)^{-1}', rprec: P.MUL };
/** Integer division of integers, read from a declaration of an integer type. */
const TRUNCDIV: OpSpec = { prec: 30, assoc: 'left', sem: 'truncdiv', latex: INFIX_NOTATION.truncdiv.latex, rprec: INFIX_NOTATION.truncdiv.rprec };
/** The operator spelling the integer-division rewrite uses. */
export const TRUNCDIV_OP = '\u2063/';

const BITWISE: ReadonlySet<string> = new Set(['bor', 'band', 'xor', 'shl', 'shr', 'ushr']);
/** Wrapping arithmetic, drawn modulo 2^n. */
const WRAPPING: ReadonlySet<string> = new Set(['wadd', 'wsub', 'wmul']);

/** True when a divisor is visibly a matrix: an adjoint or transpose, a left division. */
function hasMatrixMark(node: Node, dialect: Dialect): boolean {
  if (node.t === 'postfix') return true;
  if (node.t === 'binary' && dialect.infix[node.op]?.sem === 'ldiv') return true;
  return childrenOf(node).some((c) => hasMatrixMark(c, dialect));
}

function infixSpec(op: string, dialect: Dialect): OpSpec | undefined {
  if (op === '\u2062') return COEF;
  if (op === TRUNCDIV_OP) return TRUNCDIV;
  return Object.prototype.hasOwnProperty.call(dialect.infix, op) ? dialect.infix[op] : undefined;
}

/** True for a template that emits one operand and nothing around it. */
function isTransparent(latex: string): boolean {
  const compact = latex.replace(/\s+/g, '');
  return ['#1', '#(1)', '#[1]', '#2', '#(2)', '#[2]'].includes(compact);
}

function passThrough(latex: string): 0 | 1 | 2 {
  const compact = latex.trim();
  return compact === '#1' ? 1 : compact === '#2' ? 2 : 0;
}

/** True when a node is a numeric literal, possibly signed: a scalar. */
function isScalarLiteral(node: Node): boolean {
  if (node.t === 'num') return true;
  if (node.t === 'unary') return isScalarLiteral(node.arg);
  if (node.t === 'group') return isScalarLiteral(node.inner);
  return false;
}

/** True for a literal written as floating point: `2.0`, `1e3`, `0.5f`; never hexadecimal. */
/** SciPy's constants spelled as Greek letters, which a field of that name would draw alike. */
const SCIPY_GREEK_CONSTANTS: ReadonlySet<string> = new Set(['epsilon_0', 'mu_0']);

/** A real literal or a value converted to a real: `1.0`, `(double) sum`, `sum.toDouble()`, `Double(total)`. */
function isRealValue(node: Node, dialect: Dialect): boolean {
  if (node.t === 'group') return isRealValue(node.inner, dialect);
  if (isRealLiteral(node) || isFloatSide(node, dialect)) return true;
  if (node.t === 'method') return node.args.length === 0 && castOf(node.name, dialect) === 'float';
  if (node.t === 'call') {
    // `Double(total)`, or a conversion method on a qualified name: `sum.toDouble()`.
    const { path, last } = splitPath(node.name, dialect);
    return castOf(last, dialect) === 'float' && (node.args.length === 1 || (node.args.length === 0 && path.length > 0));
  }
  return false;
}

/** `&b`: a reference to a value. */
function isBorrow(node: Node, dialect: Dialect): boolean {
  return node.t === 'unary' && node.op === '&' && dialect.prefix[node.op]?.sem === 'ref';
}

/** A literal real number, perhaps in parentheses or negated: `1.0`, `(-2.5)`. */
function isRealLiteral(node: Node): boolean {
  if (node.t === 'group') return isRealLiteral(node.inner);
  if (node.t === 'unary') return isRealLiteral(node.arg);
  return node.t === 'num' && isFloatLiteral(node.v);
}

export function isFloatLiteral(v: string): boolean {
  if (v.length > 1 && v[0] === '0' && (v[1] === 'x' || v[1] === 'X')) return false;
  const last = v[v.length - 1];
  return v.includes('.') || v.includes('e') || v.includes('E') || last === 'f' || last === 'F';
}

/**
 * True where the language says integer division truncates. GLSL, HLSL and
 * WGSL do not say how it rounds.
 */
export function truncatesIntegers(dialect: Dialect): boolean {
  return dialect.intQuotient === true || dialect.contextQuotient === true;
}

/**
 * An operand of a remainder that takes integers only: an integer, so every
 * division in its arithmetic is an integer division, which truncates where
 * the language says so; elsewhere the line is not drawn. The
 * rewrite stops at anything whose type the line does not show (a call, a
 * cast, an index). A floating-point literal there does not compile, and the
 * line is not drawn.
 */
function integerOperand(node: Node, dialect: Dialect): Node {
  switch (node.t) {
    case 'group':
      return { t: 'group', inner: integerOperand(node.inner, dialect) };
    case 'unary': {
      const sem = dialect.prefix[node.op]?.sem;
      return sem === 'neg' || sem === 'pos' ? { t: 'unary', op: node.op, arg: integerOperand(node.arg, dialect) } : node;
    }
    case 'binary': {
      const sem = infixSpec(node.op, dialect)?.sem;
      if (sem !== 'add' && sem !== 'sub' && sem !== 'mul' && sem !== 'vmul' && sem !== 'div') return node;
      if (sem === 'div' && !truncatesIntegers(dialect)) throw syntaxError('an integer division whose rounding is not stated');
      return { t: 'binary', op: sem === 'div' ? TRUNCDIV_OP : node.op, l: integerOperand(node.l, dialect), r: integerOperand(node.r, dialect) };
    }
    case 'num':
      if (isFloatLiteral(node.v)) throw syntaxError('a remainder of a floating-point value');
      return node;
    default:
      return node;
  }
}

/** True for an integer literal: digits with at most an integer type suffix (`7`, `2u`, `8i32`, `0x1F`). */
function isIntegerLiteral(text: string, dialect: Dialect): boolean {
  const v = literalDigits(text, dialect);
  if (v.length > 1 && v[0] === '0' && (v[1] === 'x' || v[1] === 'X')) return !v.includes('.') && !v.includes('p') && !v.includes('P');
  let i = 0;
  while (i < v.length && v[i] >= '0' && v[i] <= '9') i++;
  if (i === 0) return false;
  const suffix = v.slice(i);
  if (suffix === '') return true;
  if (dialect.imagSuffix?.includes(suffix)) return false;
  const c = suffix[0];
  return (c === 'u' || c === 'U' || c === 'l' || c === 'L' || c === 'i') && !suffix.includes('f') && !suffix.includes('F');
}

/**
 * True when the line shows a value to be an integer: an integer literal, a
 * conversion or cast to an integer type, an integer division, or the sum,
 * difference, product or remainder of such values.
 */
export function isIntegerValue(node: Node, dialect: Dialect): boolean {
  switch (node.t) {
    case 'num':
      return isIntegerLiteral(node.v, dialect);
    case 'cast':
      return node.to === 'int';
    case 'name': {
      // Scala's parenless `x.toInt`, drawn as a conversion by emitName.
      const { path, last } = splitPath(node.v, dialect);
      return path.length > 0 && castOf(last, dialect) === 'int' && !isNamespacePath(path, lastSeparator(node.v, dialect), dialect);
    }
    case 'call': {
      // `x.toInt()`: a conversion of its receiver. `len(xs)`, `v.size()`: a count.
      if (node.named?.length) return false;
      const { path, last } = splitPath(node.name, dialect);
      if (path.length === 0) return node.args.length === 1 && LENGTH_FUNCTIONS.has(last);
      return node.args.length === 0 && (castOf(last, dialect) === 'int' || last === 'len');
    }
    case 'method':
      return node.args.length === 0 && !node.named?.length && (castOf(node.name, dialect) === 'int' || (node.paren !== false && node.name === 'len'));
    case 'group':
      return isIntegerValue(node.inner, dialect);
    case 'unary': {
      const sem = dialect.prefix[node.op]?.sem;
      return (sem === 'neg' || sem === 'pos') && isIntegerValue(node.arg, dialect);
    }
    case 'binary': {
      if (node.op === TRUNCDIV_OP) return true;
      const spec = infixSpec(node.op, dialect);
      if (spec?.sem === 'div') return dialect.intQuotient === true && isIntegerValue(node.l, dialect) && isIntegerValue(node.r, dialect);
      if (spec?.sem === 'cast') return isIntegerType(node.r, dialect);
      return (spec?.sem === 'add' || spec?.sem === 'sub' || spec?.sem === 'mul' || spec?.sem === 'vmul' || spec?.sem === 'irem' || spec?.sem === 'rem') && isIntegerValue(node.l, dialect) && isIntegerValue(node.r, dialect);
    }
    default:
      return false;
  }
}

/** Free functions that count, and so return an integer: Go's `len(xs)`, C's `strlen(s)`. Rust's `xs.len()` is a `usize`. */
const LENGTH_FUNCTIONS: ReadonlySet<string> = new Set(['len', 'strlen', 'wcslen']);
/** Members that usually count, but may be of any type: `v.size()`, `arr.length`, `dt.count()`, a struct's `length`. */
const SIZE_MEMBERS: ReadonlySet<string> = new Set(['size', 'length', 'count']);

/** True for a member of no arguments named like a count: `v.size()`, `xs.count`, `seg.Length`. */
function isLengthCall(node: Node, dialect: Dialect): boolean {
  if (node.t === 'group') return isLengthCall(node.inner, dialect);
  if (node.t === 'method') return node.args.length === 0 && SIZE_MEMBERS.has(node.name.toLowerCase());
  if (node.t === 'name' || node.t === 'call') {
    if (node.t === 'call' && node.args.length > 0) return false;
    const { path, last } = splitPath(node.t === 'name' ? node.v : node.name, dialect);
    return path.length > 0 && SIZE_MEMBERS.has(last.toLowerCase());
  }
  return false;
}

/** Rust's integer literal suffixes and their widths in bits; `size` is taken as 64. */
const INT_SUFFIX_BITS: Readonly<Record<string, number>> = { 8: 8, 16: 16, 32: 32, 64: 64, 128: 128, size: 64 };

/**
 * Throw for a power of two integer literals whose value does not fit the
 * base's type, where integer arithmetic wraps: Julia's `2^64` is 0, Rust's
 * `2u8.pow(9)` overflows. The type is the literal's suffix (`u8`, `i64`)
 * or the language's default width.
 */
function overflowingPower(base: Node, exponent: Node, dialect: Dialect): void {
  if (!dialect.intBits) return;
  let b = base;
  let negative = false;
  while (b.t === 'group' || (b.t === 'unary' && dialect.prefix[b.op]?.sem === 'neg')) {
    if (b.t === 'unary') negative = !negative;
    b = b.t === 'group' ? b.inner : b.arg;
  }
  if (b.t !== 'num' || exponent.t !== 'num' || !isIntegerLiteral(b.v, dialect) || !isIntegerLiteral(exponent.v, dialect)) return;
  const digitsOf = (text: string): { digits: string; suffix: string } => {
    const v = text.split('_').join('');
    let i = 0;
    while (i < v.length && v[i] >= '0' && v[i] <= '9') i++;
    return { digits: v.slice(0, i), suffix: v.slice(i) };
  };
  const { digits, suffix } = digitsOf(b.v);
  const exp = digitsOf(exponent.v).digits;
  if (!digits || !exp || (digits.length > 1 && digits[0] === '0')) return;
  let bits = dialect.intBits;
  let signed = true;
  if (suffix) {
    const width = INT_SUFFIX_BITS[suffix.slice(1)];
    if ((suffix[0] !== 'i' && suffix[0] !== 'u') || width === undefined) return;
    bits = width;
    signed = suffix[0] === 'i';
  }
  const limit = (1n << BigInt(signed ? bits - 1 : bits)) - (negative ? 0n : 1n);
  const n = BigInt(digits);
  if (n <= 1n) return;
  // Multiply until past the limit: at most `bits` steps, as n is 2 or more.
  let value = 1n;
  const e = exp.length > 4 ? Infinity : Number(exp);
  for (let i = 0; i < e; i++) {
    value *= n;
    if (value > limit) throw syntaxError('an integer power that overflows its type');
  }
}

/** True for an integer value that holds a conversion to an integer type (`x as i32`, `Int(x) + 1`), not literals alone. */
function isTypedInteger(node: Node, dialect: Dialect): boolean {
  if (!isIntegerValue(node, dialect)) return false;
  const typed = (n: Node): boolean => {
    switch (n.t) {
      case 'num':
        return false;
      case 'group':
        return typed(n.inner);
      case 'unary':
        return typed(n.arg);
      case 'binary':
        return infixSpec(n.op, dialect)?.sem === 'cast' || typed(n.l) || typed(n.r);
      default:
        return true;
    }
  };
  return typed(node);
}

/** A negative integer literal, possibly bracketed: `-1`, `(-2)`. */
function isNegatedInteger(node: Node, dialect: Dialect): boolean {
  if (node.t === 'group') return isNegatedInteger(node.inner, dialect);
  return node.t === 'unary' && dialect.prefix[node.op]?.sem === 'neg' && isIntegerValue(node.arg, dialect);
}

/** True when arithmetic holds a call to one of `names` (`int32(7) + 1`). */
function holdsCall(node: Node, names: string[], dialect: Dialect): boolean {
  switch (node.t) {
    case 'call':
      return names.includes(node.name);
    case 'group':
      return holdsCall(node.inner, names, dialect);
    case 'unary':
      return holdsCall(node.arg, names, dialect);
    case 'binary':
      return holdsCall(node.l, names, dialect) || holdsCall(node.r, names, dialect);
    default:
      return false;
  }
}

/** An integer literal, possibly signed or bracketed (`2`, `-1`, `(4)`, `3u32`). */
function isPlainIntegerLiteral(node: Node, dialect: Dialect): boolean {
  if (node.t === 'group') return isPlainIntegerLiteral(node.inner, dialect);
  if (node.t === 'unary') return dialect.prefix[node.op]?.sem === 'neg' && isPlainIntegerLiteral(node.arg, dialect);
  return node.t === 'num' && isIntegerLiteral(node.v, dialect);
}

/** True when arithmetic holds a floating literal or a conversion to a float, which an integer literal cannot meet. */
function hasFloatOperand(node: Node, dialect: Dialect): boolean {
  switch (node.t) {
    case 'num':
      return isFloatLiteral(node.v);
    case 'group':
      return hasFloatOperand(node.inner, dialect);
    case 'unary':
      return hasFloatOperand(node.arg, dialect);
    case 'binary': {
      const spec = infixSpec(node.op, dialect);
      if (spec?.sem === 'cast') return node.r.t === 'name' && castOf(node.r.v, dialect) === 'float';
      return hasFloatOperand(node.l, dialect) || hasFloatOperand(node.r, dialect);
    }
    default:
      return false;
  }
}

/** True for a value the line shows to be a BigInt: `7n`, `BigInt(a)`, or arithmetic on one. */
function isBigInt(node: Node, dialect: Dialect): boolean {
  switch (node.t) {
    case 'num':
      return dialect.bigIntSuffix !== undefined && node.v.endsWith(dialect.bigIntSuffix) && !node.v.includes('.');
    case 'call':
      return (dialect.bigIntTypes ?? []).includes(node.name);
    case 'group':
      return isBigInt(node.inner, dialect);
    case 'unary':
      return isBigInt(node.arg, dialect);
    case 'binary': {
      if (node.op === TRUNCDIV_OP) return true;
      const sem = infixSpec(node.op, dialect)?.sem;
      return (sem === 'add' || sem === 'sub' || sem === 'mul' || sem === 'div' || sem === 'rem' || sem === 'pow') && (isBigInt(node.l, dialect) || isBigInt(node.r, dialect));
    }
    default:
      return false;
  }
}

/** True when the type of an infix cast (`x as i32`) is an integer type. */
function isIntegerType(node: Node, dialect: Dialect): boolean {
  return node.t === 'name' && castOf(node.v, dialect) === 'int';
}

/** True for the integer literal zero, possibly bracketed. */
function isZeroLiteral(node: Node): boolean {
  if (node.t === 'group') return isZeroLiteral(node.inner);
  return node.t === 'num' && node.v === '0';
}

/**
 * Render one node: its LaTeX and the precedence that LaTeX binds at.
 */
export function emitNode(node: Node, dialect: Dialect): Emitted {
  switch (node.t) {
    case 'num': {
      const tex = latexNumber(node.v, dialect);
      if (tex === 'i' || tex.endsWith('\\,i')) {
        const unit = imaginaryUnit(dialect).tex;
        if (tex === 'i') return { tex: unit, prec: 100 };
        return { tex: `${tex.slice(0, -1)}${unit}`, prec: 99 };
      }
      return { tex, prec: tex.includes('\\times') || tex.includes('\\,') ? 99 : 100 };
    }

    case 'name':
      return emitName(node.v, dialect);

    case 'group':
      return emitNode(node.inner, dialect);

    case 'cast':
      // `float('inf')` reads a number out of text: not drawn.
      if (node.arg.t === 'str') throw syntaxError('string');
      castOfQuotient(node.to, node.arg, dialect);
      return emitCast(node.to, emitNode(node.arg, dialect));

    case 'str':
      // Only ever a call's option (see the parser and `takesStringOption`).
      return { tex: `\\text{\u201c${node.v}\u201d}`, prec: 100 };

    case 'index': {
      // An indexed name is an array: `pi[k]` is not the constant. One whose
      // meaning is unclear is not drawn (Octave's `e(2)` builds a matrix of e).
      if (node.target.t === 'name') unclearUse([node.target.v], dialect);
      const target = node.target.t === 'name' ? emitName(node.target.v, dialect, true) : emitNode(node.target, dialect);
      const within = subscriptDialect(dialect);
      const subscript = node.args.map((arg) => emitNode(arg, within).tex).join(',');
      const base = target.prec < 100 ? paren(target.tex) : (target.open ?? target.tex);
      const tex = `${base.includes('_') || base.includes('^') ? `{${base}}` : base}_{${subscript}}`;
      if (node.target.t === 'name') noteDrawn(dialect, `x:${nameKey(node.target.v, dialect)}[${subscript}]`, tex);
      return { tex, prec: 100 };
    }

    case 'postfix': {
      const spec = dialect.postfix[node.op];
      const arg = emitNode(node.arg, dialect);
      if (!spec) return { tex: `${arg.tex}${node.op}`, prec: 0 };
      if (passThrough(spec.latex) === 1) return arg;
      return {
        tex: applyTemplate(spec.latex, [arg.tex], [atomOrParen(arg)], [atomOrParen(arg)], [termOrParen(arg)], [unitOrParen(arg)]),
        prec: spec.rprec
      };
    }

    case 'cond': {
      const test = emitNode(node.test, dialect);
      const then = emitNode(node.then, dialect);
      const otherwise = emitNode(node.otherwise, dialect);
      return {
        tex: `\\begin{cases} ${then.tex} & ${test.tex} \\\\ ${otherwise.tex} & \\text{otherwise} \\end{cases}`,
        prec: 100
      };
    }

    case 'unary': {
      const spec: OpSpec | undefined = dialect.prefix[node.op];
      // Swift's implicit member `.pi` is the library's spelling, never a variable.
      if (spec?.sem === 'implicit' && node.arg.t === 'name') return emitName(`.${node.arg.v}`, dialect);
      const arg = emitNode(node.arg, dialect);
      if (!spec) return { tex: `${node.op}${atomOrParen(arg)}`, prec: 0 };
      if (passThrough(spec.latex) === 1 || isTransparent(spec.latex)) return arg;
      const byPrec = arg.prec < spec.rprec ? paren(arg.tex) : arg.tex;
      const guarded = node.arg.t === 'num' ? arg.tex : atomOrParen(arg);
      const forms = [[arg.tex], [guarded], [byPrec], [termOrParen(arg)], [unitOrParen(arg)]];
      return {
        tex: applyTemplate(spec.latex, forms[0], forms[1], forms[2], forms[3], forms[4]),
        prec: spec.rprec,
        open: openForm(spec.latex, [arg], forms)
      };
    }

    case 'binary': {
      let spec = infixSpec(node.op, dialect);
      if ((spec?.sem === 'irem' || spec?.sem === 'rem') && dialect.negativeRemUndefined && (isWrittenNegative(node.l, dialect) || isWrittenNegative(node.r, dialect))) {
        throw syntaxError('a remainder of a negative value, which the language leaves undefined');
      }
      // The operands of an integer-only remainder are integers.
      if (spec?.sem === 'irem') node = { t: 'binary', op: node.op, l: integerOperand(node.l, dialect), r: integerOperand(node.r, dialect) };
      // A cast's type operand must be a type: Swift's `7 as Double / 2` casts
      // to `Double / 2`, which no reading draws.
      if (spec?.sem === 'cast' && node.r.t !== 'name') throw syntaxError('a cast to an expression');
      // `x as i32`: a cast to an integer type truncates; any other cast is transparent.
      // A negative value cast to an unsigned type wraps: `-1i32 as u32` is 2^32 - 1.
      if (spec?.sem === 'cast' && node.r.t === 'name' && (dialect.unsignedTypes ?? []).includes(node.r.v) && isWrittenNegative(node.l, dialect)) {
        throw syntaxError('a negative value cast to an unsigned type');
      }
      if (spec?.sem === 'cast' && isIntegerType(node.r, dialect)) return emitCast('int', emitNode(node.l, dialect));
      // `(a / b) as f64` divides first, perhaps as integers.
      if (spec?.sem === 'cast' && node.r.t === 'name' && castOf(node.r.v, dialect) === 'float') castOfQuotient('float', node.l, dialect);
      if (spec?.sem === 'sim') return emitSampling(node.l, node.r, spec, dialect);
      if (spec?.sem === 'emod') {
        if (!isPositive(node.r, dialect)) throw syntaxError('a Euclidean remainder by a divisor not written as a positive number');
        spec = { ...spec, sem: 'mod' };
      }
      const left = emitNode(node.l, dialect);
      const right = emitNode(node.r, dialect);
      if (!spec) return { tex: `${left.tex} ${node.op} ${right.tex}`, prec: 0 };
      // A component-wise product with a scalar literal on either side is
      // plain scaling, the same in every reading.
      if (spec.sem === 'had' && (isScalarLiteral(node.l) || isScalarLiteral(node.r) || dialect.scalarResult)) spec = MUL;
      // A shading language's `*`: a product of numbers or a scaling where the
      // line shows a number; between two values that may be vectors, \cdot
      // would read as a dot product, so it is not drawn.
      if (spec.sem === 'vmul') {
        if (!(dialect.scalarResult || isScalarValue(node.l, dialect) || isScalarValue(node.r, dialect))) {
          throw syntaxError('a product of values that may be vectors');
        }
        spec = MUL;
      }
      if (spec.sem === 'hdiv' && (isScalarLiteral(node.l) || isScalarLiteral(node.r))) spec = DIV;
      // A number to a component-wise power is a component-wise exponential, which ∘ does not say.
      if (spec.sem === 'hpow' && isScalarLiteral(node.l)) throw syntaxError('a number to a component-wise power');
      // MATLAB, Julia and Stan `/` is right division, X B^{-1}: drawn as a
      // fraction unless either side is visibly a matrix expression (`b' / A`
      // divides a row vector by a matrix), and the divisor not a number.
      if (spec.sem === 'div' && dialect.quotePostfix && (hasMatrixMark(node.r, dialect) || (hasMatrixMark(node.l, dialect) && !isScalarLiteral(node.r)))) spec = RDIV;
      // A sum with a borrowed operand: Rust's `a + &b` joins Strings, C's
      // `p + &x` is pointer arithmetic.
      if ((spec.sem === 'add' || spec.sem === 'sub') && (isBorrow(node.l, dialect) || isBorrow(node.r, dialect))) throw syntaxError('a borrowed operand');
      // Two values the line shows to be integers: an integer division.
      if (spec.sem === 'div' && dialect.intQuotient && isIntegerValue(node.l, dialect) && isIntegerValue(node.r, dialect)) spec = TRUNCDIV;
      // `v.size() / 2`, `xs.sum / xs.size`: an integer division or not, by
      // the types of the member and of the other side, unless that side is
      // a real literal.
      if (spec.sem === 'div' && truncatesIntegers(dialect) && ((isLengthCall(node.l, dialect) && !isRealValue(node.r, dialect)) || (isLengthCall(node.r, dialect) && !isRealValue(node.l, dialect)))) {
        throw syntaxError('a count whose type is not shown');
      }
      // Without mixed arithmetic, one operand shown to be an integer makes both.
      if (spec.sem === 'div' && dialect.strictArithmetic && truncatesIntegers(dialect) && (isTypedInteger(node.l, dialect) || isTypedInteger(node.r, dialect))) spec = TRUNCDIV;
      // Fortran's implicit typing: `N / 2` and `N ** (-1)` may be integer arithmetic.
      if ((spec.sem === 'div' || (spec.sem === 'pow' && isNegatedInteger(node.r, dialect))) && dialect.implicitIntegers && implicitlyIntegral(node.l, dialect) && implicitlyIntegral(node.r, dialect) && (holdsImplicitInteger(node.l, dialect) || holdsImplicitInteger(node.r, dialect))) {
        throw syntaxError('arithmetic on names that are integers by implicit typing');
      }
      if (spec.sem === 'pow') overflowingPower(node.l, node.r, dialect);
      // An integer to a negative integer power is 0 or ±1 where powers stay integers.
      if (spec.sem === 'pow' && dialect.integerPowers && isIntegerValue(node.l, dialect) && isNegatedInteger(node.r, dialect)) throw syntaxError('an integer to a negative power');
      // MATLAB's integer types round a quotient to the nearest integer (int32(7) / 2 is 4).
      // `qr(A) \ b` solves with A, but would be drawn as the inverse of qr(A).
      if (spec.sem === 'ldiv' && isFactorization(node.l, dialect)) throw syntaxError('a factorization divided into a value');
      if ((spec.sem === 'div' || spec.sem === 'hdiv' || spec.sem === 'ldiv') && dialect.roundedIntTypes && (holdsCall(node.l, dialect.roundedIntTypes, dialect) || holdsCall(node.r, dialect.roundedIntTypes, dialect))) throw syntaxError('a rounded integer division');
      // An integer literal that is never a float (Rust): the division is of integers.
      if (spec.sem === 'div' && dialect.integerLiterals && (isPlainIntegerLiteral(node.l, dialect) || isPlainIntegerLiteral(node.r, dialect))) {
        if (hasFloatOperand(node.l, dialect) || hasFloatOperand(node.r, dialect)) throw syntaxError('a float divided with an integer literal');
        spec = TRUNCDIV;
      }
      // BigInt arithmetic never mixes with Number: one BigInt operand makes an integer division.
      if (spec.sem === 'div' && dialect.bigIntSuffix !== undefined && (dialect.allBigInt || isBigInt(node.l, dialect) || isBigInt(node.r, dialect))) spec = TRUNCDIV;
      // Where the rounding of integer division is not stated, such a division is not drawn.
      if (spec.sem === 'div' && dialect.unstatedQuotient) {
        const ints = { ...dialect, intQuotient: true };
        if (isIntegerValue(node.l, ints) && isIntegerValue(node.r, ints)) throw syntaxError('an integer division whose rounding is not stated');
      }
      // `x | 0` truncates to an integer in JavaScript; on an integer, in any
      // language, it is that integer, which trunc also is.
      if (spec.sem === 'bor' && isZeroLiteral(node.r)) return emitCast('int', left);
      if (spec.sem === 'bor' && isZeroLiteral(node.l)) return emitCast('int', right);

      // The width n of a wrapping operation is not a variable n beside it.
      if (WRAPPING.has(spec.sem) && !dialect.unsignedResult) throw syntaxError('wrapping arithmetic on a type not shown to be unsigned');
      if (WRAPPING.has(spec.sem)) noteDrawn(dialect, 'k:n', 'n');
      // `\exp(1)` raised to a power is the exponential of that power.
      if (spec.sem === 'pow' && left.euler) return { tex: `\\exp\\left(${right.tex}\\right)`, prec: 100 };
      const passed = passThrough(spec.latex);
      if (passed === 1) return left;
      if (passed === 2) return right;

      // Grouping by the DRAWN notation's precedence. Exponentiation reads
      // right-to-left; everything else drawn inline reads left-to-right.
      const rightAssoc = spec.sem === 'pow' || spec.sem === 'hpow';
      let leftFloor = rightAssoc ? spec.rprec + 1 : spec.rprec;
      let rightFloor = rightAssoc ? spec.rprec : spec.rprec + 1;
      // Bitwise operators and shifts have no reading precedence a reader
      // shares: anything looser than a product beside one is bracketed.
      if (BITWISE.has(spec.sem)) {
        leftFloor = Math.max(leftFloor, P.MUL + 1);
        rightFloor = Math.max(rightFloor, P.MUL + 1);
      }
      // A comparison compared again is a truth value, bracketed: drawn bare,
      // `a < b = c` reads as a chain. Only where the language chains
      // comparisons (Python) and no brackets were written is it one.
      if (COMPARISONS.has(spec.sem)) {
        const bare = (n: Node): boolean => n.t === 'binary' && COMPARISONS.has(infixSpec(n.op, dialect)?.sem ?? '');
        if (dialect.chainsUnknown && (bare(node.l) || bare(node.r))) throw syntaxError('a comparison chain whose reading is not known');
        if (comparedTruth(node.l, dialect)) leftFloor = Math.max(leftFloor, P.REL + 1);
        if (comparedTruth(node.r, dialect)) rightFloor = Math.max(rightFloor, P.REL + 1);
      }
      // A big operator's operand runs on into whatever follows it: before a
      // product, a modulo or a bitwise operator, `\sum x` is grouped.
      const groupsOpen = spec.rprec > P.ADD || spec.sem === 'mod' || BITWISE.has(spec.sem);
      const leftBare = left.open !== undefined && groupsOpen ? left.open : left.tex;
      const unlessBare = (text: string): string => (text === left.tex ? leftBare : text);
      const leftByPrec = left.prec < leftFloor ? paren(left.tex) : leftBare;
      const rightByPrec = right.prec < rightFloor ? paren(right.tex) : right.tex;
      // A coefficient against a literal would read as one number: `2 \cdot 3`.
      const forms = [
        [left.tex, right.tex],
        [unlessBare(atomOrParen(left)), atomOrParen(right)],
        [leftByPrec, rightByPrec],
        [unlessBare(termOrParen(left)), termOrParen(right)],
        [unlessBare(unitOrParen(left)), unitOrParen(right)]
      ];
      let tex = applyTemplate(spec.latex, forms[0], forms[1], forms[2], forms[3], forms[4]);
      // A product written side by side, `c (x + 1)`, would read as a call.
      const readsAsCall = !isScalarLiteral(node.l) && forms[2][1].startsWith('\\left(');
      if (spec.sem === 'coef' && (/^[0-9.]/.test(right.tex) || readsAsCall)) tex = `${forms[2][0]} \\cdot ${forms[2][1]}`;
      return {
        tex,
        prec: spec.rprec,
        open: openForm(spec.latex, [left, right], forms),
        delimited: spec.delimited
      };
    }

    case 'method':
      return emitMethodNode(node, dialect);

    case 'lambda': {
      // A test (`p => p.age >= 18`, `x => !x.done`) is a predicate: the
      // call it is passed to queries a collection, and is not a formula.
      if (isTest(node.body, dialect)) throw syntaxError('predicate lambda');
      // The parameters are variables in the body, whatever they spell.
      const variables = new Set(dialect.variables ?? []);
      for (const p of node.params) variables.add(foldCase(p, dialect));
      const scoped: Dialect = { ...dialect, variables };
      const params = node.params.map((p) => identTex(p, scoped));
      const head = params.length === 1 ? params[0] : paren(params.join(',\\;'));
      return { tex: `${head} \\mapsto ${emitNode(node.body, scoped).tex}`, prec: 1 };
    }

    case 'call':
      // A braced list of arguments is drawn only into a notation of any arity.
      if (node.spread && !spreadsInto(node.name, node.args.length, dialect)) throw syntaxError('braced list');
      return emitCallNode(node.name, node.args, node.named, dialect, node.spread ? 1 : node.args.length);

    default:
      return { tex: '\\square', prec: 100 };
  }
}

/** True when a call reads as a notation that takes any number of arguments, `std::max`. */
function spreadsInto(name: string, arity: number, dialect: Dialect): boolean {
  const hit = resolveName(name, arity, 'free', dialect);
  const n = hit ? notation(hit.key) : undefined;
  return n !== undefined && isVariadic(n);
}

/** Render a whole expression tree to LaTeX. For the tests only; the extension's bundle leaves it out. */
export function toLatex(node: Node, dialect: Dialect): string {
  return emitNode(node, dialect).tex;
}

/**
 * Prepare emitted LaTeX for the renderer. Adds no delimiters: MathJax's
 * `convert()` takes bare TeX.
 */
export function wrapDisplay(tex: string): string {
  return tex;
}

// ---------------------------------------------------------------- the gate

/** What kind of statement a tree came from. */
export interface GateContext {
  /** `assign` has a label; `expr` stands alone; `cond` is an if/while condition. */
  kind: 'assign' | 'expr' | 'cond';
}

/** The ordering comparisons, which are also the angle brackets of a generic. */
const RELATIONAL: ReadonlySet<string> = new Set(['lt', 'gt', 'le', 'ge']);

function hasRelationalChain(node: Node, dialect: Dialect): boolean {
  const children = childrenOf(node);
  if (node.t === 'binary') {
    const spec = infixSpec(node.op, dialect);
    const lspec = node.l.t === 'binary' ? infixSpec(node.l.op, dialect) : undefined;
    if (spec && lspec && RELATIONAL.has(spec.sem) && RELATIONAL.has(lspec.sem)) return true;
  }
  return children.some((c) => hasRelationalChain(c, dialect));
}

/** The meanings of a comparison. */
const COMPARISONS: ReadonlySet<string> = new Set(['eq', 'ne', 'lt', 'gt', 'le', 'ge']);

/**
 * True when an operand of a comparison is itself a comparison that is not
 * a link of a chain: anywhere comparisons do not chain, and where they do,
 * one written in brackets (`flag != (a <= b)` in Python).
 */
function comparedTruth(node: Node, dialect: Dialect): boolean {
  const written = node.t === 'group';
  while (node.t === 'group') node = node.inner;
  if (node.t !== 'binary' || !COMPARISONS.has(infixSpec(node.op, dialect)?.sem ?? '')) return false;
  return written || !dialect.chainsComparisons;
}

/** The meanings that make a value a truth value: a relation or a logical connective. */
const TESTS: ReadonlySet<string> = new Set(['eq', 'ne', 'lt', 'gt', 'le', 'ge', 'lor', 'land', 'lxor']);

/** True when an expression is a test: a relation, a connective or a negation at its root. */
function isTest(node: Node, dialect: Dialect): boolean {
  while (node.t === 'group') node = node.inner;
  if (node.t === 'binary') return TESTS.has(infixSpec(node.op, dialect)?.sem ?? '');
  return node.t === 'unary' && dialect.prefix[node.op]?.sem === 'not';
}

function childrenOf(node: Node): Node[] {
  switch (node.t) {
    case 'binary':
      return [node.l, node.r];
    case 'unary':
    case 'postfix':
    case 'cast':
      return [node.arg];
    case 'group':
      return [node.inner];
    case 'call':
      return [...node.args, ...(node.named ?? []).map((n) => n.value)];
    case 'method':
      return [node.recv, ...node.args, ...(node.named ?? []).map((n) => n.value)];
    case 'index':
      return [node.target, ...node.args];
    case 'cond':
      return [node.test, node.then, node.otherwise];
    case 'lambda':
      return [node.body];
    default:
      return [];
  }
}

/** Words that open a statement in at least one language and name no function. */
const STATEMENT_KEYWORDS: ReadonlySet<string> = new Set([
  'if', 'elif', 'elseif', 'else', 'while', 'for', 'do', 'switch', 'case', 'return', 'throw', 'catch',
  'yield', 'await', 'co_return', 'co_yield', 'co_await', 'until', 'call', 'print', 'println', 'printf',
  'sizeof', 'typeof', 'assert', 'require', 'defer', 'go', 'when', 'match', 'repeat', 'function', 'local',
  'import', 'using', 'use', 'library', 'disp', 'fprintf'
]);

function callsKeyword(node: Node, dialect: Dialect): boolean {
  if (node.t === 'call' && (STATEMENT_KEYWORDS.has(node.name) || dialect.statementCalls?.includes(node.name))) return true;
  return childrenOf(node).some((c) => callsKeyword(c, dialect));
}

/** True when a call or member resolves to the shared vocabulary somewhere in the tree. */
function hasMathematics(node: Node, dialect: Dialect): boolean {
  switch (node.t) {
    case 'binary': {
      const spec = infixSpec(node.op, dialect);
      const real = spec !== undefined && !isTransparent(spec.latex);
      return real || hasMathematics(node.l, dialect) || hasMathematics(node.r, dialect);
    }
    case 'unary': {
      const spec = dialect.prefix[node.op];
      const real = spec !== undefined && !isTransparent(spec.latex);
      return real || hasMathematics(node.arg, dialect);
    }
    case 'postfix': {
      const spec = dialect.postfix[node.op];
      return (spec !== undefined && !isTransparent(spec.latex)) || hasMathematics(node.arg, dialect);
    }
    case 'cast':
      return node.to === 'int' || hasMathematics(node.arg, dialect);
    case 'cond':
      return true;
    case 'num':
      return /[^0-9.]/.test(latexNumber(node.v, dialect).replace(/\\times 10\^\{-?[0-9]+\}/, '').replace(/\s/g, '')) && latexNumber(node.v, dialect).includes('i');
    case 'name':
      return constantLatex(node.v, dialect) !== undefined || isNotationMember(node.v, dialect);
    case 'call':
      // Passed a lambda, a call counts by the mathematics of its arguments
      // alone: `xs.filter(x => x.done)` is the collection's filter.
      if (node.args.some((a) => a.t === 'lambda')) return node.args.some((a) => hasMathematics(a, dialect));
      return isKnownCall(node.name, callArity(node.args, node.named, dialect), dialect) || node.args.some((a) => hasMathematics(a, dialect));
    case 'method': {
      const hit = resolveName(node.name, callArity(node.args, node.named, dialect) + 1, node.paren === false ? 'property' : 'method', dialect);
      return (
        (hit !== undefined && !isTransparent(hit.spec.latex)) ||
        (node.paren !== false && node.args.length === 0 && castOf(node.name, dialect) === 'int') ||
        hasMathematics(node.recv, dialect) ||
        node.args.some((a) => hasMathematics(a, dialect))
      );
    }
    case 'group':
      return hasMathematics(node.inner, dialect);
    case 'lambda':
      return hasMathematics(node.body, dialect);
    case 'index':
      return hasMathematics(node.target, dialect) || node.args.some((a) => hasMathematics(a, dialect));
    default:
      return false;
  }
}

/** `x.abs`, `xs.sum`, `a.T`: a parenless member that is a notation. */
function isNotationMember(name: string, dialect: Dialect): boolean {
  const { path, last } = splitPath(name, dialect);
  if (path.length === 0) return false;
  return resolveName(last, 1, 'property', dialect) !== undefined || castOf(last, dialect) === 'int';
}

/** A call that reaches the vocabulary in either reading, or a known mathematical word. */
function isKnownCall(name: string, arity: number, dialect: Dialect): boolean {
  const { path, last } = splitPath(constructorName(name), dialect);
  const sep = path.length ? lastSeparator(name, dialect) : '';
  const surelyValue = path.length > 0 && !isNamespacePath(path, sep, dialect) && (dialect.dotIsValue === true || isValueQualifier(path));
  const free = surelyValue ? undefined : resolveName(constructorName(name), arity, 'free', dialect);
  if (free && !isTransparent(free.spec.latex)) return true;
  const method = path.length ? resolveName(last, arity + 1, 'method', dialect) : undefined;
  if (method && !isTransparent(method.spec.latex)) return true;
  if (castOf(last, dialect) === 'int') return true;
  if (arity === 0 && path.length && castOf(last, dialect) === 'float') return false;
  return isMathWord(last, dialect) || isMathNamespace(path);
}

/** True when a call is known in any reading, transparent ones included. */
function resolvesAtAll(name: string, arity: number, dialect: Dialect): boolean {
  const { path, last } = splitPath(constructorName(name), dialect);
  if (resolveName(constructorName(name), arity, 'free', dialect)) return true;
  if (path.length && resolveName(last, arity + 1, 'method', dialect)) return true;
  return castOf(last, dialect) !== undefined || isMathWord(last, dialect) || isMathNamespace(path);
}

/**
 * True when the tree calls an unknown function with no arguments
 * (`geom_line()`, `cudaGetLastError()`, `arr.length()`): a function of
 * nothing reads state or does something; it is not a mathematical
 * function application.
 */
function callsNullary(node: Node, dialect: Dialect): boolean {
  if (node.t === 'call' && node.args.length === 0 && !node.named?.length && !resolvesAtAll(node.name, 0, dialect)) {
    // An accessor on a value (`list.size()`, `adj_a.len()`) is a number;
    // a free function of nothing (`geom_line()`, `rand()`) is an action.
    const { path } = splitPath(node.name, dialect);
    const sep = path.length ? lastSeparator(node.name, dialect) : '';
    const onValue = path.length > 0 && !isNamespacePath(path, sep, dialect) && (dialect.dotIsValue === true || isValueQualifier(path) || /^[a-z_]/.test(path[0]));
    if (!onValue) return true;
  }
  return childrenOf(node).some((c) => callsNullary(c, dialect));
}

/**
 * A call drawn only by the generic rule is still worth drawing as the whole
 * value of an assignment (`K = kalman_gain(P, H, R)`), but only when it is a
 * plain function application: a bare name, or a lower-case module path, with
 * arguments. A method on an object (`tex.Sample(samp, uv)`,
 * `d.Round(time.Second)`), a type's constructor (`Vec::with_capacity(n)`)
 * or an empty call (`cudaGetLastError()`) is program structure.
 */
function isPlainApplication(node: Node, dialect: Dialect): boolean {
  if (node.t !== 'call' || node.args.length === 0 || !node.name) return false;
  // A lambda argument counts only by the mathematics in its body.
  if (node.args.some((a) => a.t === 'lambda')) return false;
  if (castOf(node.name, dialect)) return false;
  const { path, last } = splitPath(node.name, dialect);
  if (path.length === 0) return !last.startsWith('@');
  if (dialect.dotIsValue && lastSeparator(node.name, dialect) === '.') return false;
  // An unknown function reached through the crate's own module path
  // (`crate::isosig::f`, `self::util::f`) is program structure; a library
  // path (`std::expint(x)`, `scipy.special.f(x)`) stays drawn.
  if (lastSeparator(node.name, dialect) === '::' && ['crate', 'self', 'super'].includes(path[0])) return false;
  return path.every((seg) => /^[a-z][a-z0-9_]*$/.test(seg)) && /^[a-z]/.test(last) && squash(last) !== 'new';
}

/**
 * Whether a tree is worth drawing as a formula.
 *
 * Drawn: anything with a real operator, a notation of the shared
 * vocabulary, a named constant or an imaginary literal; and, as an
 * assignment's whole value, a plain function application (not one that is
 * passed a lambda, which counts only by the mathematics in its body).
 *
 * Not drawn: names, numbers and plain subscripts on their own, a statement
 * that is a bare call to an unknown function (an API call, `print(...)`),
 * a statement keyword used as a call, and outside the languages that chain
 * comparisons, a chain of `<`/`>` that is really a generic argument list.
 */
export function isMathematical(node: Node, dialect: Dialect, ctx: GateContext = { kind: 'expr' }): boolean {
  if (callsKeyword(node, dialect)) return false;
  if (callsNullary(node, dialect)) return false;
  if (!dialect.chainsComparisons && hasRelationalChain(node, dialect)) return false;
  let root = node;
  while (root.t === 'group') root = root.inner;
  if (ctx.kind === 'cond') {
    if (root.t !== 'binary' && root.t !== 'unary') return false;
    return hasMathematics(root, dialect);
  }
  if (ctx.kind === 'expr' && (root.t === 'call' || root.t === 'method')) {
    // A statement that is one call does something; it is a formula only
    // when the call itself is a notation.
    if (root.t === 'call' && !isKnownCall(root.name, callArity(root.args, root.named, dialect), dialect)) return false;
    if (root.t === 'method' && !resolveName(root.name, callArity(root.args, root.named, dialect) + 1, root.paren === false ? 'property' : 'method', dialect)) return false;
  }
  if (hasMathematics(node, dialect)) return true;
  return ctx.kind === 'assign' && isPlainApplication(root, dialect);
}
