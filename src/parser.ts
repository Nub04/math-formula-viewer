/**
 * Pratt parser.
 *
 * The grammar lives entirely in the language's syntax table: this file only
 * knows how to drive it. Nothing here is language specific, so adding a
 * language never means touching the parser.
 *
 * Every construction point is guarded by a budget so that a hostile line can
 * only ever cost a bounded amount of work: `budget()` caps the number of AST
 * nodes and `expr()` caps recursion depth.
 *
 * Anything the parser does not understand throws, and a line that throws is
 * not drawn. That is the cardinal rule at this level: never guess at syntax.
 */

import { stripDigitSeparators, syntaxError, tokenize } from './lexer';
import { PATTERN, REFUSE } from './ops';
import {
  DEFAULT_LIMITS,
  Dialect,
  Limits,
  NamedArg,
  Node,
  OpSpec,
  Token
} from './types';

/** Precedence of a conditional expression: below every binary operator. */
const COND_PREC = 4;
/** Precedence of an alphanumeric method written infix (Scala `a max b`). */
const WORD_PREC = 5;
/** Precedence of a numeric coefficient written against a name (Julia `2x`). */
const COEF_PREC = 59;

/** Postfix operators at or below this precedence bind like a binary operator, not like a call. */
const LATE_POSTFIX = 60;

/** The orderings a relational pattern may test (`x is > 0`). */
const RELATIONS: ReadonlySet<string> = new Set(['lt', 'gt', 'le', 'ge']);

/** Words that start a lambda or a block: never part of an expression here. */
const LAMBDA_TOKENS: ReadonlySet<string> = new Set(['=>', '->']);

/** Rust's keyword before a closure that takes its captures by value: `move |x| x * k`. */
const MOVE = 'move';

/** Longest string literal body drawn. */
const MAX_STRING = 32;

/**
 * The text of a string literal token without its quotes, which must be
 * ASCII letters, digits and spaces alone and at most {@link MAX_STRING}
 * characters; anything else throws.
 */
function stringBody(text: string): string {
  const body = text.slice(1, -1);
  if (body.length === 0 || body.length > MAX_STRING) throw syntaxError('string not drawn');
  for (let i = 0; i < body.length; i++) {
    const c = body[i];
    const ok = (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c === ' ';
    if (!ok) throw syntaxError('string not drawn');
  }
  return body;
}

/** True for an integer literal written with a leading zero (`010`, `00`, `010u`), not a decimal float (`010.5`, `0e1`). */
function isZeroLed(literal: string, dialect: Dialect): boolean {
  // The digits as the language reads them: a Fortran kind (`0_8`) cut off,
  // then the separators dropped, so `0_10` and `0'10` are seen as `010`.
  const kind = dialect.numSuffix.includes('_*') ? literal.indexOf('_') : -1;
  const text = stripDigitSeparators(kind > 0 ? literal.slice(0, kind) : literal);
  if (text.length < 2 || text[0] !== '0' || text[1] < '0' || text[1] > '9') return false;
  for (let i = 2; i < text.length; i++) {
    const c = text[i];
    if (c === '.' || c === 'e' || c === 'E') return false;
  }
  return true;
}

/**
 * A single-use parser over one expression string.
 *
 * Callers use the static {@link Parser.parse} entry point; the instance is an
 * implementation detail that carries the token array and the two counters.
 */
export class Parser {
  /**
   * Tokenizes `input` immediately. Construction can therefore throw
   * (`input too long`, `token budget exceeded`, `unexpected character at N`)
   * before a single grammar rule has run.
   */
  constructor(
    input: string,
    private d: Dialect,
    private limits: Limits = DEFAULT_LIMITS
  ) {
    this.toks = tokenize(input, limits, d.identExtra, d);
  }

  /** The full token array, always terminated by an `eof` token. */
  private toks: Token[];
  /** Cursor into {@link toks}. */
  private i = 0;
  /** Current recursion depth of {@link expr}. */
  private depth = 0;
  /** Number of AST nodes constructed so far. */
  private nodes = 0;

  /**
   * Parse `input` as a complete expression in `dialect`.
   *
   * @throws if the input does not tokenize, if a budget is exhausted, if the
   * grammar does not match, or if anything is left over after the expression.
   */
  static parse(input: string, dialect: Dialect, limits: Limits = DEFAULT_LIMITS): Node {
    const parser = new Parser(input, dialect, limits);
    const node = parser.expr(0);
    if (parser.peek().kind !== 'eof') {
      throw syntaxError(`trailing input at ${parser.peek().pos}`);
    }
    return node;
  }

  /** The token under the cursor. Never undefined: `eof` is always present. */
  private peek(offset = 0): Token {
    return this.toks[Math.min(this.i + offset, this.toks.length - 1)];
  }

  /** Consume and return the token under the cursor. */
  private next(): Token {
    return this.toks[this.i++];
  }

  /** True when the cursor is on a non-`eof` token whose text is exactly `text`. */
  private at(text: string, offset = 0): boolean {
    const tok = this.peek(offset);
    return tok.kind !== 'eof' && tok.text === text;
  }

  /** Consume the token under the cursor if it matches `text`. */
  private eat(text: string): boolean {
    if (this.at(text)) {
      this.i++;
      return true;
    }
    return false;
  }

  /**
   * Look `text` up in one of the dialect's operator tables.
   *
   * The own-property check is load bearing: word operators mean identifiers
   * reach this lookup, and a plain `table[text]` would find
   * `Object.prototype` members for a variable called `constructor`.
   */
  private op(table: Record<string, OpSpec>, tok: Token): OpSpec | undefined {
    if (tok.kind !== 'op' && tok.kind !== 'ident') return undefined;
    const text = tok.text;
    return Object.prototype.hasOwnProperty.call(table, text) ? table[text] : undefined;
  }

  /** Charge one AST node against the node budget. */
  private budget(): void {
    if (++this.nodes > this.limits.maxNodes) {
      throw syntaxError('node budget exceeded');
    }
  }

  /**
   * A spelling that marks the line as not mathematics. The bitwise
   * complement (`~a`, Go's `^a`) is one too: `\sim a` would say "distributed
   * as" or "similar to", and `\lnot a` the logical negation.
   */
  private refuse(spec: OpSpec | undefined, tok: Token): void {
    if (spec?.sem === REFUSE || spec?.sem === 'bnot') throw syntaxError(`not mathematics: ${tok.text}`);
    // A C pointer's `*p` and `&x` are not the values p and x.
    if (spec?.sem === 'ref' && this.d.macroCalls) throw syntaxError(`a pointer: ${tok.text}`);
  }

  /** Parse an expression whose operators bind at least as tightly as `minPrec`. */
  private expr(minPrec: number): Node {
    if (++this.depth > this.limits.maxDepth) {
      this.depth--;
      throw syntaxError('nesting too deep');
    }
    try {
      return this.climb(this.unary(), minPrec);
    } finally {
      this.depth--;
    }
  }

  /** True when the token under the cursor can start an operand. */
  private startsOperand(offset = 0): boolean {
    const tok = this.peek(offset);
    if (tok.kind === 'num' || tok.kind === 'ident') return true;
    if (tok.kind === 'punct') return tok.text === '(';
    return tok.kind === 'op' && this.op(this.d.prefix, tok) !== undefined;
  }

  /**
   * Fold as many infix operators onto `left` as bind at least as tightly as
   * `minPrec`.
   */
  private climb(left: Node, minPrec: number): Node {
    for (;;) {
      const tok = this.peek();
      // Operands side by side multiply (Wolfram's `2 x y`, `c (x + 1)`).
      const times = this.d.implicitTimes;
      if (times !== undefined && (tok.kind === 'num' || (tok.kind === 'ident' && !this.op(this.d.infix, tok)) || (tok.kind === 'punct' && tok.text === '('))) {
        if (times < minPrec) break;
        const right = this.expr(times + 1);
        this.budget();
        left = { t: 'binary', op: '\u2062', l: left, r: right };
        continue;
      }
      if (tok.kind === 'eof' || tok.kind === 'punct' || tok.kind === 'num') break;
      if (LAMBDA_TOKENS.has(tok.text)) throw syntaxError('lambda');

      // Conditional expressions.
      if (tok.text === '?' && this.d.ternary === 'c' && minPrec <= COND_PREC) {
        this.next();
        const then = this.expr(COND_PREC + 1);
        if (!this.eat(':')) throw syntaxError('malformed conditional');
        const otherwise = this.expr(COND_PREC);
        this.budget();
        left = { t: 'cond', test: left, then, otherwise };
        continue;
      }
      if (tok.kind === 'ident' && tok.text === 'if' && this.d.ternary === 'python' && minPrec <= COND_PREC) {
        this.next();
        const test = this.expr(COND_PREC + 1);
        if (!this.at('else')) throw syntaxError('malformed conditional');
        this.next();
        const otherwise = this.expr(COND_PREC);
        this.budget();
        left = { t: 'cond', test, then: left, otherwise };
        continue;
      }

      // A postfix operator that binds no tighter than a binary one is
      // applied here, at its level: MATLAB's `x.^2'` is `(x.^2)'`.
      const late = this.op(this.d.postfix, tok);
      if (late && late.prec <= LATE_POSTFIX && !this.op(this.d.infix, tok)) {
        if (late.prec < minPrec) break;
        this.refuse(late, tok);
        this.next();
        this.budget();
        left = { t: 'postfix', op: tok.text, arg: left };
        continue;
      }

      const spec = this.op(this.d.infix, tok);
      if (!spec) {
        // An alphanumeric method written infix: Scala's `a max b`.
        if (
          this.d.infixWords &&
          tok.kind === 'ident' &&
          minPrec <= WORD_PREC &&
          this.startsOperand(1) &&
          !Object.prototype.hasOwnProperty.call(this.d.prefix, tok.text)
        ) {
          this.next();
          const right = this.expr(WORD_PREC + 1);
          this.budget();
          left = { t: 'method', name: tok.text, recv: left, args: [right], paren: true };
          continue;
        }
        break;
      }
      if (spec.prec < minPrec) break;
      this.refuse(spec, tok);
      if (left.t === 'unary' && this.d.noPrefixLeft?.includes(tok.text)) {
        throw syntaxError(`prefix operator before ${tok.text}`);
      }
      if (spec.sem === PATTERN) {
        // C#'s relational pattern, `x is > 0`: the relation itself.
        this.next();
        const rel = this.peek();
        const relSpec = rel.kind === 'op' ? this.op(this.d.infix, rel) : undefined;
        if (!relSpec || !RELATIONS.has(relSpec.sem)) throw syntaxError(`not mathematics: ${tok.text}`);
        this.next();
        const right = this.expr(spec.prec + 1);
        this.budget();
        left = { t: 'binary', op: rel.text, l: left, r: right };
        continue;
      }
      this.next();
      const right = this.expr(spec.assoc === 'right' ? spec.prec : spec.prec + 1);
      this.budget();
      left = { t: 'binary', op: tok.text, l: left, r: right };
      // An operator that does not associate is not written twice at its level.
      if (spec.assoc === 'none') {
        const after = this.op(this.d.infix, this.peek());
        if (after && after.prec === spec.prec) throw syntaxError(`${tok.text} does not associate`);
      }
    }
    return left;
  }

  /**
   * A prefix operator applied to another unary, or a postfix-extended atom.
   *
   * The operand also takes any infix operator that binds tighter than the
   * prefix itself, which is what makes Python's `-x**2` mean `-(x**2)`.
   */
  private unary(): Node {
    const tok = this.peek();
    const spec = tok.kind === 'op' || tok.kind === 'ident' ? this.op(this.d.prefix, tok) : undefined;
    // A word prefix (`not`, `new`) followed by an infix operator is a name.
    if (spec && !(tok.kind === 'ident' && !this.startsOperand(1))) {
      this.refuse(spec, tok);
      this.next();
      const arg = this.climb(this.unary(), spec.prec + 1);
      this.budget();
      return { t: 'unary', op: tok.text, arg };
    }
    return this.postfix(this.atom());
  }

  /** The set of names that convert to a float, and to an integer. */
  private castKind(name: string): 'float' | 'int' | undefined {
    if (this.d.floatTypes?.includes(name)) return 'float';
    if (this.d.intTypes?.includes(name)) return 'int';
    return undefined;
  }

  /** A number, an identifier, or a parenthesized sub-expression. */
  private atom(): Node {
    const tok = this.next();
    if (tok.kind === 'num') {
      this.budget();
      // `010` is 8 in C, an error in Python and 10 in Rust; drawn as written
      // it reads ten. Not drawn in any language.
      if (isZeroLed(tok.text, this.d)) throw syntaxError('leading-zero literal');
      const num: Node = { t: 'num', v: tok.text };
      // Julia: a numeric literal written against a name or a `(` is a
      // coefficient, `2x` and `2(x + 1)`, binding tighter than `*` and `/`.
      const after = this.peek();
      if (
        this.d.juxtapose &&
        after.pos === tok.pos + tok.text.length &&
        (after.kind === 'ident' || after.text === '(')
      ) {
        const factor = this.climb(this.postfix(this.atom()), COEF_PREC + 1);
        this.budget();
        return { t: 'binary', op: '\u2062', l: num, r: factor };
      }
      return num;
    }
    if (tok.kind === 'ident') {
      // Where closures are written between bars (Rust), `move` opens one
      // that takes its captures; it is never a value. A closure read as an
      // argument consumed it already.
      if (this.d.lambda === '|' && tok.text === MOVE) throw syntaxError('closure');
      this.budget();
      return { t: 'name', v: tok.text };
    }
    if (tok.kind === 'punct' && tok.text === '(') {
      // A C cast: `(double)sum`, `(float) Math.sqrt(x)`.
      const typeTok = this.peek();
      if (typeTok.kind === 'ident' && this.at(')', 1) && this.castKind(typeTok.text) && this.startsOperand(2)) {
        this.next();
        this.next();
        const arg = this.unary();
        this.budget();
        return { t: 'cast', to: this.castKind(typeTok.text)!, arg };
      }
      const inner = this.expr(0);
      if (!this.eat(')')) {
        throw syntaxError('unbalanced parenthesis');
      }
      this.budget();
      return { t: 'group', inner };
    }
    throw syntaxError(`unexpected token '${tok.text}'`);
  }

  /** Skip a generic argument list `<...>` at the cursor; true when one was skipped. */
  private skipGenerics(): boolean {
    if (!this.at('<')) return false;
    let depth = 0;
    let j = 0;
    for (;; j++) {
      const t = this.peek(j);
      if (t.kind === 'eof') return false;
      if (t.text === '<') depth++;
      else if (t.text === '>') depth--;
      else if (t.text === '>>') depth -= 2;
      else if (!(t.kind === 'ident' || t.kind === 'num' || t.text === ',' || t.text === '::' || t.text === '*' || t.text === '&')) return false;
      if (depth <= 0) break;
    }
    if (depth !== 0) return false;
    // Only a generic call: `static_cast<double>(x)`, `vec3<f32>(...)`.
    if (!this.at('(', j + 1)) return false;
    this.i += j + 1;
    return true;
  }

  /**
   * Everything that can trail an atom: member access, call application,
   * subscripting and postfix operators, applied left to right.
   *
   * Member access on a plain `name` is folded into a longer `name`
   * (`std::sqrt`), so a qualified callee reaches the call branch as one
   * identifier. Member access on anything else becomes a `method`.
   */
  private postfix(node: Node): Node {
    /** The single type argument of a generic call just skipped. */
    let typeArg: string | undefined;
    for (;;) {
      const tok = this.peek();
      // Rust's turbofish, `sum::<f64>()`: type arguments, no mathematics.
      if (tok.text === '::' && this.at('<', 1)) {
        this.next();
        if (!this.skipGenerics()) throw syntaxError('malformed generic arguments');
        continue;
      }
      if (tok.kind === 'op' && this.d.member.includes(tok.text) && this.peek(1).kind === 'ident') {
        const sep = this.next().text;
        const member = this.next().text;
        this.budget();
        if (node.t === 'name') {
          node = { t: 'name', v: node.v + sep + member };
        } else if (this.at('(')) {
          this.next();
          const { args, named } = this.argList(')');
          node = { t: 'method', name: member, recv: node, args, named, paren: true };
        } else {
          node = { t: 'method', name: member, recv: node, args: [], paren: false };
        }
        continue;
      }
      // Julia broadcasting, `sin.(x)`: the same function, element-wise.
      if (tok.text === '.' && this.at('(', 1) && this.d.juxtapose) {
        this.next();
        continue;
      }
      if (node.t === 'name' && this.d.genericCalls && this.at('<')) {
        const single = this.at('>', 2) && this.peek(1).kind === 'ident' ? this.peek(1).text : undefined;
        if (this.skipGenerics()) {
          typeArg = single;
          continue;
        }
      }
      // A variable template over a numeric type: `std::numbers::pi_v<float>`.
      if (node.t === 'name' && this.d.genericCalls && this.at('<') && this.at('>', 2) && this.castKind(this.peek(1).text)) {
        this.i += 3;
        continue;
      }
      // A member whose type arguments came between it and its call
      // (`a.abs().max::<f64>(b)`): the call is the member's.
      if (this.at('(') && node.t === 'method' && node.paren === false && node.args.length === 0) {
        this.next();
        const { args, named } = this.argList(')');
        this.budget();
        node = { t: 'method', name: node.name, recv: node.recv, args, named, paren: true };
        continue;
      }
      // Where calls are written `f[x]`, a parenthesis only groups, and a
      // bracket calls a name or picks an element: `v[[i]]`.
      if (this.d.bracketCalls && this.at('[')) {
        this.next();
        if (this.eat('[')) {
          const { args, named } = this.argList(']');
          if (named.length || args.length === 0 || !this.eat(']')) throw syntaxError('malformed part');
          this.budget();
          node = { t: 'index', target: node, args };
          continue;
        }
        if (node.t !== 'name') throw syntaxError('call on a value that is not a name');
        const { args, named } = this.argList(']');
        if (named.length) throw syntaxError('named argument');
        this.budget();
        node = { t: 'call', name: node.v, args, named: [] };
        continue;
      }
      if (this.at('(') && !this.d.bracketCalls) {
        this.next();
        // C++'s initializer list as the only argument: `std::max({a, b, c})`.
        if (node.t === 'name' && this.d.braceLists && this.at('{')) {
          this.next();
          const { args, named } = this.argList('}');
          if (named.length || args.length === 0) throw syntaxError('braced list that is not a list of values');
          if (!this.eat(')')) throw syntaxError('braced list beside other arguments');
          this.budget();
          node = { t: 'call', name: node.v, args, named: [], spread: true };
          continue;
        }
        const { args, named } = this.argList(')');
        this.budget();
        if (node.t === 'name') {
          let kind = named.length === 0 && args.length === 1 ? this.castKind(node.v) : undefined;
          let arg = args[0];
          // `static_cast<double>(x)`: a cast to the type in the brackets.
          if (!kind && typeArg && /cast$/i.test(node.v) && args.length === 1 && named.length === 0) kind = this.castKind(typeArg);
          // Zig's `@as(f64, x)`: a coercion to the type given first.
          if (!kind && args.length === 2 && named.length === 0 && args[0].t === 'name' && this.castKind(args[0].v) && this.castKind(node.v)) {
            kind = this.castKind(args[0].v);
            arg = args[1];
          }
          node = kind ? { t: 'cast', to: kind, arg } : { t: 'call', name: node.v, args, named };
        } else {
          // A call on a call, an element or a group (`f(a)(b)`, Scala's
          // `xs.foldLeft(0.0)(op)`): its callee has no name to draw, and the
          // arguments alone would read as the value.
          throw syntaxError('call on a value that is not a name');
        }
        continue;
      }
      if (this.at('[')) {
        this.next();
        const { args, named } = this.argList(']');
        if (named.length) throw syntaxError('named subscript');
        this.budget();
        node = { t: 'index', target: node, args };
        continue;
      }
      const post = this.op(this.d.postfix, tok);
      if (post && post.prec > LATE_POSTFIX && !(tok.text === '!' && this.startsOperand(1))) {
        this.refuse(post, tok);
        this.next();
        this.budget();
        node = { t: 'postfix', op: tok.text, arg: node };
        continue;
      }
      break;
    }
    return node;
  }

  /**
   * A lambda at the cursor in the language's form, or undefined with nothing
   * consumed: `x => body`, `(a, b) => body`, `x -> body` or `|a, b| body`.
   * Parameters are plain names; a typed or patterned parameter, or none at
   * all, is not read here and the argument then fails to parse.
   */
  private lambda(): Node | undefined {
    const form = this.d.lambda;
    if (!form) return undefined;
    const params: string[] = [];
    let j: number;
    if (form !== '|' && this.peek().kind === 'ident' && this.at(form, 1)) {
      params.push(this.peek().text);
      j = 2;
    } else {
      const open = form === '|' ? '|' : '(';
      const shut = form === '|' ? '|' : ')';
      // `move |x| body`: the same closure, taking its captures by value.
      const lead = form === '|' && this.peek().kind === 'ident' && this.peek().text === MOVE ? 1 : 0;
      if (!this.at(open, lead)) return undefined;
      j = lead + 1;
      for (;;) {
        const t = this.peek(j);
        if (t.kind !== 'ident') return undefined;
        params.push(t.text);
        j++;
        if (this.at(',', j)) {
          j++;
          continue;
        }
        if (!this.at(shut, j)) return undefined;
        j++;
        break;
      }
      if (form !== '|') {
        if (!this.at(form, j)) return undefined;
        j++;
      }
    }
    this.i += j;
    const body = this.expr(0);
    this.budget();
    return { t: 'lambda', params, body };
  }

  /**
   * One argument's value: an expression, or a string literal standing alone
   * as a call's argument (`'fro'`, `mode='same'`). A string anywhere else
   * (an operand, a subscript) fails to parse.
   */
  private argValue(close: string): Node {
    const tok = this.peek();
    if (tok.kind === 'str' && close === ')' && (this.at(',', 1) || this.at(')', 1))) {
      this.next();
      this.budget();
      return { t: 'str', v: stringBody(tok.text) };
    }
    return this.expr(0);
  }

  /**
   * A comma separated argument list, the opening bracket already consumed.
   * `name = value` and Swift's `label: value` are keyword arguments.
   */
  private argList(close: string): { args: Node[]; named: NamedArg[] } {
    const args: Node[] = [];
    const named: NamedArg[] = [];
    if (this.eat(close)) {
      return { args, named };
    }
    for (;;) {
      const tok = this.peek();
      const lambda = close === ')' ? this.lambda() : undefined;
      if (lambda) {
        if (named.length > 0) throw syntaxError('positional argument after a keyword argument');
        args.push(lambda);
      } else if (tok.kind === 'ident' && (this.at('=', 1) || (this.at(':', 1) && close === ')'))) {
        this.next();
        this.next();
        named.push({ name: tok.text, value: this.argValue(close) });
      } else {
        if (named.length > 0) throw syntaxError('positional argument after a keyword argument');
        args.push(this.argValue(close));
      }
      if (!this.eat(',')) {
        if (this.eat(close)) {
          break;
        }
        throw syntaxError('malformed argument list');
      }
    }
    return { args, named };
  }
}
