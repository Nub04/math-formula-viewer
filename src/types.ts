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
 * - `str`   a string literal in one of the language's delimiters, quotes kept
 * - `eof`   the synthetic end-of-input token, always last
 */
export type TokenKind = 'punct' | 'num' | 'ident' | 'op' | 'str' | 'eof';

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

/**
 * A string literal, only ever a call's option (`norm(A, 'fro')`,
 * `mode='same'`). `v` is its text without the quotes: ASCII letters,
 * digits and spaces only.
 */
export interface StrNode {
  t: 'str';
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
  /** Keyword arguments. */
  named?: NamedArg[];
  /** False for a parenless member access (`x.abs`, `a.T`), which may still be a property. */
  paren?: boolean;
}

/**
 * A free function call, `name(args...)`. A call on anything but a name
 * (`f(a)(b)`, `fs[0](x)`) is not parsed, and a call whose name has no
 * callee to draw (`café(x)`, `π(x)`) is not emitted: the argument list is
 * never drawn without its callee.
 */
export interface CallNode {
  t: 'call';
  /** The callee name, possibly qualified. */
  name: string;
  /** The arguments, in source order. */
  args: Node[];
  /** Keyword arguments. */
  named?: NamedArg[];
  /** The arguments were written as one braced list, C++'s `std::max({a, b, c})`. */
  spread?: boolean;
}

/** A postfix operator application (`A'`, `x!`). */
export interface PostfixNode {
  t: 'postfix';
  op: string;
  arg: Node;
}

/** A conditional expression, `test ? then : otherwise`. */
export interface CondNode {
  t: 'cond';
  test: Node;
  then: Node;
  otherwise: Node;
}

/** A conversion to a built-in numeric type: transparent to a float, truncating to an integer. */
export interface CastNode {
  t: 'cast';
  to: 'float' | 'int';
  arg: Node;
}

/** A lambda written as a call's argument: `(a, b) => a + b`, Rust's `|x| x * x`. */
export interface LambdaNode {
  t: 'lambda';
  /** The parameter names, in order; at least one. */
  params: string[];
  body: Node;
}

/** A keyword argument, `name = value` or Swift's `label: value`. */
export interface NamedArg {
  name: string;
  value: Node;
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
  | CallNode
  | PostfixNode
  | CondNode
  | CastNode
  | LambdaNode
  | StrNode;

/**
 * One operator of a language, as the parser and emitter use it.
 *
 * Built at load time from the language's compact syntax entry (spelling ->
 * source precedence and meaning) and the shared notation for that meaning
 * in `ops.ts`. `prec`/`assoc` drive parsing only; `rprec` is how the drawn
 * notation binds and is all the emitter groups by.
 */
export interface OpSpec {
  /** Source binding power. Higher binds tighter. */
  prec: number;
  /** Associativity; infix entries only. */
  assoc?: 'left' | 'right' | 'none';
  /** The shared meaning, a key of the notation tables in `ops.ts`. */
  sem: string;
  /** LaTeX template of the meaning (see `ops.ts` for the placeholders). */
  latex: string;
  /** Precedence the drawn notation binds at. */
  rprec: number;
  /** The template encloses every operand in its own shape. */
  delimited?: boolean;
}

/**
 * One notation of the shared vocabulary at one arity.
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
  /**
   * The argument at this position (counted from 1) is read as a label, and
   * may be a string option: the kind of a norm, `norm(A, 'fro')`. A string
   * in any other position of a notation is not drawn.
   */
  textArg?: number;
  /** Drawn only where the value is of an unsigned type: wrapping arithmetic. */
  unsignedOnly?: boolean;
  /**
   * The argument at this position (counted from 1) must be written as a
   * positive number, or the call is not drawn: Rust's `rem_euclid` and
   * `div_euclid` agree with `\bmod` and the floor only for a positive divisor.
   */
  positiveArg?: number;
}

/**
 * A compact operator entry: `[source precedence, meaning]`, with `'R'` for a
 * right-associative operator or `'N'` for one that does not associate
 * (Modelica's `^` and relations: `a < b < c` is not a formula).
 */
export type OpEntry = [number, string] | [number, string, 'R' | 'N'];

/**
 * Everything one language's SYNTAX fixes, and nothing about mathematical
 * content: comments, strings, literal forms, operators with their
 * precedence and meaning, how names are qualified, how a statement assigns.
 * No function or constant names appear here; those are shared by every
 * language (see `vocab.ts` and `names.ts`).
 *
 * This compact form is what `dist/dialects/<id>.json` holds.
 */
export interface SyntaxSpec {
  /** Stable identifier, e.g. `"c"`, `"python"`. */
  id: string;
  /** VS Code language ids this syntax handles. */
  languages: string[];
  /** Line comment introducers. */
  lineComment: string[];
  /** Block comment delimiters. */
  blockComment: Array<[string, string]>;
  /** Characters that open and close a string literal. */
  stringDelims: string[];
  /**
   * Delimiters of a string that may run on over several lines (Python's
   * `"""`). The same spelling closes it.
   */
  blockStrings?: string[];
  /** A block comment inside a block comment opens another level, closed by its own closer (Wolfram's `(* (* *) *)`). */
  nestedComments?: boolean;
  /**
   * Calls that are never code, from the word to its closing bracket however
   * many lines that takes, strings and comments inside honoured: Modelica's
   * `annotation(...)`, which holds documentation and layout.
   */
  skipCalls?: string[];
  /**
   * Strings, skipped calls or nested comments whose state only a replay from
   * the first line recovers (a `"` string that runs on over lines). The
   * extension replays from the top up to a bounded number of lines, and
   * draws nothing below them.
   */
  replayFromTop?: boolean;
  /** Documentation comment markers. */
  docMarkers: string[];
  /** Infix operators by spelling. Word operators (`and`, `MOD`) are spelled as words. */
  infix: Record<string, OpEntry>;
  /** Prefix operators by spelling. */
  prefix: Record<string, OpEntry>;
  /** Postfix operators by spelling. */
  postfix?: Record<string, OpEntry>;
  /**
   * Infix operators whose left operand may not be a prefix operator
   * application: in JavaScript `-x ** 2` is a SyntaxError, not `(-x)^2`.
   */
  noPrefixLeft?: string[];
  /**
   * A statement ends with `;` (C, Java, Rust, ...): an assignment that
   * reaches the end of its line without one goes on to the next line, and
   * is not drawn from this line alone.
   */
  terminated?: boolean;
  /**
   * A literal suffix that makes a BigInt (JavaScript's `7n`): an integer of
   * a type that never mixes with another, so a `/` with one such operand
   * divides integers, truncating toward zero.
   */
  bigIntSuffix?: string;
  /** The BigInt type's names, as a conversion (`BigInt(a)`) and as an annotation (`bigint`). */
  bigIntTypes?: string[];
  /**
   * An integer literal is only ever an integer (Rust: `f64 / 2` does not
   * compile), so a `/` with one divides integers and truncates.
   */
  integerLiterals?: boolean;
  /**
   * Conversions to integer types whose arithmetic rounds to the nearest
   * integer (MATLAB's `int32`, `uint8`): a `/` with such an operand is not
   * drawn, for `int32(7) / 2` is 4, not 7/2.
   */
  roundedIntTypes?: string[];
  /**
   * A power of integers is an integer (Fortran): `2 ** (-1)` is 0, so an
   * integer raised to a negative integer is not drawn.
   */
  integerPowers?: boolean;
  /**
   * The width in bits of an unsuffixed integer literal's type, where integer
   * arithmetic wraps (Julia 64, Rust and Fortran 32): a power of integer
   * literals past it is not drawn, for Julia's `2^64` is 0.
   */
  intBits?: number;
  /**
   * A real value converts to an integer type without a cast (C, HLSL,
   * Metal): `int k = x * 0.5;` truncates, and is drawn trunc(x \cdot 0.5).
   */
  narrowsImplicitly?: boolean;
  /**
   * Names beginning with I to N are integers unless declared otherwise
   * (Fortran's implicit typing): a division or a negative power of such
   * names and integer literals may be integer arithmetic, and is not drawn.
   */
  implicitIntegers?: boolean;
  /**
   * The unsigned integer types (`u32`, `UInt8`). Wrapping arithmetic
   * (`&+`, `+%`, `wrapping_add`) is drawn as the operation mod 2^n only on
   * one of them: on a signed type the result wraps to a negative value.
   */
  unsignedTypes?: string[];
  /** Plain assignment operators, target on the left (`=`, `:=`, `<-`). */
  assign: string[];
  /** Assignment operators with the target on the right (`->`, HP PPL `▶`). */
  storeRight?: string[];
  /** Compound assignment operators (`+=`, `.-=`). */
  compound: string[];
  /** Member and path separators (`.`, `::`, Fortran `%`, R `$`). */
  member: string[];
  /** Numeric suffixes that only fix a type and are dropped (`f`, `u64`, `_dp`). */
  numSuffix: string[];
  /** Numeric suffixes that make the literal imaginary (`j`, `im`, `i`). */
  imagSuffix?: string[];
  /** Exponent letters other than `e`/`E` (Fortran `d`, Julia `f`). */
  expLetters?: string;
  /** Hexadecimal and binary literals (`0x1F`) exist. */
  radixLiterals?: boolean;
  /** `name(args)` may be an array element, as in MATLAB and Fortran. */
  indexParens?: boolean;
  /** Extra characters allowed in identifiers, beyond ASCII letters, digits, `_` and `$`. */
  identExtra?: string;
  /** Characters that may start an identifier here but are not letters (`@` in Zig). */
  identLead?: string;
  /** `a < b < c` is a chained comparison. */
  chainsComparisons?: boolean;
  /**
   * Whether comparisons chain is not documented (HP PPL): a comparison
   * compared again without brackets is not drawn.
   */
  chainsUnknown?: boolean;
  /** A numeric literal written against a name or `(` multiplies it (Julia `2x`). */
  juxtapose?: boolean;
  /** `'` straight after a value is a postfix operator, not a string (MATLAB, Julia). */
  quotePostfix?: boolean;
  /** Fortran `.and.`, `.gt.`: operators spelled between dots, case-insensitive. */
  dottedOps?: boolean;
  /** Alphanumeric method names written infix (`a max b`, Scala). */
  infixWords?: boolean;
  /** Conditional expression form. */
  ternary?: 'c' | 'python';
  /** Names that convert to a floating type and are transparent (`float64`, `Double`). */
  floatTypes?: string[];
  /** Names that convert a float to an integer type by truncation (`int`). */
  intTypes?: string[];
  /**
   * Type words that may carry bounds in angle brackets, Stan's
   * `real<lower=0> sigma`: the bracket is part of the type.
   */
  boundedTypes?: string[];
  /**
   * `lhs = rhs` whose left side is an expression is an equation (Modelica's
   * `m*der(v) = F`), drawn with both sides.
   */
  equations?: boolean;
  /** A string ending a declaration or an equation describes it (Modelica). */
  descriptionStrings?: boolean;
  /**
   * First segments that name a library, not a value, so a member under them
   * is drawn alone (`Modelica.Constants.pi`, SciPy's `constants.epsilon_0`).
   * A root may be a dotted path (`scipy.constants`).
   */
  namespaceRoots?: string[];
  /**
   * `name[args]` is a call and `(` only groups (Wolfram Language);
   * `v[[i]]` is an element (Part).
   */
  bracketCalls?: boolean;
  /**
   * Operands written side by side multiply, at this source precedence
   * (Wolfram's `2 x y`, `a (b + c)`). Never across a line break.
   */
  implicitTimes?: number;
  /** `_` builds a pattern (Wolfram's `x_`), never part of a name. */
  patternBlanks?: boolean;
  /** Scientific notation is written `1.5*^-3`, and `e` is never an exponent (Wolfram). */
  starExponent?: boolean;
  /**
   * Built-in names are spelled exactly, capitalised (`Sin`, `ArcTan`, `Pi`):
   * any other spelling is a user's name, never the shared vocabulary, and a
   * constant is only one the conventions declare.
   */
  exactNames?: boolean;
  /** Calls that are program structure here, never a formula (`If`, `Module`). */
  statementCalls?: string[];
  /** `f(x) = x^2` defines a function (SageMath's callable expressions). */
  callTargets?: boolean;
  /** Words that open a declaration before the name (`let`, `val`, `local`). */
  declWords?: string[];
  /** In a declaration the name comes first and the type after it (`var d float64 =`). */
  typeAfterName?: boolean;
  /** Spellings whose presence means the line is not mathematics (`..` in Lua, `<-` in Go). */
  refuse?: string[];
  /** Words opening a statement whose operand is a condition (`if`, `until`). */
  conditionWords?: string[];
  /** A line that starts with one of these is a directive, attribute or macro, never a formula. */
  directiveLeads?: string[];
  /**
   * A newline ends a statement unless a bracket is open or the line ends in
   * `\` (Python): a line never begins as the continuation of the one above.
   */
  newlineEnds?: boolean;
  /**
   * A parenless member may be a method call (Scala's `xs.sum`, `x.abs`), so
   * `sum`, `prod` and `abs` written without parentheses are the operators.
   * Elsewhere such a member is a field named so.
   */
  parenlessCalls?: boolean;
  /** NumPy's and torch's `A.T`, `A.mT`, `A.mH` are transposes (Python); elsewhere a member `T` is a field. */
  arrayTransposes?: boolean;
  /**
   * Names the language predefines as constants that programs often bind
   * (Sage's `e` and `i`, MATLAB's `i` and `j`): drawn as the constant only
   * where nothing in view binds them, and as a variable only where the line
   * or its function does.
   */
  viewConstants?: string[];
  /** Block comment delimiters count only alone on their line (MATLAB's `%{` and `%}`). */
  blockCommentLines?: boolean;
  /** How a function's body is found: by `end` (MATLAB, Octave), by indentation (Sage), or `BEGIN`/`END` (HP PPL). */
  functionScope?: 'end' | 'indent' | 'begin';
  /** `name::Type` annotates the name before it with a type (Julia), where Fortran's `real :: x` names after. */
  colonsAnnotate?: boolean;
  /**
   * The C preprocessor: an all-caps call (`SQUARE(a + b)`, `MAX(a, b)`) is a
   * macro whose body is not on the line, so it is not drawn.
   */
  macroCalls?: boolean;
  /** Calls may name the type to compute in first (Zig `@mulAdd(f64, a, b, c)`). */
  typeArgsFirst?: boolean;
  /** Names that are the imaginary unit itself (Julia `im`). */
  imagNames?: string[];
  /**
   * Names whose meaning differs between the implementations that share this
   * table: Octave's `I` and `J` are the imaginary unit, MATLAB's are
   * variables. A line that reads one it does not assign is not drawn.
   */
  unclearNames?: string[];
  /**
   * `%` with a negative operand is undefined (GLSL): a remainder of a value
   * written negative (`-7 % 3`) is not drawn.
   */
  negativeRemUndefined?: boolean;
  /**
   * A braced list as a call's only argument is an initializer list of its
   * arguments (C++ `std::max({a, b, c})`), not an object or a block.
   */
  braceLists?: boolean;
  /**
   * How a lambda is written: parameters then `=>` (`x => x * 2`,
   * `(a, b) => a + b`) or `->`, or between bars (`|x| x * x`). Read only as
   * a call's argument, with plain parameter names.
   */
  lambda?: '=>' | '->' | '|';
  /** `name<T>(x)` is a generic call (`static_cast<double>(x)`, `vec3<f32>(...)`). */
  genericCalls?: boolean;
  /** `.` always selects from a value; namespaces are written `::` (C++, Rust). */
  dotIsValue?: boolean;
  /** Fortran fixed form: columns 1-6 are labels, comments and continuation marks. */
  fixedForm?: boolean;
  /** Identifiers ignore case, so the shared vocabulary may be reached in any case. */
  caseInsensitive?: boolean;
  /**
   * With `caseInsensitive`: only built-in names ignore case, and a
   * variable's name keeps it (HP PPL's `A` and `a` are two variables).
   */
  caseSensitiveNames?: boolean;
  /**
   * `/` between two integers is an integer division that truncates (`7 / 2`
   * is 3 in C, Java, Rust, Fortran). Not where a literal takes its type from
   * context (Swift's `let r: Double = 7 / 2` is 3.5), nor where the rounding
   * of integer division is not stated (GLSL, HLSL, WGSL).
   */
  intQuotient?: boolean;
  /**
   * Integer division truncates, but an integer literal takes its type from
   * context (Swift): only a declaration that writes no type and whose value
   * is integers alone (`let r = 7 / 2`, 3) shows its divisions to be integer.
   */
  contextQuotient?: boolean;
  /**
   * `/` between two integers is an integer division, but the language does
   * not state how it rounds (GLSL, HLSL, WGSL): a division of two values the
   * line shows to be integers is not drawn.
   */
  unstatedQuotient?: boolean;
  /**
   * Arithmetic never mixes number types (Rust, Swift, Go): a value shown to
   * be an integer (`x as i32`, `Int(x)`) makes the other operand of `/` an
   * integer too.
   */
  strictArithmetic?: boolean;
  /**
   * Library conventions this language's standard functions follow where they
   * differ from the shared reading: `"log/2": "base-first"`, `"mod/2": "rem"`.
   * Not syntax, so kept and counted apart from it.
   */
  conventions?: Record<string, string>;
  /**
   * The term grammar of a proof language (Lean 4), where a formula is a
   * declaration's statement rather than an assignment. A language with this
   * field is read by the term chunk (`src/terms/`), loaded the first time a
   * document in such a language needs it; the statement reader, the parser
   * and the operator tables above are not used for it.
   */
  terms?: TermGrammar;
}

/** A number class: natural, integer, field (ℚ, ℝ, ℂ), or not known. */
export type NumClass = 'N' | 'Z' | 'F' | 'U';

/**
 * Spellings of a term language, by meaning. The meanings are a closed set
 * that the term chunk knows how to draw (see `src/terms/draw.ts`); anything
 * else in a table makes the table unreadable.
 */
export interface TermGrammar {
  /** Infix spelling -> [precedence, meaning, associativity]: L, R or N (neither). */
  infix: Record<string, [number, string, 'L' | 'R' | 'N']>;
  /** Prefix spelling -> [result precedence, meaning, operand precedence]. */
  prefix: Record<string, [number, string, number]>;
  /** Postfix spelling -> [result precedence, meaning]. */
  postfix: Record<string, [number, string]>;
  /** Binder spelling -> meaning (forall, exists, sum, prod, int, fun). */
  binders: Record<string, string>;
  /** Opening delimiter -> [closing delimiter, meaning, 'tight' when no space may follow or precede]. */
  delims: Record<string, string[]>;
  /** Type spelling -> [number class, set it names (nat, int, rat, real, complex)]. */
  types: Record<string, [NumClass, string]>;
  /** Value spelling -> meaning (pi). */
  values: Record<string, string>;
  /**
   * Library functions whose reading is fixed here, as `name/arity` ->
   * [meaning, argument class, result class]. The meaning `generic` keeps the
   * shared vocabulary away from a name it would misread.
   */
  functions: Record<string, [string, NumClass, NumClass]>;
  /** Namespaces whose functions take the shared vocabulary's reading, on and into the field. */
  fieldNamespaces: string[];
  /**
   * Types whose arithmetic wraps (`Fin n`, `UInt8`, `ZMod n`), by their first
   * word: `a + 1 > a` is false for `a : Fin 5` at 4, so no arithmetic on a
   * value of one is drawn.
   */
  wrapping: string[];
  /** Words that open a declaration whose statement is drawn. */
  declarations: string[];
  /** Words that may come before a declaration word. */
  modifiers: string[];
  /** Words that are never a name in a formula. */
  reserved: string[];
}

/**
 * A language as the parser and emitter use it: the compact syntax with its
 * operators joined to their shared notation.
 */
export interface Dialect extends Omit<SyntaxSpec, 'infix' | 'prefix' | 'postfix'> {
  /** Prefix operator table, keyed by operator text. */
  prefix: Record<string, OpSpec>;
  /** Infix operator table, keyed by operator text. */
  infix: Record<string, OpSpec>;
  /** Postfix operator table, keyed by operator text. */
  postfix: Record<string, OpSpec>;
  /** Every operator spelling the lexer must recognise, longest first. */
  operators: string[];
  /**
   * For one statement only: names it assigns to (case folded where the
   * language ignores case), which are variables there
   * whatever they spell (`pi = pi + 1`).
   */
  variables?: ReadonlySet<string>;
  /** For one statement only: it declares a BigInt type, so every value in it is one. */
  allBigInt?: boolean;
  /**
   * For one line only: names a statement on it declares with a number type
   * (`float s = 2.0;`), which are numbers, not vectors, in its other statements.
   */
  scalarNames?: ReadonlySet<string>;
  /** Names of {@link SyntaxSpec.viewConstants} the line cannot draw: the code in view may bind them. */
  refusedNames?: ReadonlySet<string>;
  /** For one statement only: it declares a number type (`float y = ...`), so its value is a number, not a vector. */
  scalarResult?: boolean;
  /** For one statement only: it declares an unsigned integer type, so wrapping arithmetic in it is mod 2^n. */
  unsignedResult?: boolean;
  /**
   * For one statement only: every name, element and constant drawn, as
   * `[source key, LaTeX]`, so that two different sources drawn alike can be
   * found (see `line.ts`).
   */
  drawn?: Array<[string, string]>;
  /** For one statement only: the source keys to spell out as written. */
  literal?: ReadonlySet<string>;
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
  /** Set when `tex` is the constant e spelled `\exp(1)`, so that a power of it is drawn `\exp(x)`. */
  euler?: boolean;
}

/** The renderer's result for one formula. */
export interface RenderResult {
  /** `data:image/svg+xml;base64,...` URI of the sanitized SVG. */
  dataUri: string;
  /** Size in bytes of the sanitized SVG, used as the cache weight. */
  bytes: number;
}
