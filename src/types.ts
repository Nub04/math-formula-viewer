/**
 * Shared contract for the Math Formula Viewer.
 *
 * Every stage of the pipeline (extract -> lexer -> parser -> emit -> render)
 * speaks in the types declared here. This file is data and declarations only:
 * it contains no logic and imports nothing, so it is safe to pull into the
 * renderer chunk as well as the activation bundle.
 */

/**
 * Hard budgets applied before any work starts. Every one of these is checked
 * eagerly so a pathological line can never turn into unbounded work.
 */
export interface Limits {
  /** Maximum number of source characters accepted for a single expression. */
  maxChars: number;
  /** Maximum number of tokens the lexer will emit before it gives up. */
  maxTokens: number;
  /** Maximum recursion depth of the Pratt parser. */
  maxDepth: number;
  /** Maximum number of AST nodes the parser will construct. */
  maxNodes: number;
}

/**
 * The budgets used when a caller does not supply its own. `maxChars` is the
 * one callers routinely override, from `mathViewer.maxExpressionLength`.
 */
export const DEFAULT_LIMITS: Limits = {
  maxChars: 400,
  maxTokens: 400,
  maxDepth: 24,
  maxNodes: 500
};

/**
 * Lexical class of a token.
 *
 * - `punct` one of the single-character grouping/separator characters
 * - `num`   a numeric literal, including any exponent and type suffix
 * - `ident` an identifier or keyword
 * - `op`    an operator, matched greedily against the operator list
 * - `eof`   the synthetic end-of-input token, always last
 */
export type TokenKind = 'punct' | 'num' | 'ident' | 'op' | 'eof';

/** A single token produced by the linear tokenizer. */
export interface Token {
  /** Lexical class of this token. */
  kind: TokenKind;
  /** Exact source text of the token; empty string for `eof`. */
  text: string;
  /** Zero-based offset of the token's first character in the input string. */
  pos: number;
}

/** A numeric literal, kept as written so the emitter can reformat it. */
export interface NumNode {
  t: 'num';
  /** Raw literal text, e.g. `1.5e-3f`. */
  v: string;
}

/**
 * An identifier. Qualified names such as `std::sqrt` or `math.pi` are folded
 * into a single `name` node by the parser's postfix loop, so `v` may contain
 * `.` and `::` separators.
 */
export interface NameNode {
  t: 'name';
  /** The identifier text, possibly qualified. */
  v: string;
}

/** An explicitly parenthesized sub-expression. */
export interface GroupNode {
  t: 'group';
  /** The expression inside the parentheses. */
  inner: Node;
}

/** A subscript expression, `target[args...]`. */
export interface IndexNode {
  t: 'index';
  /** The expression being subscripted. */
  target: Node;
  /** The subscript arguments, in source order. */
  args: Node[];
}

/** A prefix operator application. */
export interface UnaryNode {
  t: 'unary';
  /** The operator text, as it appears in the dialect's `prefix` table. */
  op: string;
  /** The operand. */
  arg: Node;
}

/** An infix operator application. */
export interface BinaryNode {
  t: 'binary';
  /** The operator text, as it appears in the dialect's `infix` table. */
  op: string;
  /** Left operand. */
  l: Node;
  /** Right operand. */
  r: Node;
}

/**
 * A method call, `recv.name(args...)`. The receiver counts as argument one
 * during function resolution, so `x.sqrt()` resolves against `sqrt/1`.
 */
export interface MethodNode {
  t: 'method';
  /** The final (unqualified) member name. */
  name: string;
  /** The receiver expression. */
  recv: Node;
  /** The explicit arguments, in source order. */
  args: Node[];
}

/**
 * A free function call, `name(args...)`. `name` is empty when the callee was
 * not a plain identifier, in which case the emitter falls back to rendering
 * only the argument list.
 */
export interface CallNode {
  t: 'call';
  /** The callee name, possibly qualified; empty for a non-name callee. */
  name: string;
  /** The arguments, in source order. */
  args: Node[];
}

/** The expression AST. Discriminated on `t`. */
export type Node =
  | NumNode
  | NameNode
  | GroupNode
  | IndexNode
  | UnaryNode
  | BinaryNode
  | MethodNode
  | CallNode;

/**
 * One entry in a dialect's `prefix` or `infix` operator table.
 *
 * Prefix entries carry only `prec` and `latex`; `assoc` is meaningful for
 * infix entries, where it selects which side gets the tighter binding power
 * both when parsing and when deciding whether an operand needs parentheses.
 */
export interface OpSpec {
  /** Binding power. Higher binds tighter. Atoms are treated as 100. */
  prec: number;
  /** Associativity; infix entries only. */
  assoc?: 'left' | 'right';
  /**
   * LaTeX template. `#1`/`#2` raw, `#(n)` atomic-guarded, `#[n]`
   * precedence-guarded, `#<n>` guarded as a term after a minus sign, `#{n}`
   * guarded unless it reads as one unit.
   */
  latex: string;
  /**
   * Precedence the rendered LaTeX binds at, when that differs from `prec`.
   * Only the emitter reads it. `\bmod` is set with wide spaces and reads
   * looser than `+`, so `%` parses at `*`'s precedence but renders like
   * something below `+`, and gets a group wherever it meets other arithmetic
   * (a fraction or a power beside it already reads as one unit).
   */
  bindsAs?: number;
  /**
   * The template encloses every operand in its own shape (`\frac{#1}{#2}`,
   * a floor), so the result reads as one unit beside a loosely set operator
   * such as `\bmod`, whatever `prec` says.
   */
  delimited?: boolean;
}

/**
 * One entry in a dialect's `functions` table, keyed by `"name/arity"`
 * (for example `"hypot/3"`).
 */
export interface FuncSpec {
  /** LaTeX template; placeholders are numbered by argument position. */
  latex: string;
  /** Precedence of the rendered result. Defaults to 100 (atomic) when absent. */
  prec?: number;
  /**
   * The template ends in an operand that runs on, as a big operator's does:
   * `\sum x \cdot 2` reads as the sum of `x \cdot 2`. The result is grouped
   * wherever a product, a power or a factorial is written after it.
   */
  open?: boolean;
}

/** One entry in a dialect's `constants` table, keyed by identifier. */
export interface ConstSpec {
  /** LaTeX for this constant. */
  latex: string;
}

/**
 * Everything the parser and emitter need to know about one language family.
 * Adding a language means adding one of these and nothing else.
 */
export interface Dialect {
  /** Stable identifier for this dialect, e.g. `"c"`, `"python"`. */
  id: string;
  /** VS Code language ids this dialect handles. */
  languages: string[];
  /** Line comment introducers, e.g. `["//"]`. */
  lineComment: string[];
  /** Block comment delimiters as `[open, close]` pairs; empty when unsupported. */
  blockComment: Array<[string, string]>;
  /** Characters that open and close a string literal. */
  stringDelims: string[];
  /** Documentation comment markers, e.g. `["///", "/**", "//!"]`. */
  docMarkers: string[];
  /** Namespace/module prefixes stripped during function resolution, e.g. `"std::"`, `"np."`. */
  namespaces: string[];
  /** Prefix operator table, keyed by operator text. */
  prefix: Record<string, OpSpec>;
  /** Infix operator table, keyed by operator text. */
  infix: Record<string, OpSpec>;
  /** Function table, keyed by `"name/arity"`. */
  functions: Record<string, FuncSpec>;
  /** Constant table, keyed by identifier. */
  constants: Record<string, ConstSpec>;
  /**
   * Extra characters this dialect allows inside an identifier, beyond ASCII
   * letters, digits, `_` and `$`.
   *
   * Scoped to the dialect on purpose. HP PPL source contains literal `π` and
   * `√`, but widening the identifier alphabet globally would let stray
   * non-ASCII text in a C or Python comment lex as a name and render as a
   * formula, so each dialect opts in to exactly the characters it needs.
   */
  identExtra?: string;
  /**
   * Whether `a < b < c` means `a < b and b < c` here, as it does in Python.
   *
   * Where it does not, an unparenthesized chain of `<`/`>` is never
   * mathematics: it is a generic argument list (`std::vector<int> v`,
   * `List<Double> xs`) that happens to parse as two comparisons, and it is
   * not drawn.
   */
  chainsComparisons?: boolean;
}

/** What kind of text a source offset falls in. */
export type Region = 'code' | 'comment' | 'string';

/** The span the extractor recovered around the cursor. */
export interface Extraction {
  /** The extracted source text, `line.slice(start, end)`. */
  text: string;
  /** Inclusive start offset in the line. */
  start: number;
  /** Exclusive end offset in the line. */
  end: number;
  /** True when the span ends in a balanced call argument list. */
  isCall: boolean;
}

/**
 * The emitter's per-node result: the LaTeX for a subtree plus the precedence
 * at which that LaTeX binds, used to decide parenthesization in the parent.
 */
export interface Emitted {
  /** LaTeX for this subtree. */
  tex: string;
  /** Effective binding power of `tex`; 100 means atomic. */
  prec: number;
  /**
   * Present when `tex` ends in a big operator's operand, which would take in
   * anything written after it: the same LaTeX with that operator grouped,
   * for a parent to use in place of `tex` wherever something follows it.
   * `2 \cdot \sum x` has the open form `2 \cdot \left(\sum x\right)`.
   */
  open?: string;
  /** Set when `tex` is a fraction or a floor: see {@link OpSpec.delimited}. */
  delimited?: boolean;
}

/** The renderer's result for one formula. */
export interface RenderResult {
  /** `data:image/svg+xml;base64,...` URI of the sanitized SVG. */
  dataUri: string;
  /** Size in bytes of the sanitized SVG, used as the cache weight. */
  bytes: number;
}
