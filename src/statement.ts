/**
 * Statements, read through the language's syntax.
 *
 * A line of code is split into statements at top-level `;`, and each
 * statement is read with the language's own lexer: what assigns (`=`, `:=`,
 * `<-`, `▶`), what updates (`+=`), which words declare (`let`, `val`,
 * `double`), how a type is annotated (`x: f64`, `var x float64`,
 * `real(dp) :: x`) and which words open a condition. The result is the
 * expression text plus the target it is given to, as source text, and what
 * kind of statement it was. Drawing the target is the emitter's job.
 *
 * Anything this does not recognise is not a statement it returns: the
 * cardinal rule again, at the statement level.
 */

import { rethrowFault, tokenize } from './lexer';
import type { Dialect, Limits, Token } from './types';

/** One statement on a line. */
export interface Statement {
  /** `assign` gives a value to a target; `update` changes one (`+=`); `expr` stands alone; `cond` is a condition. */
  kind: 'assign' | 'update' | 'expr' | 'cond' | 'define' | 'equation';
  /** The expression source. */
  text: string;
  /** The target's source text: one name, an indexed or field target, or several for a tuple. */
  targets?: string[];
  /** For `update`: the infix operator the update applies (`+` for `+=`). */
  op?: string;
  /** True when the target was declared with an integer type (`int half = ...`). */
  declaredInt?: boolean;
  /** The type's own words written before the target (`double complex z = ...` gives `double`, `complex`; `std::complex<double>` gives none). */
  typeWords?: string[];
  /** True for a declaration that writes no type (`let r = ...`): the target takes the value's own type. */
  inferred?: boolean;
  /** A type annotation of one word (`let y: i32 = ...`, Go's `var q int = ...`). */
  annotation?: string;
  /** The type written before the target, without spaces (`arma::mat`, `std::string`, `glm::vec3`). */
  typeText?: string;
  /**
   * For `assign`: the `=` is an equation's, not an assignment's (Modelica's
   * equation section), so `x = 2*x + 1` is drawn with `=` even when the
   * target is on the right.
   */
  equation?: boolean;
  /** For `equation`: the left side's source (`text` is the right side). */
  lhs?: string;
  /** For `define`: the function name and its parameter names. */
  fn?: { name: string; params: string[] };
}

/** Words that open a definition of a named function. */
const DEFINE_WORDS: ReadonlySet<string> = new Set(['fun', 'def', 'fn', 'func', 'function']);

/** Words after which a statement is program structure, never a formula. */
const STRUCTURE_WORDS: ReadonlySet<string> = new Set([
  'for', 'foreach', 'import', 'use', 'using', 'package', 'module', 'program', 'subroutine', 'class', 'struct',
  'enum', 'interface', 'trait', 'impl', 'type', 'typedef', 'namespace', 'template', 'extern', 'export',
  'case', 'switch', 'match', 'when', 'try', 'catch', 'throw', 'raise', 'goto', 'break', 'continue', 'end',
  'endif', 'enddo', 'do', 'then', 'begin', 'with', 'from', 'library', 'require', 'include', 'implicit',
  'contains', 'print', 'write', 'read', 'call', 'echo', 'puts', 'defer', 'go', 'select', 'unsafe', 'async',
  'await', 'yield', 'del', 'pass', 'global', 'nonlocal', 'assert', 'lambda', 'object', 'sealed', 'data',
  'abstract', 'override', 'virtual', 'friend', 'operator', 'new', 'delete', 'is', 'not', 'in', 'of',
  'repeat', 'else', 'elif', 'except', 'finally', 'loop', 'step', 'local function'
]);

/** Brace-free conditions for languages without condition words: `if (c)` only. */
const C_CONDITION_WORDS: ReadonlySet<string> = new Set(['if', 'while']);

const OPEN = new Set(['(', '[', '{']);
const CLOSE = new Set([')', ']', '}']);

/**
 * Split `code` at `;` outside brackets. A `;` inside one of the language's
 * operators (Wolfram's `/;` and `;;`) separates nothing.
 */
function splitSemicolons(code: string, dialect: Dialect): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  const spelled = dialect.operators.filter((o) => o.length > 1 && o.includes(';'));
  let depth = 0;
  let from = 0;
  for (let i = 0; i < code.length; i++) {
    const c = code[i];
    if (c === '(' || c === '[' || c === '{') depth++;
    else if (c === ')' || c === ']' || c === '}') depth--;
    else if (c === ';' && spelled.length && spelled.some((o) => insideOperator(code, i, o))) {
      i = Math.max(i, operatorEnd(code, i, spelled) - 1);
    } else if (c === ';' && depth <= 0) {
      out.push([from, i]);
      from = i + 1;
    }
  }
  out.push([from, code.length]);
  return out;
}

/** True when the `;` at `i` is part of an occurrence of operator `o`. */
function insideOperator(code: string, i: number, o: string): boolean {
  for (let k = 0; k < o.length; k++) if (o[k] === ';' && code.startsWith(o, i - k)) return true;
  return false;
}

/** The end of the longest operator spelling covering index `i`. */
function operatorEnd(code: string, i: number, spelled: string[]): number {
  let end = i + 1;
  for (const o of spelled) {
    for (let k = 0; k < o.length; k++) if (code.startsWith(o, i - k)) end = Math.max(end, i - k + o.length);
  }
  return end;
}

/** The index of the token that closes the bracket opened at `open`, or -1. */
function matching(toks: Token[], open: number): number {
  let depth = 0;
  for (let i = open; i < toks.length; i++) {
    const t = toks[i];
    if (t.kind === 'punct' && OPEN.has(t.text)) depth++;
    else if (t.kind === 'punct' && CLOSE.has(t.text)) {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

/** Indices of top-level tokens satisfying `pred` within [from, to). */
function topLevel(toks: Token[], from: number, to: number, pred: (t: Token) => boolean): number[] {
  const out: number[] = [];
  let depth = 0;
  for (let i = from; i < to; i++) {
    const t = toks[i];
    if (t.kind === 'punct' && OPEN.has(t.text)) depth++;
    else if (t.kind === 'punct' && CLOSE.has(t.text)) depth--;
    else if (depth === 0 && pred(t)) out.push(i);
  }
  return out;
}

/** The source text covered by tokens [from, to). */
function slice(text: string, toks: Token[], from: number, to: number): string {
  if (to <= from) return '';
  const end = toks[to - 1].pos + toks[to - 1].text.length;
  return text.slice(toks[from].pos, end).trim();
}

/** True when a token is a word that compares case-insensitively equal to `word` under the dialect's rules. */
function isWord(t: Token | undefined, words: ReadonlySet<string> | readonly string[] | undefined, dialect: Dialect): boolean {
  if (!t || t.kind !== 'ident' || !words) return false;
  const text = dialect.caseInsensitive ? t.text.toLowerCase() : t.text;
  if (words instanceof Set) return words.has(text) || words.has(t.text);
  return (words as readonly string[]).some((w) => w === t.text || (dialect.caseInsensitive && w.toLowerCase() === text));
}

/**
 * The start of the trailing target in `toks[from, to)`: a name, possibly
 * qualified, indexed or dereferenced (`y`, `self.x`, `w[j]`, `y(k)`,
 * `obj.v[i].x`). Returns -1 when the tokens do not end in one.
 */
function trailingTarget(toks: Token[], from: number, to: number, dialect: Dialect): number {
  let i = to - 1;
  for (;;) {
    if (i < from) return -1;
    const t = toks[i];
    if (t.kind === 'punct' && (t.text === ']' || t.text === ')')) {
      // Walk back to the matching opener.
      let depth = 0;
      let j = i;
      for (; j >= from; j--) {
        const u = toks[j];
        if (u.kind === 'punct' && CLOSE.has(u.text)) depth++;
        else if (u.kind === 'punct' && OPEN.has(u.text)) {
          depth--;
          if (depth === 0) break;
        }
      }
      if (j < from) return -1;
      i = j - 1;
      continue;
    }
    if (t.kind !== 'ident') return -1;
    // A qualifier before the name: `self.x`, `a%b`, `df$col`.
    if (i - 1 >= from && toks[i - 1].kind === 'op' && dialect.member.includes(toks[i - 1].text)) {
      i -= 2;
      continue;
    }
    return i;
  }
}

/** The index of the `>` that closes the `<` at `open`, or -1. */
function closingAngle(toks: Token[], open: number): number {
  let depth = 0;
  for (let i = open; i < toks.length; i++) {
    if (toks[i].text === '<') depth++;
    else if (toks[i].text === '>') depth--;
    else if (toks[i].text === '>>' || toks[i].text === '>=' || toks[i].text === '<=') return -1;
    if (depth === 0) return i;
  }
  return -1;
}

/** The `<`/`>` nesting at token `at`, counted from `from`. */
function angleDepth(toks: Token[], from: number, at: number): number {
  let depth = 0;
  for (let i = from; i < at; i++) {
    if (toks[i].text === '<') depth++;
    else if (toks[i].text === '>') depth--;
    else if (toks[i].text === '>>') depth -= 2;
  }
  return Math.max(depth, 0);
}

/**
 * The words of a type written before a name that are the type's own words:
 * `double complex` gives `double`, `complex`. A word in a template's
 * brackets, after a member operator, or before `<` or a member operator
 * belongs to another type or a namespace (`std::complex<double>` gives none).
 */
function plainTypeWords(toks: Token[], from: number, to: number, dialect: Dialect): string[] {
  const words: string[] = [];
  let depth = 0;
  for (let i = from; i < to; i++) {
    const t = toks[i];
    if (t.text === '<') depth++;
    else if (t.text === '>') depth--;
    else if (t.text === '>>') depth -= 2;
    if (t.kind !== 'ident' || depth > 0) continue;
    const before = i > from ? toks[i - 1].text : '';
    const after = i + 1 < to ? toks[i + 1].text : '';
    if (dialect.member.includes(before) || dialect.member.includes(after) || after === '<') continue;
    words.push(t.text);
  }
  return words;
}

/** True when tokens [from, to) can only be a type (or declaration words) written before a declared name. */
function isTypePrefix(toks: Token[], from: number, to: number): boolean {
  for (let i = from; i < to; i++) {
    const t = toks[i];
    if (t.kind === 'ident' || t.kind === 'num') continue;
    if (['::', '<', '>', '>>', ',', '*', '&', '.', '?', '[', ']', '(', ')', '@'].includes(t.text)) continue;
    return false;
  }
  return true;
}

/**
 * `f[x_, y_]` in tokens [from, to): the function's name and parameters.
 * `undefined` when there is no blank at all (an ordinary target), `null`
 * for any other pattern (`x_Real`, `f[x_?NumericQ]`, `f[0]`, `x__`).
 */
function patternDefinition(toks: Token[], from: number, to: number): { name: string; params: string[] } | null | undefined {
  if (!toks.slice(from, to).some((t) => t.kind === 'op' && t.text.startsWith('_'))) return undefined;
  if (toks[from].kind !== 'ident' || toks[from + 1]?.text !== '[' || toks[to - 1].text !== ']') return null;
  const params: string[] = [];
  for (let i = from + 2; i < to - 1; i += 3) {
    if (toks[i].kind !== 'ident' || toks[i + 1].text !== '_') return null;
    params.push(toks[i].text);
    const after = toks[i + 2];
    if (i + 2 === to - 1) return { name: toks[from].text, params };
    if (after.text !== ',') return null;
  }
  return null;
}

/**
 * True when tokens [from, to) are an expression that is not a plain target:
 * no two names side by side (a declaration's type and name), no `=` (a
 * modifier, `x(start = 0)`), no declaration word, and something other than
 * names, member separators and subscripts.
 */
function isEquationSide(toks: Token[], from: number, to: number, dialect: Dialect): boolean {
  if (from >= to || isWord(toks[from], dialect.declWords, dialect)) return false;
  let plain = true;
  let depth = 0;
  for (let i = from; i < to; i++) {
    const t = toks[i];
    if (t.kind === 'ident' && toks[i + 1]?.kind === 'ident' && i + 1 < to) return false;
    if (t.kind === 'op' && (dialect.assign.includes(t.text) || t.text === '=')) return false;
    if (t.kind === 'str') return false;
    if (t.text === '[') depth++;
    else if (t.text === ']') depth--;
    else if (depth === 0 && !(t.kind === 'ident' || (t.kind === 'op' && dialect.member.includes(t.text)))) plain = false;
  }
  return !plain;
}

/** The parameter names of a parameter list: `r: Double`, `double r` and `r` all give `r`. */
function paramNames(toks: Token[], from: number, to: number): string[] | undefined {
  const names: string[] = [];
  if (from >= to) return names;
  const commas = [from - 1, ...topLevel(toks, from, to, (t) => t.text === ','), to];
  for (let k = 0; k + 1 < commas.length; k++) {
    const a = commas[k] + 1;
    const b = commas[k + 1];
    const colon = topLevel(toks, a, b, (t) => t.text === ':')[0];
    const eq = topLevel(toks, a, b, (t) => t.text === '=')[0];
    const end = colon ?? eq ?? b;
    const idents = toks.slice(a, end).filter((t) => t.kind === 'ident');
    const name = colon !== undefined ? idents[0] : idents[idents.length - 1];
    if (!name) return undefined;
    names.push(name.text);
  }
  return names;
}

/**
 * The statements in the code half of one line, in order, at most `cap`.
 * The comment has already been removed.
 */
export function lineStatements(code: string, dialect: Dialect, limits: Limits, cap = 4): Statement[] {
  if (code.length > 20000) return [];
  const out: Statement[] = [];
  // Names an earlier statement of the line declares with an integer type
  // and no value (`int k; k = x * 0.5;`): later assignments to them are
  // integer declarations too.
  const intNames = new Set<string>();
  for (const [a, b] of splitSemicolons(code, dialect)) {
    if (out.length >= cap) break;
    const seg = code.slice(a, b);
    if (!seg.trim()) continue;
    if (seg.length > limits.maxChars) continue;
    const declares = valuelessIntDeclaration(seg, dialect, limits);
    if (declares) {
      intNames.add(declares);
      continue;
    }
    const statement = readStatement(seg, dialect, limits);
    if (!statement) continue;
    for (const s of statement) {
      if (s.kind === 'assign' && s.targets?.length === 1 && intNames.has(s.targets[0].trim())) s.declaredInt = true;
    }
    out.push(...statement);
  }
  return out.slice(0, cap);
}

/** The name `int k` or `unsigned long n` declares with an integer type and no value, if the segment is one. */
function valuelessIntDeclaration(seg: string, dialect: Dialect, limits: Limits): string | undefined {
  if (!dialect.intTypes?.length) return undefined;
  let toks: Token[];
  try {
    toks = tokenize(seg, limits, dialect.identExtra, dialect);
  } catch (e) {
    rethrowFault(e);
    return undefined;
  }
  if (toks.length && toks[toks.length - 1].kind === 'eof') toks = toks.slice(0, -1);
  if (toks.length < 2 || toks.some((t) => t.kind !== 'ident')) return undefined;
  const words = toks.slice(0, -1).map((t) => t.text);
  const ints = dialect.intTypes;
  if (!words.some((w) => ints.includes(w))) return undefined;
  if (words.some((w) => !ints.includes(w) && !(dialect.declWords ?? []).includes(w))) return undefined;
  if (words.some((w) => (dialect.floatTypes ?? []).includes(w))) return undefined;
  return toks[toks.length - 1].text;
}

/**
 * True when every brace in `toks` encloses a flat list that is a call's
 * only argument: `f({a, b})`, never `if (c) {`, `{a, {b}}` or `f({a}, b)`.
 */
function bracesAreArgumentLists(toks: Token[]): boolean {
  for (let i = 0; i < toks.length; i++) {
    const t = toks[i];
    if (t.kind !== 'punct') continue;
    if (t.text === '}') return false; // a close with no open before it
    if (t.text !== '{') continue;
    if (i < 2 || toks[i - 1].text !== '(' || toks[i - 2].kind !== 'ident') return false;
    let j = i + 1;
    while (j < toks.length && !(toks[j].kind === 'punct' && (toks[j].text === '}' || toks[j].text === '{'))) j++;
    if (j >= toks.length || toks[j].text !== '}' || toks[j + 1]?.text !== ')') return false;
    i = j + 1;
  }
  return true;
}

function readStatement(seg: string, dialect: Dialect, limits: Limits): Statement[] | undefined {
  const trimmed = seg.trim();
  if (dialect.directiveLeads?.some((lead) => trimmed.startsWith(lead))) return undefined;
  if (dialect.refuse?.some((r) => trimmed.includes(r))) return undefined;
  // Braces open or close a block: a header, a lambda, a table, not a formula.
  // Where a braced list may be a call's only argument, that one form stays.
  const braces = trimmed.includes('{') || trimmed.includes('}');
  if (braces && !dialect.braceLists) return undefined;

  let toks: Token[];
  try {
    toks = tokenize(seg, limits, dialect.identExtra, dialect);
  } catch (e) {
    rethrowFault(e);
    return undefined; // a string, a character the language does not have
  }
  // Drop the eof token.
  if (toks.length && toks[toks.length - 1].kind === 'eof') toks = toks.slice(0, -1);
  // A description string after a declaration or an equation (Modelica's
  // `parameter Real R = 1 "Resistance"`) documents it: it is not read.
  const n = toks.length;
  if (dialect.descriptionStrings && n >= 2 && toks[n - 1].kind === 'str') {
    const before = toks[n - 2];
    if (before.kind === 'ident' || before.kind === 'num' || before.text === ')' || before.text === ']') toks = toks.slice(0, -1);
  }
  // A bounded type, Stan's `real<lower=0> sigma`: the bounds are part of
  // the type, and their `=` assigns nothing. Unbalanced, nothing is read.
  if (isWord(toks[0], dialect.boundedTypes, dialect) && toks[1]?.text === '<') {
    const close = closingAngle(toks, 1);
    if (close < 0) return undefined;
    toks = [toks[0], ...toks.slice(close + 1)];
  }
  if (braces && !bracesAreArgumentLists(toks)) return undefined;
  return readTokens(seg, toks, 0, toks.length, dialect, 0);
}

function readTokens(seg: string, toks: Token[], from: number, to: number, dialect: Dialect, nesting: number): Statement[] | undefined {
  if (from >= to || nesting > 2) return undefined;
  const first = toks[from];

  // Python's block header with a statement after it: `if c: y = a * b`.
  if (first.kind === 'ident' && dialect.ternary === 'python') {
    const colon = topLevel(toks, from, to, (t) => t.text === ':')[0];
    if (colon !== undefined && ['if', 'elif', 'else', 'while', 'for', 'with', 'try', 'except', 'finally', 'def', 'class', 'lambda'].includes(first.text)) {
      return colon + 1 < to && first.text !== 'def' && first.text !== 'class' && first.text !== 'lambda'
        ? readTokens(seg, toks, colon + 1, to, dialect, nesting + 1)
        : undefined;
    }
  }

  // A `return` hands a value back to a caller; the formula that matters is
  // where the value was computed. Not drawn, as before.
  if (first.kind === 'ident' && first.text === 'return') return undefined;

  // A label before a statement: `case 1: y = a * b`, `case _: ...`,
  // `default: ...`. With the colon straight after it, `case` is a name
  // being annotated (`case: int = a * b`).
  if (first.kind === 'ident' && (first.text === 'case' || first.text === 'default') && toks[from + 1]?.text !== ':') {
    const colon = topLevel(toks, from + 1, to, (t) => t.text === ':')[0];
    return colon !== undefined && colon + 1 < to ? readTokens(seg, toks, colon + 1, to, dialect, nesting + 1) : undefined;
  }

  // Conditions.
  const condWords = dialect.conditionWords;
  if (isWord(first, condWords, dialect) || (first.kind === 'ident' && C_CONDITION_WORDS.has(first.text) && toks[from + 1]?.text === '(')) {
    let a = from + 1;
    let b = to;
    if (toks[a]?.text === '(') {
      const close = matching(toks, a);
      if (close < 0) return undefined;
      if (close + 1 < b) {
        // `IF (c) stmt`, `if (c) stmt`: the statement is what is drawn.
        const rest = toks[close + 1];
        if (rest.kind === 'ident' && ['then', 'THEN', 'Then', 'do'].includes(rest.text)) {
          if (close + 2 < b) return undefined;
        } else {
          return readTokens(seg, toks, close + 1, b, dialect, nesting + 1);
        }
      }
      a += 1;
      b = close;
    }
    // Lua `if c then`, `while c do`.
    while (b > a && toks[b - 1].kind === 'ident' && ['then', 'do', 'THEN'].includes(toks[b - 1].text)) b--;
    if (b <= a) return undefined;
    if (!isWord(first, condWords, dialect)) return undefined;
    return [{ kind: 'cond', text: slice(seg, toks, a, b) }];
  }

  // Named function definitions: `fun area(r: Double) = ...`, `def f(x): T = ...`.
  if (first.kind === 'ident' && DEFINE_WORDS.has(first.text)) {
    const name = toks[from + 1];
    if (!name || name.kind !== 'ident' || toks[from + 2]?.text !== '(') return undefined;
    const close = matching(toks, from + 2);
    if (close < 0) return undefined;
    const eq = topLevel(toks, close + 1, to, (t) => t.text === '=')[0];
    if (eq === undefined || eq + 1 >= to) return undefined;
    // Between `)` and `=` only a return type may appear.
    if (eq > close + 1 && toks[close + 1].text !== ':') return undefined;
    const params = paramNames(toks, from + 3, close);
    if (!params) return undefined;
    return [{ kind: 'define', text: slice(seg, toks, eq + 1, to), fn: { name: name.text, params } }];
  }

  if (isWord(first, STRUCTURE_WORDS, dialect) && toks[from + 1]?.text !== ':') return undefined;

  // Assignments, updates and store-right forms.
  const assignOps = new Set([...dialect.assign, ...dialect.compound, ...(dialect.storeRight ?? [])]);
  const at = topLevel(toks, from, to, (t) => t.kind === 'op' && assignOps.has(t.text));
  if (at.length > 1) return undefined; // chained assignment; not worth guessing at
  if (at.length === 0) {
    if (topLevel(toks, from, to, (t) => t.text === ',').length) return undefined;
    // A declaration with no value (`double x`, `local t`) is not a formula.
    if (isWord(first, dialect.declWords, dialect)) return undefined;
    return [{ kind: 'expr', text: slice(seg, toks, from, to) }];
  }

  const k = at[0];
  const op = toks[k].text;
  // A definition by pattern, Wolfram's `f[x_, y_] := x^2 + y`: the
  // function of its parameters. Any other pattern is not read.
  if (dialect.patternBlanks && (op === ':=' || op === '=')) {
    const fn = patternDefinition(toks, from, k);
    if (fn === null) return undefined;
    if (fn && k + 1 < to) return [{ kind: 'define', text: slice(seg, toks, k + 1, to), fn }];
  }
  // An equation, Modelica's `m*der(v) = F`: a left side that is an
  // expression rather than a target is one side of the equation.
  if (dialect.equations && op === '=' && isEquationSide(toks, from, k, dialect) && k + 1 < to) {
    return [{ kind: 'equation', lhs: slice(seg, toks, from, k), text: slice(seg, toks, k + 1, to) }];
  }
  let lhsFrom = from;
  let lhsTo = k;
  let rhsFrom = k + 1;
  let rhsTo = to;
  if (dialect.storeRight?.includes(op)) {
    [lhsFrom, lhsTo, rhsFrom, rhsTo] = [k + 1, to, from, k];
  }
  if (rhsFrom >= rhsTo || lhsFrom >= lhsTo) return undefined;

  // Declaration words before the target. One may be a type itself: C's `unsigned k = ...`.
  let declared = false;
  let intWord = false;
  while (lhsFrom < lhsTo && isWord(toks[lhsFrom], dialect.declWords, dialect)) {
    if ((dialect.intTypes ?? []).includes(toks[lhsFrom].text)) intWord = true;
    lhsFrom++;
    declared = true;
  }
  if (lhsFrom >= lhsTo) return undefined;

  // Fortran's `real(dp), parameter :: x`: the names follow the `::`.
  // Julia's `x::Float64 = ...`: the name comes first, the type after.
  let colonType: string | undefined;
  if (dialect.colonsAnnotate) {
    const dc = topLevel(toks, lhsFrom, lhsTo, (t) => t.text === '::');
    if (dc.length > 1) return undefined;
    if (dc.length) {
      if (dc[0] + 2 !== lhsTo || toks[dc[0] + 1].kind !== 'ident') return undefined;
      colonType = toks[dc[0] + 1].text;
      lhsTo = dc[0];
    }
  } else if (!dialect.member.includes('::')) {
    const dc = topLevel(toks, lhsFrom, lhsTo, (t) => t.text === '::');
    if (dc.length) lhsFrom = dc[dc.length - 1] + 1;
  }
  // Annotation: `x: f64`, `val r: Double`. The name comes before the colon.
  const colon = topLevel(toks, lhsFrom, lhsTo, (t) => t.text === ':');
  let typed = colon.length > 0 || colonType !== undefined;
  let annotation: string | undefined = colonType;
  if (colon.length) {
    if (colon[0] + 2 === lhsTo && toks[colon[0] + 1].kind === 'ident') annotation = toks[colon[0] + 1].text;
    lhsTo = colon[0];
  }
  // Go's `var x float64`: the name comes first.
  if (declared && dialect.typeAfterName && toks[lhsFrom].kind === 'ident') {
    if (lhsTo > lhsFrom + 1) typed = true;
    if (lhsTo === lhsFrom + 2 && toks[lhsFrom + 1].kind === 'ident') annotation = toks[lhsFrom + 1].text;
    lhsTo = lhsFrom + 1;
  }
  if (lhsFrom >= lhsTo) return undefined;

  // Tuple targets: `a, b = ...`, `(q, r) = ...`, `[q, r] = ...`.
  let tFrom = lhsFrom;
  let tTo = lhsTo;
  if ((toks[tFrom].text === '(' || toks[tFrom].text === '[') && matching(toks, tFrom) === tTo - 1) {
    const commasIn = topLevel(toks, tFrom + 1, tTo - 1, (t) => t.text === ',');
    if (commasIn.length) {
      tFrom++;
      tTo--;
    }
  }
  // Commas inside a generic type (`Map<String, Integer> counts`) do not
  // separate targets.
  const commas = topLevel(toks, tFrom, tTo, (t) => t.text === ',').filter((c) => angleDepth(toks, tFrom, c) === 0);
  const targets: string[] = [];
  let declaredInt = false;
  let typeWords: string[] | undefined;
  let typeText: string | undefined;
  if (commas.length) {
    const cuts = [tFrom - 1, ...commas, tTo];
    for (let c = 0; c + 1 < cuts.length; c++) {
      const a = cuts[c] + 1;
      const b = cuts[c + 1];
      const start = trailingTarget(toks, a, b, dialect);
      if (start !== a) return undefined;
      targets.push(slice(seg, toks, a, b));
    }
  } else {
    const start = trailingTarget(toks, tFrom, tTo, dialect);
    if (start < 0) return undefined;
    if (start > tFrom) {
      // `double y`, `const float k`, `std::vector<double> v`: a type first.
      if (!isTypePrefix(toks, tFrom, start)) return undefined;
      // The type is written before a name, so the name has no subscript or call.
      if (toks[start + 1] && start + 1 < tTo && toks[start + 1].text === '(') return undefined;
      // An integer word beside a floating one is a floating type: `long double`.
      const words = toks.slice(tFrom, start).filter((t) => t.kind === 'ident').map((t) => t.text);
      declaredInt = (intWord || words.some((w) => (dialect.intTypes ?? []).includes(w))) && !words.some((w) => (dialect.floatTypes ?? []).includes(w));
      typeWords = plainTypeWords(toks, tFrom, start, dialect);
      typeText = toks.slice(tFrom, start).map((t) => t.text).join('');
    } else if (intWord) {
      declaredInt = true;
    }
    targets.push(slice(seg, toks, start, tTo));
    // An annotated integer type is a declared one where it decides what `/`
    // does; Python's `x: int = n / 2` still divides exactly.
    const typedQuotient = dialect.intQuotient || dialect.contextQuotient || dialect.unstatedQuotient;
    if (annotation && typedQuotient && (dialect.intTypes ?? []).includes(annotation)) declaredInt = true;
  }

  const text = slice(seg, toks, rhsFrom, rhsTo);
  if (!text) return undefined;

  if (dialect.compound.includes(op)) {
    const infixOp = op.slice(0, -1);
    if (!Object.prototype.hasOwnProperty.call(dialect.infix, infixOp) || targets.length !== 1) return undefined;
    return [{ kind: 'update', text, targets, op: infixOp }];
  }

  // A function definition by assignment: Julia's `f(x) = x^2 + 1`, or a
  // TypeScript arrow `const gain = (s: number): number => k / (s + 1)`.
  const arrow = topLevel(toks, rhsFrom, rhsTo, (t) => t.text === '=>');
  if (arrow.length === 1 && toks[rhsFrom].text === '(' && targets.length === 1 && /^[A-Za-z_]\w*$/.test(targets[0])) {
    const close = matching(toks, rhsFrom);
    if (close < 0 || close > arrow[0]) return undefined;
    if (close + 1 < arrow[0] && toks[close + 1].text !== ':') return undefined;
    const params = paramNames(toks, rhsFrom + 1, close);
    if (!params || arrow[0] + 1 >= rhsTo) return undefined;
    return [{ kind: 'define', text: slice(seg, toks, arrow[0] + 1, rhsTo), fn: { name: targets[0], params } }];
  }

  const statement: Statement = { kind: 'assign', text, targets };
  if (dialect.equations && op === '=') statement.equation = true;
  if (declaredInt) statement.declaredInt = true;
  if (typeWords?.length) statement.typeWords = typeWords;
  if (typeText) statement.typeText = typeText;
  if (annotation && targets.length === 1) statement.annotation = annotation;
  if (declared && !typed && !typeWords && targets.length === 1) statement.inferred = true;
  return [statement];
}
