/**
 * Which number type each `-`, `/` and `%` works in, following Lean's
 * elaborator, or a refusal.
 *
 * Lean elaborates a tree of `+ - * / %` (`binop%`), with a relation's two
 * sides joined into one tree (`binrel%`), by elaborating every leaf without
 * an expected type, taking the largest leaf type (ℕ < ℤ < a field) and the
 * expected type when there is one, and casting the leaves up to it. Numerals
 * alone default to ℕ. The base of `^` joins the tree, its exponent is a tree
 * of its own; the right side of `•` joins, its left side is its own.
 *
 * This file follows that model on the leaves it can type (a binder's type, an
 * ascription, a function whose types are known) and otherwise says "not
 * known". In ℕ, `-` truncates, `/` floors and `%` is the remainder; in ℤ,
 * `/` and `%` round in a way no notation here shows, so they are refused; in
 * a field `/` is a fraction and `%` is refused; with the type not known, all
 * three are refused. `+`, `*` and `^` read the same in every type.
 */

import type { NumClass } from '../types';
import { type BVar, type Grammar, type Term, TermError, typeOf } from './parse';

/** Where a term is elaborated: with an expected class, or without one. */
export type Ctx =
  | { k: 'known'; c: NumClass }
  /** No expected type; numerals alone default to ℕ (a Prop's relation, an exponent). */
  | { k: 'none' }
  /** No expected type yet; numerals alone are not decided (a leaf inside another tree). */
  | { k: 'free' }
  /** The expected type is not known: only a field leaf decides. */
  | { k: 'unknown' };

export const NONE: Ctx = { k: 'none' };
const FREE: Ctx = { k: 'free' };
const UNKNOWN: Ctx = { k: 'unknown' };
const known = (c: NumClass): Ctx => (c === 'U' ? UNKNOWN : { k: 'known', c });

/** A function's known parameter and result classes. */
export interface FnType {
  params: NumClass[];
  result: NumClass;
}

/** What a name in scope is known to be. */
export interface VarInfo {
  c: NumClass;
  /** A value of a type whose arithmetic wraps: no arithmetic on it is drawn. */
  wraps?: boolean;
  fn?: FnType;
}

/** How an applied name is read, decided once here and used again by the drawing. */
export type Resolution =
  | { k: 'table'; meaning: string; arg: NumClass; result: NumClass }
  | { k: 'field' }
  | { k: 'var'; fn: FnType }
  | { k: 'generic' };

const ARITH = new Set(['add', 'sub', 'mul', 'div', 'mod']);
const RELATION = new Set(['eq', 'ne', 'lt', 'gt', 'le', 'ge', 'dvd']);
const LOGIC = new Set(['and', 'or', 'imp', 'iff']);

/** True when a type's spelling names a type whose arithmetic wraps: `Fin 5`, `UInt8`. */
export function wrapsType(g: Grammar, spelling: string | undefined): boolean {
  if (spelling === undefined) return false;
  const head = spelling.trim().split(' ')[0];
  return g.raw.wrapping.includes(head);
}

const rank = (c: NumClass): number => (c === 'N' ? 1 : c === 'Z' ? 2 : c === 'F' ? 3 : 0);

export class Checker {
  /** Names in scope, innermost binding last. */
  private scopes: Array<Map<string, VarInfo>> = [];
  /** The reading of each application, for the drawing. */
  readonly resolved = new WeakMap<Term, Resolution>();

  constructor(private g: Grammar, env: Map<string, VarInfo>) {
    this.scopes.push(env);
  }

  private lookup(name: string): VarInfo | undefined {
    for (let i = this.scopes.length - 1; i >= 0; i--) {
      const hit = this.scopes[i].get(name);
      if (hit) return hit;
    }
    return undefined;
  }

  private withVars<T>(vars: Array<[string, NumClass, boolean?]>, fn: () => T): T {
    const scope = new Map<string, VarInfo>();
    for (const [v, c, wraps] of vars) scope.set(v, wraps ? { c, wraps } : { c });
    this.scopes.push(scope);
    try {
      return fn();
    } finally {
      this.scopes.pop();
    }
  }

  /** Check `t` in `ctx` and return its class ('U' for a proposition or anything not a number). */
  check(t: Term, ctx: Ctx): NumClass {
    switch (t.t) {
      case 'bin':
        if (ARITH.has(t.op) || t.op === 'pow' || t.op === 'smul' || RELATION.has(t.op)) {
          // A relation is a proposition; its two sides are one tree, elaborated without an expected type.
          if (RELATION.has(t.op)) {
            this.tree(t, NONE);
            return 'U';
          }
          return this.tree(t, ctx);
        }
        if (LOGIC.has(t.op)) {
          this.check(t.l, NONE);
          this.check(t.r, NONE);
          return 'U';
        }
        // mem, notmem, subset, subseteq, comp: each side on its own.
        this.check(t.l, FREE);
        this.check(t.r, FREE);
        return 'U';
      case 'pre':
        if (t.op === 'neg') return this.tree(t, ctx);
        return this.leaf(t);
      case 'quant':
        return this.quant(t);
      case 'big':
        return this.big(t, ctx);
      case 'int':
        return this.integral(t, ctx);
      default:
        return this.leaf(t);
    }
  }

  /** The class of a tree of arithmetic rooted at `root`, its sensitive operators checked against it. */
  private tree(root: Term, ctx: Ctx): NumClass {
    const ops: Array<Extract<Term, { t: 'bin' } | { t: 'pre' }>> = [];
    const leaves: Array<NumClass | 'num' | 'dec'> = [];
    const wrapped: string[] = [];
    const walk = (n: Term): void => {
      if (n.t === 'name' && this.lookup(n.v)?.wraps) wrapped.push(n.v);
      if (n.t === 'bin' && (ARITH.has(n.op) || (RELATION.has(n.op) && n === root))) {
        ops.push(n);
        walk(n.l);
        walk(n.r);
      } else if (n.t === 'pre' && n.op === 'neg') {
        ops.push(n);
        walk(n.a);
      } else if (n.t === 'bin' && n.op === 'pow') {
        walk(n.l);
        this.check(n.r, NONE);
      } else if (n.t === 'bin' && n.op === 'smul') {
        this.check(n.l, NONE);
        walk(n.r);
      } else if (n.t === 'num') {
        leaves.push(n.v.includes('.') ? 'dec' : 'num');
      } else {
        leaves.push(n.t === 'big' || n.t === 'int' ? this.check(n, FREE) : this.leaf(n));
      }
    };
    walk(root);
    if (wrapped.length > 0 && ops.some((op) => op.t === 'pre' || ARITH.has(op.op))) throw new TermError(`arithmetic in a wrapping type (${wrapped[0]})`);
    const c = decide(leaves, ctx);
    for (const op of ops) {
      op.cls = c;
      if (op.t === 'bin') {
        if (op.op === 'sub' && c === 'U') throw new TermError('subtraction in an unknown type');
        if (op.op === 'div' && (c === 'U' || c === 'Z')) throw new TermError('division in an unknown or integer type');
        if (op.op === 'mod' && c !== 'N') throw new TermError('remainder outside ℕ');
      }
    }
    return c;
  }

  /** The class of a term that is a leaf of an arithmetic tree. */
  private leaf(t: Term): NumClass {
    switch (t.t) {
      case 'num':
        return 'U';
      case 'name': {
        if (Object.prototype.hasOwnProperty.call(this.g.raw.values, t.v)) return 'F';
        return this.lookup(t.v)?.c ?? 'U';
      }
      case 'asc': {
        const c = typeOf(this.g, t.ty)?.[0] ?? 'U';
        this.check(t.e, known(c));
        return c;
      }
      case 'pre':
        switch (t.op) {
          case 'sqrt':
            this.check(t.a, known('F'));
            return 'F';
          case 'coe':
            this.check(t.a, FREE);
            return 'U';
          case 'not':
            this.check(t.a, NONE);
            return 'U';
          default:
            return this.tree(t, FREE);
        }
      case 'post':
        if (t.op === 'factorial') {
          this.check(t.a, known('N'));
          return 'N';
        }
        return this.check(t.a, FREE);
      case 'delim': {
        const inner = this.check(t.a, FREE);
        if (t.op === 'abs') return inner;
        if (t.op === 'norm') return 'F';
        return 'Z';
      }
      case 'app':
        return this.app(t);
      case 'fun':
        this.withVars([[t.x.v, typeOf(this.g, t.x.ty)?.[0] ?? 'U', wrapsType(this.g, t.x.ty)]], () => this.check(t.body, FREE));
        return 'U';
      default:
        return this.check(t, FREE);
    }
  }

  private app(t: Extract<Term, { t: 'app' }>): NumClass {
    const g = this.g.raw;
    const key = `${t.f}/${t.args.length}`;
    if (Object.prototype.hasOwnProperty.call(g.functions, key)) {
      const [meaning, arg, result] = g.functions[key];
      this.resolved.set(t, { k: 'table', meaning, arg, result });
      // max, min and abs take one type for all their arguments and return it.
      if (meaning === 'max' || meaning === 'min' || meaning === 'abs' || meaning === 'Icc' || meaning === 'Ico') {
        const c = this.joint(t.args);
        // Each argument is then elaborated in that type.
        for (const a of t.args) this.check(a, known(c));
        return meaning === 'Icc' || meaning === 'Ico' ? 'U' : c;
      }
      for (const a of t.args) this.check(a, known(arg));
      return result;
    }
    const dot = t.f.indexOf('.');
    if (dot > 0 && g.fieldNamespaces.includes(t.f.slice(0, dot)) && t.f.indexOf('.', dot + 1) < 0) {
      this.resolved.set(t, { k: 'field' });
      for (const a of t.args) this.check(a, known('F'));
      return 'F';
    }
    const v = this.lookup(t.f);
    if (v?.fn && v.fn.params.length >= t.args.length) {
      this.resolved.set(t, { k: 'var', fn: v.fn });
      t.args.forEach((a, i) => this.check(a, known(v.fn!.params[i])));
      return t.args.length === v.fn.params.length ? v.fn.result : 'U';
    }
    this.resolved.set(t, { k: 'generic' });
    for (const a of t.args) this.check(a, UNKNOWN);
    return 'U';
  }

  /** The one class a function's arguments share, decided by them alone. */
  private joint(args: Term[]): NumClass {
    const leaves = args.map((a) => (a.t === 'num' ? (a.v.includes('.') ? 'dec' : 'num') : this.check(a, FREE)) as NumClass | 'num' | 'dec');
    return decide(leaves, FREE);
  }

  /** The class a binder gives its variable, checking the domain on the way. */
  private boundClass(x: BVar): NumClass {
    if (x.ty !== undefined) {
      const ty = typeOf(this.g, x.ty);
      if (!ty) throw new TermError(`binder type ${x.ty}`);
      return ty[0];
    }
    if (!x.rel) return 'U';
    const rhs = x.rel.rhs;
    if (x.rel.op === 'mem' || x.rel.op === 'notmem') {
      this.check(rhs, FREE);
      // `x ∈ Finset.range n`: a natural number.
      if (x.rel.op === 'mem' && rhs.t === 'app' && this.resolved.get(rhs)?.k === 'table') {
        const r = this.resolved.get(rhs) as Extract<Resolution, { k: 'table' }>;
        if (r.meaning === 'range') {
          // An unqualified `range` is `Finset.range` only when given a natural
          // number; `Set.range f` is something else.
          const n = rhs.args[0];
          if (!rhs.f.includes('.') && n.t !== 'num' && this.check(n, FREE) !== 'N') throw new TermError('range of what');
          return 'N';
        }
        if (r.meaning === 'Icc' || r.meaning === 'Ico') return this.joint(rhs.args);
      }
      return 'U';
    }
    // `x > 0`: the variable has the bound's type, which a numeral does not fix.
    const c = rhs.t === 'num' ? 'U' : this.check(rhs, FREE);
    return c;
  }

  private quant(t: Extract<Term, { t: 'quant' }>): NumClass {
    const vars: Array<[string, NumClass]> = [];
    for (const x of t.vars) {
      const c = this.boundClass(x);
      vars.push([x.v, c]);
      if (x.rel && x.rel.op !== 'mem' && x.rel.op !== 'notmem') {
        // `x > 0` is the relation `x > 0`: one tree.
        this.withVars(vars, () => this.tree({ t: 'bin', op: 'eq', l: { t: 'name', v: x.v }, r: x.rel!.rhs }, NONE));
      }
    }
    this.withVars(vars, () => this.check(t.body, NONE));
    return 'U';
  }

  private big(t: Extract<Term, { t: 'big' }>, ctx: Ctx): NumClass {
    const c = this.boundClass(t.x);
    // A sum elaborated against a known type passes it to its body; one
    // elaborated as a leaf has no expected type.
    const body = this.withVars([[t.x.v, c]], () => this.check(t.body, ctx.k === 'known' ? ctx : FREE));
    if (ctx.k !== 'known') refuseTruncation(t.body);
    return body;
  }

  private integral(t: Extract<Term, { t: 'int' }>, ctx: Ctx): NumClass {
    // An interval integral is over ℝ.
    if (t.lo && t.hi) {
      this.check(t.lo, known('F'));
      this.check(t.hi, known('F'));
    }
    if (t.set) this.check(t.set, FREE);
    const x: NumClass = t.lo ? 'F' : 'U';
    const body = this.withVars([[t.x, x]], () => this.check(t.body, ctx.k === 'known' ? ctx : FREE));
    if (ctx.k !== 'known') refuseTruncation(t.body);
    return body;
  }
}

/**
 * Refuse a big operator's body that truncates or floors when the operator
 * is a leaf of a larger tree: whether Lean settles the body's type before
 * the tree casts it is not something this reader decides.
 */
function refuseTruncation(t: Term): void {
  // Only the body's own tree: a leaf inside it (an exponent, a function's
  // argument) was typed on its own.
  const walk = (n: Term): void => {
    if (n.t === 'bin' && ARITH.has(n.op)) {
      if ((n.op === 'sub' || n.op === 'div' || n.op === 'mod') && n.cls !== 'F') throw new TermError('truncation in a leaf body');
      walk(n.l);
      walk(n.r);
    } else if (n.t === 'bin' && n.op === 'pow') {
      walk(n.l);
    } else if (n.t === 'bin' && n.op === 'smul') {
      walk(n.r);
    } else if (n.t === 'pre' && n.op === 'neg') {
      walk(n.a);
    }
  };
  walk(t);
}

/**
 * The class of a tree from its leaves and its context: a field leaf or a
 * field expected type wins; otherwise any leaf not known leaves it not known;
 * otherwise the largest of the known leaves and the expected type. Numerals
 * alone default to ℕ only where Lean's default instance applies.
 */
export function decide(leaves: Array<NumClass | 'num' | 'dec'>, ctx: Ctx): NumClass {
  if (leaves.includes('F') || (ctx.k === 'known' && ctx.c === 'F')) return 'F';
  if (ctx.k === 'unknown') return 'U';
  let best: NumClass = ctx.k === 'known' ? ctx.c : 'U';
  if (ctx.k !== 'known') {
    // A compiling term has the expected type when it is ℕ or ℤ; without one,
    // an unknown or decimal leaf leaves the tree unknown.
    if (leaves.includes('U') || leaves.includes('dec')) return 'U';
  }
  for (const l of leaves) if ((l === 'N' || l === 'Z') && rank(l) > rank(best)) best = l;
  if (best !== 'U') return best;
  return ctx.k === 'none' ? 'N' : 'U';
}
