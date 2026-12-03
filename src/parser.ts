/**
 * Pratt parser.
 *
 * The grammar lives entirely in the dialect's `prefix` and `infix` tables:
 * this file only knows how to drive them. Nothing here is language specific,
 * so adding a language never means touching the parser.
 *
 * Every construction point is guarded by a budget so that a hostile line can
 * only ever cost a bounded amount of work: `budget()` caps the number of AST
 * nodes and `expr()` caps recursion depth.
 */

import { syntaxError, tokenize } from './lexer';
import {
  DEFAULT_LIMITS,
  Dialect,
  Limits,
  Node,
  OpSpec,
  Token
} from './types';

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
    this.toks = tokenize(input, limits, d.identExtra);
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
  private peek(): Token {
    return this.toks[this.i];
  }

  /** Consume and return the token under the cursor. */
  private next(): Token {
    return this.toks[this.i++];
  }

  /** True when the cursor is on a non-`eof` token whose text is exactly `text`. */
  private at(text: string): boolean {
    const tok = this.peek();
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
   * The own-property check is load bearing. Word operators mean identifiers
   * now reach this lookup, and a plain `table[text]` walks the prototype
   * chain: a variable called `constructor`, `toString` or `valueOf` would
   * find a truthy `Object.prototype` member, be mistaken for an operator, and
   * be spliced into the AST with an `undefined` precedence and template.
   */
  private op(table: Record<string, OpSpec>, text: string): OpSpec | undefined {
    return Object.prototype.hasOwnProperty.call(table, text) ? table[text] : undefined;
  }

  /** Charge one AST node against the node budget. */
  private budget(): void {
    if (++this.nodes > this.limits.maxNodes) {
      throw syntaxError('node budget exceeded');
    }
  }

  /**
   * Parse an expression whose operators bind at least as tightly as `minPrec`.
   *
   * This is the depth-guarded wrapper: the counter is decremented in a
   * `finally` so an exception thrown from deep inside still unwinds it, and
   * decremented explicitly before the depth error itself is thrown, since in
   * that case the `try` was never entered.
   */
  private expr(minPrec: number): Node {
    if (++this.depth > this.limits.maxDepth) {
      this.depth--;
      throw syntaxError('nesting too deep');
    }
    try {
      return this.exprInner(minPrec);
    } finally {
      this.depth--;
    }
  }

  /**
   * The actual precedence climbing loop: a unary/atom on the left, then as
   * many infix operators as bind tightly enough.
   *
   * A left-associative operator recurses at `prec + 1` so an operator of equal
   * precedence stops the inner loop and folds into the left spine; a
   * right-associative one recurses at `prec` so it keeps folding rightwards.
   */
  private exprInner(minPrec: number): Node {
    return this.climb(this.unary(), minPrec);
  }

  /**
   * Fold as many infix operators onto `left` as bind at least as tightly as
   * `minPrec`.
   */
  private climb(left: Node, minPrec: number): Node {
    for (;;) {
      const tok = this.peek();
      // `ident` is admitted so a dialect can spell an operator as a word:
      // Rust's `as`, HP PPL's `AND`/`MOD`. An identifier that is not in the
      // table falls straight through to the same `break` as before, so this
      // is inert for dialects with no word operators.
      if (tok.kind !== 'op' && tok.kind !== 'ident') {
        break;
      }
      const op = this.op(this.d.infix, tok.text);
      if (!op || op.prec < minPrec) {
        break;
      }
      this.next();
      const right = this.expr(op.assoc === 'left' ? op.prec + 1 : op.prec);
      this.budget();
      left = { t: 'binary', op: tok.text, l: left, r: right };
    }
    return left;
  }

  /**
   * A prefix operator applied to another unary, or a postfix-extended atom.
   * Prefix operators are right-nested by recursion.
   *
   * The operand also takes any infix operator that binds tighter than the
   * prefix itself. In the C family no infix operator does, so this changes
   * nothing there; in Python `**` does, which is what makes `-x**2` mean
   * `-(x**2)` rather than `(-x)**2`.
   */
  private unary(): Node {
    const tok = this.peek();
    const spec = tok.kind === 'op' || tok.kind === 'ident' ? this.op(this.d.prefix, tok.text) : undefined;
    if (spec) {
      this.next();
      const arg = this.climb(this.unary(), spec.prec + 1);
      this.budget();
      return { t: 'unary', op: tok.text, arg };
    }
    return this.postfix(this.atom());
  }

  /** A number, an identifier, or a parenthesized sub-expression. */
  private atom(): Node {
    {
      const tok = this.next();
      if (tok.kind === 'num') {
        this.budget();
        return { t: 'num', v: tok.text };
      }
      if (tok.kind === 'ident') {
        this.budget();
        return { t: 'name', v: tok.text };
      }
      if (tok.kind === 'punct' && tok.text === '(') {
        const inner = this.expr(0);
        if (!this.eat(')')) {
          throw syntaxError('unbalanced parenthesis');
        }
        this.budget();
        return { t: 'group', inner };
      }
      throw syntaxError(`unexpected token '${tok.text}'`);
    }
  }

  /**
   * Everything that can trail an atom: member access, call application and
   * subscripting, applied left to right until none of them matches.
   *
   * Member access on a plain `name` is folded straight back into a longer
   * `name` (`std` `::` `sqrt` becomes the single name `std::sqrt`), so a
   * qualified callee reaches the call branch below as one identifier. Member
   * access on anything else becomes a `method`, with an empty argument list
   * when no `(` follows.
   */
  private postfix(node: Node): Node {
    for (;;) {
      if ((this.at('.') || this.at('::')) && this.toks[this.i + 1]?.kind === 'ident') {
        const sep = this.next().text;
        const member = this.next().text;
        this.budget();
        if (node.t === 'name') {
          node = { t: 'name', v: node.v + sep + member };
        } else if (this.at('(')) {
          this.next();
          node = { t: 'method', name: member, recv: node, args: this.argList(')') };
        } else {
          node = { t: 'method', name: member, recv: node, args: [] };
        }
        continue;
      }
      if (this.at('(')) {
        this.next();
        const args = this.argList(')');
        this.budget();
        node = node.t === 'name'
          ? { t: 'call', name: node.v, args }
          : { t: 'call', name: '', args };
        continue;
      }
      if (this.at('[')) {
        this.next();
        const args = this.argList(']');
        this.budget();
        node = { t: 'index', target: node, args };
        continue;
      }
      break;
    }
    return node;
  }

  /**
   * A comma separated argument list, the opening bracket already consumed.
   * `close` is the expected closing bracket, `)` or `]`.
   */
  private argList(close: string): Node[] {
    const args: Node[] = [];
    if (this.eat(close)) {
      return args;
    }
    for (;;) {
      args.push(this.expr(0));
      if (!this.eat(',')) {
        if (this.eat(close)) {
          break;
        }
        throw syntaxError('malformed argument list');
      }
    }
    return args;
  }
}
