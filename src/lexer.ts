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

import { DEFAULT_LIMITS, Limits, Token } from './types';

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

/** Longest numeric suffix at `index`, or `''` when there is none. */
export function numericSuffixAt(input: string, index: number): string {
  for (const suffix of NUMERIC_SUFFIXES) {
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
export function tokenize(
  input: string,
  limits: Limits = DEFAULT_LIMITS,
  identExtra = ''
): Token[] {
  if (input.length > limits.maxChars) throw new Error('input too long');

  const extra = (ch: string): boolean => identExtra.length > 0 && identExtra.indexOf(ch) >= 0;
  const startsIdent = (ch: string): boolean => isIdentStart(ch) || extra(ch);
  const continuesIdent = (ch: string): boolean => isIdentChar(ch) || extra(ch);

  const tokens: Token[] = [];
  let index = 0;

  while (index < input.length) {
    if (tokens.length >= limits.maxTokens) throw new Error('token budget exceeded');

    const ch = input[index];

    // Whitespace: skipped, never emitted.
    if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r') {
      index++;
      continue;
    }

    if (PUNCTUATION.has(ch)) {
      tokens.push({ kind: 'punct', text: ch, pos: index });
      index++;
      continue;
    }

    // A number starts with a digit, or with '.' immediately followed by a digit.
    if (isDigit(ch) || (ch === '.' && isDigit(input[index + 1] ?? ''))) {
      const start = index;

      // Digits, dots, and digit-group separators. A separator only counts
      // between digits, so `1_000` is one literal while a trailing `_` ends
      // the number and a `'` after it still opens a C++ char literal.
      // Malformed literals like `1.2.3` are accepted here and dealt with (or
      // not) downstream.
      while (index < input.length) {
        const c = input[index];
        if (isDigit(c) || c === '.') {
          index++;
          continue;
        }
        if (isDigitSeparator(c) && isDigit(input[index + 1] ?? '')) {
          index++;
          continue;
        }
        break;
      }

      // Optional exponent. If what follows `e`/`E` is not a valid exponent the
      // index is restored to the 'e' itself, which then lexes as an identifier.
      if (input[index] === 'e' || input[index] === 'E') {
        const beforeExponent = index;
        index++;
        if (input[index] === '+' || input[index] === '-') index++;
        if (isDigit(input[index] ?? '')) {
          while (index < input.length && isDigit(input[index])) index++;
        } else {
          index = beforeExponent;
        }
      }

      // Trailing type suffix, e.g. `1.0f`, `10UL`, `1.0f64`, `3usize`. Matched
      // by name and longest-first: a suffix that ends in digits means the old
      // "consume trailing fFlLuU" rule left `64` behind as a separate token.
      index += numericSuffixAt(input, index).length;

      tokens.push({ kind: 'num', text: input.slice(start, index), pos: start });
      continue;
    }

    if (startsIdent(ch)) {
      const start = index;
      while (index < input.length && continuesIdent(input[index])) index++;
      tokens.push({ kind: 'ident', text: input.slice(start, index), pos: start });
      continue;
    }

    // Operators: first prefix match wins, which is why OPERATORS is
    // longest-first.
    let matched = '';
    for (const op of OPERATORS) {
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

    throw new Error(`unexpected character at ${index}`);
  }

  tokens.push({ kind: 'eof', text: '', pos: input.length });
  return tokens;
}
