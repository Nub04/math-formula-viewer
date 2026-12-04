/**
 * LaTeX for a checked term.
 *
 * Grouping follows the term language's own precedences; a fraction, a floor
 * and a delimiter pair are visually whole and need no parentheses, and the
 * base of a power is always an atom. Every name goes through the engine's
 * sanitizer (`latexIdent`, `calleeTex`), every known function through the
 * shared vocabulary (`emitCall`), and two different names drawn alike are
 * refused. A node this file does not draw throws: nothing is drawn rather
 * than a box.
 */

import type { Emitted, FuncSpec } from '../types';
import type { Notation } from '../vocab';
import type { Checker, Resolution } from './check';
import { type BVar, type Grammar, MAX, type Term, TermError, typeOf } from './parse';

/** What the chunk takes from the engine instead of bundling it again. */
export interface TermDeps {
  latexIdent(name: string): string;
  calleeTex(name: string): string;
  isDrawableName(name: string): boolean;
  emitCall(resolved: { spec: FuncSpec }, args: Emitted[]): Emitted;
  notation(squashed: string): Notation | undefined;
  templateAt(n: Notation, arity: number): FuncSpec | undefined;
  squash(name: string): string;
  /** True for the engine's own refusal (a name or call it will not draw), not a fault. */
  isSourceError(e: unknown): boolean;
}

/** A drawn term: its LaTeX and the precedence it binds at (the language's scale). */
interface Drawn {
  tex: string;
  p: number;
  /** The same LaTeX with a trailing big operator grouped, for use where something follows. */
  open?: string;
  /**
   * The open form is needed only before an operator that binds tighter than
   * this: a sum's body visibly ends at a relation, a quantifier's never does.
   */
  openBelow?: number;
  /** A fraction, floor or other piece that is whole on its own but cannot carry a superscript. */
  whole?: boolean;
  /** Already carries a superscript or a postfix mark: parenthesized as a power's base. */
  marked?: boolean;
}

const paren = (tex: string): string => `\\left(${tex}\\right)`;

const SETS: Record<string, string> = {
  nat: '\\mathbb{N}', int: '\\mathbb{Z}', rat: '\\mathbb{Q}', real: '\\mathbb{R}', complex: '\\mathbb{C}'
};

/** Infix meanings drawn as one symbol between their operands. */
const SYMBOL: Record<string, string> = {
  add: '+', mul: '\\cdot', smul: '\\bullet', comp: '\\circ', eq: '=', ne: '\\ne', lt: '<', gt: '>', le: '\\le',
  ge: '\\ge', dvd: '\\mid', mem: '\\in', notmem: '\\notin', subseteq: '\\subseteq', subset: '\\subset',
  and: '\\land', or: '\\lor', imp: '\\to', iff: '\\iff'
};

/** Meanings the evidence gate counts as mathematics. */
const MATH_OPS = new Set(['add', 'sub', 'mul', 'div', 'mod', 'pow', 'smul', 'eq', 'ne', 'lt', 'gt', 'le', 'ge', 'dvd']);

/** Engine precedence (ATOM 100, POW 60, PREFIX 50, MUL 30, ADD 20) to the term scale, and back. */
function fromEngine(prec: number): number {
  if (prec >= 100) return MAX;
  if (prec >= 60) return 80;
  if (prec >= 50) return 75;
  if (prec >= 30) return 70;
  if (prec >= 19) return 65;
  return 50;
}
function toEngine(p: number): number {
  if (p >= MAX) return 100;
  if (p >= 80) return 60;
  if (p >= 75) return 50;
  if (p >= 70) return 30;
  if (p >= 65) return 20;
  return 10;
}

export class Drawer {
  /** LaTeX -> the source it was drawn from, to refuse two sources drawn alike. */
  private seen = new Map<string, string>();
  /** True once something only mathematics has was drawn. */
  evidence = false;

  constructor(private g: Grammar, private deps: TermDeps, private checker: Checker) {}

  /** Record that `source` is drawn as `tex`; throws when another source already is. */
  private claim(tex: string, source: string): string {
    // Braces and spaces do not show: `{x}_1` and `x_{1}` look alike.
    let key = '';
    for (const ch of tex) if (ch !== '{' && ch !== '}' && ch !== ' ') key += ch;
    const prev = this.seen.get(key);
    if (prev !== undefined && prev !== source) throw new TermError(`${prev} and ${source} look alike`);
    this.seen.set(key, source);
    return tex;
  }

  /** A variable's LaTeX: the sanitized base, then its primes. */
  ident(name: string): string {
    let base = name;
    let primes = '';
    while (base.endsWith("'")) {
      base = base.slice(0, -1);
      primes += "'";
    }
    if (!base || base.includes("'") || base.includes('!') || base.includes('?') || base.includes('.')) throw new TermError(`name ${name}`);
    if (typeOf(this.g, base) || this.g.reserved.has(base) || !this.deps.isDrawableName(base)) throw new TermError(`name ${name}`);
    const tex = this.deps.latexIdent(base);
    if (!tex || tex.includes('\\square')) throw new TermError(`name ${name}`);
    return this.claim(tex + primes, name);
  }

  /** A function name drawn by the generic rule. */
  private callee(name: string): string {
    if (name.includes("'") || name.includes('!') || name.includes('?') || !this.deps.isDrawableName(name)) throw new TermError(`function ${name}`);
    // Field notation (`h.le`, `s.sum`) is a value's member, not a namespace.
    const dot = name.indexOf('.');
    if (dot >= 0 && !(name.charCodeAt(0) >= 65 && name.charCodeAt(0) <= 90)) throw new TermError(`field ${name}`);
    const tex = this.deps.calleeTex(name);
    if (!tex) throw new TermError(`function ${name}`);
    return this.claim(tex, `${name}()`);
  }

  draw(t: Term): Drawn {
    switch (t.t) {
      case 'num':
        return { tex: t.v, p: MAX };
      case 'name': {
        if (Object.prototype.hasOwnProperty.call(this.g.raw.values, t.v)) return { tex: this.claim('\\pi', 'value:pi'), p: MAX };
        return { tex: this.ident(t.v), p: MAX };
      }
      case 'asc':
        // A cast is drawn as the value it casts.
        return this.draw(t.e);
      case 'app':
        return this.app(t);
      case 'bin':
        return this.bin(t);
      case 'pre':
        return this.pre(t);
      case 'post': {
        this.evidence = true;
        const a = this.draw(t.a);
        const base = a.p < MAX || a.marked || a.whole ? paren(a.tex) : a.tex;
        return { tex: t.op === 'inv' ? `${base}^{-1}` : `${base}!`, p: MAX, marked: true };
      }
      case 'delim': {
        this.evidence = true;
        const a = this.draw(t.a).tex;
        const tex =
          t.op === 'abs' ? `\\left|${a}\\right|`
          : t.op === 'norm' ? `\\left\\lVert ${a}\\right\\rVert`
          : t.op === 'floor' ? `\\left\\lfloor ${a}\\right\\rfloor`
          : `\\left\\lceil ${a}\\right\\rceil`;
        return { tex, p: MAX };
      }
      case 'quant':
        return this.quant(t);
      case 'big':
        return this.big(t);
      case 'int':
        return this.integral(t);
      case 'fun': {
        // The variable alone: its type is left to the reader.
        if (t.x.ty !== undefined && !typeOf(this.g, t.x.ty)) throw new TermError(`type ${t.x.ty}`);
        const x = this.ident(t.x.v);
        const body = this.draw(t.body).tex;
        return { tex: paren(`${x} \\mapsto ${body}`), p: MAX };
      }
    }
  }

  private bin(t: Extract<Term, { t: 'bin' }>): Drawn {
    if (MATH_OPS.has(t.op)) this.evidence = true;
    const [p, , assoc] = this.infixOf(t.op);
    const l = this.draw(t.l);
    const r = this.draw(t.r);
    const ltex = l.open !== undefined && p > (l.openBelow ?? 0) ? l.open : l.tex;
    if (t.op === 'pow') {
      const base = l.p < MAX || l.marked || l.whole ? paren(ltex) : ltex;
      return { tex: `${base}^{${r.tex}}`, p: 80, marked: true };
    }
    if (t.op === 'div') {
      // Lean defines `x / 0 = 0`, which the fraction would not say.
      if (t.r.t === 'num' && Number(t.r.v) === 0) throw new TermError('a division by zero');
      const frac = `\\frac{${l.tex}}{${r.tex}}`;
      if (t.cls === 'F') return { tex: frac, p: MAX, whole: true };
      if (t.cls === 'N') return { tex: `\\left\\lfloor ${frac}\\right\\rfloor`, p: MAX, whole: true };
      throw new TermError('division not decided');
    }
    if (t.op === 'mod') {
      if (t.cls !== 'N') throw new TermError('remainder not decided');
      // `\bmod` sets loosely: anything but an atom or a power is grouped.
      const unit = (d: Drawn, tex: string): string => (d.p >= 80 || d.whole ? tex : paren(tex));
      return { tex: `${unit(l, ltex)} \\bmod ${unit(r, r.tex)}`, p: 70, open: r.open ? `${unit(l, ltex)} \\bmod ${paren(r.tex)}` : undefined };
    }
    let symbol: string;
    if (t.op === 'sub') {
      if (t.cls === 'N') symbol = '\\mathbin{\\dot{-}}';
      else if (t.cls === 'Z' || t.cls === 'F') symbol = '-';
      else throw new TermError('subtraction not decided');
    } else {
      symbol = SYMBOL[t.op];
      if (!symbol) throw new TermError(`operator ${t.op}`);
    }
    const lneed = assoc === 'L' ? p : p + 1;
    const rneed = assoc === 'R' ? p : p + 1;
    const lt = l.p < lneed ? paren(l.tex) : ltex;
    const arith = t.op === 'add' || t.op === 'sub' || t.op === 'mul' || t.op === 'smul';
    const rparen = r.p < rneed || (arith && r.tex.startsWith('-'));
    const rt = rparen ? paren(r.tex) : r.tex;
    const tex = `${lt} ${symbol} ${rt}`;
    return { tex, p, open: !rparen && r.open ? `${lt} ${symbol} ${r.open}` : undefined, openBelow: r.openBelow };
  }

  private infixOf(op: string): [number, string, string] {
    for (const v of Object.values(this.g.raw.infix)) if (v[1] === op) return v;
    throw new TermError(`operator ${op}`);
  }

  private pre(t: Extract<Term, { t: 'pre' }>): Drawn {
    const a = this.draw(t.a);
    switch (t.op) {
      case 'neg': {
        const operand = a.p < 75 || a.tex.startsWith('-') ? paren(a.tex) : a.tex;
        return { tex: `-${operand}`, p: 75, open: a.open && operand === a.tex ? `-${a.open}` : undefined };
      }
      case 'not':
        return { tex: `\\lnot ${a.p < MAX ? paren(a.tex) : a.tex}`, p: MAX };
      case 'sqrt':
        this.evidence = true;
        // Whole, so a power of it is grouped: (√x)⁻¹, never a superscript on the radical.
        return { tex: `\\sqrt{${a.tex}}`, p: MAX, whole: true };
      case 'coe':
        return a;
      default:
        throw new TermError(`prefix ${t.op}`);
    }
  }

  private app(t: Extract<Term, { t: 'app' }>): Drawn {
    const res: Resolution = this.checker.resolved.get(t) ?? { k: 'generic' };
    const args = t.args.map((a) => this.draw(a));
    let spec: FuncSpec | undefined;
    if (res.k === 'table' && res.meaning !== 'generic') {
      if (res.meaning === 'range' || res.meaning === 'Icc' || res.meaning === 'Ico') spec = undefined;
      else spec = this.vocab(res.meaning, args.length);
    } else if (res.k === 'field') {
      spec = this.vocab(t.f.slice(t.f.indexOf('.') + 1), args.length);
    }
    if (spec) {
      this.evidence = true;
      const e = this.deps.emitCall(
        { spec },
        args.map((a) => ({ tex: a.tex, prec: a.whole ? 100 : toEngine(a.p), open: a.open, delimited: a.whole }))
      );
      return { tex: e.tex, p: fromEngine(e.prec), open: e.open, whole: e.delimited, marked: e.prec < 100 && e.prec >= 60 };
    }
    // The generic rule: every argument kept, in order.
    const name = this.callee(t.f);
    const parts = args.map((a, i) => (i < args.length - 1 && a.open ? a.open : a.tex));
    return { tex: `${name}\\left(${parts.join(',\\;')}\\right)`, p: MAX };
  }

  /** The shared vocabulary's template for a name at an arity, if it has one. */
  private vocab(name: string, arity: number): FuncSpec | undefined {
    const n = this.deps.notation(this.deps.squash(name));
    if (!n || n.free === false) return undefined;
    return this.deps.templateAt(n, arity);
  }

  private binderVar(x: BVar): string {
    const v = this.ident(x.v);
    if (x.ty !== undefined) {
      const ty = typeOf(this.g, x.ty);
      if (!ty) throw new TermError(`type ${x.ty}`);
      return `${v} \\in ${SETS[ty[1]]}`;
    }
    if (x.rel) {
      const rhs = this.draw(x.rel.rhs);
      const rt = rhs.p <= 50 ? paren(rhs.tex) : rhs.tex;
      return `${v} ${SYMBOL[x.rel.op]} ${rt}`;
    }
    return v;
  }

  private quant(t: Extract<Term, { t: 'quant' }>): Drawn {
    const word = t.op === 'forall' ? '\\forall' : '\\exists';
    const heads = t.vars.map((x) => `${word} ${this.binderVar(x)},\\ `);
    const tex = `${heads.join('')}${this.draw(t.body).tex}`;
    return { tex, p: MAX, open: paren(tex) };
  }

  /** The bound of `range n` drawn as its last element, `n - 1`. */
  private lastBelow(n: Term): string {
    if (n.t === 'num') return String(Number(n.v) - 1);
    if (n.t === 'bin' && n.op === 'add' && n.r.t === 'num' && n.r.v === '1') return this.draw(n.l).tex;
    const d = this.draw(n);
    return `${d.p < 65 ? paren(d.tex) : d.tex} - 1`;
  }

  private big(t: Extract<Term, { t: 'big' }>): Drawn {
    this.evidence = true;
    const word = t.op === 'sum' ? '\\sum' : '\\prod';
    const v = this.ident(t.x.v);
    let limits: string;
    const rel = t.x.rel;
    const domain = rel?.op === 'mem' && rel.rhs.t === 'app' ? this.checker.resolved.get(rel.rhs) : undefined;
    if (rel && domain?.k === 'table' && rel.rhs.t === 'app' && domain.meaning === 'range') {
      limits = `_{${v}=0}^{${this.lastBelow(rel.rhs.args[0])}}`;
    } else if (rel && domain?.k === 'table' && rel.rhs.t === 'app' && (domain.meaning === 'Icc' || domain.meaning === 'Ico')) {
      const [a, b] = rel.rhs.args;
      const top = domain.meaning === 'Icc' ? this.draw(b).tex : this.lastBelow(b);
      limits = `_{${v}=${this.draw(a).tex}}^{${top}}`;
    } else if (rel) {
      limits = `_{${this.binderVar(t.x)}}`;
    } else {
      limits = `_{${v}}`;
    }
    const body = this.draw(t.body);
    const bt = body.p < 67 ? paren(body.tex) : body.tex;
    const tex = `${word}${limits} ${bt}`;
    return { tex, p: MAX, open: paren(tex), openBelow: 50 };
  }

  private integral(t: Extract<Term, { t: 'int' }>): Drawn {
    this.evidence = true;
    const v = this.ident(t.x);
    let limits = '';
    if (t.lo && t.hi) limits = `_{${this.draw(t.lo).tex}}^{${this.draw(t.hi).tex}}`;
    else if (t.set) limits = `_{${this.draw(t.set).tex}}`;
    const body = this.draw(t.body);
    // The body is followed by dx: a sum or a binder in it is grouped.
    const bt = body.p <= 65 ? paren(body.tex) : body.open ?? body.tex;
    const tex = `\\int${limits} ${bt} \\, d${v}`;
    return { tex, p: MAX };
  }
}
