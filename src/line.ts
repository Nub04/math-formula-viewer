/**
 * One source line in, the formulas it means out.
 *
 * This is the whole per-line pipeline without VS Code: split off the comment,
 * read the statements through the language's syntax, parse each expression,
 * ask whether it is mathematics, and emit it with its label. The extension,
 * the tests and the corpus runner all go through here, so what the editor
 * draws and what the tests check cannot drift apart.
 */

import { dialectFor } from './dialects/index';
import { TRUNCDIV_OP, subscriptDialect, calleeTex, emitNode, namedCallTex, foldCase, identTex, isFloatLiteral, isIntegerValue, truncatesIntegers, isDrawableName, isMathematical, latexIdent, literalIdent, noteDrawn, paren, wrapDisplay } from './emit';
import { resolveName } from './names';
import { splitLineComment, type BlockState } from './extract';
import { constantLatex, splitPath, squash } from './names';
import { canonical } from './vocab';
import { Parser } from './parser';
import { lineStatements, type Statement } from './statement';
import { termEngine } from './termload';
import { isSourceError, rethrowFault, tokenize } from './lexer';
import { DEFAULT_LIMITS, type Dialect, type Limits, type Node, type Token } from './types';

/** Split `text` at commas outside brackets. */
function splitCommas(text: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let from = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '(' || c === '[' || c === '{') depth++;
    else if (c === ')' || c === ']' || c === '}') depth--;
    else if (c === ',' && depth === 0) {
      out.push(text.slice(from, i));
      from = i + 1;
    }
  }
  out.push(text.slice(from));
  return out.map((s) => s.trim());
}

/**
 * The label for an assignment target, or `undefined` when the target is not
 * something a formula can be labelled with.
 *
 * A plain name is typeset as a name, never as a constant: `E = m * c^2`
 * labels with `E`. An indexed target keeps its index (`w[j]` is `w_j`, and
 * MATLAB's or Fortran's `y(k)` is `y_k`); a field keeps its object.
 */
export function labelLatex(target: string, dialect: Dialect, limits: Limits = DEFAULT_LIMITS): { tex: string; fn?: boolean } | undefined {
  // A letter with no glyph here (`café`, `µ`) would be cut or boxed.
  if (!isDrawableName(target)) return undefined;
  let node: Node;
  try {
    node = Parser.parse(target, dialect, limits);
  } catch (e) {
    rethrowFault(e);
    return undefined;
  }
  while (node.t === 'unary' && dialect.prefix[node.op]?.sem === 'ref') node = node.arg;
  switch (node.t) {
    case 'name': {
      const { path } = splitPath(node.v, dialect);
      if (path.length === 0) return { tex: identTex(node.v, dialect) };
      return { tex: emitNode(node, dialect).tex };
    }
    case 'index':
    case 'method':
      return { tex: emitNode(node, dialect).tex };
    case 'call': {
      if (!node.name || node.named?.length || node.args.some((a) => a.t === 'str')) return undefined;
      if (dialect.indexParens) {
        const base = labelLatex(node.name, dialect, limits);
        if (!base) return undefined;
        const sub = node.args.map((a) => emitNode(a, subscriptDialect(dialect)).tex).join(',');
        const tex = `${/[_^]/.test(base.tex) ? `{${base.tex}}` : base.tex}_{${sub}}`;
        noteDrawn(dialect, `x:v:${foldCase(node.name, dialect)}[${sub}]`, tex);
        return { tex };
      }
      if ((dialect.juxtapose || dialect.callTargets) && node.args.every((a) => a.t === 'name')) {
        const head = calleeTex(node.name);
        if (!head) return undefined;
        return { tex: `${head}\\left(${node.args.map((a) => emitNode(a, dialect).tex).join(',\\;')}\\right)`, fn: true };
      }
      return undefined;
    }
    default:
      return undefined;
  }
}

/** True when a target is subscripted by arithmetic: `c[row * n + col]`. */
function hasComputedIndex(target: string, dialect: Dialect, limits: Limits): boolean {
  try {
    const node = Parser.parse(target, dialect, limits);
    return node.t === 'index' && node.args.some((a) => a.t === 'binary' && isMathematical(a, dialect, { kind: 'assign' }));
  } catch (e) {
    rethrowFault(e);
    return false;
  }
}

/** Meanings whose drawn form is a relation or a logical connective: as a value they are bracketed. */
const RELATIONS: ReadonlySet<string> = new Set(['eq', 'ne', 'lt', 'gt', 'le', 'ge', 'lor', 'land', 'lxor']);

/** The value side of `label = value`, bracketed when it is itself a relation: `res = (a = b)`. */
function valueTex(node: Node, dialect: Dialect): string {
  const tex = emitNode(node, dialect).tex;
  let root = node;
  while (root.t === 'group') root = root.inner;
  if (root.t === 'binary' && RELATIONS.has(dialect.infix[root.op]?.sem ?? '')) return paren(tex);
  if (root.t === 'unary' && dialect.prefix[root.op]?.sem === 'not') return paren(tex);
  return tex;
}

/** True when a subtree holds a floating-point literal (`2.0`, `1e-3`, `0.5f`). */
function hasFloatLiteral(node: Node): boolean {
  if (node.t === 'num') return /[.eE]|[fF]$/.test(node.v) && !/^0[xX]/.test(node.v);
  if (node.t === 'cast') return node.to !== 'int'; // a conversion to an integer is one
  if (node.t === 'call' || node.t === 'method') return true; // a value of unknown type
  const kids: Node[] =
    node.t === 'binary' ? [node.l, node.r] : node.t === 'unary' || node.t === 'postfix' ? [node.arg] : node.t === 'group' ? [node.inner] : [];
  return kids.some(hasFloatLiteral);
}

/** Notations whose value is a whole number whatever their operands. */
const WHOLE_VALUED: ReadonlySet<string> = new Set(['floor', 'ceil', 'round', 'trunc', 'sign', 'gcd', 'lcm', 'floordiv', 'ceildiv', 'truncdiv', 'factorial', 'binom', 'logb']);
/** Notations whose value is an integer when their operands are. */
const INTEGER_KEEPING: ReadonlySet<string> = new Set(['abs', 'mod', 'rem', 'max', 'min']);

/** String types, by their last segment: a `+` between them concatenates. */
const STRING_TYPES: ReadonlySet<string> = new Set(['string', 'String', 'str', '&str', 'wstring', 'u16string', 'u32string', 'StringBuilder']);

/** True when a node holds a binary operator whose meaning is one of `sems`. */
function holdsSem(node: Node, sems: ReadonlySet<string>, dialect: Dialect): boolean {
  switch (node.t) {
    case 'binary':
      return sems.has(dialect.infix[node.op]?.sem ?? '') || holdsSem(node.l, sems, dialect) || holdsSem(node.r, sems, dialect);
    case 'group':
      return holdsSem(node.inner, sems, dialect);
    case 'unary':
      return holdsSem(node.arg, sems, dialect);
    default:
      return false;
  }
}

/**
 * True when the statement's declared type makes its operators mean
 * something the drawing would not say: a string type (`std::string y =
 * a + b`, `let y: String = ...`), a library type with `%` (Armadillo's
 * element-wise product `arma::mat C = A % B`), or a glm type with `*` or
 * `/`, which act component-wise on vectors.
 */
function typeChangesOperators(statement: Statement, values: Node[], dialect: Dialect): boolean {
  const type = statement.typeText ?? statement.annotation;
  if (!type) return false;
  // A pointer declared in C: `int *q = p + 1` is pointer arithmetic.
  if (dialect.macroCalls && type.includes('*')) return true;
  const segments = type.split('::').flatMap((s) => s.split('.'));
  const last = segments[segments.length - 1];
  if (STRING_TYPES.has(last)) return true;
  // A number type under a namespace (`std::size_t`) is no library type.
  const numberType = [...(dialect.intTypes ?? []), ...(dialect.floatTypes ?? [])].includes(last);
  const library = !numberType && (segments.length > 1 || type.includes('<'));
  if (library && values.some((v) => holdsSem(v, REMAINDERS, dialect))) return true;
  // A glm matrix's `*` is the matrix product, drawn as any product; a
  // vector's is component-wise, and either's `/` is glm's own.
  const glmMatrix = last.startsWith('mat') || last.startsWith('dmat');
  if (segments[0] === 'glm' && values.some((v) => holdsSem(v, glmMatrix ? GLM_MATRIX_OPS : PRODUCTS, dialect))) return true;
  // CUDA's `float3 y = a * b`: a component-wise product where `*` is drawn as
  // a number's (HLSL's own `float3` draws `*` as \odot already).
  if (dialect.infix['*']?.sem === 'mul' && isCudaVectorType(last) && values.some((v) => holdsSem(v, PRODUCTS, dialect))) return true;
  // A matrix declared from a quotient where `/` is right division (Stan's
  // `matrix[N, N] C = B / A` is B A^{-1}), which a fraction would not say.
  const head = type.split('[')[0].split('<')[0];
  if (dialect.quotePostfix && MATRIX_TYPES.has(head) && values.some((v) => holdsSem(v, QUOTIENTS, dialect))) return true;
  // A shading language's matrix quotient (`mat4 m = a / b;`) divides component by component.
  if ((dialect.infix['*']?.sem === 'vmul' || dialect.infix['*']?.sem === 'had') && isShaderMatrixType(head) && values.some((v) => holdsSem(v, QUOTIENTS, dialect))) return true;
  return false;
}

/** A shading language's matrix type: `mat4`, `dmat3`, `mat2x3`, `float4x4`, `mat4x4f`. */
function isShaderMatrixType(type: string): boolean {
  if (type.startsWith('mat') || type.startsWith('dmat')) return true;
  const digit = (c: string | undefined): boolean => c !== undefined && c >= '1' && c <= '4';
  const t = type.endsWith('f') || type.endsWith('h') ? type.slice(0, -1) : type;
  return t.length >= 3 && digit(t[t.length - 3]) && t[t.length - 2] === 'x' && digit(t[t.length - 1]);
}

const REMAINDERS: ReadonlySet<string> = new Set(['rem', 'irem', 'mod']);

/** CUDA's vector element types: `float3` is a float with 3 components. */
const CUDA_VECTOR_BASES: ReadonlySet<string> = new Set(['char', 'uchar', 'short', 'ushort', 'int', 'uint', 'long', 'ulong', 'longlong', 'ulonglong', 'float', 'double', 'half']);

/** True for a CUDA vector type: an element type and a count of 1 to 4 (`float3`, `int2`). */
function isCudaVectorType(type: string): boolean {
  const n = type[type.length - 1];
  return n !== undefined && n >= '1' && n <= '4' && CUDA_VECTOR_BASES.has(type.slice(0, -1));
}
const QUOTIENTS: ReadonlySet<string> = new Set(['div']);
/** Matrix types of the languages whose `/` is right division. */
const MATRIX_TYPES: ReadonlySet<string> = new Set(['matrix', 'row_vector', 'cov_matrix', 'corr_matrix', 'cholesky_factor_cov', 'cholesky_factor_corr', 'Matrix']);

/** Integer types of 8 or 16 bits, whose arithmetic wraps (C, Go, Rust) or saturates (MATLAB) within reach. */
const SMALL_INT_TYPES: ReadonlySet<string> = new Set([
  'char', 'short', 'int8_t', 'uint8_t', 'int16_t', 'uint16_t', 'int8', 'uint8', 'int16', 'uint16', 'byte', 'sbyte', 'ushort', 'i8', 'u8', 'i16', 'u16'
]);
const ARITHMETIC: ReadonlySet<string> = new Set(['add', 'sub', 'mul', 'vmul', 'pow', 'shl']);

/** True for a call converting to a small integer type: Go's `uint8(200)`, MATLAB's `uint8(250)`. */
function holdsSmallConversion(node: Node, dialect: Dialect): boolean {
  switch (node.t) {
    case 'call':
      return SMALL_INT_TYPES.has(splitPath(node.name, dialect).last) || node.args.some((a) => holdsSmallConversion(a, dialect));
    case 'binary':
      return holdsSmallConversion(node.l, dialect) || holdsSmallConversion(node.r, dialect);
    case 'group':
      return holdsSmallConversion(node.inner, dialect);
    case 'unary':
      return holdsSmallConversion(node.arg, dialect);
    default:
      return false;
  }
}

/**
 * True for arithmetic in an integer type of 8 or 16 bits, declared
 * (`uint8_t y = 255 + 1;`, `let y: u8 = a + b;`) or converted to (Go's
 * `uint8(200) + uint8(100)`): it wraps, or in MATLAB saturates, within
 * reach of ordinary values, which the sum does not say.
 */
function smallIntegerArithmetic(statement: Statement, values: Node[], dialect: Dialect): boolean {
  if (!values.some((v) => holdsSem(v, ARITHMETIC, dialect))) return false;
  const declared = [...(statement.typeWords ?? []), ...(statement.annotation ? [statement.annotation] : [])];
  if (declared.some((w) => SMALL_INT_TYPES.has(w))) return true;
  return values.some((v) => holdsSmallConversion(v, dialect));
}
const PRODUCTS: ReadonlySet<string> = new Set(['mul', 'vmul', 'div', 'had']);
/** The operators a glm matrix gives a meaning of its own. */
const GLM_MATRIX_OPS: ReadonlySet<string> = new Set(['div', 'had']);

/** Truth-value types: a number given to one is converted to whether it is nonzero. */
const TRUTH_TYPES: ReadonlySet<string> = new Set(['bool', '_Bool', 'boolean', 'Boolean', 'Bool']);

/** True for a comparison, a logical combination of them, a negation or a truth literal. */
function isTruthValue(node: Node, dialect: Dialect): boolean {
  if (node.t === 'group') return isTruthValue(node.inner, dialect);
  if (node.t === 'unary') return dialect.prefix[node.op]?.sem === 'not';
  if (node.t === 'name') return node.v === 'true' || node.v === 'false';
  if (node.t === 'binary') {
    const sem = dialect.infix[node.op]?.sem;
    return sem !== undefined && RELATIONS.has(sem);
  }
  return false;
}

/**
 * True when a value may not be an integer: it holds a floating literal, or
 * a call to a function that is not known to keep integers (`sqrt`, `sin`, an
 * unknown one). A relation is 0 or 1 and is never one.
 */
function mayBeReal(node: Node, dialect: Dialect): boolean {
  // A value the line shows to be an integer: `strlen(s) / 2`, `n / 2`.
  if (isIntegerValue(node, dialect)) return false;
  switch (node.t) {
    case 'num':
      return isFloatLiteral(node.v);
    case 'name': {
      // A constant that is not a whole number: `M_PI`, `DBL_EPSILON`.
      const tex = constantLatex(node.v, dialect);
      return tex !== undefined && !/^-?[0-9]+$/.test(tex);
    }
    case 'cast':
      return false;
    case 'call': {
      const written = squash(splitPath(node.name, dialect).last);
      const key = canonical(written);
      if (key !== undefined && WHOLE_VALUED.has(key)) return false;
      // C's floating forms of an integer-keeping function: `fabs`, `fmax`, `fmod`.
      if (written[0] === 'f' && INTEGER_KEEPING.has(canonical(written.slice(1)) ?? '')) return true;
      return key === undefined || !INTEGER_KEEPING.has(key) || node.args.some((a) => mayBeReal(a, dialect));
    }
    case 'method':
      return true;
    case 'group':
      return mayBeReal(node.inner, dialect);
    case 'unary':
      return mayBeReal(node.arg, dialect);
    case 'binary': {
      const sem = dialect.infix[node.op]?.sem;
      if (sem && RELATIONS.has(sem)) return false;
      if (node.op === TRUNCDIV_OP) return false;
      return mayBeReal(node.l, dialect) || mayBeReal(node.r, dialect);
    }
    default:
      return false;
  }
}

/** The name a target stores into: `x`, `self.x`, the `a` of `a[i]` and MATLAB's `a(i)`. */
function storedName(target: string, dialect: Dialect, limits: Limits): string | undefined {
  let node: Node;
  try {
    node = Parser.parse(target, dialect, limits);
  } catch (e) {
    if (isSourceError(e)) return undefined;
    throw e;
  }
  while (node.t === 'unary' || node.t === 'index' || node.t === 'group') node = node.t === 'unary' ? node.arg : node.t === 'index' ? node.target : node.inner;
  if (node.t === 'name') return foldCase(node.v, dialect);
  if (node.t === 'call') return foldCase(node.name, dialect);
  return undefined;
}

/** Every name a value reads, as a name or a callee, case-folded where the language folds case. */
function namesRead(node: Node, dialect: Dialect, out: Set<string>): Set<string> {
  if (node.t === 'name') out.add(foldCase(node.v, dialect));
  else if (node.t === 'call') out.add(foldCase(node.name, dialect));
  else if (node.t === 'lambda') return out;
  for (const value of Object.values(node)) {
    if (Array.isArray(value)) {
      for (const item of value) {
        if (item && typeof item === 'object') namesRead('t' in item ? (item as Node) : (item as { value: Node }).value, dialect, out);
      }
    } else if (value && typeof value === 'object' && 't' in value) namesRead(value as Node, dialect, out);
  }
  return out;
}

/** True when an assignment reads one of its targets: `x = x * 2 + 1`, `a, b = b, a + b`. */
function selfUpdate(targets: string[], values: Node[], dialect: Dialect, limits: Limits): boolean {
  const read = new Set<string>();
  for (const v of values) namesRead(v, dialect, read);
  return targets.some((t) => {
    const name = storedName(t, dialect, limits);
    return name !== undefined && read.has(name);
  });
}

/**
 * True when a statement assigns a name an earlier statement of the line
 * read: `y = x + 1; x = y * 2;`. Drawn side by side, the two would read as
 * simultaneous equations, which the line does not say.
 */
function reassignsRead(statements: Statement[], dialect: Dialect, limits: Limits): boolean {
  if (statements.length < 2) return false;
  const read = new Set<string>();
  for (const s of statements) {
    for (const t of s.targets ?? []) {
      const name = storedName(t, dialect, limits);
      if (name !== undefined && read.has(name)) return true;
    }
    for (const v of parseValues(s.text, dialect, limits, true) ?? []) namesRead(v, dialect, read);
  }
  return false;
}

/** True for arithmetic of integer literals alone: `7`, `-(7 + 1) * 2`. */
function literalIntegers(node: Node, dialect: Dialect): boolean {
  switch (node.t) {
    case 'num':
      return isIntegerValue(node, dialect);
    case 'group':
      return literalIntegers(node.inner, dialect);
    case 'unary':
      return isIntegerValue(node, { ...dialect, intQuotient: true }) && literalIntegers(node.arg, dialect);
    case 'binary':
      return isIntegerValue(node, { ...dialect, intQuotient: true }) && literalIntegers(node.l, dialect) && literalIntegers(node.r, dialect);
    default:
      return false;
  }
}

/** True when a subtree holds a floating-point literal outside any call. */
function hasOwnFloatLiteral(node: Node): boolean {
  if (node.t === 'num') return isFloatLiteral(node.v);
  const kids: Node[] =
    node.t === 'binary' ? [node.l, node.r] : node.t === 'unary' || node.t === 'postfix' ? [node.arg] : node.t === 'group' ? [node.inner] : [];
  return kids.some(hasOwnFloatLiteral);
}

/**
 * Where an integer literal takes its type from context (Swift), true when a
 * division of literals alone (`7 / 2`) has no context the line shows: not
 * a declaration of integers alone (already integer division), not a
 * floating annotation or a floating literal in the same arithmetic, and not
 * inside a call or conversion, whose parameter type is not on the line.
 */
function contextUnknown(node: Node, dialect: Dialect, annotation?: string): boolean {
  if (!dialect.contextQuotient || dialect.intQuotient) return false;
  const floating = (annotation !== undefined && (dialect.floatTypes ?? []).includes(annotation)) || hasOwnFloatLiteral(node);
  const walk = (n: Node, inCall: boolean): boolean => {
    switch (n.t) {
      case 'binary':
        if (dialect.infix[n.op]?.sem === 'div' && literalIntegers(n.l, dialect) && literalIntegers(n.r, dialect) && (inCall || !floating)) return true;
        return walk(n.l, inCall) || walk(n.r, inCall);
      case 'group':
        return walk(n.inner, inCall);
      case 'unary':
      case 'postfix':
        return walk(n.arg, inCall);
      case 'cast':
        return walk(n.arg, true);
      case 'call':
        return n.args.some((a) => walk(a, true));
      case 'method':
        return walk(n.recv, true) || n.args.some((a) => walk(a, true));
      case 'index':
        return walk(n.target, inCall) || n.args.some((a) => walk(a, true));
      case 'cond':
        return walk(n.test, true) || walk(n.then, inCall) || walk(n.otherwise, inCall);
      case 'lambda':
        return walk(n.body, true);
      default:
        return false;
    }
  };
  return walk(node, false);
}

/** True for an integer literal: `2`, `10`. */
const isIntLiteral = (node: Node): boolean => node.t === 'num' && /^[0-9]+$/.test(node.v);

/**
 * In a statement that declares an integer (`int half = n / 2 * 2;`), the
 * types of the operands decide what `/` means, and they are not on the
 * line. A division by or of an integer literal with no floating-point value
 * beside it is read as integer division, which truncates, and rewritten so
 * the emitter draws it so. Any other division (`x / dx`) could be either,
 * and where the language does not say how integer division rounds (GLSL)
 * neither is known: `undefined`, and the statement is not drawn.
 */
function integerDivision(node: Node, dialect: Dialect): Node | undefined {
  switch (node.t) {
    case 'binary': {
      // An integer-only remainder makes its own operands integer divisions.
      if (dialect.infix[node.op]?.sem === 'irem') return node;
      const l = integerDivision(node.l, dialect);
      const r = integerDivision(node.r, dialect);
      if (!l || !r) return undefined;
      if (dialect.infix[node.op]?.sem !== 'div') return { t: 'binary', op: node.op, l, r };
      if (hasFloatLiteral(node.l) || hasFloatLiteral(node.r)) return { t: 'binary', op: node.op, l, r };
      if (!isIntLiteral(node.l) && !isIntLiteral(node.r)) return undefined;
      if (!truncatesIntegers(dialect)) return undefined;
      return { t: 'binary', op: TRUNCDIV_OP, l, r };
    }
    case 'group': {
      const inner = integerDivision(node.inner, dialect);
      return inner && { t: 'group', inner };
    }
    case 'unary': {
      const arg = integerDivision(node.arg, dialect);
      return arg && { t: 'unary', op: node.op, arg };
    }
    default:
      return node;
  }
}

/** Parse an expression, or a comma separated list of them for a tuple. */
function parseValues(text: string, dialect: Dialect, limits: Limits, allowTuple: boolean): Node[] | undefined {
  try {
    return [Parser.parse(text, dialect, limits)];
  } catch (e) {
    rethrowFault(e);
    if (!allowTuple) return undefined;
  }
  const parts = splitCommas(text);
  if (parts.length < 2) return undefined;
  try {
    return parts.map((p) => Parser.parse(p, dialect, limits));
  } catch (e) {
    rethrowFault(e);
    return undefined;
  }
}

/**
 * The language as one statement reads it. A name the language's overrides
 * tie to a type word (`'I:complex': 'imag'`, C's `complex.h` macro) is the
 * imaginary unit in a statement declared with that word beside a floating
 * type (`double complex`, `float complex`), and nowhere else: not in C++'s
 * `std::complex<double>` or a deduced `complex`, where no such macro exists.
 * Where a literal takes its type from context, a declaration that writes no
 * type and holds integers alone divides them as integers.
 */
function dialectForStatement(statement: Statement, dialect: Dialect, limits: Limits, lineVariables?: ReadonlySet<string>): Dialect {
  const words = statement.typeWords;
  const conventions = dialect.conventions;
  const imag: string[] = [];
  if (words && conventions && words.some((w) => (dialect.floatTypes ?? []).includes(w))) {
    for (const key of Object.keys(conventions)) {
      const colon = key.indexOf(':');
      if (colon > 0 && conventions[key] === 'imag' && words.includes(key.slice(colon + 1))) imag.push(key.slice(0, colon));
    }
  }
  const variables = new Set<string>(lineVariables);
  for (const target of statement.targets ?? []) {
    const name = targetName(target, dialect, limits);
    if (name) variables.add(foldCase(name, dialect));
  }
  const intQuotient = !dialect.intQuotient && dialect.contextQuotient === true && statement.inferred === true && integersAlone(statement.text, dialect, limits);
  // A declaration of a BigInt type (`const y: bigint = a / b`): every value is one.
  const bigInts = statement.annotation !== undefined && (dialect.bigIntTypes ?? []).includes(statement.annotation);
  // A declaration of a number type (`float y = a * b;`): no vector in sight.
  const scalarTypes = [...(dialect.floatTypes ?? []), ...(dialect.intTypes ?? [])];
  const scalar = (words ?? []).some((w) => scalarTypes.includes(w)) || (statement.annotation !== undefined && scalarTypes.includes(statement.annotation));
  // A declaration of an unsigned type (`let y: u32 = ...`): wrapping is mod 2^n.
  const unsignedTypes = dialect.unsignedTypes ?? [];
  const unsigned = (words ?? []).some((w) => unsignedTypes.includes(w)) || (statement.annotation !== undefined && unsignedTypes.includes(statement.annotation));
  if (!imag.length && !variables.size && !intQuotient && !bigInts && !scalar && !unsigned) return dialect;
  const out: Dialect = { ...dialect };
  if (scalar) out.scalarResult = true;
  if (unsigned) out.unsignedResult = true;
  if (intQuotient) out.intQuotient = true;
  if (bigInts) out.allBigInt = true;
  if (imag.length) out.imagNames = [...(dialect.imagNames ?? []), ...imag.filter((n) => !variables.has(foldCase(n, dialect)))];
  if (variables.size) out.variables = variables;
  return out;
}

/** True when a value is made of integers alone (`7 / 2 % 3`), read as a language whose integer division truncates. */
function integersAlone(text: string, dialect: Dialect, limits: Limits): boolean {
  try {
    return isIntegerValue(Parser.parse(text, dialect, limits), { ...dialect, intQuotient: true });
  } catch (e) {
    rethrowFault(e);
    return false;
  }
}

/** The plain name a target assigns to (`x`, `w` of `w[j]`, `y` of `y(k)`), if any. */
function targetName(target: string, dialect: Dialect, limits: Limits): string | undefined {
  let node: Node;
  try {
    node = Parser.parse(target, dialect, limits);
  } catch (e) {
    rethrowFault(e);
    return undefined;
  }
  while (node.t === 'unary' && dialect.prefix[node.op]?.sem === 'ref') node = node.arg;
  if (node.t === 'index' && node.target.t === 'name') node = node.target;
  if (node.t === 'call' && dialect.indexParens) return splitPath(node.name, dialect).path.length ? undefined : node.name;
  return node.t === 'name' && splitPath(node.v, dialect).path.length === 0 ? node.v : undefined;
}

/** The commands that change only a font or a bracket's size, not what is drawn. */
const STYLE_COMMANDS: ReadonlySet<string> = new Set(['mathit', 'mathrm', 'mathsf', 'operatorname', 'text', 'left', 'right']);

/**
 * What a reader sees of a drawn name: its LaTeX without braces, spaces and
 * font commands. `x_{0}`, `{x}_0` and `x_{\mathit{0}}` all read `x_0`.
 */
function glyphKey(tex: string): string {
  let out = '';
  let i = 0;
  while (i < tex.length) {
    const c = tex[i];
    if (c === '\\') {
      let j = i + 1;
      while (j < tex.length && ((tex[j] >= 'a' && tex[j] <= 'z') || (tex[j] >= 'A' && tex[j] <= 'Z'))) j++;
      if (j === i + 1) j++; // a one-character command: `\_`, `\,`
      const command = tex.slice(i + 1, j);
      if (!STYLE_COMMANDS.has(command)) out += `\\${command} `;
      i = j;
      continue;
    }
    if (c !== '{' && c !== '}' && c !== ' ') out += c;
    i++;
  }
  return out;
}

/** A glyph key with its plain letters in lower case; commands (`\Pi`, `\pi`) keep theirs. */
function foldLetters(glyph: string): string {
  let out = '';
  let command = false;
  for (const c of glyph) {
    if (c === '\\') command = true;
    else if (c === ' ') command = false;
    out += command ? c : c.toLowerCase();
  }
  return out;
}

/**
 * The keys of every two different sources drawn alike, and of every source
 * drawn two different ways (`Pi` as the letter Π beside `PI`, one Fortran
 * variable, or `x0` spelled out in one statement and not in another), or
 * `undefined`.
 */
function clashes(drawn: Array<[string, string]>, dialect: Dialect): Set<string> | undefined {
  const byGlyph = new Map<string, string>();
  const byKey = new Map<string, string>();
  const folds = foldCase('A', dialect) !== 'A';
  let out: Set<string> | undefined;
  for (const [key, tex] of drawn) {
    const glyph = glyphKey(tex);
    const first = byGlyph.get(glyph);
    if (first === undefined) byGlyph.set(glyph, key);
    else if (first !== key) (out ??= new Set()).add(first).add(key);
    // Where case is ignored, one name may be written in two cases.
    const seen = folds ? foldLetters(glyph) : glyph;
    const look = byKey.get(key);
    if (look === undefined) byKey.set(key, seen);
    else if (look !== seen) (out ??= new Set()).add(key);
  }
  return out;
}

/**
 * The display LaTeX for one statement, or `undefined` when it is not drawn.
 * Never throws.
 *
 * Two different names on one statement must never be drawn alike: `x0`,
 * `x_0` and `x[0]` are each x with 0 below, `alpha` and `α` are both α, and
 * a variable `pi` beside `math.pi` would read as the constant twice. Every
 * name, element and constant drawn is recorded; where two different sources
 * look the same, the names involved are spelled out as written (`\mathit{x0}`,
 * `\mathit{x\_0}`) and the statement is drawn again. If that does not tell
 * them apart (a variable `e` beside the constant e), nothing is drawn.
 */
export function statementLatex(statement: Statement, dialect: Dialect, limits: Limits = DEFAULT_LIMITS): string | undefined {
  return statementDrawing(statement, dialect, limits)?.tex;
}

/** A statement's LaTeX and every source it drew, as {@link statementLatex} draws it. */
function statementDrawing(statement: Statement, dialect: Dialect, limits: Limits, seed?: ReadonlySet<string>, lineVariables?: ReadonlySet<string>): Drawing | undefined {
  try {
    return apartDrawing(dialectForStatement(statement, dialect, limits, lineVariables), (d) => render(statement, d, limits), seed);
  } catch (e) {
    rethrowFault(e);
    return undefined;
  }
}

/** What was drawn: the LaTeX and the `[key, tex]` of every name, element and constant in it. */
interface Drawing {
  tex: string;
  drawn: Array<[string, string]>;
  /** The keys spelled out as written. */
  literal?: ReadonlySet<string>;
}

/** Draw with `draw`, telling apart any two different sources drawn alike (see {@link statementLatex}). */
function apart(dialect: Dialect, draw: (d: Dialect) => string | undefined): string | undefined {
  return apartDrawing(dialect, draw)?.tex;
}

/**
 * {@link apart}, keeping what was drawn. Keys in `seed` are spelled out as
 * written from the start: those another statement on the line drew alike.
 */
function apartDrawing(dialect: Dialect, draw: (d: Dialect) => string | undefined, seed?: ReadonlySet<string>): Drawing | undefined {
  const drawn: Array<[string, string]> = [];
  const first = draw(seed ? { ...dialect, drawn, literal: seed } : { ...dialect, drawn });
  if (first === undefined) return undefined;
  const clash = clashes(drawn, dialect);
  if (!clash) return { tex: first, drawn, literal: seed };
  const literal = new Set([...(seed ?? []), ...clash]);
  const again: Array<[string, string]> = [];
  const second = draw({ ...dialect, drawn: again, literal });
  return second === undefined || clashes(again, dialect) ? undefined : { tex: second, drawn: again, literal };
}

function render(statement: Statement, dialect: Dialect, limits: Limits): string | undefined {
  switch (statement.kind) {
    case 'expr':
    case 'cond': {
      const tree = Parser.parse(statement.text, dialect, limits);
      if (!isMathematical(tree, dialect, { kind: statement.kind })) return undefined;
      if (contextUnknown(tree, dialect)) return undefined;
      return wrapDisplay(emitNode(tree, dialect).tex);
    }
    case 'define': {
      const tree = Parser.parse(statement.text, dialect, limits);
      if (!isMathematical(tree, dialect, { kind: 'assign' })) return undefined;
      if (contextUnknown(tree, dialect)) return undefined;
      const fn = statement.fn!;
      const head = calleeTex(fn.name);
      if (!head) return undefined;
      const params = fn.params.map((p) => identTex(p, dialect)).join(',\\;');
      return wrapDisplay(`${head}\\left(${params}\\right) = ${valueTex(tree, dialect)}`);
    }
    case 'equation': {
      const lhs = Parser.parse(statement.lhs!, dialect, limits);
      const rhs = Parser.parse(statement.text, dialect, limits);
      if (!isMathematical(lhs, dialect, { kind: 'assign' }) && !isMathematical(rhs, dialect, { kind: 'assign' })) return undefined;
      if (contextUnknown(lhs, dialect) || contextUnknown(rhs, dialect)) return undefined;
      return wrapDisplay(`${valueTex(lhs, dialect)} = ${valueTex(rhs, dialect)}`);
    }
    case 'update': {
      const target = statement.targets![0];
      const label = labelLatex(target, dialect, limits);
      if (!label || label.fn) return undefined;
      const rhs = Parser.parse(statement.text, dialect, limits);
      if (contextUnknown(rhs, dialect)) return undefined;
      const op = statement.op!;
      const spec = dialect.infix[op];
      if (!spec || spec.sem === 'refuse') return undefined;
      // A step by a constant (`count += 1`, `n -= 2`) is bookkeeping.
      if ((spec.sem === 'add' || spec.sem === 'sub') && rhs.t === 'num' && /^[0-9]+$/.test(rhs.v)) return undefined;
      if (spec.sem === 'add' || spec.sem === 'sub') {
        const body = emitNode(rhs, dialect).tex;
        return wrapDisplay(`${label.tex} \\mathrel{${spec.sem === 'add' ? '+' : '-'}}= ${body}`);
      }
      // Any other update is the operation it applies: `x **= 2` is x <- x^2.
      const targetNode = Parser.parse(target, dialect, limits);
      const applied: Node = { t: 'binary', op, l: targetNode, r: { t: 'group', inner: rhs } };
      return wrapDisplay(`${label.tex} \\leftarrow ${emitNode(applied, dialect).tex}`);
    }
    case 'assign': {
      const targets = statement.targets!;
      let values = parseValues(statement.text, dialect, limits, targets.length > 1);
      if (!values) return undefined;
      if (values.length > 1 && values.length !== targets.length) return undefined;
      if (!statement.declaredInt && values.some((v) => contextUnknown(v, dialect, statement.annotation))) return undefined;
      // Several targets from one value: a call that returns them all
      // (`q, r = divmod(a, b)`), drawn by its name. A notation draws one
      // value, and `lg, sign = ln|Γ(x)|` would be false, so Go's
      // `math.Lgamma(x)` is drawn `\operatorname{Lgamma}(x)`.
      let named: string | undefined;
      if (targets.length > 1 && values.length === 1) {
        if (values[0].t !== 'call') return undefined;
        if (resolveName(values[0].name, values[0].args.length, 'free', dialect)) {
          named = namedCallTex(values[0], dialect);
          if (!named) return undefined;
        }
      }
      if (statement.declaredInt) {
        const rewritten = values.map((v) => integerDivision(v, dialect));
        if (rewritten.some((v) => !v)) return undefined;
        values = rewritten as Node[];
        // Where a real value converts to an integer type unasked (C, HLSL,
        // Metal), one that may not be an integer is truncated on its way in:
        // `int k = x * 0.5;` is trunc(x * 0.5), `int r = sqrt(x);` trunc(√x).
        if (dialect.narrowsImplicitly) values = values.map((v): Node => (mayBeReal(v, dialect) && isMathematical(v, dialect, { kind: 'assign' }) ? { t: 'cast', to: 'int', arg: v } : v));
      }
      // A declared type that gives an operator another meaning: a string's
      // `+` concatenates, Armadillo's `%` and glm's `*` act component-wise.
      if (typeChangesOperators(statement, values, dialect)) return undefined;
      if (smallIntegerArithmetic(statement, values, dialect)) return undefined;
      // A truth value declared from a number is whether it is nonzero, which
      // the number alone does not say: `bool b = x * 0.5;`.
      if (statement.typeWords?.some((w) => TRUTH_TYPES.has(w)) && values.some((v) => !isTruthValue(v, dialect))) return undefined;
      // An assignment's formula includes its label. A label with a letter
      // that has no glyph here (`café`, `µ`) cannot be drawn, and the value
      // alone would say less than the line: nothing is drawn.
      if (targets.some((t) => !isDrawableName(t))) return undefined;
      const labels = targets.map((t) => labelLatex(t, dialect, limits));
      if (labels.some((l) => !l)) return undefined;
      // Storing into a computed index (`c[row * n + col] = acc`) is a
      // formula for the index even when the value is a plain name.
      const computedIndex = targets.length === 1 && hasComputedIndex(targets[0], dialect, limits);
      if (!computedIndex && !values.some((v) => isMathematical(v, dialect, { kind: 'assign' }))) return undefined;
      if (computedIndex && values.some((v) => !isMathematical(v, dialect, { kind: 'assign' }) && v.t !== 'name' && v.t !== 'num' && v.t !== 'index')) return undefined;
      const labelTex = labels.length === 1 ? labels[0]!.tex : paren(labels.map((l) => l!.tex).join(',\\;'));
      const body = named ?? (values.length === 1 ? valueTex(values[0], dialect) : paren(values.map((v) => emitNode(v, dialect).tex).join(',\\;')));
      // A target that is also read on the right is updated, not equated:
      // `x = x * 2 + 1` is x <- 2x + 1, not the equation whose root is -1.
      const updates = !statement.equation && selfUpdate(targets, values, dialect, limits);
      return wrapDisplay(`${labelTex} ${updates ? '\\leftarrow' : '='} ${body}`);
    }
    default:
      return undefined;
  }
}

/** The code half of a line, or `undefined` when the line holds no code. */
export function codeOf(line: string, dialect: Dialect, state: BlockState = false): string | undefined {
  let text = line;
  if (dialect.fixedForm) {
    // Fortran fixed form: a letter or `*` in column 1 is a comment, a mark in
    // column 6 continues the previous line, columns 1-5 are a label and
    // nothing after column 72 is read.
    if (text.length > 0 && 'cC*!dD'.includes(text[0])) return undefined;
    if (text.length > 5 && text[5] !== ' ' && text[5] !== '0' && text[5] !== '\t') return undefined;
    text = text.length > 6 ? ' '.repeat(6) + text.slice(6, 72) : '';
  }
  const code = splitLineComment(text, dialect, state).code;
  return code.trim() ? code : undefined;
}

/**
 * How a name a language predefines as a constant (Sage's `e`, MATLAB's `i`)
 * is used on one line of code: by role, for each such name on the line.
 *
 *  - `bind`: given a value or declared here (an assignment target, a loop
 *    target, a parameter, `global e`, `LOCAL e;`, `var('e')`).
 *  - `index`: an index (`x(i)`, `a[i]`) or indexed itself (`e(1)`, `e[0]`), or
 *    an object with a field (`e.Line`).
 *  - `local`: bound only inside the line (a lambda's parameter, a
 *    comprehension's target, the index of Σ or `sum`).
 *  - `unknown`: any other use but a plain value in an expression.
 *
 * A plain value inside an expression gets no role.
 */
type Role = 'bind' | 'index' | 'local' | 'unknown';

interface LineUse {
  /** Folded name -> its roles on the line. */
  roles: Map<string, Set<Role>>;
  /** The first word, lower-cased (`function`, `def`, `export`, `for`). */
  first: string;
  /** Leading spaces and tabs (a tab counts as one). */
  indent: number;
  /** Blocks opened less blocks closed on the line, for {@link Dialect.functionScope} `end` and `begin`. */
  depth: number;
  /** True when the line heads a function. */
  header: boolean;
}

/** Words that open a block closed by `end` (MATLAB, Octave) or `END` (HP PPL). */
const END_OPENERS: ReadonlySet<string> = new Set(['if', 'for', 'parfor', 'while', 'switch', 'try', 'function', 'spmd', 'unwind_protect']);
/** HP PPL's: `IF ... THEN`, `FOR ... DO`, `BEGIN`, `CASE`, `REPEAT`, each closed by `END` (`UNTIL` for `REPEAT`). */
const BEGIN_OPENERS: ReadonlySet<string> = new Set(['if', 'for', 'while', 'begin', 'case', 'repeat']);
/** Words that join two names without an operator: `a and b`, `X MOD 2`, `x if c else y`. */
const WORD_OPERATORS: ReadonlySet<string> = new Set(['and', 'or', 'not', 'xor', 'in', 'is', 'if', 'else', 'mod', 'div', 'then', 'do', 'from', 'to', 'step', 'return', 'end']);
/** Words that close a block. */
const END_CLOSERS: ReadonlySet<string> = new Set(['end', 'endif', 'endfor', 'endwhile', 'endswitch', 'end_try_catch', 'endfunction', 'end_unwind_protect', 'until']);
/** First words after which every listed name is bound: parameters and declarations. */
const BINDING_LEADS: ReadonlySet<string> = new Set(['function', 'def', 'export', 'procedure', 'global', 'persistent', 'syms', 'catch', 'local', 'class']);
/** First words after which the line is an expression. */
const EXPRESSION_LEADS: ReadonlySet<string> = new Set(['if', 'elseif', 'elif', 'while', 'until', 'return', 'assert']);
/** Calls whose bare arguments may name a bound variable (`Σ(X*i, i, 1, N)`, `sum(f(k), k, 1, n)`). */
const BINDING_CALLS: ReadonlySet<string> = new Set(['σ', '∑', 'sum', 'int', 'integral', 'integrate', 'diff', 'derivative', 'limit', 'lim', 'product', 'prod', 'seq', 'makelist', 'solve', 'taylor', 'series', 'nsum', 'symsum', 'var', 'syms', 'symbols', 'function', 'plot', 'deriv', 'π']);

/** Recently classified lines, by language and text. */
const useCache = new Map<string, LineUse | null>();
const USE_CACHE_ENTRIES = 4096;

/** The roles of {@link Dialect.viewConstants} on one line of code (no comment), or null when it cannot be read. */
function lineUse(code: string, dialect: Dialect, limits: Limits): LineUse | null {
  // Over the length limit, a line cannot be read, and is not kept.
  if (code.length > limits.maxChars) return null;
  const key = `${dialect.id}\0${code}`;
  const hit = useCache.get(key);
  if (hit !== undefined) return hit;
  const use = readLineUse(code, dialect, limits);
  if (useCache.size >= USE_CACHE_ENTRIES) useCache.delete(useCache.keys().next().value!);
  useCache.set(key, use);
  return use;
}

function readLineUse(code: string, dialect: Dialect, limits: Limits): LineUse | null {
  const watched = new Set((dialect.viewConstants ?? []).map((n) => foldCase(n, dialect)));
  const roles = new Map<string, Set<Role>>();
  let tokens: Token[];
  try {
    tokens = tokenize(code, limits, '', dialect);
  } catch (e) {
    rethrowFault(e);
    // Unreadable (a string left open, a character no language uses): any of
    // the names it spells may be used in any way.
    if (code.length > limits.maxChars) return null;
    let indent = 0;
    while (indent < code.length && (code[indent] === ' ' || code[indent] === '\t')) indent++;
    for (const n of dialect.viewConstants ?? []) if (code.includes(n) || (dialect.caseInsensitive && code.toLowerCase().includes(n.toLowerCase()))) roles.set(foldCase(n, dialect), new Set<Role>(['unknown']));
    return { roles, first: '', indent, depth: 0, header: false };
  }
  const add = (name: string, role: Role): void => {
    const set = roles.get(name) ?? new Set<Role>();
    set.add(role);
    roles.set(name, set);
  };
  let indent = 0;
  while (indent < code.length && (code[indent] === ' ' || code[indent] === '\t')) indent++;
  const words = tokens.filter((t) => t.kind === 'ident').map((t) => t.text.toLowerCase());
  const first = tokens[0]?.kind === 'ident' ? tokens[0].text.toLowerCase() : '';
  // Blocks opened and closed at bracket depth 0 (`x(end)` closes nothing).
  let depth = 0;
  let level = 0;
  for (const t of tokens) {
    if (t.kind === 'punct' && (t.text === '(' || t.text === '[' || t.text === '{')) level++;
    else if (t.kind === 'punct' && (t.text === ')' || t.text === ']' || t.text === '}')) level--;
    else if (t.kind === 'ident' && level === 0) {
      const w = t.text.toLowerCase();
      // Octave's `do ... until` opens where it begins a line; HP PPL's `DO` ends one.
      if (dialect.functionScope === 'begin' ? BEGIN_OPENERS.has(w) : END_OPENERS.has(w) || (w === 'do' && t === tokens[0])) depth++;
      else if (END_CLOSERS.has(w)) depth--;
    }
  }
  const header =
    first === 'function' || first === 'def' || first === 'export' || first === 'procedure' ||
    (dialect.functionScope === 'begin' && tokens[0]?.kind === 'ident' && tokens[1]?.text === '(' && words.includes('begin'));
  const lambda = tokens.some((t, k) => (t.kind === 'ident' && t.text === 'lambda') || (t.text === '@' && tokens[k + 1]?.text === '('));
  const innerFor = tokens.some((t, k) => k > 0 && t.kind === 'ident' && t.text.toLowerCase() === 'for');
  // The assignment targets of a statement line.
  const targets = new Set<string>();
  if (!BINDING_LEADS.has(first) && !EXPRESSION_LEADS.has(first) && first !== 'for' && first !== 'parfor') {
    try {
      for (const s of lineStatements(code, dialect, limits)) {
        for (const t of s.targets ?? []) {
          for (const tok of tokenize(t, limits, '', dialect)) if (tok.kind === 'ident' && watched.has(foldCase(tok.text, dialect))) targets.add(foldCase(tok.text, dialect));
        }
        if (s.kind === 'define') for (const p of s.fn?.params ?? []) if (watched.has(foldCase(p, dialect))) add(foldCase(p, dialect), 'local');
      }
    } catch (e) {
      rethrowFault(e);
    }
  }
  // The first assignment outside brackets: what is left of it is a target
  // or part of one (`x(i) = ...`, Sage's `R.<e> = QQ[]`).
  let assignAt = -1;
  for (let k = 0, lv = 0; k < tokens.length && assignAt < 0; k++) {
    const t = tokens[k];
    if (t.kind === 'punct' && (t.text === '(' || t.text === '[' || t.text === '{')) lv++;
    else if (t.kind === 'punct' && (t.text === ')' || t.text === ']' || t.text === '}')) lv--;
    else if (lv === 0 && t.kind === 'op' && (t.text === '=' || t.text === ':=')) assignAt = k;
  }
  // Two names side by side outside brackets, neither an operator word.
  let commandShaped = false;
  for (let k = 0, lv = 0; k + 1 < tokens.length; k++) {
    const t = tokens[k];
    if (t.kind === 'punct' && (t.text === '(' || t.text === '[' || t.text === '{')) lv++;
    else if (t.kind === 'punct' && (t.text === ')' || t.text === ']' || t.text === '}')) lv--;
    const u = tokens[k + 1];
    if (lv === 0 && t.kind === 'ident' && u.kind === 'ident' && !WORD_OPERATORS.has(t.text.toLowerCase()) && !WORD_OPERATORS.has(u.text.toLowerCase())) commandShaped = true;
  }
  // Each watched name, with the brackets around it.
  const stack: Array<'index' | 'known' | 'unknown' | 'binder' | 'group'> = [];
  let loopHead = first === 'for' || first === 'parfor';
  for (let k = 0; k < tokens.length; k++) {
    const t = tokens[k];
    const prev = tokens[k - 1];
    const next = tokens[k + 1];
    if (t.kind === 'punct' && (t.text === '(' || t.text === '[' || t.text === '{')) {
      if (t.text === '[' && prev && (prev.kind === 'ident' || prev.text === ')' || prev.text === ']')) stack.push('index');
      else if (t.text === '(' && prev?.kind === 'ident') {
        const callee = prev.text;
        if (BINDING_CALLS.has(callee.toLowerCase())) stack.push('binder');
        else if (canonical(callee) !== undefined) stack.push('known');
        // Where parentheses also index, an array's argument (`x(...)`,
        // `g1(...)`, `br.Alpha(...)`) is an index, as is a whole argument of
        // any other unknown name (`vals(i)`, see below); in HP PPL, a list's
        // or a matrix's (`L1(i)`, `M2(i,j)`) or a field's.
        else if (tokens[k - 2]?.text === '.' && (dialect.indexParens || dialect.functionScope === 'begin')) stack.push('index');
        else if (dialect.indexParens && isArrayLike(callee)) stack.push('index');
        else if (dialect.functionScope === 'begin' && isHpList(callee)) stack.push('index');
        else stack.push('unknown');
      } else stack.push('group');
      continue;
    }
    if (t.kind === 'punct' && (t.text === ')' || t.text === ']' || t.text === '}')) {
      stack.pop();
      continue;
    }
    if (t.kind === 'op' && (t.text === '=' || t.text === ':=') && loopHead) loopHead = false;
    if (t.kind === 'ident' && (t.text === 'in' || t.text.toLowerCase() === 'from')) loopHead = false;
    // `var('e')`, `syms('e')`: a name declared in a string.
    if (t.kind === 'str' && stack[stack.length - 1] === 'binder') {
      for (const w of t.text.slice(1, -1).split(' ').flatMap((p) => p.split(','))) if (watched.has(foldCase(w, dialect))) add(foldCase(w, dialect), 'bind');
      continue;
    }
    if (t.kind !== 'ident') continue;
    const name = foldCase(t.text, dialect);
    if (!watched.has(name)) continue;
    // `x.e` is a field named e, no use of e.
    if (prev?.text === '.') continue;
    if (BINDING_LEADS.has(first)) add(name, 'bind');
    else if (loopHead) add(name, 'bind');
    else if (lambda || innerFor) add(name, 'local');
    else if (targets.has(name) || (k < assignAt && !EXPRESSION_LEADS.has(first))) add(name, 'bind');
    else if (next?.text === '.' || next?.text === '[' || (next?.text === '(' && dialect.indexParens)) add(name, 'index');
    else if (stack.includes('binder') && (prev?.text === '(' || prev?.text === ',') && (next?.text === ',' || next?.text === ')')) add(name, 'local');
    else if (stack.length && innermostCall(stack) === 'index') add(name, 'index');
    // A whole argument of an unknown name where parentheses index: `vals(i)`.
    else if (stack.length && innermostCall(stack) === 'unknown' && stack[stack.length - 1] === 'unknown' && dialect.indexParens && (prev?.text === '(' || prev?.text === ',') && (next?.text === ')' || next?.text === ',')) add(name, 'index');
    // Inside an unknown call otherwise: where parentheses also index, it may
    // be an index (`fft(exp(j*w))`, `foo(e^x)`), and is unknown. Elsewhere a
    // whole argument is unknown (the call may bind it) and a part of one a value.
    else if (stack.length && innermostCall(stack) === 'unknown') {
      const whole = stack[stack.length - 1] === 'unknown' && (prev?.text === '(' || prev?.text === ',') && (next?.text === ')' || next?.text === ',');
      if (dialect.indexParens || whole) add(name, 'unknown');
    }
    else if (next?.text === '(') add(name, 'unknown');
    else if (first && !EXPRESSION_LEADS.has(first) && words.length && END_OPENERS.has(first) && first !== 'if' && first !== 'while') add(name, 'unknown');
    // Two names side by side: a command (`clear i`, `load f.mat i`), an
    // import or an `as` (`from math import e`, `with f as e`).
    else if (commandShaped) add(name, 'unknown');
  }
  return { roles, first, indent, depth, header };
}

/** The innermost bracket that is an index or an unknown call, past calls known and groups. */
function innermostCall(stack: ReadonlyArray<string>): 'index' | 'unknown' | undefined {
  for (let k = stack.length - 1; k >= 0; k--) if (stack[k] === 'index' || stack[k] === 'unknown') return stack[k] as 'index' | 'unknown';
  return undefined;
}

/** HP PPL's lists and matrices: `L0` to `L9`, `M0` to `M9`. */
function isHpList(name: string): boolean {
  return name.length === 2 && (name[0] === 'L' || name[0] === 'M') && name[1] >= '0' && name[1] <= '9';
}

/** A name an array may have: one letter, perhaps with digits (`x`, `L1`, `g1`). */
function isArrayLike(name: string): boolean {
  const c = name[0] ?? '';
  if (!((c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z'))) return false;
  for (let i = 1; i < name.length; i++) if (name[i] < '0' || name[i] > '9') return false;
  return true;
}

/**
 * What the lines above say of the names {@link Dialect.viewConstants}:
 * `used`, those found there in any role but a plain value, anywhere; and
 * `variables`, those given a value, declared or indexed within the current
 * function, when its header (and so its body) can be found for certain.
 */
export interface ViewContext {
  used: ReadonlySet<string>;
  variables: ReadonlySet<string>;
}

/** Lines above a formula read for the names a language predefines. */
export const VIEW_LINES = 200;

/**
 * {@link ViewContext} for the line `current`, from the code of the lines
 * above it (`undefined` for a line without code, such as one inside a block
 * comment), at most {@link VIEW_LINES}. `atTop` says whether they start at
 * the first line of the file.
 */
export function viewContext(above: ReadonlyArray<string | undefined>, current: string, dialect: Dialect, limits: Limits = DEFAULT_LIMITS, atTop = true): ViewContext | undefined {
  if (!dialect.viewConstants?.length) return undefined;
  const lines = above.slice(-VIEW_LINES);
  const top = atTop && lines.length === above.length;
  const uses: Array<LineUse | null | undefined> = lines.map((code) => (code === undefined || !code.trim() ? undefined : lineUse(code, dialect, limits)));
  const used = new Set<string>();
  for (const u of uses) {
    if (u === null) {
      // A line that cannot be read may use any of them.
      for (const n of dialect.viewConstants) used.add(foldCase(n, dialect));
    } else if (u) for (const name of u.roles.keys()) used.add(name);
  }
  const variables = new Set<string>();
  const from = scopeStart(uses, current, dialect, top);
  if (from !== undefined) {
    for (let k = from; k < uses.length; k++) {
      const u = uses[k];
      if (!u) continue;
      for (const [name, roles] of u.roles) if (roles.has('bind') || roles.has('index')) variables.add(name);
    }
  }
  return { used, variables };
}

/**
 * The index of the first line of the current function (its header), or of
 * the file's first line where the code above holds no function at all;
 * undefined when that is not certain.
 */
function scopeStart(uses: ReadonlyArray<LineUse | null | undefined>, current: string, dialect: Dialect, atTop: boolean): number | undefined {
  if (uses.some((u) => u === null)) return undefined;
  const style = dialect.functionScope;
  if (style === 'indent') {
    let indent = 0;
    while (indent < current.length && (current[indent] === ' ' || current[indent] === '\t')) indent++;
    // Walk up: a line less indented than all below it encloses them.
    let lowest = indent;
    for (let k = uses.length - 1; k >= 0; k--) {
      const u = uses[k];
      if (!u) continue;
      if (u.indent < lowest) {
        if (u.first === 'def') {
          // Inside this function, unless another one opens between.
          for (let m = k + 1; m < uses.length; m++) if (uses[m]?.first === 'def' || uses[m]?.first === 'class') return undefined;
          return k;
        }
        if (u.first === 'class') return undefined;
        lowest = u.indent;
      }
    }
    // At the top of the file, outside any function: certain only if no function is in view.
    return atTop && !uses.some((u) => u?.first === 'def' || u?.first === 'class') ? 0 : undefined;
  }
  if (style === 'end' || style === 'begin') {
    let header = -1;
    for (let k = uses.length - 1; k >= 0; k--) {
      if (uses[k]?.header) {
        header = k;
        break;
      }
    }
    if (header < 0) return atTop ? 0 : undefined;
    // Closed between there and here: the line is not in that function.
    let depth = 0;
    let opened = false;
    for (let k = header; k < uses.length; k++) {
      const u = uses[k];
      if (!u) continue;
      depth += u.depth;
      if (depth > 0) opened = true;
      if (opened && depth <= 0) return undefined;
      if (depth < 0) return undefined;
    }
    return header;
  }
  return undefined;
}

/**
 * The names {@link Dialect.viewConstants} on line `code` drawn as variables,
 * and those not drawn at all, given what the lines above say.
 */
function viewNamesOf(code: string, dialect: Dialect, limits: Limits, view: ViewContext | undefined): { variables: string[]; refused: string[] } {
  const variables: string[] = [];
  const refused: string[] = [];
  const use = lineUse(code, dialect, limits);
  const unknown: string[] = [];
  for (const n of dialect.viewConstants ?? []) {
    const name = foldCase(n, dialect);
    const roles = use?.roles.get(name);
    if (use === null || roles?.has('local')) refused.push(name);
    else if (roles?.has('bind') || roles?.has('index')) variables.push(name);
    // Bound in the current function: a variable wherever the line uses it.
    else if (view?.variables.has(name)) variables.push(name);
    else if (roles?.has('unknown')) refused.push(name);
    else if (!view || view.used.has(name)) refused.push(name);
    else unknown.push(name);
  }
  // Where one imaginary-unit name is a variable (`H(i) = 1/(1 + j*w(i))`),
  // another with no evidence of its own may be one too: neither reading is
  // certain, and it is not drawn.
  const imag = new Set((dialect.imagNames ?? []).map((n) => foldCase(n, dialect)));
  if (variables.some((n) => imag.has(n))) for (const n of unknown) if (imag.has(n)) refused.push(n);
  return { variables, refused };
}

/** Every formula in a piece of code that holds no comment, in order. */
/** The plain names the statements of a line assign to. */
function assignedNames(statements: Statement[], dialect: Dialect, limits: Limits): string[] {
  const out: string[] = [];
  for (const s of statements) {
    for (const target of s.targets ?? []) {
      const name = targetName(target, dialect, limits);
      if (name) out.push(name);
    }
  }
  return out;
}

/**
 * The names the statements of a line declare with a number type (`float s`,
 * `let a: f32`): numbers in the line's other statements. A name declared
 * twice, once otherwise, is left out.
 */
function scalarNames(statements: Statement[], dialect: Dialect, limits: Limits): Set<string> {
  const scalarTypes = [...(dialect.floatTypes ?? []), ...(dialect.intTypes ?? [])];
  const out = new Set<string>();
  const other = new Set<string>();
  for (const s of statements) {
    const scalar = (s.typeWords ?? []).some((w) => scalarTypes.includes(w)) || (s.annotation !== undefined && scalarTypes.includes(s.annotation));
    for (const target of s.targets ?? []) {
      const name = targetName(target, dialect, limits);
      if (name) (scalar ? out : other).add(name);
    }
  }
  for (const name of other) out.delete(name);
  return out;
}

/** The names a reader sees assigned in the code beside a formula, as `[key, tex]`. */
function namesShown(names: string[], dialect: Dialect, seed?: ReadonlySet<string>): Array<[string, string]> {
  const out: Array<[string, string]> = [];
  for (const name of names) {
    if (!isDrawableName(name)) continue;
    const key = `v:${foldCase(name, dialect)}`;
    out.push([key, seed?.has(key) ? literalIdent(name) : latexIdent(name)]);
  }
  return out;
}

/** The tokens of a line's code, or `undefined` when it does not tokenize. */
function tokensOf(code: string, dialect: Dialect, limits: Limits): Token[] | undefined {
  try {
    return tokenize(code, limits, '', dialect).filter((t) => t.kind !== 'eof');
  } catch (e) {
    rethrowFault(e);
    return undefined;
  }
}

/** True for an operator that joins two operands, or a member, assignment or ternary mark. */
function isJoining(text: string, dialect: Dialect): boolean {
  return (
    dialect.infix[text] !== undefined ||
    dialect.assign.includes(text) ||
    dialect.compound.includes(text) ||
    dialect.member.includes(text) ||
    text === '?' ||
    text === ':' ||
    text === '&&' ||
    text === '||'
  );
}

/**
 * True when a line's code begins as the continuation of a statement above
 * it: with a binary operator (`+ m * g * h;`), a member (`.map(f)`), a
 * closing bracket or a comma, or Fortran's leading `&`. A sign or a
 * dereference that begins an assignment (`*p = a * b;`) does not count.
 */
export function startsContinued(code: string, dialect: Dialect, limits: Limits = DEFAULT_LIMITS): boolean {
  const text = code.trim();
  if (!text || dialect.newlineEnds) return false;
  // A decorator, annotation or directive begins a line of its own.
  if (dialect.directiveLeads?.some((lead) => text.startsWith(lead))) return false;
  if (dialect.id === 'fortran' && text[0] === '&') return true;
  const toks = tokensOf(text, dialect, limits);
  const first = toks?.[0];
  if (!first) return false;
  if (first.kind === 'punct') return first.text === ')' || first.text === ']' || first.text === ',';
  if (first.kind !== 'op' && first.kind !== 'ident') return false;
  if (!isJoining(first.text, dialect)) return false;
  if (dialect.prefix[first.text]) {
    const kind = lineStatements(text, dialect, limits)[0]?.kind;
    if (kind === 'assign' || kind === 'update' || kind === 'define') return false;
  }
  return true;
}

/**
 * True when a line's code leaves its last statement open for the next
 * line: it ends with a binary operator, a comma, an open bracket or a
 * continuation mark (`...`, `&`, `\`), or, where a statement ends with `;`
 * (`terminated`), it ends an assignment without one.
 */
export function endsOpen(code: string, dialect: Dialect, limits: Limits = DEFAULT_LIMITS): boolean {
  const text = code.trim();
  if (!text) return false;
  if (text.endsWith('...') || text.endsWith('\\') || text.endsWith('&')) return true;
  const toks = tokensOf(text, dialect, limits);
  if (!toks?.length) return false;
  let depth = 0;
  for (const t of toks) {
    if (t.kind !== 'punct') continue;
    if (t.text === '(' || t.text === '[') depth++;
    else if (t.text === ')' || t.text === ']') depth--;
  }
  if (depth > 0) return true;
  const last = toks[toks.length - 1];
  if (last.kind === 'punct' && last.text === ',') return true;
  // A trailing `:` opens a block (`if x > 0:`) or ends a label (`case 1:`,
  // `public:`); C's ternary left open is caught below, by its missing `;`.
  if ((last.kind === 'op' || last.kind === 'ident') && last.text !== ':' && isJoining(last.text, dialect) && !dialect.postfix[last.text]) return true;
  if (dialect.terminated && !(last.kind === 'punct' && last.text === ';')) {
    const statements = lineStatements(text, dialect, limits);
    const kind = statements[statements.length - 1]?.kind;
    if (kind === 'assign' || kind === 'update') return true;
  }
  return false;
}

/**
 * The raw line's statement is joined to a neighbour: it begins as a
 * continuation (Fortran fixed form: a mark in column 6), or it is left open.
 * Used on the lines next to a formula, which may be in no known block state.
 */
export function continuesAbove(line: string, dialect: Dialect, limits: Limits = DEFAULT_LIMITS, state: BlockState = false): boolean {
  if (dialect.fixedForm) return line.length > 5 && line[5] !== ' ' && line[5] !== '0' && line[5] !== '\t' && !'cC*!dD'.includes(line[0] ?? ' ');
  const code = codeOf(line, dialect, state);
  return code !== undefined && startsContinued(code, dialect, limits);
}

/** {@link endsOpen} on a raw line that begins in block-comment state `state`. */
export function opensBelow(line: string, dialect: Dialect, limits: Limits = DEFAULT_LIMITS, state: BlockState = false): boolean {
  const code = codeOf(line, dialect, state);
  return code !== undefined && endsOpen(code, dialect, limits);
}

export function formulasInCode(code: string, dialect: Dialect, limits: Limits = DEFAULT_LIMITS, view?: ViewContext): string[] {
  // A term language's formulas are its declarations' statements, read by the term chunk.
  if (dialect.terms) return termEngine().formulasInLines([code], dialect, limits);
  // A statement that is not whole on this line is not drawn: a line that
  // continues one above (`+ m * g * h;`) or leaves one open below
  // (`double E = 0.5 * m * v * v` in C) would draw a fragment.
  if (startsContinued(code, dialect, limits) || endsOpen(code, dialect, limits)) return [];
  const statements = lineStatements(code, dialect, limits);
  if (reassignsRead(statements, dialect, limits)) return [];
  // A name any statement on the line assigns is a variable in all of them
  // (`pi = 2; c = pi * r`), whichever comes first.
  // A name the language predefines is a variable where the line or its
  // function shows one, and is not drawn where anything in view may bind it.
  const named = dialect.viewConstants?.length ? viewNamesOf(code, dialect, limits, view) : undefined;
  const assigned = [...assignedNames(statements, dialect, limits), ...(named?.variables ?? [])];
  const lineVariables = assigned.length ? new Set(assigned.map((n) => foldCase(n, dialect))) : undefined;
  if (named?.refused.length) dialect = { ...dialect, refusedNames: new Set(named.refused) };
  const scalars = scalarNames(statements, dialect, limits);
  const lineDialect: Dialect = scalars.size ? { ...dialect, scalarNames: scalars } : dialect;
  const drawAll = (seed?: ReadonlySet<string>): Array<Drawing | undefined> => statements.map((s) => statementDrawing(s, lineDialect, limits, seed, lineVariables));
  // What the line shows: every drawn source, each wrapping width as its own
  // statement's (two widths may differ), and the names of statements that
  // are not drawn, which the reader sees in the code beside the formula.
  const shown = (drawings: Array<Drawing | undefined>, seed?: ReadonlySet<string>): Array<[string, string]> => {
    const out: Array<[string, string]> = [];
    drawings.forEach((d, i) => {
      if (d) {
        for (const [key, tex] of d.drawn) out.push([key === 'k:n' ? `k:n#${i}` : key, tex]);
        return;
      }
      out.push(...namesShown(assignedNames([statements[i]], dialect, limits), dialect, seed));
    });
    return out;
  };
  let drawings = drawAll();
  // The formulas of one line are shown side by side, so two different
  // sources must not look alike across statements either (`n = a \cdot 2`
  // beside a wrapping width n), and one source must look the same in each
  // (a name one statement had to spell out is spelled out in all). Every
  // statement is drawn again with those sources spelled out; if that does
  // not tell them apart, nothing is drawn.
  const across = clashes(shown(drawings), dialect);
  if (across || (statements.length > 1 && drawings.some((d) => d?.literal?.size))) {
    const seed = new Set<string>(across);
    for (const d of drawings) for (const key of d?.literal ?? []) seed.add(key);
    drawings = drawAll(seed);
    if (clashes(shown(drawings, seed), dialect)) return [];
  }
  const out: string[] = [];
  for (const d of drawings) if (d && d.tex) out.push(d.tex);
  return out;
}

/**
 * The formula for one expression on its own (the call under a cursor), or
 * `undefined`. Never throws. `code`, the line it stands on, is read as
 * {@link formulasInCode} reads it: a name any statement there assigns is a
 * variable, and the names it assigns are shown beside the formula.
 */
export function expressionLatex(text: string, dialect: Dialect, limits: Limits = DEFAULT_LIMITS, code?: string): string | undefined {
  try {
    const assigned = code ? assignedNames(lineStatements(code, dialect, limits), dialect, limits) : [];
    let d: Dialect = assigned.length ? { ...dialect, variables: new Set([...(dialect.variables ?? []), ...assigned.map((n) => foldCase(n, dialect))]) } : dialect;
    // Without the lines above, a name the language predefines is neither
    // certainly the constant nor certainly a variable.
    if (dialect.viewConstants?.length) d = { ...d, refusedNames: new Set(dialect.viewConstants.map((n) => foldCase(n, dialect)).filter((n) => !d.variables?.has(n))) };
    const tree = Parser.parse(text, d, limits);
    if (!isMathematical(tree, d, { kind: 'expr' })) return undefined;
    if (contextUnknown(tree, d)) return undefined;
    const drawing = apartDrawing(d, (dd) => wrapDisplay(emitNode(tree, dd).tex));
    if (!drawing || clashes([...drawing.drawn, ...namesShown(assigned, d, drawing.literal)], d)) return undefined;
    return drawing.tex;
  } catch (e) {
    rethrowFault(e);
    return undefined;
  }
}

/**
 * Every formula on the code half of `line`, in order. Empty when the line
 * holds none, or when the language has no syntax this extension knows.
 */
export function lineFormulas(languageId: string, line: string, limits: Limits = DEFAULT_LIMITS): string[] {
  const dialect = dialectFor(languageId);
  if (!dialect) return [];
  // A term language reads several lines at once and strips its own comments.
  if (dialect.terms) return termEngine().formulasInLines(line.split('\n'), dialect, limits);
  // Several lines: the comments, strings and skipped calls the lines above
  // leave open are carried down, and only the last line is read.
  const lines = line.split('\n');
  if (lines.length > 200) return [];
  let state: BlockState = false;
  // The nearest line above that holds code: if it leaves its statement
  // open, this line is the rest of it and is not drawn.
  let above: string | undefined;
  // The code of the lines above, for the names a language predefines.
  const codes: Array<string | undefined> = [];
  for (let i = 0; i < lines.length - 1; i++) {
    const parts = splitLineComment(lines[i], dialect, state);
    if (!state && parts.code.trim()) above = lines[i];
    codes.push(state ? undefined : parts.code);
    state = parts.endsInBlock;
  }
  if (above !== undefined && opensBelow(above, dialect, limits)) return [];
  if (dialect.fixedForm && continuesAbove(lines[lines.length - 1], dialect, limits)) return [];
  const code = codeOf(lines[lines.length - 1], dialect, state);
  if (!code) return [];
  return formulasInCode(code, dialect, limits, viewContext(codes, code, dialect, limits, true));
}

/**
 * {@link lineFormulas} joined the way the corpus runner wants: `\quad` between, `null` for none.
 * For the tests and the corpus runner only; the extension's bundle leaves it out.
 */
export function renderLine(languageId: string, line: string, limits: Limits = DEFAULT_LIMITS): string | null {
  const formulas = lineFormulas(languageId, line, limits);
  return formulas.length ? formulas.join(' \\quad ') : null;
}
