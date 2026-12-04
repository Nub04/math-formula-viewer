/**
 * Every language's SYNTAX, and nothing else.
 *
 * What a language spec fixes is here: comment and string delimiters, literal
 * forms, operators with their precedence and their meaning (`^` is `xor` in
 * C and `pow` in Lua), how names are qualified and how a statement assigns.
 * No function or constant name appears in any table below: those are shared
 * by every language (`vocab.ts`, reached through `names.ts`). Adding
 * mathematics never touches this file; adding a language adds one entry.
 *
 * An operator entry is `[source precedence, meaning]`, with a third element
 * `'R'` for a right-associative one. Source precedences only have to order a
 * language's own operators; how the drawn notation groups is decided by the
 * meaning (see `ops.ts`). The meaning `refuse` marks a spelling that is not
 * mathematics here (string concatenation, a channel send, an array repeat):
 * a line containing it is not drawn.
 *
 * `conventions` is the one field that is not syntax: where a language's
 * standard library reads a shared name differently (Julia's `log(b, x)` puts
 * the base first, Fortran's `mod` truncates). It is kept apart and counted
 * apart. Lean's `terms.functions` and `terms.values` are the same kind of
 * override, for a term language, and are counted with it.
 */

import type { OpEntry, SyntaxSpec } from '../types';

type Ops = Record<string, OpEntry>;

/** `++` and `--`, which change a variable: a line holding one is not drawn. */
const INC_DEC: Ops = { '++': [70, 'refuse'], '--': [70, 'refuse'] };

/** The C operator levels, which most brace languages share. */
const C_INFIX: Ops = {
  '||': [10, 'lor'],
  '&&': [12, 'land'],
  '|': [13, 'bor'],
  '^': [14, 'xor'],
  '&': [15, 'band'],
  '==': [16, 'eq'],
  '!=': [16, 'ne'],
  '<': [17, 'lt'],
  '>': [17, 'gt'],
  '<=': [17, 'le'],
  '>=': [17, 'ge'],
  '<<': [18, 'shl'],
  '>>': [18, 'shr'],
  '+': [20, 'add'],
  '-': [20, 'sub'],
  '*': [30, 'mul'],
  '/': [30, 'div'],
  // C, C++, Java, C#, JavaScript, Rust, Go, Swift, Kotlin, Scala, the
  // shading languages: the remainder truncates toward zero.
  '%': [30, 'rem']
};

/** C's operators where `%` takes integers only (C11 6.5.5p2): C, C++, CUDA, GLSL, Metal. */
const C_INFIX_INT_REM: Ops = { ...C_INFIX, '%': [30, 'irem'] };

const C_PREFIX: Ops = {
  '-': [70, 'neg'],
  '+': [70, 'pos'],
  '!': [70, 'not'],
  '~': [70, 'bnot'],
  // An increment or decrement, never two signs: `--x` is not -(-x).
  ...INC_DEC
};

/** The C compound assignments. */
const C_COMPOUND = ['+=', '-=', '*=', '/=', '%=', '<<=', '>>=', '&=', '|=', '^='];

/** C's arithmetic types, as cast and conversion names. */
const C_FLOAT = ['double', 'float'];
const C_INT = [
  'int', 'long', 'short', 'char', 'unsigned', 'signed', 'size_t', 'ssize_t', 'ptrdiff_t', 'intptr_t', 'uintptr_t', 'intmax_t', 'uintmax_t', 'wchar_t', 'char16_t', 'char32_t',
  'int8_t', 'int16_t', 'int32_t', 'int64_t', 'uint8_t', 'uint16_t', 'uint32_t', 'uint64_t',
  'int_fast8_t', 'int_fast16_t', 'int_fast32_t', 'int_fast64_t', 'uint_fast8_t', 'uint_fast16_t', 'uint_fast32_t', 'uint_fast64_t',
  'int_least8_t', 'int_least16_t', 'int_least32_t', 'int_least64_t', 'uint_least8_t', 'uint_least16_t', 'uint_least32_t', 'uint_least64_t'
];

const C_COMMENTS = { lineComment: ['//'], blockComment: [['/*', '*/']] as Array<[string, string]> };

const C_SUFFIX = ['ULL', 'ull', 'LL', 'll', 'UL', 'ul', 'LU', 'lu', 'F', 'f', 'L', 'l', 'U', 'u'];

const DECL_C = ['const', 'static', 'constexpr', 'auto', 'volatile', 'register', 'extern', 'inline', 'unsigned', 'signed'];

const c: SyntaxSpec = {
  id: 'c',
  macroCalls: true,
  narrowsImplicitly: true,
  terminated: true,
  dotIsValue: true,
  genericCalls: true,
  braceLists: true,
  languages: ['c', 'cpp', 'cuda', 'cuda-cpp'],
  intQuotient: true,
  ...C_COMMENTS,
  stringDelims: ['"', "'"],
  docMarkers: ['///', '/**', '//!'],
  infix: C_INFIX_INT_REM,
  prefix: { ...C_PREFIX, '&': [70, 'ref'], '*': [70, 'ref'] },
  assign: ['='],
  compound: C_COMPOUND,
  member: ['.', '::', '->'],
  // C++ `1i`/`2.0i` are std::complex_literals. `h`, `min`, `s`, `ms` are
  // std::chrono literals and are left unlexed, so `2h * k` is not drawn.
  numSuffix: C_SUFFIX,
  imagSuffix: ['i', 'if', 'il'],
  floatTypes: C_FLOAT,
  intTypes: C_INT,
  declWords: DECL_C,
  ternary: 'c',
  directiveLeads: ['#'],
  // `saturate` is HLSL's and Metal's; here it is a user function. CUDA's
  // intrinsic `__saturatef` still clamps. `I` is `complex.h`'s imaginary
  // unit in a statement declared `double complex`, which needs that header.
  // `INFINITY` is `math.h`'s.
  // `std::max(a, b, comp)` takes a comparator third.
  // Eigen's `A.array()` and `.matrix()` change what `*` means.
  conventions: { 'saturate/1': 'generic', 'I:complex': 'imag', INFINITY: 'constant', 'std::max/3': 'refuse', 'std::min/3': 'refuse', '.array/*': 'refuse', '.matrix/*': 'refuse' }
};

const java: SyntaxSpec = {
  id: 'java',
  terminated: true,
  genericCalls: true,
  lambda: '->',
  languages: ['java'],
  intQuotient: true,
  ...C_COMMENTS,
  stringDelims: ['"', "'"],
  docMarkers: ['///', '/**'],
  infix: { ...C_INFIX, '>>>': [18, 'ushr'], instanceof: [17, 'refuse'] },
  prefix: C_PREFIX,
  assign: ['='],
  compound: [...C_COMPOUND, '>>>='],
  member: ['.'],
  numSuffix: ['F', 'f', 'D', 'd', 'L', 'l'],
  floatTypes: C_FLOAT,
  intTypes: ['int', 'long', 'short', 'char', 'byte'],
  declWords: ['final', 'static', 'var', 'public', 'private', 'protected'],
  ternary: 'c',
  directiveLeads: ['@'],
  // `Collections.max(xs, cmp)` takes a comparator second.
  conventions: { 'Collections.max/2': 'refuse', 'Collections.min/2': 'refuse' }
};

const csharp: SyntaxSpec = {
  id: 'csharp',
  terminated: true,
  genericCalls: true,
  lambda: '=>',
  languages: ['csharp'],
  intQuotient: true,
  ...C_COMMENTS,
  stringDelims: ['"', "'"],
  docMarkers: ['///', '/**'],
  infix: { ...C_INFIX, '>>>': [18, 'ushr'], is: [17, 'pattern'], as: [40, 'cast'], '??': [9, 'refuse'] },
  prefix: { ...C_PREFIX, new: [80, 'ref'] },
  assign: ['='],
  compound: [...C_COMPOUND, '??='],
  member: ['.'],
  numSuffix: ['UL', 'ul', 'F', 'f', 'D', 'd', 'M', 'm', 'L', 'l', 'U', 'u'],
  floatTypes: [...C_FLOAT, 'decimal'],
  intTypes: ['int', 'long', 'short', 'byte', 'uint', 'ulong'],
  declWords: ['const', 'static', 'var', 'readonly', 'public', 'private', 'protected', 'internal'],
  ternary: 'c',
  directiveLeads: ['[', '#'],
  // `double.Epsilon` is the smallest subnormal, not the machine epsilon.
  // LINQ's one-argument `xs.Max(f)` takes a selector.
  conventions: { Epsilon: 'subnormal', '.Max/1': 'refuse', '.Min/1': 'refuse', '.Sum/1': 'refuse' }
};

const javascript: SyntaxSpec = {
  id: 'javascript',
  genericCalls: true,
  lambda: '=>',
  languages: ['javascript', 'javascriptreact', 'typescript', 'typescriptreact'],
  ...C_COMMENTS,
  stringDelims: ['"', "'", '`'],
  docMarkers: ['///', '/**'],
  infix: {
    ...C_INFIX,
    '===': [16, 'eq'],
    '!==': [16, 'ne'],
    '>>>': [18, 'ushr'],
    '**': [40, 'pow', 'R'],
    as: [45, 'cast'],
    '??': [9, 'refuse'],
    instanceof: [17, 'refuse'],
    in: [17, 'refuse']
  },
  prefix: { ...C_PREFIX, '...': [70, 'ref'], new: [80, 'ref'] },
  postfix: { '!': [90, 'assert'] },
  // A unary operator right before `**` is a SyntaxError: `-x ** 2`.
  noPrefixLeft: ['**'],
  assign: ['='],
  compound: [...C_COMPOUND, '**=', '>>>=', '??=', '||=', '&&='],
  member: ['.'],
  numSuffix: ['n'],
  bigIntSuffix: 'n',
  bigIntTypes: ['BigInt', 'bigint'],
  declWords: ['const', 'let', 'var', 'export', 'static', 'readonly', 'public', 'private', 'protected'],
  ternary: 'c',
  directiveLeads: ['@'],
  // The global `Infinity` is the constant. d3's reducers take an accessor
  // second, and `d3.max(xs)` is no method of a value d3.
  // `f.apply(this, args)`, `f.call(this, a)` and `f.bind(...)` invoke f; the
  // first argument is the receiver, not an operand.
  conventions: { Infinity: 'constant', 'd3.max/1': 'refuse', 'd3.max/2': 'refuse', 'd3.min/1': 'refuse', 'd3.min/2': 'refuse', '.apply/*': 'refuse', '.call/*': 'refuse', '.bind/*': 'refuse', '.toFixed/*': 'refuse', '.toPrecision/*': 'refuse', '.toExponential/*': 'refuse', '.toString/*': 'refuse', '.toLocaleString/*': 'refuse' }
};

const rust: SyntaxSpec = {
  id: 'rust',
  integerLiterals: true,
  // An unsuffixed integer literal is an i32.
  intBits: 32,
  terminated: true,
  strictArithmetic: true,
  dotIsValue: true,
  lambda: '|',
  languages: ['rust'],
  intQuotient: true,
  ...C_COMMENTS,
  stringDelims: ['"'],
  docMarkers: ['///', '//!', '/**'],
  // Rust puts the bitwise operators above the comparisons:
  // `a & b == 0` is `(a & b) == 0`.
  infix: {
    '||': [10, 'lor'],
    '&&': [12, 'land'],
    '==': [16, 'eq'],
    '!=': [16, 'ne'],
    '<': [16, 'lt'],
    '>': [16, 'gt'],
    '<=': [16, 'le'],
    '>=': [16, 'ge'],
    '|': [17, 'bor'],
    '^': [18, 'xor'],
    '&': [19, 'band'],
    '<<': [20, 'shl'],
    '>>': [20, 'shr'],
    '+': [25, 'add'],
    '-': [25, 'sub'],
    '*': [30, 'mul'],
    '/': [30, 'div'],
    '%': [30, 'rem'],
    as: [40, 'cast'],
    '..': [8, 'refuse'],
    '..=': [8, 'refuse']
  },
  prefix: { '-': [70, 'neg'], '!': [70, 'not'], '&': [70, 'ref'], '*': [70, 'ref'] },
  postfix: { '?': [90, 'assert'] },
  assign: ['='],
  compound: C_COMPOUND,
  member: ['.', '::'],
  numSuffix: ['isize', 'usize', 'i128', 'u128', 'f32', 'f64', 'i16', 'i32', 'i64', 'u16', 'u32', 'u64', 'i8', 'u8'],
  floatTypes: ['f32', 'f64'],
  intTypes: ['i8', 'i16', 'i32', 'i64', 'i128', 'isize', 'u8', 'u16', 'u32', 'u64', 'u128', 'usize'],
  unsignedTypes: ['u8', 'u16', 'u32', 'u64', 'u128', 'usize'],
  declWords: ['let', 'mut', 'const', 'static', 'pub'],
  directiveLeads: ['#']
};

const python: SyntaxSpec = {
  id: 'python',
  languages: ['python'],
  lineComment: ['#'],
  blockComment: [],
  stringDelims: ['"', "'"],
  blockStrings: ['"""', "'''"],
  docMarkers: ['"""', "'''"],
  infix: {
    or: [10, 'lor'],
    and: [12, 'land'],
    '==': [16, 'eq'],
    '!=': [16, 'ne'],
    '<': [16, 'lt'],
    '>': [16, 'gt'],
    '<=': [16, 'le'],
    '>=': [16, 'ge'],
    in: [16, 'refuse'],
    is: [16, 'refuse'],
    '|': [17, 'bor'],
    '^': [18, 'xor'],
    '&': [19, 'band'],
    '<<': [20, 'shl'],
    '>>': [20, 'shr'],
    '+': [25, 'add'],
    '-': [25, 'sub'],
    '*': [30, 'mul'],
    '@': [30, 'matmul'],
    '/': [30, 'div'],
    '//': [30, 'floordiv'],
    // Python's `%` is floored: the sign follows the divisor.
    '%': [30, 'mod'],
    '**': [60, 'pow', 'R']
  },
  // A sign binds looser than `**` on its right: `-x**2` is `-(x**2)`.
  prefix: { '-': [50, 'neg'], '+': [50, 'pos'], '~': [50, 'bnot'], not: [14, 'not'], '*': [50, 'ref'] },
  assign: ['='],
  compound: ['+=', '-=', '*=', '/=', '//=', '%=', '**=', '@=', '&=', '|=', '^=', '<<=', '>>='],
  member: ['.'],
  numSuffix: [],
  imagSuffix: ['j', 'J'],
  floatTypes: ['float'],
  intTypes: ['int'],
  chainsComparisons: true,
  ternary: 'python',
  directiveLeads: ['@'],
  newlineEnds: true,
  // SciPy's physical constants (`from scipy import constants`): `constants.h`
  // is Planck's constant h, not a member h of a value.
  namespaceRoots: ['scipy.constants', 'constants'],
  // A qualified max or min is NumPy's or PyTorch's reduction: `np.max(x)` is
  // the largest element, and the second argument of `np.min(x, 1)`,
  // `torch.max(x, 1)` or `a.max(0)` is an axis, never an operand.
  // `cmath.polar(z)` returns the pair (|z|, arg z); it builds no number.
  // `inf` and `nan` are as good as built in (`from math import inf`).
  // A bare `inf` or `nan` is numpy's (`from numpy import inf`) or a
  // variable: Python itself spells them `math.inf` and `float('inf')`.
  unclearNames: ['inf', 'INF', 'nan', 'NAN'],
  // SymPy's imaginary unit.
  imagNames: ['sp.I', 'sympy.I'],
  arrayTransposes: true,
  // SciPy's `constants.e` is the elementary charge.
  conventions: { '.max/1': 'refuse', '.max/2': 'refuse', '.min/1': 'refuse', '.min/2': 'refuse', '.polar/1': 'refuse', 'constants.e': 'name', 'scipy.constants.e': 'name' }
};

const hpppl: SyntaxSpec = {
  id: 'hpppl',
  // `e` and `i` are Euler's number and the imaginary unit, but programs
  // reuse them: drawn only where the line shows a variable (an assignment
  // target or its index, a loop target), and as nothing otherwise.
  unclearNames: ['e', 'i'],
  languages: ['hpppl', 'hp-ppl', 'hpprime', 'hpprgm'],
  ...C_COMMENTS,
  stringDelims: ['"'],
  docMarkers: [],
  infix: {
    OR: [10, 'lor'],
    or: [10, 'lor'],
    XOR: [11, 'xor'],
    AND: [12, 'land'],
    and: [12, 'land'],
    '==': [16, 'eq'],
    '≠': [16, 'ne'],
    '<>': [16, 'ne'],
    '<': [17, 'lt'],
    '>': [17, 'gt'],
    '<=': [17, 'le'],
    '≤': [17, 'le'],
    '>=': [17, 'ge'],
    '≥': [17, 'ge'],
    '+': [20, 'add'],
    '-': [20, 'sub'],
    '*': [30, 'mul'],
    '/': [30, 'div'],
    // MOD's precedence beside * and / is not stated in any HP source at hand
    // (`A*B MOD N`), so a line using it is not drawn.
    MOD: [40, 'refuse'],
    mod: [40, 'refuse'],
    '^': [60, 'pow', 'R']
  },
  // A sign binds looser than `^` on its right and tighter than `MOD`: `-2^2`
  // is -4 (HP 39g+ manual, 'Algebraic precedence order of evaluation', which
  // ranks the power function above negation).
  prefix: { '-': [50, 'neg'], '+': [50, 'pos'], NOT: [70, 'not'], not: [70, 'not'], '√': [70, 'sqrt'] },
  assign: [':='],
  storeRight: ['▶'],
  compound: [],
  member: ['.'],
  numSuffix: [],
  identExtra: 'π∞θαβγΔσμ',
  // No HP source says whether `a < b == c` chains.
  chainsUnknown: true,
  // SIN and sin are one function, but A and a are two variables.
  caseInsensitive: true,
  caseSensitiveNames: true,
  declWords: ['LOCAL', 'local'],
  // HP PPL's LOG is the common logarithm; LN is the natural one. Which of
  // NTHROOT's arguments is the index is not confirmed, so it is not drawn.
  // `Σ(X*K, K, 1, N)` and `SUM(X^K, K, 0, N)` bind their index; `SUM(L1)` sums a list.
  conventions: { 'Σ/*': 'refuse', '∑/*': 'refuse', 'SUM/2': 'refuse', 'SUM/3': 'refuse', 'SUM/4': 'refuse', 'SUM/5': 'refuse', 'log/1': 'log10', 'nthroot/2': 'refuse', 'NTHROOT/2': 'refuse' }
};

const go: SyntaxSpec = {
  id: 'go',
  strictArithmetic: true,
  languages: ['go'],
  intQuotient: true,
  ...C_COMMENTS,
  stringDelims: ['"', "'", '`'],
  docMarkers: [],
  // Five levels; `&`, `<<`, `&^` bind like `*`, and `|`, `^` like `+`.
  infix: {
    '||': [10, 'lor'],
    '&&': [12, 'land'],
    '==': [16, 'eq'],
    '!=': [16, 'ne'],
    '<': [16, 'lt'],
    '>': [16, 'gt'],
    '<=': [16, 'le'],
    '>=': [16, 'ge'],
    '+': [25, 'add'],
    '-': [25, 'sub'],
    '|': [25, 'bor'],
    '^': [25, 'xor'],
    '*': [30, 'mul'],
    '/': [30, 'div'],
    // Integers only (spec, Arithmetic operators).
    '%': [30, 'irem'],
    '<<': [30, 'shl'],
    '>>': [30, 'shr'],
    '&': [30, 'band'],
    '<-': [5, 'refuse']
  },
  // Unary `^` is the bitwise complement; `&^` lexes as `&` then `^`.
  prefix: { '-': [70, 'neg'], '+': [70, 'pos'], '!': [70, 'not'], '^': [70, 'bnot'], '&': [70, 'ref'], '*': [70, 'ref'], '<-': [70, 'refuse'], ...INC_DEC },
  assign: ['=', ':='],
  compound: [...C_COMPOUND, '&^='],
  member: ['.'],
  numSuffix: [],
  imagSuffix: ['i'],
  floatTypes: ['float64', 'float32'],
  intTypes: ['int', 'int64', 'int32', 'uint', 'uint64', 'uint32'],
  declWords: ['var', 'const'],
  typeAfterName: true,
  // Go's math.Mod truncates: its sign follows the dividend.
  conventions: { 'mod/2': 'rem' }
};

const kotlin: SyntaxSpec = {
  id: 'kotlin',
  // `a.inv()` on an Int is the bitwise complement, not an inverse.
  conventions: { '.inv/0': 'refuse' },
  genericCalls: true,
  languages: ['kotlin'],
  intQuotient: true,
  ...C_COMMENTS,
  stringDelims: ['"', "'"],
  docMarkers: ['/**'],
  // Named infix functions sit between the additive operators and the
  // comparisons, all at one level: `a and b == 0` is `(a and b) == 0`.
  infix: {
    '||': [10, 'lor'],
    '&&': [12, 'land'],
    '==': [16, 'eq'],
    '!=': [16, 'ne'],
    '===': [16, 'eq'],
    '!==': [16, 'ne'],
    '<': [17, 'lt'],
    '>': [17, 'gt'],
    '<=': [17, 'le'],
    '>=': [17, 'ge'],
    '?:': [18, 'refuse'],
    and: [20, 'band'],
    or: [20, 'bor'],
    xor: [20, 'xor'],
    shl: [20, 'shl'],
    shr: [20, 'shr'],
    ushr: [20, 'ushr'],
    '..': [22, 'refuse'],
    '..<': [22, 'refuse'],
    '+': [25, 'add'],
    '-': [25, 'sub'],
    '*': [30, 'mul'],
    '/': [30, 'div'],
    '%': [30, 'rem'],
    as: [40, 'cast']
  },
  prefix: { '-': [70, 'neg'], '+': [70, 'pos'], '!': [70, 'not'], ...INC_DEC },
  postfix: { '!!': [90, 'assert'] },
  assign: ['='],
  compound: ['+=', '-=', '*=', '/=', '%='],
  member: ['.', '::'],
  numSuffix: ['F', 'f', 'L', 'u', 'U', 'uL', 'UL'],
  floatTypes: ['toDouble', 'toFloat'],
  intTypes: ['toInt', 'toLong', 'Int', 'Long'],
  declWords: ['val', 'var', 'const', 'private', 'public', 'internal'],
  directiveLeads: ['@']
};

const swift: SyntaxSpec = {
  id: 'swift',
  strictArithmetic: true,
  genericCalls: true,
  languages: ['swift'],
  // A literal takes its type from context: `let r: Double = 7 / 2` is 3.5,
  // an unannotated `let r = 7 / 2` is the Int 3.
  contextQuotient: true,
  ...C_COMMENTS,
  stringDelims: ['"'],
  docMarkers: ['///', '/**'],
  // Shifts above multiplication; `&` with `*`; `|` and `^` with `+`.
  infix: {
    '||': [10, 'lor'],
    '&&': [12, 'land'],
    '==': [16, 'eq'],
    '!=': [16, 'ne'],
    '<': [16, 'lt'],
    '>': [16, 'gt'],
    '<=': [16, 'le'],
    '>=': [16, 'ge'],
    '??': [17, 'refuse'],
    '..<': [18, 'refuse'],
    '...': [18, 'refuse'],
    as: [19, 'cast'],
    is: [19, 'refuse'],
    '+': [25, 'add'],
    '-': [25, 'sub'],
    '|': [25, 'bor'],
    '^': [25, 'xor'],
    '&+': [25, 'wadd'],
    '&-': [25, 'wsub'],
    '*': [30, 'mul'],
    '/': [30, 'div'],
    // Declared on BinaryInteger only; floats use truncatingRemainder.
    '%': [30, 'irem'],
    '&': [30, 'band'],
    '&*': [30, 'wmul'],
    '<<': [40, 'shl'],
    '>>': [40, 'shr']
  },
  // `.pi`: an implicit member, the member itself.
  prefix: { '-': [70, 'neg'], '+': [70, 'pos'], '!': [70, 'not'], '~': [70, 'bnot'], '.': [80, 'implicit'], ...INC_DEC },
  postfix: { '!': [90, 'assert'] },
  assign: ['='],
  compound: C_COMPOUND,
  member: ['.'],
  numSuffix: [],
  floatTypes: ['Double', 'Float', 'CGFloat', 'Float32', 'Float64'],
  intTypes: ['Int', 'Int32', 'Int64'],
  unsignedTypes: ['UInt', 'UInt8', 'UInt16', 'UInt32', 'UInt64'],
  declWords: ['let', 'var', 'lazy', 'private', 'public', 'static'],
  directiveLeads: ['@', '#']
};

const scala: SyntaxSpec = {
  id: 'scala',
  parenlessCalls: true,
  lambda: '=>',
  languages: ['scala'],
  intQuotient: true,
  ...C_COMMENTS,
  stringDelims: ['"', "'"],
  docMarkers: ['/**'],
  // Precedence follows an operator's first character; an alphanumeric
  // method written infix (`a max b`) is the loosest of all.
  infix: {
    '||': [6, 'lor'],
    '|': [6, 'bor'],
    '^': [7, 'xor'],
    '&&': [8, 'land'],
    '&': [8, 'band'],
    '==': [9, 'eq'],
    '!=': [9, 'ne'],
    '<': [10, 'lt'],
    '>': [10, 'gt'],
    '<=': [10, 'le'],
    '>=': [10, 'ge'],
    '<<': [10, 'shl'],
    '>>': [10, 'shr'],
    '>>>': [10, 'ushr'],
    '+': [12, 'add'],
    '-': [12, 'sub'],
    '*': [13, 'mul'],
    '/': [13, 'div'],
    '%': [13, 'rem'],
    // `**` is not a Scala operator: a library that defines it may mean a
    // power or anything else, so a line with it is not drawn.
    '**': [13, 'refuse']
  },
  prefix: { '-': [70, 'neg'], '+': [70, 'pos'], '!': [70, 'not'], '~': [70, 'bnot'], ...INC_DEC },
  assign: ['='],
  compound: ['+=', '-=', '*=', '/=', '%='],
  member: ['.'],
  numSuffix: ['F', 'f', 'D', 'd', 'L', 'l'],
  floatTypes: ['toDouble', 'toFloat'],
  intTypes: ['toInt', 'toLong', 'Int', 'Long'],
  declWords: ['val', 'var', 'lazy', 'private', 'final'],
  infixWords: true,
  directiveLeads: ['@']
};

const dart: SyntaxSpec = {
  id: 'dart',
  terminated: true,
  genericCalls: true,
  lambda: '=>',
  languages: ['dart'],
  ...C_COMMENTS,
  stringDelims: ['"', "'"],
  docMarkers: ['///', '/**'],
  infix: {
    '??': [8, 'refuse'],
    '||': [10, 'lor'],
    '&&': [12, 'land'],
    '==': [16, 'eq'],
    '!=': [16, 'ne'],
    '<': [17, 'lt'],
    '>': [17, 'gt'],
    '<=': [17, 'le'],
    '>=': [17, 'ge'],
    is: [17, 'refuse'],
    as: [17, 'cast'],
    '|': [19, 'bor'],
    '^': [20, 'xor'],
    '&': [21, 'band'],
    '<<': [22, 'shl'],
    '>>': [22, 'shr'],
    '>>>': [22, 'ushr'],
    '+': [25, 'add'],
    '-': [25, 'sub'],
    '*': [30, 'mul'],
    '/': [30, 'div'],
    '~/': [30, 'truncdiv'],
    // Dart's `%` is Euclidean: never negative.
    '%': [30, 'emod']
  },
  prefix: { '-': [70, 'neg'], '!': [70, 'not'], '~': [70, 'bnot'], ...INC_DEC },
  postfix: { '!': [90, 'assert'] },
  assign: ['='],
  compound: [...C_COMPOUND, '~/=', '??='],
  member: ['.'],
  numSuffix: [],
  floatTypes: ['toDouble'],
  intTypes: ['toInt'],
  declWords: ['final', 'var', 'const', 'late', 'static', 'double', 'int', 'num'],
  directiveLeads: ['@']
};

const ZIG_FLOAT = ['f16', 'f32', 'f64', 'f80', 'f128', 'comptime_float', '@floatFromInt', '@floatCast', '@as'];
const zig: SyntaxSpec = {
  id: 'zig',
  terminated: true,
  languages: ['zig'],
  // Integer literals are comptime_int and `/` resolves its operands' type
  // among themselves: `7 / 2` is 3, even given to an f64. Signed operands
  // must be comptime-known and positive, so it truncates where it compiles.
  intQuotient: true,
  lineComment: ['//'],
  blockComment: [],
  stringDelims: ['"', "'"],
  docMarkers: ['///', '//!'],
  // `& ^ |` share one level above the comparisons. `**` repeats an array
  // and `++` concatenates one; the `%` and `|` forms wrap and saturate.
  infix: {
    or: [10, 'lor'],
    and: [12, 'land'],
    '==': [16, 'eq'],
    '!=': [16, 'ne'],
    '<': [16, 'lt'],
    '>': [16, 'gt'],
    '<=': [16, 'le'],
    '>=': [16, 'ge'],
    '&': [20, 'band'],
    '^': [20, 'xor'],
    '|': [20, 'bor'],
    orelse: [20, 'refuse'],
    catch: [20, 'refuse'],
    '<<': [22, 'shl'],
    '>>': [22, 'shr'],
    '+': [25, 'add'],
    '-': [25, 'sub'],
    '++': [25, 'refuse'],
    '+%': [25, 'wadd'],
    '-%': [25, 'wsub'],
    '+|': [25, 'refuse'],
    '-|': [25, 'refuse'],
    '*': [30, 'mul'],
    '/': [30, 'div'],
    '%': [30, 'rem'],
    '**': [30, 'refuse'],
    '*%': [30, 'wmul'],
    '*|': [30, 'refuse'],
    '||': [30, 'refuse']
  },
  prefix: { '-': [70, 'neg'], '!': [70, 'not'], '~': [70, 'bnot'], '&': [70, 'ref'], '-%': [70, 'refuse'], try: [70, 'refuse'] },
  assign: ['='],
  compound: ['+=', '-=', '*=', '/=', '%=', '<<=', '>>=', '&=', '|=', '^='],
  member: ['.'],
  numSuffix: [],
  identLead: '@',
  typeArgsFirst: true,
  floatTypes: ZIG_FLOAT,
  intTypes: ['@intFromFloat', 'i8', 'i16', 'i32', 'i64', 'i128', 'u8', 'u16', 'u32', 'u64', 'u128', 'usize', 'isize', 'comptime_int'],
  unsignedTypes: ['u8', 'u16', 'u32', 'u64', 'u128', 'usize'],
  declWords: ['const', 'var', 'pub', 'comptime'],
  // std.math.log(T, base, x) puts the base before the value.
  conventions: { 'log/2': 'base-first' }
};

const julia: SyntaxSpec = {
  id: 'julia',
  // An integer literal is an Int64, whose arithmetic wraps: `2^64` is 0.
  intBits: 64,
  // `x::Float64 = ...` annotates x.
  colonsAnnotate: true,
  lambda: '->',
  languages: ['julia'],
  lineComment: ['#'],
  blockComment: [['#=', '=#']],
  stringDelims: ['"'],
  blockStrings: ['"""'],
  docMarkers: ['"""'],
  infix: {
    '||': [10, 'lor'],
    '&&': [12, 'land'],
    '==': [16, 'eq'],
    '!=': [16, 'ne'],
    '≠': [16, 'ne'],
    '<': [16, 'lt'],
    '>': [16, 'gt'],
    '<=': [16, 'le'],
    '≤': [16, 'le'],
    '>=': [16, 'ge'],
    '≥': [16, 'ge'],
    '.==': [16, 'eq'],
    '.<': [16, 'lt'],
    '.>': [16, 'gt'],
    '|>': [17, 'refuse'],
    ':': [18, 'refuse'],
    '+': [25, 'add'],
    '-': [25, 'sub'],
    '.+': [25, 'add'],
    '.-': [25, 'sub'],
    '|': [25, 'bor'],
    '⊻': [25, 'xor'],
    '*': [30, 'mul'],
    '.*': [30, 'had'],
    '/': [30, 'div'],
    './': [30, 'hdiv'],
    '÷': [30, 'truncdiv'],
    // Julia's `%` is `rem`, truncated; `mod` is the floored one.
    '%': [30, 'rem'],
    '&': [30, 'band'],
    '\\': [30, 'ldiv'],
    '⋅': [30, 'dotp'],
    '×': [30, 'cross'],
    '//': [35, 'div'],
    '<<': [37, 'shl'],
    '>>': [37, 'shr'],
    '^': [60, 'pow', 'R'],
    '.^': [60, 'hpow', 'R'],
    // `++` is one operator at the level of `+` (a call to `++`), and `--`
    // is no operator at all (julia-parser.scm): neither is two signs.
    '++': [25, 'refuse'],
    '--': [25, 'refuse']
  },
  prefix: { '-': [50, 'neg'], '+': [50, 'pos'], '!': [50, 'not'], '~': [50, 'bnot'], '√': [50, 'sqrt'], '∛': [50, 'cbrt'], ...INC_DEC },
  postfix: { "'": [90, 'adjoint'] },
  assign: ['=', '.='],
  compound: ['+=', '-=', '*=', '/=', '^=', '÷=', '%=', '.+=', '.-=', '.*=', './=', '.^='],
  member: ['.'],
  numSuffix: [],
  imagSuffix: ['im'],
  // `im` is the imaginary unit itself.
  imagNames: ['im'],
  expLetters: 'f',
  // Superscript digits and the combining hat, bar, dot, double dot, tilde and arrow.
  identExtra: 'αβγδεζηθικλμνξπρσςτυφχψωΓΔΘΛΞΠΣΦΨΩ∇ℯ∂′₀₁₂₃₄₅₆₇₈₉⁰¹²³⁴⁵⁶⁷⁸⁹\u0302\u0304\u0305\u0307\u0308\u0303\u20D7',
  chainsComparisons: true,
  juxtapose: true,
  quotePostfix: true,
  ternary: 'c',
  floatTypes: ['Float64', 'Float32', 'float'],
  declWords: ['const', 'local', 'global'],
  directiveLeads: ['@'],
  // Julia's log(b, x) takes the base first; length(x) counts elements.
  // `maximum(f, xs)` is the largest f(x), not the max of f and xs.
  // `div(a, b)` truncates toward zero, as `÷` does.
  conventions: { Inf: 'constant', NaN: 'constant', 'log/2': 'base-first', 'length/1': 'generic', 'maximum/2': 'refuse', 'minimum/2': 'refuse', 'div/2': 'truncdiv' }
};

/** MATLAB and Octave share a table: Octave's extras are spellings MATLAB never uses. */
const matlab: SyntaxSpec = {
  id: 'matlab',
  roundedIntTypes: ['int8', 'int16', 'int32', 'int64', 'uint8', 'uint16', 'uint32', 'uint64'],
  languages: ['matlab'],
  lineComment: ['%', '#'],
  // `%{ ... %}` on lines of their own. Whether they nest is not documented;
  // read as nesting, a line after an inner `%}` is not drawn either way.
  blockComment: [['%{', '%}']],
  blockCommentLines: true,
  nestedComments: true,
  stringDelims: ['"'],
  docMarkers: [],
  infix: {
    '||': [10, 'lor'],
    '&&': [12, 'land'],
    '|': [13, 'lor'],
    '&': [15, 'land'],
    '==': [16, 'eq'],
    '~=': [16, 'ne'],
    '!=': [16, 'ne'],
    '<': [16, 'lt'],
    '>': [16, 'gt'],
    '<=': [16, 'le'],
    '>=': [16, 'ge'],
    ':': [18, 'refuse'],
    '+': [25, 'add'],
    '-': [25, 'sub'],
    '.+': [25, 'add'],
    '.-': [25, 'sub'],
    '*': [30, 'mul'],
    '/': [30, 'div'],
    '\\': [30, 'ldiv'],
    '.*': [30, 'had'],
    './': [30, 'hdiv'],
    '.\\': [30, 'refuse'],
    // MATLAB powers associate to the LEFT: 2^3^2 is (2^3)^2.
    '^': [60, 'pow'],
    '.^': [60, 'hpow'],
    '**': [60, 'pow']
  },
  prefix: { '-': [50, 'neg'], '+': [50, 'pos'], '~': [50, 'not'], '!': [50, 'not'] },
  // Transposes bind at the level of the powers, left to right.
  postfix: { "'": [60, 'adjoint'], ".'": [60, 'transpose'] },
  assign: ['='],
  compound: ['+=', '-=', '*=', '/=', '^='],
  member: ['.'],
  numSuffix: [],
  imagSuffix: ['i', 'j', 'I', 'J'],
  // MATLAB predefines i and j as the imaginary unit, yet programs reuse them
  // as loop variables: drawn only where the line shows a variable (an
  // assignment target or its index, a loop target), and as nothing
  // otherwise; `1i` and `1j` are the imaginary unit. `e`, `I` and `J` are
  // plain variables: MATLAB defines no such constant (Euler's number is
  // `exp(1)`).
  unclearNames: ['i', 'j'],
  indexParens: true,
  quotePostfix: true,
  conditionWords: ['if', 'elseif', 'while', 'until'],
  directiveLeads: ['@'],
  // length(x) counts elements.
  // `power(A, 2)` is `A.^2`, element-wise, not the matrix power.
  conventions: { inf: 'constant', Inf: 'constant', nan: 'constant', NaN: 'constant', 'length/1': 'generic', 'power/2': 'generic' }
};

/**
 * Octave: MATLAB's syntax, with `e` Euler's number and `I` and `J`, like `i`
 * and `j`, the imaginary unit, each drawn only as a variable the line shows.
 */
const octave: SyntaxSpec = {
  ...matlab,
  id: 'octave',
  languages: ['octave'],
  // `e` is Euler's number and `I` and `J`, like `i` and `j`, the imaginary
  // unit; all are drawn as MATLAB's `i` and `j` are.
  unclearNames: ['e', 'i', 'j', 'I', 'J'],
  blockComment: [['%{', '%}'], ['#{', '#}']]
};

const r: SyntaxSpec = {
  id: 'r',
  languages: ['r'],
  lineComment: ['#'],
  blockComment: [],
  stringDelims: ['"', "'", '`'],
  docMarkers: ["#'"],
  infix: {
    '||': [10, 'lor'],
    '|': [10, 'lor'],
    '&&': [12, 'land'],
    '&': [12, 'land'],
    '==': [16, 'eq'],
    '!=': [16, 'ne'],
    '<': [16, 'lt'],
    '>': [16, 'gt'],
    '<=': [16, 'le'],
    '>=': [16, 'ge'],
    '+': [25, 'add'],
    '-': [25, 'sub'],
    '*': [30, 'mul'],
    '/': [30, 'div'],
    '%%': [35, 'mod'],
    '%/%': [35, 'floordiv'],
    '%*%': [35, 'matmul'],
    '%in%': [35, 'refuse'],
    '%o%': [35, 'refuse'],
    '|>': [35, 'refuse'],
    ':': [40, 'refuse'],
    '^': [60, 'pow', 'R'],
    '**': [60, 'pow', 'R']
  },
  // Unary minus binds tighter than `%%` and `:` but looser than `^`; `!`
  // binds looser than a comparison: `!a == b` is `!(a == b)`.
  prefix: { '-': [45, 'neg'], '+': [45, 'pos'], '!': [14, 'not'] },
  assign: ['<-', '<<-', '='],
  storeRight: ['->', '->>'],
  compound: [],
  member: ['$', '@', '::'],
  numSuffix: ['L'],
  imagSuffix: ['i'],
  directiveLeads: [],
  // R's t(X) is the transpose and Mod(z) the complex modulus.
  // `solve(A, b)` is the linear solve A^{-1} b and `solve(A)` the inverse.
  conventions: { Inf: 'constant', NaN: 'constant', 't/1': 'transpose', 'mod/1': 'abs', 'length/1': 'generic', 'solve/1': 'inverse', 'solve/2': 'solve' }
};

const FORTRAN_OPS: Ops = {
  '.eqv.': [8, 'eq'],
  '.neqv.': [8, 'ne'],
  '.or.': [10, 'lor'],
  '.and.': [12, 'land'],
  '==': [16, 'eq'],
  '/=': [16, 'ne'],
  '<': [16, 'lt'],
  '>': [16, 'gt'],
  '<=': [16, 'le'],
  '>=': [16, 'ge'],
  '.eq.': [16, 'eq'],
  '.ne.': [16, 'ne'],
  '.lt.': [16, 'lt'],
  '.gt.': [16, 'gt'],
  '.le.': [16, 'le'],
  '.ge.': [16, 'ge'],
  '//': [18, 'refuse'],
  '+': [25, 'add'],
  '-': [25, 'sub'],
  '*': [30, 'mul'],
  '/': [30, 'div'],
  '**': [60, 'pow', 'R']
};
const fortranBase = {
  // `2 ** (-1)` is integer arithmetic: 0, not one half.
  integerPowers: true,
  // A default integer is 32 bits.
  intBits: 32,
  stringDelims: ['"', "'"],
  docMarkers: ['!>'],
  infix: FORTRAN_OPS,
  // A sign is at the level of binary `+`: `-a*b` is `-(a*b)`.
  prefix: { '-': [25, 'neg'], '+': [25, 'pos'], '.not.': [14, 'not'] } as Ops,
  assign: ['='],
  compound: [],
  member: ['%'],
  numSuffix: ['_*'],
  expLetters: 'dDqQ',
  indexParens: true,
  dottedOps: true,
  caseInsensitive: true,
  floatTypes: ['dble', 'dfloat'],
  intTypes: ['int'],
  conditionWords: ['if', 'IF', 'elseif', 'ELSEIF'],
  // Fortran's MOD truncates (sign of the dividend); MODULO is the floored
  // one. SIGN(a, b) is |a| with the sign of b. REAL(z) is a conversion or
  // the real part depending on the type of z, so it is drawn as written.
  conventions: { 'mod/2': 'rem', 'sign/2': 'copysign', 'real/1': 'generic', 'real/2': 'generic' }
};

const fortran: SyntaxSpec = {
  id: 'fortran',
  languages: ['FortranFreeForm', 'fortran', 'fortran90', 'fortran-modern'],
  intQuotient: true,
  lineComment: ['!'],
  blockComment: [],
  ...fortranBase,
  // Implicit typing holds in free form too unless the unit says IMPLICIT
  // NONE, which a line does not show: `n / 2` may truncate.
  implicitIntegers: true
};

const fortranFixed: SyntaxSpec = {
  id: 'fortran-fixed',
  languages: ['FortranFixedForm', 'fortran_fixed-form'],
  intQuotient: true,
  lineComment: ['!'],
  blockComment: [],
  ...fortranBase,
  fixedForm: true,
  // Fixed-form code leans on implicit typing: `N` is an integer and `N / 2` truncates.
  implicitIntegers: true
};

const lua: SyntaxSpec = {
  id: 'lua',
  languages: ['lua'],
  lineComment: ['--'],
  blockComment: [['--[[', ']]']],
  stringDelims: ['"', "'"],
  docMarkers: ['---'],
  infix: {
    or: [10, 'lor'],
    and: [12, 'land'],
    '==': [16, 'eq'],
    '~=': [16, 'ne'],
    '<': [16, 'lt'],
    '>': [16, 'gt'],
    '<=': [16, 'le'],
    '>=': [16, 'ge'],
    '|': [17, 'bor'],
    '~': [18, 'xor'],
    '&': [19, 'band'],
    '<<': [20, 'shl'],
    '>>': [20, 'shr'],
    '..': [22, 'refuse', 'R'],
    '+': [25, 'add'],
    '-': [25, 'sub'],
    '*': [30, 'mul'],
    '/': [30, 'div'],
    '//': [30, 'floordiv'],
    // Lua's `%` is floored.
    '%': [30, 'mod'],
    '^': [60, 'pow', 'R']
  },
  prefix: { '-': [50, 'neg'], not: [50, 'not'], '~': [50, 'bnot'], '#': [50, 'refuse'] },
  assign: ['='],
  compound: [],
  member: ['.', ':'],
  numSuffix: [],
  declWords: ['local'],
  conditionWords: ['if', 'elseif', 'while', 'until'],
  refuse: ['[[']
};

/** GLSL: C's operators and literals, plus `^^`, the logical exclusive or. */
const glsl: SyntaxSpec = {
  id: 'glsl',
  macroCalls: true,
  terminated: true,
  // GLSL leaves `%` undefined when an operand is negative.
  negativeRemUndefined: true,
  unstatedQuotient: true,
  dotIsValue: true,
  genericCalls: true,
  languages: ['glsl', 'vert', 'frag', 'comp', 'geom', 'tesc', 'tese'],
  ...C_COMMENTS,
  stringDelims: ['"'],
  docMarkers: [],
  infix: { ...C_INFIX_INT_REM, '*': [30, 'vmul'], '^^': [11, 'lxor'] },
  prefix: C_PREFIX,
  assign: ['='],
  compound: C_COMPOUND,
  member: ['.'],
  numSuffix: ['lf', 'LF', 'f', 'F', 'u', 'U'],
  floatTypes: ['float', 'double'],
  intTypes: ['int', 'uint'],
  declWords: ['const', 'highp', 'mediump', 'lowp', 'in', 'out', 'inout', 'uniform', 'precise'],
  ternary: 'c',
  directiveLeads: ['#']
};

/** HLSL: `*` on vectors and matrices is component-wise; `mul` is the matrix product. */
const hlsl: SyntaxSpec = {
  id: 'hlsl',
  // `%` is defined only where both sides are positive or both negative.
  negativeRemUndefined: true,
  macroCalls: true,
  narrowsImplicitly: true,
  terminated: true,
  unstatedQuotient: true,
  dotIsValue: true,
  genericCalls: true,
  languages: ['hlsl'],
  ...C_COMMENTS,
  stringDelims: ['"'],
  docMarkers: [],
  infix: { ...C_INFIX, '*': [30, 'had'] },
  prefix: C_PREFIX,
  assign: ['='],
  compound: C_COMPOUND,
  member: ['.', '::'],
  numSuffix: ['f', 'F', 'h', 'H', 'l', 'L', 'u', 'U'],
  floatTypes: ['float', 'half', 'double'],
  intTypes: ['int', 'uint'],
  declWords: ['const', 'static', 'uniform', 'precise', 'groupshared'],
  ternary: 'c',
  directiveLeads: ['#', '[']
};

const wgsl: SyntaxSpec = {
  id: 'wgsl',
  terminated: true,
  unstatedQuotient: true,
  dotIsValue: true,
  genericCalls: true,
  languages: ['wgsl'],
  ...C_COMMENTS,
  stringDelims: ['"'],
  docMarkers: [],
  infix: { ...C_INFIX, '*': [30, 'vmul'] },
  prefix: { ...C_PREFIX, '&': [70, 'ref'], '*': [70, 'ref'] },
  assign: ['='],
  compound: C_COMPOUND,
  member: ['.'],
  // `2i` is an i32 literal, `2u` a u32, `2h` an f16: type suffixes, never
  // the imaginary unit.
  numSuffix: ['f', 'h', 'i', 'u'],
  floatTypes: ['f32', 'f16'],
  intTypes: ['i32', 'u32'],
  declWords: ['let', 'var', 'const', 'override'],
  directiveLeads: ['@']
};

const metal: SyntaxSpec = {
  id: 'metal',
  macroCalls: true,
  narrowsImplicitly: true,
  terminated: true,
  dotIsValue: true,
  genericCalls: true,
  languages: ['metal'],
  intQuotient: true,
  ...C_COMMENTS,
  stringDelims: ['"', "'"],
  docMarkers: ['///'],
  infix: { ...C_INFIX_INT_REM, '*': [30, 'vmul'] },
  prefix: { ...C_PREFIX, '&': [70, 'ref'], '*': [70, 'ref'] },
  assign: ['='],
  compound: C_COMPOUND,
  member: ['.', '::'],
  numSuffix: ['f', 'F', 'h', 'H', 'u', 'U', 'l', 'L'],
  floatTypes: ['float', 'half', 'double'],
  intTypes: ['int', 'uint', 'short', 'ushort'],
  declWords: DECL_C,
  ternary: 'c',
  directiveLeads: ['#']
};

/**
 * Lean 4. A formula here is a declaration's statement, read by the term
 * chunk (`src/terms/`): application is juxtaposition, binders bind to the
 * end, and whether `-`, `/` and `%` truncate depends on the number type the
 * elaborator picks, which the chunk works out or refuses. The shared tables
 * above are empty; `terms` holds the spellings, with Lean's own precedences
 * (Init/Notation.lean, Mathlib's big operators and integrals).
 */
const lean: SyntaxSpec = {
  id: 'lean',
  languages: ['lean4'],
  lineComment: ['--'],
  blockComment: [['/-', '-/']],
  stringDelims: ['"'],
  docMarkers: ['/--', '/-!'],
  infix: {},
  prefix: {},
  assign: [],
  compound: [],
  member: ['.'],
  numSuffix: [],
  terms: {
    infix: {
      '+': [65, 'add', 'L'], '-': [65, 'sub', 'L'], '*': [70, 'mul', 'L'], '/': [70, 'div', 'L'], '%': [70, 'mod', 'L'],
      '^': [80, 'pow', 'R'], '•': [73, 'smul', 'R'], '∘': [90, 'comp', 'R'],
      '=': [50, 'eq', 'N'], '≠': [50, 'ne', 'N'], '<': [50, 'lt', 'N'], '>': [50, 'gt', 'N'],
      '≤': [50, 'le', 'N'], '≥': [50, 'ge', 'N'], '<=': [50, 'le', 'N'], '>=': [50, 'ge', 'N'],
      '∣': [50, 'dvd', 'N'], '∈': [50, 'mem', 'N'], '∉': [50, 'notmem', 'N'], '⊆': [50, 'subseteq', 'N'], '⊂': [50, 'subset', 'N'],
      '∧': [35, 'and', 'R'], '/\\': [35, 'and', 'R'], '∨': [30, 'or', 'R'], '\\/': [30, 'or', 'R'],
      '→': [25, 'imp', 'R'], '->': [25, 'imp', 'R'], '↔': [20, 'iff', 'N'], '<->': [20, 'iff', 'N']
    },
    prefix: { '-': [75, 'neg', 75], '¬': [1024, 'not', 40], '√': [1024, 'sqrt', 1024], '↑': [1024, 'coe', 1024] },
    postfix: { '⁻¹': [1024, 'inv'], '!': [10000, 'factorial'] },
    binders: { '∀': 'forall', '∃': 'exists', '∑': 'sum', '∏': 'prod', '∫': 'int', fun: 'fun', 'λ': 'fun' },
    delims: { '|': ['|', 'abs', 'tight'], '‖': ['‖', 'norm'], '⌊': ['⌋', 'floor'], '⌈': ['⌉', 'ceil'] },
    types: {
      'ℕ': ['N', 'nat'], Nat: ['N', 'nat'], 'ℤ': ['Z', 'int'], Int: ['Z', 'int'], 'ℚ': ['F', 'rat'], Rat: ['F', 'rat'],
      'ℝ': ['F', 'real'], Real: ['F', 'real'], 'ℂ': ['F', 'complex'], Complex: ['F', 'complex']
    },
    values: { 'π': 'pi', 'Real.pi': 'pi' },
    // Overrides: library names whose reading is fixed, [meaning, argument class, result class].
    functions: {
      'max/2': ['max', 'U', 'U'], 'min/2': ['min', 'U', 'U'], 'abs/1': ['abs', 'U', 'U'],
      'Nat.choose/2': ['binomial', 'N', 'N'], 'Nat.factorial/1': ['factorial', 'N', 'N'],
      'Nat.gcd/2': ['gcd', 'N', 'N'], 'Nat.lcm/2': ['lcm', 'N', 'N'],
      'Real.logb/2': ['generic', 'F', 'F'],
      'Finset.range/1': ['range', 'N', 'U'], 'range/1': ['range', 'N', 'U'],
      'Finset.Icc/2': ['Icc', 'U', 'U'], 'Finset.Ico/2': ['Ico', 'U', 'U']
    },
    fieldNamespaces: ['Real', 'Complex'],
    wrapping: [
      'Fin', 'ZMod', 'BitVec', 'UInt8', 'UInt16', 'UInt32', 'UInt64', 'USize', 'Int8', 'Int16', 'Int32', 'Int64', 'ISize'
    ],
    declarations: ['theorem', 'lemma', 'def', 'example', 'abbrev'],
    modifiers: ['private', 'protected', 'noncomputable', 'nonrec', 'scoped', 'local', 'unsafe', 'partial'],
    reserved: [
      'by', 'match', 'with', 'if', 'then', 'else', 'let', 'have', 'show', 'from', 'do', 'calc', 'where',
      'at', 'this', 'Type', 'Sort', 'Prop', 'open', 'in', 'using', 'suffices', 'obtain', 'return', 'mut'
    ]
  }
};

/**
 * Wolfram Language (Operator Input Forms; Input Syntax). Calls are written
 * `f[x]`, parentheses only group, and operands side by side multiply at the
 * level of `*`. `/` binds tighter than `*`, a sign looser than `.` and `^`.
 * `_` builds patterns, `*^` writes an exponent, comments nest, and strings
 * run over lines. Spellings that are not mathematics here (rules, maps,
 * applications, spans, string joins) make a line not drawn.
 */
const wolfram: SyntaxSpec = {
  id: 'wolfram',
  languages: ['wolfram'],
  lineComment: [],
  blockComment: [['(*', '*)']],
  nestedComments: true,
  stringDelims: ['"'],
  blockStrings: ['"'],
  replayFromTop: true,
  docMarkers: [],
  infix: {
    '||': [10, 'lor'],
    '&&': [12, 'land'],
    '==': [16, 'eq'],
    '!=': [16, 'ne'],
    '<': [17, 'lt'],
    '>': [17, 'gt'],
    '<=': [17, 'le'],
    '>=': [17, 'ge'],
    '+': [20, 'add'],
    '-': [20, 'sub'],
    '*': [30, 'mul'],
    '/': [35, 'div'],
    '.': [45, 'dotp'],
    '^': [60, 'pow', 'R'],
    '===': [16, 'refuse'],
    '=!=': [16, 'refuse'],
    '|': [9, 'refuse'],
    ':>': [8, 'refuse'],
    '/.': [7, 'refuse'],
    '//.': [7, 'refuse'],
    '//': [6, 'refuse'],
    '/@': [65, 'refuse'],
    '//@': [65, 'refuse'],
    '@@': [65, 'refuse'],
    '@@@': [65, 'refuse'],
    '/;': [7, 'refuse'],
    '~~': [9, 'refuse'],
    '<>': [21, 'refuse'],
    ';;': [9, 'refuse'],
    '**': [30, 'refuse'],
    '..': [9, 'refuse'],
    '&': [5, 'refuse'],
    '<<': [5, 'refuse'],
    '>>': [5, 'refuse']
  },
  // A sign binds looser than `.` and `^`, tighter than `/`.
  prefix: { '-': [50, 'neg'], '+': [50, 'pos'], '!': [11, 'not'], '++': [70, 'refuse'], '--': [70, 'refuse'] },
  postfix: { '!': [90, 'factorial'], '!!': [90, 'refuse'], '_': [90, 'refuse'], '__': [90, 'refuse'], '___': [90, 'refuse'], '++': [90, 'refuse'], '--': [90, 'refuse'] },
  assign: ['=', ':='],
  compound: ['+=', '-=', '*=', '/='],
  refuse: ['^=', '^:=', '=.', '::', '@*', '/*', '<|', '|>', '\\['],
  member: [],
  numSuffix: [],
  bracketCalls: true,
  implicitTimes: 30,
  patternBlanks: true,
  starExponent: true,
  exactNames: true,
  callTargets: true,
  chainsComparisons: true,
  imagNames: ['I'],
  statementCalls: ['If', 'Which', 'Switch', 'Do', 'For', 'While', 'Return', 'Module', 'Block', 'With', 'Print', 'Catch', 'Throw', 'Check', 'Message', 'Echo'],
  // `Log[b, x]` takes the base first; `ArcTan[x, y]` is the angle of
  // (x, y); `Length` counts; `LogGamma` is the analytic log of Gamma, not
  // ln|Gamma|; `Solve` solves equations, not a linear system.
  conventions: {
    Pi: 'constant',
    E: 'constant',
    Infinity: 'constant',
    EulerGamma: 'constant',
    'log/2': 'base-first',
    'arctan/2': 'generic',
    'length/1': 'generic',
    'loggamma/1': 'generic',
    'solve/2': 'generic'
  }
};

/**
 * SageMath: Python read through Sage's preparser, which turns `^` into a
 * power (`^^` is the exclusive or) and `f(x) = x^2` into a callable
 * expression. Implicit multiplication is off unless a script turns it on.
 */
const sage: SyntaxSpec = {
  ...python,
  id: 'sage',
  languages: ['sage', 'sagemath'],
  infix: { ...python.infix, '^': [60, 'pow', 'R'], '^^': [18, 'xor'] },
  compound: [...python.compound, '^^='],
  callTargets: true,
  // `I` and `i` are Sage's imaginary unit and `e` Euler's number, but
  // programs reuse them: drawn only where the line shows a variable, and as
  // nothing otherwise. SymPy's `sp.I` stays the imaginary unit.
  unclearNames: [...(python.unclearNames ?? []), 'e', 'i', 'I'],
  // `oo` is Sage's infinity; `euler_gamma` and `golden_ratio` its γ and φ.
  conventions: { ...python.conventions, oo: 'constant', euler_gamma: 'constant', golden_ratio: 'constant' }
};

/**
 * Stan (Reference Manual, "Expressions"): C-like, with `^` a right
 * associative power, element-wise `.*`, `./` and `.^`, `\\` left
 * division, `%/%` integer division, the postfix transpose `'` and the
 * sampling statement `y ~ normal(mu, sigma)`.
 */
const stan: SyntaxSpec = {
  id: 'stan',
  terminated: true,
  languages: ['stan', 'stanfunctions'],
  lineComment: ['//'],
  blockComment: [['/*', '*/']],
  stringDelims: ['"'],
  docMarkers: ['/**'],
  infix: {
    '~': [2, 'sim'],
    '|': [3, 'given'],
    '||': [10, 'lor'],
    '&&': [12, 'land'],
    '==': [16, 'eq'],
    '!=': [16, 'ne'],
    '<': [17, 'lt'],
    '>': [17, 'gt'],
    '<=': [17, 'le'],
    '>=': [17, 'ge'],
    '+': [20, 'add'],
    '-': [20, 'sub'],
    '*': [30, 'mul'],
    '/': [30, 'div'],
    '.*': [30, 'had'],
    './': [30, 'hdiv'],
    // Stan's `%` takes integers and truncates, as C++ does.
    '%': [30, 'irem'],
    '\\': [35, 'ldiv'],
    '%/%': [35, 'truncdiv'],
    '^': [60, 'pow', 'R'],
    '.^': [60, 'hpow', 'R']
  },
  // A sign binds looser than `^`: `-x^2` is `-(x^2)`.
  prefix: { '-': [50, 'neg'], '+': [50, 'pos'], '!': [50, 'not'] },
  postfix: { "'": [90, 'transpose'] },
  assign: ['='],
  compound: ['+=', '-=', '*=', '/=', '.*=', './='],
  member: [],
  numSuffix: [],
  imagSuffix: ['i'],
  quotePostfix: true,
  intQuotient: true,
  intTypes: ['int'],
  ternary: 'c',
  boundedTypes: ['int', 'real', 'complex', 'vector', 'row_vector', 'matrix', 'simplex', 'ordered', 'positive_ordered', 'unit_vector', 'sum_to_zero_vector', 'cov_matrix', 'corr_matrix', 'cholesky_factor_cov', 'cholesky_factor_corr', 'array'],
  directiveLeads: ['#'],
  // `inv(x)` is 1/x, element-wise; the matrix inverse is `inverse`.
  // Constants are calls of nothing: `pi()`, `e()`, `sqrt2()`.
  conventions: {
    'inv/1': 'recip',
    'pi/0': 'constant',
    'e/0': 'constant',
    'sqrt2/0': 'constant',
    'positiveinfinity/0': 'constant',
    'negativeinfinity/0': 'constant'
  }
};

/**
 * Modelica (Language Specification 3.6, chapters 2 and 3, Table 3.1). In an
 * equation section `lhs = rhs` is an equation, not an assignment; `:=`
 * assigns in an algorithm. `^` and the relations do not associate. Strings
 * run over lines, and `annotation(...)` holds documentation and layout,
 * never equations.
 */
const modelica: SyntaxSpec = {
  id: 'modelica',
  terminated: true,
  languages: ['modelica', 'optimica'],
  lineComment: ['//'],
  blockComment: [['/*', '*/']],
  stringDelims: ['"'],
  blockStrings: ['"'],
  skipCalls: ['annotation'],
  replayFromTop: true,
  docMarkers: [],
  infix: {
    ':': [8, 'refuse'],
    or: [10, 'lor'],
    and: [12, 'land'],
    '==': [16, 'eq', 'N'],
    '<>': [16, 'ne', 'N'],
    '<': [16, 'lt', 'N'],
    '>': [16, 'gt', 'N'],
    '<=': [16, 'le', 'N'],
    '>=': [16, 'ge', 'N'],
    // Element-wise operators bind looser than their plain forms.
    '.+': [19, 'add'],
    '.-': [19, 'sub'],
    '+': [20, 'add'],
    '-': [20, 'sub'],
    '.*': [30, 'had'],
    './': [30, 'hdiv'],
    '*': [31, 'mul'],
    '/': [31, 'div'],
    '^': [60, 'pow', 'N'],
    '.^': [60, 'hpow', 'N']
  },
  // A sign binds looser than `*`: `-a*b` is `-(a*b)`.
  prefix: { '-': [25, 'neg'], '+': [25, 'pos'], not: [14, 'not'] },
  assign: ['=', ':='],
  compound: [],
  member: ['.'],
  numSuffix: [],
  dotIsValue: true,
  namespaceRoots: ['Modelica'],
  equations: true,
  descriptionStrings: true,
  conditionWords: ['if', 'elseif'],
  declWords: ['parameter', 'constant', 'input', 'output', 'discrete', 'flow', 'stream', 'final', 'inner', 'outer', 'replaceable', 'redeclare', 'each'],
  // `der(x)` is the time derivative; `div` truncates; `integer` is the floor.
  conventions: { 'der/1': 'ddt', 'div/2': 'truncdiv', 'integer/1': 'floor' }
};

/** Every language, in registration order. */
export const syntaxes: SyntaxSpec[] = [
  c,
  python,
  rust,
  java,
  csharp,
  javascript,
  hpppl,
  go,
  kotlin,
  swift,
  scala,
  dart,
  zig,
  julia,
  matlab,
  octave,
  r,
  fortran,
  fortranFixed,
  lua,
  glsl,
  hlsl,
  wgsl,
  metal,
  lean,
  stan,
  modelica,
  sage,
  wolfram
];
