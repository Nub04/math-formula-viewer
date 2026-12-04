/**
 * Lexer and Pratt parser for a term language (Lean 4).
 *
 * Application is juxtaposition (`f x y`), binders run to the end of the
 * term, and every precedence is the language's own: the table's numbers are
 * Lean's (`infixl:65 " + "`, `prefix:max "√"`). Anything the grammar does not
 * spell, or spells in a form this reader does not follow, throws: a term that
 * is not understood is not drawn.
 *
 * No regular expression touches the source; every loop is bounded by the
 * limits.
 */

import type { Limits, NumClass, TermGrammar } from '../types';

/**
 * Why a statement is not drawn: text the reader does not read, or reads
 * and refuses. Anything else thrown while drawing is a fault.
 */
export class TermError extends Error {}

/** Precedence of an application argument and of the atoms (Lean's `max`). */
export const MAX = 1024;
/** Lean's `arg`: the least precedence an application argument may have. */
const ARG = 1023;
/** Lean's `lead`: the precedence of an application and of `∀`, `∃`, `fun`. */
const LEAD = 1022;

// ------------------------------------------------------------ grammar

const INFIX_MEANINGS = new Set([
  'add', 'sub', 'mul', 'div', 'mod', 'pow', 'smul', 'comp', 'eq', 'ne', 'lt', 'gt', 'le', 'ge', 'dvd',
  'mem', 'notmem', 'subseteq', 'subset', 'and', 'or', 'imp', 'iff'
]);
const PREFIX_MEANINGS = new Set(['neg', 'not', 'sqrt', 'coe']);
const POSTFIX_MEANINGS = new Set(['inv', 'factorial']);
const BINDER_MEANINGS = new Set(['forall', 'exists', 'sum', 'prod', 'int', 'fun']);
const DELIM_MEANINGS = new Set(['abs', 'norm', 'floor', 'ceil']);
const SETS = new Set(['nat', 'int', 'rat', 'real', 'complex']);
const CLASSES = new Set(['N', 'Z', 'F', 'U']);
const FUNCTION_MEANINGS = new Set(['max', 'min', 'abs', 'binomial', 'factorial', 'gcd', 'lcm', 'generic', 'range', 'Icc', 'Ico']);

/** Punctuation every term language here uses. */
const PUNCT = ['(', ')', ',', ':', ':=', '=>', '↦', '..', '!=', '&&', '==', '·', '⟨', '⟩', '{', '}', '[', ']', '@', '$', '<|', '|>'];

/** A grammar checked and indexed for the lexer and parser. */
export interface Grammar {
  raw: TermGrammar;
  /** Every operator and punctuation spelling, longest first. */
  spellings: string[];
  /** Spelling -> binder meaning, for word binders (`fun`) too. */
  binders: Map<string, string>;
  reserved: Set<string>;
  declarations: Set<string>;
  modifiers: Set<string>;
  /** Closing delimiter -> opening delimiter, for the openers that differ from their closers. */
  closers: Set<string>;
}

const own = (o: object, k: string): boolean => Object.prototype.hasOwnProperty.call(o, k);

/** Check a grammar's meanings against the closed sets above, and index it. Throws when one is unknown. */
export function compileGrammar(g: TermGrammar): Grammar {
  const bad = (what: string): never => {
    throw new TermError(`term grammar: ${what}`);
  };
  for (const [k, v] of Object.entries(g.infix ?? bad('infix'))) {
    if (!Array.isArray(v) || v.length !== 3 || typeof v[0] !== 'number' || !INFIX_MEANINGS.has(v[1]) || !['L', 'R', 'N'].includes(v[2])) bad(`infix ${k}`);
  }
  for (const [k, v] of Object.entries(g.prefix ?? bad('prefix'))) {
    if (!Array.isArray(v) || v.length !== 3 || typeof v[0] !== 'number' || !PREFIX_MEANINGS.has(v[1]) || typeof v[2] !== 'number') bad(`prefix ${k}`);
  }
  for (const [k, v] of Object.entries(g.postfix ?? bad('postfix'))) {
    if (!Array.isArray(v) || v.length !== 2 || typeof v[0] !== 'number' || !POSTFIX_MEANINGS.has(v[1])) bad(`postfix ${k}`);
  }
  for (const [k, v] of Object.entries(g.binders ?? bad('binders'))) if (!BINDER_MEANINGS.has(v)) bad(`binder ${k}`);
  for (const [k, v] of Object.entries(g.delims ?? bad('delims'))) {
    if (!Array.isArray(v) || v.length < 2 || v.length > 3 || typeof v[0] !== 'string' || !DELIM_MEANINGS.has(v[1]) || (v.length === 3 && v[2] !== 'tight')) bad(`delim ${k}`);
  }
  for (const [k, v] of Object.entries(g.types ?? bad('types'))) {
    if (!Array.isArray(v) || v.length !== 2 || !CLASSES.has(v[0]) || !SETS.has(v[1])) bad(`type ${k}`);
  }
  for (const [k, v] of Object.entries(g.values ?? bad('values'))) if (v !== 'pi') bad(`value ${k}`);
  for (const [k, v] of Object.entries(g.functions ?? bad('functions'))) {
    const slash = k.lastIndexOf('/');
    if (slash <= 0 || !(Number(k.slice(slash + 1)) >= 1)) bad(`function ${k}`);
    if (!Array.isArray(v) || v.length !== 3 || !FUNCTION_MEANINGS.has(v[0]) || !CLASSES.has(v[1]) || !CLASSES.has(v[2])) bad(`function ${k}`);
  }
  for (const list of [g.fieldNamespaces, g.wrapping, g.declarations, g.modifiers, g.reserved]) if (!Array.isArray(list)) bad('word list');

  const binders = new Map<string, string>(Object.entries(g.binders));
  const spellings = new Set<string>(PUNCT);
  for (const table of [g.infix, g.prefix, g.postfix, g.delims]) for (const k of Object.keys(table)) spellings.add(k);
  for (const d of Object.values(g.delims)) spellings.add(d[0]);
  for (const k of binders.keys()) if (!isIdentStart(k.charCodeAt(0))) spellings.add(k);
  const closers = new Set<string>();
  for (const [open, d] of Object.entries(g.delims)) if (d[0] !== open) closers.add(d[0]);
  return {
    raw: g,
    spellings: [...spellings].sort((a, b) => b.length - a.length || (a < b ? -1 : 1)),
    binders,
    reserved: new Set(g.reserved),
    declarations: new Set(g.declarations),
    modifiers: new Set(g.modifiers),
    closers
  };
}

// ------------------------------------------------------------ characters

/** ASCII letter, `_`, Greek (bar λ, Σ, Π), Latin-1 and extended letters, and the double-struck capitals. */
export function isIdentStart(c: number): boolean {
  if ((c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 95) return true;
  if (c === 0x3bb || c === 0x3a3 || c === 0x3a0) return false; // λ Σ Π are notation
  if (c >= 0x391 && c <= 0x3c9) return true;
  if (c >= 0xc0 && c <= 0x24f && c !== 0xd7 && c !== 0xf7) return true;
  // ℂ ℕ ℚ ℝ ℤ
  return c === 0x2102 || c === 0x2115 || c === 0x211a || c === 0x211d || c === 0x2124;
}

/** A character that continues an identifier: a start character, a digit, `'`, `!`, `?` or a subscript digit. */
export function isIdentChar(c: number): boolean {
  return isIdentStart(c) || (c >= 48 && c <= 57) || c === 39 || c === 33 || c === 63 || (c >= 0x2080 && c <= 0x2089);
}

const isDigit = (c: number): boolean => c >= 48 && c <= 57;

// ------------------------------------------------------------ lexer

export interface Tok {
  k: 'num' | 'name' | 'op' | 'end';
  v: string;
  /** Whitespace precedes the token. */
  sp: boolean;
}

export function lex(src: string, g: Grammar, limits: Limits): Tok[] {
  if (src.length > limits.maxChars) throw new TermError('too long');
  const out: Tok[] = [];
  let i = 0;
  let sp = true;
  while (i < src.length) {
    if (out.length >= limits.maxTokens) throw new TermError('too many tokens');
    const c = src.charCodeAt(i);
    if (c === 32 || c === 9) {
      sp = true;
      i++;
      continue;
    }
    if (isDigit(c)) {
      let j = i;
      while (j < src.length && isDigit(src.charCodeAt(j))) j++;
      if (src[j] === '.' && isDigit(src.charCodeAt(j + 1))) {
        j++;
        while (j < src.length && isDigit(src.charCodeAt(j))) j++;
      }
      // `2x`, `1e5`, `0x1F`, `3.` and `1.2.3` are not read.
      if (j < src.length && (isIdentChar(src.charCodeAt(j)) || (src[j] === '.' && src[j + 1] !== '.'))) throw new TermError('number form');
      out.push({ k: 'num', v: src.slice(i, j), sp });
      sp = false;
      i = j;
      continue;
    }
    if (isIdentStart(c)) {
      let j = i;
      for (;;) {
        while (j < src.length && isIdentChar(src.charCodeAt(j))) j++;
        if (src[j] === '.' && j + 1 < src.length && isIdentStart(src.charCodeAt(j + 1))) {
          j++;
          continue;
        }
        break;
      }
      // A projection `p.1` or a field of a number.
      if (src[j] === '.' && isDigit(src.charCodeAt(j + 1))) throw new TermError('projection');
      const v = src.slice(i, j);
      out.push({ k: g.binders.has(v) ? 'op' : 'name', v, sp });
      sp = false;
      i = j;
      continue;
    }
    const s = g.spellings.find((w) => src.startsWith(w, i));
    if (!s) throw new TermError(`character ${src[i]}`);
    out.push({ k: 'op', v: s, sp });
    sp = false;
    i += s.length;
  }
  out.push({ k: 'end', v: '', sp: true });
  return out;
}

// ------------------------------------------------------------ syntax tree

/** A bound variable, with the domain the binder gives it. */
export interface BVar {
  v: string;
  /** Type spelling: `x : ℝ`. */
  ty?: string;
  /** `x > 0`, `x ∈ s`: the relation's meaning and its right side. */
  rel?: { op: string; rhs: Term };
}

export type Term =
  | { t: 'num'; v: string }
  | { t: 'name'; v: string }
  | { t: 'app'; f: string; args: Term[] }
  | { t: 'bin'; op: string; l: Term; r: Term; cls?: NumClass }
  | { t: 'pre'; op: string; a: Term; cls?: NumClass }
  | { t: 'post'; op: string; a: Term }
  | { t: 'delim'; op: string; a: Term }
  | { t: 'asc'; e: Term; ty: string }
  | { t: 'quant'; op: string; vars: BVar[]; body: Term }
  | { t: 'big'; op: string; x: BVar; body: Term }
  | { t: 'int'; x: string; lo?: Term; hi?: Term; set?: Term; body: Term }
  | { t: 'fun'; x: BVar; body: Term };

/** Integral and big-operator bodies: Mathlib's `r:60` and `term:67`. */
const INT_BODY = 60;
const BIG_BODY = 67;

/**
 * Parse one term. Throws on anything the grammar does not spell, on a term
 * that ends early or runs on, and past the limits.
 */
export function parseTerm(src: string, g: Grammar, limits: Limits): Term {
  return new Parser(lex(src, g, limits), g, limits).whole();
}

class Parser {
  private i = 0;
  private depth = 0;
  private nodes = 0;
  /** Delimiters open around the current position, innermost last. */
  private open: string[] = [];

  constructor(private toks: Tok[], private g: Grammar, private limits: Limits) {}

  whole(): Term {
    const t = this.expr(0);
    if (this.peek().k !== 'end') throw new TermError(`unexpected ${this.peek().v}`);
    return t;
  }

  private peek(n = 0): Tok {
    return this.toks[Math.min(this.i + n, this.toks.length - 1)];
  }

  private next(): Tok {
    const t = this.peek();
    if (this.i < this.toks.length - 1) this.i++;
    return t;
  }

  private isOp(v: string, n = 0): boolean {
    const t = this.peek(n);
    return t.k === 'op' && t.v === v;
  }

  private expect(v: string): void {
    if (!this.isOp(v)) throw new TermError(`expected ${v}`);
    this.next();
  }

  private node<T extends Term>(t: T): T {
    if (++this.nodes > this.limits.maxNodes) throw new TermError('too many nodes');
    return t;
  }

  private ident(): string {
    const t = this.next();
    if (t.k !== 'name' || this.g.reserved.has(t.v)) throw new TermError('expected a name');
    return t.v;
  }

  /** Parse a term of precedence at least `min`. */
  private expr(min: number): Term {
    if (++this.depth > this.limits.maxDepth * 2) throw new TermError('too deep');
    let [left, lp] = this.nud();
    if (lp < min) throw new TermError('precedence');
    for (;;) {
      const t = this.peek();
      if (t.k === 'op' && own(this.g.raw.infix, t.v) && !(this.open.length && this.open[this.open.length - 1] === t.v)) {
        const [p, op, assoc] = this.g.raw.infix[t.v];
        if (p < min) break;
        // Lean: `infixl:p` is `a:p op b:p+1`, `infixr:p` is `a:p+1 op b:p`, `infix:p` both p+1.
        if (lp < (assoc === 'L' ? p : p + 1)) break;
        this.next();
        const r = this.expr(assoc === 'R' ? p : p + 1);
        left = this.node({ t: 'bin', op, l: left, r });
        lp = p;
        continue;
      }
      if (t.k === 'op' && own(this.g.raw.postfix, t.v)) {
        const [p, op] = this.g.raw.postfix[t.v];
        // `notation:p a:max "!"`: the operand must be at max.
        if (p < min || lp < MAX) break;
        this.next();
        left = this.node({ t: 'post', op, a: left });
        lp = p;
        continue;
      }
      if (this.startsArg() && min <= LEAD && lp >= MAX) {
        // Juxtaposition: only a name is applied here.
        if (left.t !== 'name') throw new TermError('applied non-name');
        const args: Term[] = [];
        while (this.startsArg()) args.push(this.expr(ARG));
        left = this.node({ t: 'app', f: left.v, args });
        lp = LEAD;
        continue;
      }
      break;
    }
    this.depth--;
    return left;
  }

  /**
   * True when the next token can begin an application argument. Lean wants
   * whitespace before every argument: `f(x)` is not an application.
   */
  private startsArg(): boolean {
    const t = this.peek();
    if (!t.sp) return false;
    if (t.k === 'num') return true;
    if (t.k === 'name') return !this.g.reserved.has(t.v) && !this.g.declarations.has(t.v);
    if (t.k !== 'op') return false;
    if (t.v === '(') return true;
    if (own(this.g.raw.delims, t.v)) return !this.open.includes(t.v) && !this.g.closers.has(t.v);
    if (own(this.g.raw.prefix, t.v)) return this.g.raw.prefix[t.v][0] >= MAX;
    return false;
  }

  private nud(): [Term, number] {
    const t = this.next();
    if (t.k === 'num') return [this.node({ t: 'num', v: t.v }), MAX];
    if (t.k === 'name') {
      if (this.g.reserved.has(t.v) || this.g.declarations.has(t.v)) throw new TermError(`reserved ${t.v}`);
      return [this.node({ t: 'name', v: t.v }), MAX];
    }
    if (t.k !== 'op') throw new TermError('unexpected end');
    if (t.v === '(') return [this.paren(), MAX];
    if (own(this.g.raw.prefix, t.v)) {
      const [p, op, operand] = this.g.raw.prefix[t.v];
      const a = this.expr(operand);
      return [this.node({ t: 'pre', op, a }), p];
    }
    if (own(this.g.raw.delims, t.v)) return [this.delim(t.v), MAX];
    const binder = this.g.binders.get(t.v);
    if (binder === 'forall' || binder === 'exists') return [this.quant(binder), LEAD];
    if (binder === 'sum' || binder === 'prod') return [this.big(binder), MAX];
    if (binder === 'int') return [this.integral(), MAX];
    if (binder === 'fun') return [this.fun(), LEAD];
    throw new TermError(`unexpected ${t.v}`);
  }

  /** `(e)` or `(e : T)`. A tuple, a section or a typed hole throws. */
  private paren(): Term {
    const saved = this.open;
    this.open = [];
    const e = this.expr(0);
    let out = e;
    if (this.isOp(':')) {
      this.next();
      const ty = this.ident();
      out = this.node({ t: 'asc', e, ty });
    }
    this.expect(')');
    this.open = saved;
    return out;
  }

  /** `|a|`, `‖a‖`, `⌊a⌋`, `⌈a⌉`. A tight delimiter touches its contents on both sides. */
  private delim(opener: string): Term {
    const [closer, op, tight] = this.g.raw.delims[opener];
    if (tight && this.peek().sp) throw new TermError('loose delimiter');
    this.open.push(closer);
    const a = this.expr(0);
    if (!this.isOp(closer) || (tight && this.peek().sp)) throw new TermError(`expected ${closer}`);
    this.next();
    this.open.pop();
    return this.node({ t: 'delim', op, a });
  }

  /** A relation a binder may restrict its variable with: `x > 0`, `x ∈ s`. */
  private binderRel(): string | undefined {
    const t = this.peek();
    if (t.k !== 'op' || !own(this.g.raw.infix, t.v)) return undefined;
    const op = this.g.raw.infix[t.v][1];
    return ['lt', 'gt', 'le', 'ge', 'ne', 'mem', 'notmem'].includes(op) ? op : undefined;
  }

  /** `∀ x y, p`, `∀ x : T, p`, `∀ (x : T) (y : U), p`, `∀ x > 0, p`, `∃ x ∈ s, p`. */
  private quant(op: string): Term {
    const vars: BVar[] = [];
    if (this.isOp('(')) {
      while (this.isOp('(')) {
        this.next();
        const names = [this.ident()];
        while (this.peek().k === 'name') names.push(this.ident());
        this.expect(':');
        const ty = this.ident();
        this.expect(')');
        for (const v of names) vars.push({ v, ty });
      }
    } else {
      const names = [this.ident()];
      while (this.peek().k === 'name') names.push(this.ident());
      if (this.isOp(':')) {
        this.next();
        const ty = this.ident();
        for (const v of names) vars.push({ v, ty });
      } else {
        const rel = this.binderRel();
        if (rel) {
          if (names.length !== 1) throw new TermError('binder predicate over several names');
          this.next();
          vars.push({ v: names[0], rel: { op: rel, rhs: this.expr(51) } });
        } else {
          for (const v of names) vars.push({ v });
        }
      }
    }
    this.expect(',');
    const body = this.expr(0);
    return this.node({ t: 'quant', op, vars, body });
  }

  /** `∑ x ∈ s, f`, `∑ x in s, f`, `∑ x, f`, `∑ x < n, f`. */
  private big(op: string): Term {
    const v = this.ident();
    let x: BVar = { v };
    if (this.peek().k === 'name' && this.peek().v === 'in') {
      this.next();
      x = { v, rel: { op: 'mem', rhs: this.expr(51) } };
    } else {
      const rel = this.binderRel();
      if (rel) {
        this.next();
        x = { v, rel: { op: rel, rhs: this.expr(51) } };
      }
    }
    this.expect(',');
    const body = this.expr(BIG_BODY);
    return this.node({ t: 'big', op, x, body });
  }

  /** `∫ x in a..b, f`, `∫ x in s, f`, `∫ x, f`. */
  private integral(): Term {
    const x = this.ident();
    let lo: Term | undefined;
    let hi: Term | undefined;
    let set: Term | undefined;
    if (this.peek().k === 'name' && this.peek().v === 'in') {
      this.next();
      const a = this.expr(0);
      if (this.isOp('..')) {
        this.next();
        lo = a;
        hi = this.expr(0);
      } else {
        set = a;
      }
    }
    this.expect(',');
    const body = this.expr(INT_BODY);
    return this.node({ t: 'int', x, lo, hi, set, body });
  }

  /** `fun x => e`, `fun x ↦ e`, `fun (x : T) => e`, `fun x : T => e`. */
  private fun(): Term {
    let x: BVar;
    if (this.isOp('(')) {
      this.next();
      const v = this.ident();
      this.expect(':');
      x = { v, ty: this.ident() };
      this.expect(')');
    } else {
      const v = this.ident();
      x = { v };
      if (this.isOp(':')) {
        this.next();
        x.ty = this.ident();
      }
    }
    if (!this.isOp('=>') && !this.isOp('↦')) throw new TermError('expected =>');
    this.next();
    const body = this.expr(0);
    return this.node({ t: 'fun', x, body });
  }
}

/** The class and set a type spelling names, or undefined. */
export function typeOf(g: Grammar, spelling: string | undefined): [NumClass, string] | undefined {
  if (spelling === undefined || !own(g.raw.types, spelling)) return undefined;
  return g.raw.types[spelling];
}
