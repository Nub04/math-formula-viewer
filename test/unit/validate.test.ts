/**
 * Shape checks for a syntax table read from JSON. A table that is not the
 * shape the engine reads must be refused when it is loaded, so its language
 * renders nothing, instead of being cached and throwing from the lexer on
 * every hover.
 *
 * Bundled by esbuild and run with `node --test` (see `npm run test:unit`).
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { syntaxes } from '../../src/dialects/syntax';
import { MAX_TABLE_CHARS, parseSyntax } from '../../src/dialects/validate';
import { compileGrammar } from '../../src/terms/parse';

const c = syntaxes.find((s) => s.id === 'c')!;
const json = (value: unknown) => JSON.stringify(value);
const withField = (key: string, value: unknown) => json({ ...c, [key]: value });

test('every shipped syntax passes, through a JSON round trip', () => {
  for (const spec of syntaxes) {
    assert.deepEqual(parseSyntax(json(spec), spec.id), JSON.parse(json(spec)), spec.id);
  }
});

test('a table that is not an object, or names another dialect, is refused', () => {
  for (const text of ['null', '[]', '"c"', '7', 'not json']) {
    assert.throws(() => parseSyntax(text, 'c'), text);
  }
  assert.throws(() => parseSyntax(json(c), 'python'), /python/);
});

test('a field of the wrong shape is refused', () => {
  const bad: Array<[string, unknown]> = [
    ['lineComment', 5],
    ['lineComment', ['//', 7]],
    ['lineComment', ['']],
    ['stringDelims', [null]],
    ['blockComment', [['/*']]],
    ['blockComment', [['/*', 3]]],
    ['languages', 'c'],
    ['infix', []],
    ['infix', { '+': [11] }],
    ['infix', { '+': ['11', 'add'] }],
    ['infix', { '+': [Infinity, 'add'] }],
    ['infix', { '+': [11, 'add', 'L'] }],
    ['infix', { '': [11, 'add'] }],
    ['prefix', null],
    ['postfix', { '!': 'fact' }],
    ['radixLiterals', 'yes'],
    ['ternary', 'lisp'],
    ['expLetters', 4],
    // Exponent letters go into a character class: only letters may.
    ['expLetters', 'z-a'],
    ['expLetters', '\\'],
    ['expLetters', ']'],
    ['expLetters', 'é'],
    ['noPrefixLeft', '**'],
    ['noPrefixLeft', ['**', 2]],
    ['conventions', { 'log/2': 2 }],
    ['conventions', ['log/2']],
    ['terms', 'lean'],
    ['terms', { infix: { '+': [65, { add: 1 }, 'L'] } }],
    ['terms', { infix: { '+': [65, 'add', null] } }],
    ['terms', { infix: { '+': [65, 'add', ['L', ['R']]] } }],
    ['terms', { reserved: ['by', 3] }],
    ['terms', { values: { __proto__: null, constructor: 'pi' } }]
  ];
  for (const [key, value] of bad) {
    assert.throws(() => parseSyntax(withField(key, value), 'c'), `${key}: ${json(value)}`);
  }
});

test('a missing required field or an unknown field is refused', () => {
  for (const key of ['languages', 'lineComment', 'infix', 'assign', 'member']) {
    const spec: Record<string, unknown> = { ...c };
    delete spec[key];
    assert.throws(() => parseSyntax(json(spec), 'c'), key);
  }
  assert.throws(() => parseSyntax(withField('functions', { sqrt: '\\sqrt' }), 'c'), /functions/);
});

test('an inherited name is never accepted as a table key', () => {
  // JSON.parse makes "__proto__" an own key; copied into a plain object it
  // would replace that object's prototype.
  const text = json(c).replace('"infix":{', '"infix":{"__proto__":[11,"add"],');
  assert.throws(() => parseSyntax(text, 'c'), /infix/);
  const conv = json(c).replace(/}$/, ',"conventions":{"__proto__":"rem"}}');
  assert.throws(() => parseSyntax(conv, 'c'), /conventions/);
});

test('a table is bounded before it is parsed', () => {
  const padded = json(c).replace(/}$/, `,"docMarkers":${json(Array(10).fill('x'.repeat(MAX_TABLE_CHARS / 8)))}}`);
  assert.throws(() => parseSyntax(padded, 'c'), /characters/);
  assert.throws(() => parseSyntax(withField('numSuffix', Array(1000).fill('f')), 'c'));
  assert.throws(() => parseSyntax(withField('identExtra', 'x'.repeat(1000)), 'c'));
});

test('a term grammar whose meanings the term chunk does not know is refused when it is read', () => {
  const lean = syntaxes.find((s) => s.terms)!;
  assert.doesNotThrow(() => compileGrammar(lean.terms!));
  const g = lean.terms!;
  for (const broken of [
    { ...g, infix: { ...g.infix, '+': [65, 'append', 'L'] } },
    { ...g, prefix: { ...g.prefix, '-': [75, 'neg'] } },
    { ...g, binders: { ...g.binders, '∑': 'integral' } },
    { ...g, types: { ...g.types, ℝ: ['R', 'real'] } },
    { ...g, functions: { ...g.functions, 'max/x': ['max', 'U', 'U'] } },
    { ...g, values: { ...g.values, π: 'tau' } }
  ]) {
    assert.throws(() => compileGrammar(broken as never));
  }
});
