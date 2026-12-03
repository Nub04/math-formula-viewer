/**
 * Extractor and line-scanner tests.
 *
 * Bundled by esbuild and run with `node --test` (see `npm run test:unit`).
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { dialectFor } from '../../src/dialects/index';
import {
  classifyRegion,
  extractLineStatements,
  extractStatement,
  scanLine,
  splitLineComment
} from '../../src/extract';
import { DEFAULT_LIMITS } from '../../src/types';

const c = dialectFor('c')!;
const python = dialectFor('python')!;

/**
 * A string stand-in that counts indexed character reads. Work done by the
 * extractor is almost entirely `line[i]`, so this measures it without a clock.
 */
function counted(text: string): { line: string; reads: () => number } {
  let reads = 0;
  const proxy = new Proxy(new String(text), {
    get(target, key, receiver) {
      if (typeof key === 'string' && key.length > 0 && key >= '0' && key <= '9' && /^\d+$/.test(key)) reads++;
      const value = Reflect.get(target, key, receiver);
      return typeof value === 'function' ? value.bind(text) : value;
    }
  });
  return { line: proxy as unknown as string, reads: () => reads };
}

test('extractLineStatements does linear work on a line of many statements', () => {
  // 9999 short statements on one line. The old walk re-scanned the line from
  // offset 0 for every segment: about 50 million reads, 0.25 s per line.
  const source = 'a;'.repeat(9999);
  const { line, reads } = counted(source);
  const found = extractLineStatements(line, DEFAULT_LIMITS);
  assert.deepEqual(found, []);
  assert.ok(reads() < 10 * source.length, `${reads()} character reads for ${source.length} characters`);
});

test('extractLineStatements agrees with extractStatement segment by segment', () => {
  const lines = [
    'double y = a * b + sin(x) / pow(r, 2);',
    'a = f(x); b = g(y) + 1; c = 2*z;',
    'x = 1; y = x + 1; ; ; z = (a+b)*c; w = q / 2; v = 7 * 8;',
    'for (int i = 0; i < n; i++) {',
    'std::cout << "y = " << y;',
    '   ;;  ; k = a % b ;'
  ];
  for (const line of lines) {
    const expected = [];
    let from = 0;
    for (let i = 0; i <= line.length && expected.length < 4; i++) {
      if (i !== line.length && line[i] !== ';') continue;
      if (i > from) {
        const s = extractStatement(line, from, DEFAULT_LIMITS);
        if (s) expected.push(s);
      }
      from = i + 1;
    }
    assert.deepEqual(extractLineStatements(line, DEFAULT_LIMITS), expected, line);
  }
});

test('extractLineStatements still caps statements per line', () => {
  const line = 'a = b + 1; '.repeat(10);
  assert.equal(extractLineStatements(line, DEFAULT_LIMITS).length, 4);
  assert.equal(extractLineStatements(line, DEFAULT_LIMITS, 2).length, 2);
});

test('scanLine classifies code, comments and strings as before', () => {
  assert.deepEqual(scanLine('y = a * b; // note', 18, c, false), { region: 'comment', inBlock: false });
  assert.deepEqual(scanLine('y = a * b; // note', 3, c, false), { region: 'code', inBlock: false });
  assert.deepEqual(scanLine('s = "a // b";', 8, c, false), { region: 'string', inBlock: false });
  assert.deepEqual(scanLine('s = "a \\" // b";', 12, c, false), { region: 'string', inBlock: false });
  assert.deepEqual(scanLine('x /* open', 9, c, false), { region: 'comment', inBlock: true });
  assert.deepEqual(scanLine('still */ y = 1', 14, c, true), { region: 'code', inBlock: false });
  assert.deepEqual(scanLine('still inside', 12, c, true), { region: 'comment', inBlock: true });
  assert.deepEqual(scanLine('y = x # c', 9, python, false), { region: 'comment', inBlock: false });
  assert.deepEqual(scanLine('', 0, c, true), { region: 'comment', inBlock: true });
});

test('splitLineComment splits code and comment as before', () => {
  assert.deepEqual(splitLineComment('y = a*b; // z = c*d', c, false), {
    code: 'y = a*b; ',
    comment: ' z = c*d',
    commentAt: 11,
    endsInBlock: false
  });
  assert.deepEqual(splitLineComment('a /*c*/ b', c, false), {
    code: 'a   b',
    comment: 'c',
    commentAt: 4,
    endsInBlock: false
  });
  assert.deepEqual(splitLineComment('rest */ y = 2', c, true), {
    code: ' y = 2',
    comment: 'rest ',
    commentAt: 0,
    endsInBlock: false
  });
  assert.deepEqual(splitLineComment('s = "//"; t = 1', c, false), {
    code: 's = "//"; t = 1',
    comment: undefined,
    commentAt: undefined,
    endsInBlock: false
  });
});

test('line scanners handle a 5 MB line in one pass', () => {
  const huge = 'x'.repeat(5_000_000) + '// tail';
  const parts = splitLineComment(huge, c, false);
  assert.equal(parts.comment, ' tail');
  assert.equal(scanLine(huge, huge.length, c, false).region, 'comment');
});

test('python: lines inside a multi-line docstring are not code', () => {
  const lines = ['def f(a, b, c):', '    """Return the scaled sum.', '', '    y = a*b + c', '    """', '    y = a*b + c'];
  const region = (line: number, column: number) => classifyRegion(lines, line, column, python);
  assert.equal(region(3, 10), 'comment');
  assert.equal(region(5, 10), 'code');
  const single = ["x = '''", 'z = p*q', "'''", 'w = p*q'];
  assert.equal(classifyRegion(single, 1, 4, python), 'comment');
  assert.equal(classifyRegion(single, 3, 4, python), 'code');
});

test('python: one-line triple-quoted strings and ordinary strings are unchanged', () => {
  assert.deepEqual(splitLineComment('s = """doc""" + t', python, false), {
    code: 's =   + t',
    comment: 'doc',
    commentAt: 7,
    endsInBlock: false
  });
  // As in C, a trailing line comment becomes the line's comment half.
  assert.equal(splitLineComment('s = """doc""" + t  # note', python, false).comment, ' note');
  assert.equal(scanLine('s = "a" + \'b\'; y = 1', 20, python, false).region, 'code');
  assert.equal(scanLine('s = """', 7, python, false).inBlock, true);
  assert.equal(scanLine('t = ""', 6, python, false).inBlock, false);
  assert.equal(scanLine('u = "\'\'\'"', 9, python, false).inBlock, false);
});
