/**
 * The tokenizer.
 *
 * A single linear left-to-right scan over the input string. There is no
 * regular expression applied to the source text anywhere in this file, and
 * there must never be one: refusing to run a regex over attacker-influenced
 * source text is what makes the extension immune to catastrophic backtracking.
 * Every loop below advances `index` unconditionally or terminates.
 *
 * The scan is also hard-bounded twice over, once on input length and once on
 * token count, so a pathological line cannot turn into unbounded work.
 */

import { DEFAULT_LIMITS, type Dialect, Limits, Token } from './types';

/**
 * An Error for input the lexer or parser rejects. Most lines are not
 * expressions, so these are thrown and caught all the time; only the message
 * is ever read, so no stack trace is captured for them.
 */
/**
 * Why a piece of source is not drawn: a line the engine does not read, or
 * one it reads and refuses. Anything else thrown while drawing is a fault.
 */
export class SourceError extends Error {}

/** True for an error that says why a line is not drawn, not a fault. */
export const isSourceError = (e: unknown): e is SourceError => e instanceof SourceError;

/** Rethrow anything but a refusal: a fault is the caller's to report. */
export function rethrowFault(e: unknown): void {
  if (!(e instanceof SourceError)) throw e;
}

export function syntaxError(message: string): Error {
  const limit = Error.stackTraceLimit;
  Error.stackTraceLimit = 0;
  try {
    return new SourceError(message);
  } finally {
    Error.stackTraceLimit = limit;
  }
}

/** True for the ASCII decimal digits. */
export const isDigit = (ch: string): boolean => ch >= '0' && ch <= '9';

/**
 * True for characters that may begin an identifier: ASCII letters plus `_`
 * and `$`.
 */
export const isIdentStart = (ch: string): boolean =>
  (ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z') || ch === '_' || ch === '$';

/** True for characters that may continue an identifier: a start character or a digit. */
export const isIdentChar = (ch: string): boolean => isIdentStart(ch) || isDigit(ch);

/**
 * Characters that separate digit groups inside one numeric literal: `_` in
 * Rust, Java, C# and Python, `'` in C++14. They only count between digits, so
 * a trailing `_` still ends the number and a `'` still opens a char literal.
 */
export const isDigitSeparator = (ch: string): boolean => ch === '_' || ch === "'";

/**
 * Numeric type suffixes, LONGEST-FIRST.
 *
 * Order is load-bearing for the same reason {@link OPERATORS} is: `i8` is a
 * prefix of nothing but `u128` must be tried before `u1`-style fragments, and
 * `f64` must be tried before the single-letter `f`. Matching short-first would
 * leave `1.0f64` as the number `1.0` followed by the identifier `64`.
 */
export const NUMERIC_SUFFIXES: readonly string[] = [
  'isize',
  'usize',
  'i128',
  'u128',
  'f32',
  'f64',
  'i16',
  'i32',
  'i64',
  'u16',
  'u32',
  'u64',
  'i8',
  'u8',
  // C / C++ / Java / C# single- and double-letter suffixes.
  'ULL',
  'ull',
  'LL',
  'll',
  'UL',
  'ul',
  'LU',
  'lu',
  'F',
  'f',
  'L',
  'l',
  'U',
  'u',
  'D',
  'd',
  'M',
  'm'
];

/**
 * Lists bucketed by the char code of their first character, list order kept
 * inside each bucket. Only entries that start with that character can match,
 * so the first match in a bucket is the first match in the whole list.
 */
function byLead(list: readonly string[]): { ascii: (readonly string[])[]; other: readonly string[] } {
  const ascii: string[][] = [];
  for (let c = 0; c < 128; c++) ascii.push([]);
  const other: string[] = [];
  for (const item of list) {
    const c = item.charCodeAt(0);
    if (c < 128) ascii[c].push(item);
    else other.push(item);
  }
  return { ascii, other };
}

const SUFFIXES_BY_LEAD = byLead(NUMERIC_SUFFIXES);

/** Longest numeric suffix at `index`, or `''` when there is none. */
export function numericSuffixAt(input: string, index: number): string {
  const c = input.charCodeAt(index);
  // NaN (index out of range) keeps the full list, so odd indexes behave as before.
  const candidates = c < 128 ? SUFFIXES_BY_LEAD.ascii[c] : c >= 128 ? SUFFIXES_BY_LEAD.other : NUMERIC_SUFFIXES;
  for (const suffix of candidates) {
    if (!input.startsWith(suffix, index)) continue;
    // A suffix must end the literal; `1.0f64x` is an identifier collision, not
    // a suffixed number, and `2.0forward` must not lex as `2.0f` + `orward`.
    if (isIdentChar(input[index + suffix.length] ?? '')) continue;
    return suffix;
  }
  return '';
}

/** Remove `_` and `'` digit separators from a literal. */
export function stripDigitSeparators(text: string): string {
  let out = '';
  for (const ch of text) {
    if (!isDigitSeparator(ch)) out += ch;
  }
  return out;
}

/** Remove a trailing numeric type suffix, if the literal carries one. */
export function stripNumericSuffix(text: string): string {
  for (const suffix of NUMERIC_SUFFIXES) {
    if (text.length > suffix.length && text.endsWith(suffix)) {
      return text.slice(0, -suffix.length);
    }
  }
  return text;
}

/**
 * Every operator the tokenizer recognises, in LONGEST-FIRST order.
 *
 * The scanner takes the FIRST entry that prefix-matches at the cursor, so this
 * order is load-bearing: reordering it silently changes what `<<=` lexes as.
 * Any new operator must be inserted ahead of every operator that is a prefix
 * of it.
 */
export const OPERATORS: readonly string[] = [
  '<<=',
  '>>=',
  '**=',
  '//=',
  '**',
  '//',
  '<<',
  '>>',
  '<=',
  '>=',
  '==',
  '!=',
  '&&',
  '||',
  '::',
  '->',
  '+',
  '-',
  '*',
  '/',
  '%',
  '^',
  '&',
  '|',
  '~',
  '!',
  '<',
  '>',
  '=',
  '@',
  '.',
  '?',
  ':'
];

/**
 * Single characters that are always their own token, never part of an
 * operator run.
 */
export const PUNCTUATION: ReadonlySet<string> = new Set([
  '(',
  ')',
  '[',
  ']',
  '{',
  '}',
  ',',
  ';'
]);

const OPERATORS_BY_LEAD = byLead(OPERATORS);

// Character classes for ASCII, one bit each.
const C_DIGIT = 1;
const C_IDENT_START = 2;
const C_SPACE = 4;
const C_PUNCT = 8;

const CHAR_CLASS = (() => {
  const table = new Uint8Array(128);
  for (let c = 0; c < 128; c++) {
    const ch = String.fromCharCode(c);
    if (isDigit(ch)) table[c] |= C_DIGIT;
    if (isIdentStart(ch)) table[c] |= C_IDENT_START;
    if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r') table[c] |= C_SPACE;
    if (PUNCTUATION.has(ch)) table[c] |= C_PUNCT;
  }
  return table;
})();

/** Class bits of char code `c`; 0 for non-ASCII and for NaN past the end. */
const classOf = (c: number): number => (c < 128 ? CHAR_CLASS[c] : 0);

/** True when char code `c` is an ASCII digit. NaN (past the end) is not. */
const isDigitCode = (c: number): boolean => c >= 48 && c <= 57;

/**
 * Turn `input` into a flat token list terminated by a single `eof` token.
 *
 * @param identExtra additional characters the calling dialect allows inside an
 *   identifier (HP PPL's `π` and `√`, for instance). Membership is tested with
 *   `indexOf` over a string that is a dozen characters at most, which keeps
 *   this a constant-time check on the hot path and keeps the module free of
 *   regular expressions.
 * @throws on any budget violation or on a character that starts no token.
 */
/**
 * A letter outside ASCII that has case, which is what a letter of the
 * Latin, Greek, Cyrillic and Armenian alphabets is (`λ`, `é`, `ß`, `µ`).
 * `∇` is not one. Three groups have case but are not letters and are left
 * out: the combining iota subscript U+0345, the Roman numerals
 * U+2160..U+217F (`ⅰ`, `Ⅱ`) and the circled letters U+24B6..U+24E9 (`ⓘ`).
 * A letter without case is not one either: a script without case (CJK,
 * Hebrew, Arabic) and letterlike symbols such as `ℏ`, `ℓ` and `ℝ`. A line
 * using any of these renders nothing. No regular expression is applied to
 * source text.
 */
function isCasedLetter(ch: string): boolean {
  const c = ch.charCodeAt(0);
  if (c === 0x345 || (c >= 0x2160 && c <= 0x217f) || (c >= 0x24b6 && c <= 0x24e9)) return false;
  return ch.toLowerCase() !== ch.toUpperCase();
}

export function tokenize(
  input: string,
  limits: Limits = DEFAULT_LIMITS,
  identExtra = '',
  dialect?: Dialect
): Token[] {
  if (input.length > limits.maxChars) throw syntaxError('input too long');
  if (dialect) identExtra = dialect.identExtra ?? '';

  const hasExtra = identExtra.length > 0;
  // With a language's syntax, any letter outside ASCII may be part of a
  // name (C++, Java, Python, Rust, Go, Julia, ... all allow them). Whether
  // the name can be drawn is the emitter's question, not the lexer's.
  const extra = (at: number): boolean =>
    (hasExtra && identExtra.indexOf(input[at]) >= 0) || (dialect !== undefined && input.charCodeAt(at) >= 128 && isCasedLetter(input[at]));
  const opsByLead = dialect ? leadsFor(dialect) : OPERATORS_BY_LEAD;
  const lead = dialect?.identLead ?? '';
  const quotePostfix = dialect?.quotePostfix === true;
  const kindSuffix = dialect?.numSuffix.includes('_*') === true;
  const starExponent = dialect?.starExponent === true;
  const expLetters = starExponent ? '' : 'eE' + (dialect?.expLetters ?? '');
  // Where `_` builds a pattern, it is no letter and no digit separator.
  const blanks = dialect?.patternBlanks === true;
  // Digit separators: `_` and C++'s `'`, except where `'` is an operator or
  // a string (MATLAB, Julia) and in Fortran, where `_` opens a kind suffix.
  const sepQuote = !quotePostfix && !kindSuffix;
  const sepUnderscore = !kindSuffix && !blanks;

  const tokens: Token[] = [];
  const length = input.length;
  let index = 0;

  while (index < length) {
    if (tokens.length >= limits.maxTokens) throw syntaxError('token budget exceeded');

    const c = input.charCodeAt(index);
    const cls = classOf(c);

    // Whitespace: skipped, never emitted.
    if (cls & C_SPACE) {
      index++;
      continue;
    }

    if (cls & C_PUNCT) {
      tokens.push({ kind: 'punct', text: input[index], pos: index });
      index++;
      continue;
    }

    // A number starts with a digit, or with '.' immediately followed by a digit.
    if (cls & C_DIGIT || (c === 46 && isDigitCode(input.charCodeAt(index + 1)))) {
      const start = index;

      // Digits, dots, and digit-group separators. A separator only counts
      // between digits, so `1_000` is one literal while a trailing `_` ends
      // the number and a `'` after it still opens a C++ char literal.
      // Malformed literals like `1.2.3` are accepted here and dealt with (or
      // not) downstream.
      let dots = 0;
      while (index < length) {
        const d = input.charCodeAt(index);
        // With a language's syntax, a second dot ends the literal: Swift's
        // `2.0.squareRoot()` is a method on `2.0`.
        if (d === 46 && dialect && ++dots > 1) break;
        if (isDigitCode(d) || d === 46) {
          index++;
          continue;
        }
        // `_` or `'` followed by a digit
        if (((d === 95 && sepUnderscore) || (d === 39 && sepQuote)) && isDigitCode(input.charCodeAt(index + 1))) {
          index++;
          continue;
        }
        break;
      }
      // A hexadecimal, binary or octal literal (`0x10`, `0b101`, `0o17`) is
      // not read: without this, Julia's `0x10` would be 0 times a name x10.
      if (dialect && index === start + 1 && input[start] === '0' && 'xXbBoO'.includes(input[index] ?? '\0') && isIdentChar(input[index + 1] ?? '')) {
        throw syntaxError(`a radix literal at ${start}`);
      }
      // A Fortran or MATLAB `1.` followed by an operator word such as
      // `.and.` gives its dot back: `1.and.` is `1 .and.`.
      if (dialect?.dottedOps && input[index - 1] === '.' && isIdentStart(input[index] ?? '')) index--;
      // MATLAB's `1./m`, `2.^x`: the dot belongs to the element-wise operator.
      if (
        dialect &&
        input[index - 1] === '.' &&
        index < input.length &&
        dialect.operators.some((o) => o.length >= 2 && o[0] === '.' && input.startsWith(o, index - 1))
      ) {
        index--;
      }

      // Optional exponent. If what follows the letter is not a valid exponent
      // the index is restored to the letter itself, which then lexes as an
      // identifier (or a suffix).
      // Wolfram's `1.5*^-3`.
      if (starExponent && input.startsWith('*^', index)) {
        let j = index + 2;
        if (input[j] === '+' || input[j] === '-') j++;
        if (isDigitCode(input.charCodeAt(j))) {
          while (j < length && isDigitCode(input.charCodeAt(j))) j++;
          index = j;
        }
      }
      const e = input.charCodeAt(index);
      if (expLetters.indexOf(input[index] ?? '\0') >= 0 && !Number.isNaN(e)) {
        const beforeExponent = index;
        index++;
        const sign = input.charCodeAt(index);
        if (sign === 43 || sign === 45) index++;
        if (isDigitCode(input.charCodeAt(index))) {
          while (index < length && isDigitCode(input.charCodeAt(index))) index++;
        } else {
          index = beforeExponent;
        }
      }

      // Trailing type suffix, e.g. `1.0f`, `10UL`, `1.0f64`, `3usize`. Matched
      // by name and longest-first: a suffix that ends in digits means the old
      // "consume trailing fFlLuU" rule left `64` behind as a separate token.
      if (dialect) {
        index += dialectSuffixAt(input, index, dialect, kindSuffix);
      } else {
        index += numericSuffixAt(input, index).length;
      }

      tokens.push({ kind: 'num', text: input.slice(start, index), pos: start });
      continue;
    }

    // Fortran operators spelled between dots: `.and.`, `.GT.`, `.not.`;
    // `.true.` and `.false.` are names.
    if (dialect?.dottedOps && c === 46 && isIdentStart(input[index + 1] ?? '')) {
      let j = index + 1;
      while (j < length && isIdentStart(input[j])) j++;
      if (input[j] === '.') {
        const word = input.slice(index, j + 1).toLowerCase();
        if (word === '.true.' || word === '.false.') {
          tokens.push({ kind: 'ident', text: word.slice(1, -1), pos: index });
          index = j + 1;
          continue;
        }
        if (Object.prototype.hasOwnProperty.call(dialect.infix, word) || Object.prototype.hasOwnProperty.call(dialect.prefix, word)) {
          tokens.push({ kind: 'op', text: word, pos: index });
          index = j + 1;
          continue;
        }
      }
    }

    // MATLAB and Julia: `'` straight after a value is the adjoint, and `.'`
    // the transpose. Anywhere else it opens a string (below).
    if (quotePostfix && c === 39) {
      const prev = tokens[tokens.length - 1];
      const adjacent = prev !== undefined && prev.pos + prev.text.length === index;
      const afterValue =
        prev !== undefined &&
        (prev.kind === 'ident' || prev.kind === 'num' || prev.text === ')' || prev.text === ']' || prev.text === "'" || prev.text === ".'");
      if (adjacent && afterValue) {
        tokens.push({ kind: 'op', text: "'", pos: index });
        index++;
        continue;
      }
    }

    // A string literal in the language's own delimiters (or MATLAB's `'`
    // not after a value), kept whole. One with an escape, a line break or no
    // closing quote is not read.
    if (dialect && (dialect.stringDelims.includes(input[index]) || (quotePostfix && c === 39))) {
      const quote = input[index];
      let j = index + 1;
      while (j < length && input[j] !== quote) {
        if (input[j] === '\\' || input[j] === '\n') throw syntaxError(`string at ${index}`);
        j++;
      }
      if (j >= length) throw syntaxError(`unterminated string at ${index}`);
      tokens.push({ kind: 'str', text: input.slice(index, j + 1), pos: index });
      index = j + 1;
      continue;
    }

    if ((cls & C_IDENT_START && !(blanks && c === 95)) || extra(index) || (lead.length > 0 && lead.indexOf(input[index]) >= 0 && isIdentStart(input[index + 1] ?? ''))) {
      const start = index;
      index++;
      while (index < length && (classOf(input.charCodeAt(index)) & (C_IDENT_START | C_DIGIT) || extra(index)) && !(blanks && input.charCodeAt(index) === 95)) index++;
      tokens.push({ kind: 'ident', text: input.slice(start, index), pos: start });
      continue;
    }

    // Operators: first prefix match wins, which is why OPERATORS is
    // longest-first.
    let matched = '';
    for (const op of c < 128 ? opsByLead.ascii[c] : opsByLead.other) {
      if (input.startsWith(op, index)) {
        matched = op;
        break;
      }
    }
    if (matched) {
      tokens.push({ kind: 'op', text: matched, pos: index });
      index += matched.length;
      continue;
    }

    throw syntaxError(`unexpected character at ${index}`);
  }

  tokens.push({ kind: 'eof', text: '', pos: input.length });
  return tokens;
}

/** Operator lead buckets per dialect, built once. */
const dialectLeads = new WeakMap<Dialect, ReturnType<typeof byLead>>();
function leadsFor(dialect: Dialect): ReturnType<typeof byLead> {
  let leads = dialectLeads.get(dialect);
  if (!leads) {
    leads = byLead(dialect.operators);
    dialectLeads.set(dialect, leads);
  }
  return leads;
}

/**
 * Length of the numeric suffix at `index` in `dialect`, or 0. An imaginary
 * suffix or a type suffix must end the literal; a Fortran kind (`_dp`,
 * `_8`) is `_` and a name or digits.
 */
function dialectSuffixAt(input: string, index: number, dialect: Dialect, kindSuffix: boolean): number {
  if (kindSuffix && input[index] === '_' && isIdentChar(input[index + 1] ?? '')) {
    let j = index + 1;
    while (j < input.length && isIdentChar(input[j])) j++;
    return j - index;
  }
  let best = 0;
  for (const suffix of dialect.numSuffix) {
    if (suffix.length > best && input.startsWith(suffix, index) && !isIdentChar(input[index + suffix.length] ?? '')) best = suffix.length;
  }
  for (const suffix of dialect.imagSuffix ?? []) {
    if (suffix.length > best && input.startsWith(suffix, index) && !isIdentChar(input[index + suffix.length] ?? '')) best = suffix.length;
  }
  return best;
}
