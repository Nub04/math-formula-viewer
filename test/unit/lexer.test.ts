/**
 * Lexer boundary tests for the char-class and first-character tables.
 *
 * Bundled by esbuild and run with `node --test` (see `npm run test:unit`).
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { dialectFor } from '../../src/dialects/index';
import { NUMERIC_SUFFIXES, OPERATORS, numericSuffixAt, tokenize } from '../../src/lexer';
import { Parser } from '../../src/parser';
import { DEFAULT_LIMITS } from '../../src/types';

const lex = (input: string, extra = ''): string =>
  tokenize(input, undefined, extra)
    .map((t) => `${t.kind}:${t.text}@${t.pos}`)
    .join(' ');

test('numbers end exactly where they did', () => {
  const cases: [string, string][] = [
    ['1_', 'num:1@0 ident:_@1 eof:@2'],
    ['1_000', 'num:1_000@0 eof:@5'],
    ["1'000", "num:1'000@0 eof:@5"],
    ['1e+', 'num:1@0 ident:e@1 op:+@2 eof:@3'],
    ['1e5', 'num:1e5@0 eof:@3'],
    ['1E-3f', 'num:1E-3f@0 eof:@5'],
    ['.5', 'num:.5@0 eof:@2'],
    ['1.', 'num:1.@0 eof:@2'],
    ['2.0forward', 'num:2.0@0 ident:forward@3 eof:@10'],
    ['1.0f64x', 'num:1.0@0 ident:f64x@3 eof:@7'],
    ['1.0f64', 'num:1.0f64@0 eof:@6'],
    ['3usize', 'num:3usize@0 eof:@6'],
    ['10ULL', 'num:10ULL@0 eof:@5'],
    ['0xFF', 'num:0@0 ident:xFF@1 eof:@4']
  ];
  for (const [input, expected] of cases) assert.equal(lex(input), expected, input);
});

test('every numeric suffix is still found, at the end of input too', () => {
  for (const suffix of NUMERIC_SUFFIXES) {
    assert.equal(numericSuffixAt(`1${suffix}`, 1), suffix, suffix);
    assert.equal(lex(`1${suffix}`), `num:1${suffix}@0 eof:@${1 + suffix.length}`, suffix);
  }
  assert.equal(numericSuffixAt('1', 1), '');
  assert.equal(numericSuffixAt('1', 5), '');
});

test('every operator lexes as itself, longest first', () => {
  for (const op of OPERATORS) {
    assert.equal(lex(`a${op}b`), `ident:a@0 op:${op}@1 ident:b@${1 + op.length} eof:@${2 + op.length}`, op);
  }
  assert.equal(lex('a<<=b'), 'ident:a@0 op:<<=@1 ident:b@4 eof:@5');
});

test('characters outside ASCII and at the ASCII edge are rejected as before', () => {
  for (const [input, at] of [['a\u007f', 1], ['a\u0080', 1], ['é', 0], ['x😀', 1], ["1'", 1]] as const) {
    assert.throws(() => tokenize(input), { message: `unexpected character at ${at}` }, JSON.stringify(input));
  }
  assert.equal(lex(' \t\r\n'), 'eof:@4');
  assert.equal(lex('$a_1'), 'ident:$a_1@0 eof:@4');
});

test('dialect identifier extras still start and continue identifiers', () => {
  const extra = dialectFor('hpppl')!.identExtra ?? '';
  assert.equal(lex('π*r', extra), 'ident:π@0 op:*@1 ident:r@2 eof:@3');
  assert.equal(lex('2θ', extra), 'num:2@0 ident:θ@1 eof:@2');
});

test('parse failures still throw Errors with the same messages', () => {
  const c = dialectFor('c')!;
  assert.throws(() => Parser.parse('a b', c), (err: unknown) => err instanceof Error && err.message === 'trailing input at 2');
  assert.throws(() => Parser.parse('(a', c), { message: 'unbalanced parenthesis' });
  assert.throws(() => tokenize('a'.repeat(401)), { message: 'input too long' });
  // The stack trace limit is restored after a parse error.
  const limit = Error.stackTraceLimit;
  assert.throws(() => Parser.parse('a b', c));
  assert.equal(Error.stackTraceLimit, limit);
});

test('the parser budgets hold on hostile input', () => {
  const c = dialectFor('c')!;
  const wide = { ...DEFAULT_LIMITS, maxChars: 2000 };
  // Depth: 23 groups parse, 24 do not.
  assert.doesNotThrow(() => Parser.parse('('.repeat(23) + 'x' + ')'.repeat(23), c));
  assert.throws(() => Parser.parse('('.repeat(24) + 'x' + ')'.repeat(24), c), { message: 'nesting too deep' });
  assert.throws(() => Parser.parse('sqrt('.repeat(30) + 'x' + ')'.repeat(30), c), { message: 'nesting too deep' });
  assert.throws(() => Parser.parse('('.repeat(150) + 'x', c), { message: 'nesting too deep' });
  // Tokens: the cap holds even when the character budget is raised.
  assert.throws(() => Parser.parse('a+'.repeat(300) + 'b', c, wide), { message: 'token budget exceeded' });
  // A prefix chain is bounded by the token budget rather than the depth cap,
  // and the longest one that fits still parses without exhausting the stack.
  // The signs are spaced: `--` is C's decrement.
  assert.doesNotThrow(() => Parser.parse('- '.repeat(399) + 'x', c, wide));
  assert.throws(() => Parser.parse('- '.repeat(400) + 'x', c, wide), { message: 'token budget exceeded' });
});

test('a letter outside ASCII is part of a name when it has case, and is found without a regex', () => {
  const c = dialectFor('c')!;
  const kinds = (input: string) => tokenize(input, undefined, '', c).map((t) => `${t.kind}:${t.text}`).join(' ');
  assert.equal(kinds('λ + é + ß + µ + ϕ'), 'ident:λ op:+ ident:é op:+ ident:ß op:+ ident:µ op:+ ident:ϕ eof:');
  assert.equal(kinds('Ωx2'), 'ident:Ωx2 eof:');
  // Symbols are not letters, and a letter without case (CJK, Hebrew) is not
  // read as part of a name: such a line renders nothing rather than guessing.
  for (const input of ['∇x', 'x∇', '变量 + 1', 'א + 1']) {
    assert.throws(() => tokenize(input, undefined, '', c), input);
  }
});

test('a character with case that is not a letter is not part of a name', () => {
  const c = dialectFor('c')!;
  // Roman numerals and circled letters have case but are not letters, nor is
  // the combining iota subscript: a line using one renders nothing.
  for (const input of ['\u2170 + 1', '\u2161 + 1', 'x\u2170', '\u24d8 + 1', '\u24b6 + 1', 'a\u0345']) {
    assert.throws(() => tokenize(input, undefined, '', c), input);
  }
  // Every character outside ASCII that the lexer reads as part of a name is
  // a Unicode letter. The regex is the test's yardstick, not the lexer's.
  const letter = /^\p{L}$/u;
  for (let code = 128; code < 0x10000; code++) {
    const ch = String.fromCharCode(code);
    let toks;
    try {
      toks = tokenize('x' + ch, undefined, '', c);
    } catch {
      continue;
    }
    if (toks.length === 2 && toks[0].text === 'x' + ch) assert.ok(letter.test(ch), `U+${code.toString(16)} read as a name character`);
  }
});
