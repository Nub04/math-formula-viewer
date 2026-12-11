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
  extractAtCursor,
  extractLineStatements,
  extractStatement,
  scanLine,
  splitLineComment
} from '../../src/extract';
import { DEFAULT_LIMITS } from '../../src/types';

const c = dialectFor('c')!;
const python = dialectFor('python')!;

/**
 * A string stand-in that counts character reads: `line[i]`, `charCodeAt` and
 * the characters an `indexOf` passes over. Work done by the extractor is
 * almost entirely those, so this measures it without a clock.
 */
function counted(text: string): { line: string; reads: () => number } {
  let reads = 0;
  const proxy = new Proxy(new String(text), {
    get(target, key, receiver) {
      if (typeof key === 'string' && key.length > 0 && key >= '0' && key <= '9' && /^\d+$/.test(key)) reads++;
      if (key === 'charCodeAt') {
        return (i: number) => {
          reads++;
          return text.charCodeAt(i);
        };
      }
      if (key === 'indexOf') {
        return (search: string, from = 0) => {
          const at = text.indexOf(search, from);
          reads += Math.max(0, (at < 0 ? text.length : at + 1) - from);
          return at;
        };
      }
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
  // A floor too, so the count cannot pass by counting nothing.
  assert.ok(reads() >= source.length / 2, `${reads()} character reads counted; the line was not read`);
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

/** Counts `startsWith` calls on a line, the marker probes the scanners make. */
function probed(text: string): { line: string; probes: () => number } {
  let probes = 0;
  const proxy = new Proxy(new String(text), {
    get(target, key, receiver) {
      if (key === 'startsWith') probes++;
      const value = Reflect.get(target, key, receiver);
      return typeof value === 'function' ? value.bind(text) : value;
    }
  });
  return { line: proxy as unknown as string, probes: () => probes };
}

test('line scanners probe for markers only where one can start', () => {
  // A long line with no comment or string marker in it. The old scanners
  // probed every marker list at every character; this line gives them
  // nothing to probe.
  const source = 'alpha + beta - gamma + delta '.repeat(400);
  for (const dialect of [c, python]) {
    for (const inBlock of [false, true]) {
      const a = probed(source);
      scanLine(a.line, source.length, dialect, inBlock);
      const b = probed(source);
      splitLineComment(b.line, dialect, inBlock);
      assert.ok(a.probes() < 10, `scanLine: ${a.probes()} probes (${dialect.id}, inBlock ${inBlock})`);
      assert.ok(b.probes() < 10, `splitLineComment: ${b.probes()} probes (${dialect.id}, inBlock ${inBlock})`);
    }
  }
});

test('scanners classify around non-ASCII text and the ASCII edge as before', () => {
  assert.deepEqual(splitLineComment('\u00e9 = "\u00fc // x" // \u00f1', c, false), {
    code: '\u00e9 = "\u00fc // x" ',
    comment: ' \u00f1',
    commentAt: 15,
    endsInBlock: false
  });
  assert.deepEqual(splitLineComment('\u007f/\u0080/* \uD83D\uDE00 */x', c, false), {
    code: '\u007f/\u0080 x',
    comment: ' \uD83D\uDE00 ',
    commentAt: 5,
    endsInBlock: false
  });
  assert.deepEqual(scanLine('s = "a\\"b" + 1', 14, c, false), { region: 'code', inBlock: false });
  assert.deepEqual(scanLine('s = "a\\"b', 10, c, false), { region: 'string', inBlock: false });
  assert.deepEqual(scanLine('t = `x` # y', 11, python, false), { region: 'comment', inBlock: false });
});

test('scanners still find markers that start outside ASCII', () => {
  // No shipped dialect has one, but the lead lookup must not assume ASCII.
  const odd = { ...c, lineComment: ['\u00b6'], blockComment: [['\u00ab', '\u00bb']] as [string, string][], stringDelims: ['\u00a4'] };
  assert.deepEqual(splitLineComment('a \u00a4\u00b6\u00a4 \u00abb\u00bb c \u00b6 d', odd, false), {
    code: 'a \u00a4\u00b6\u00a4   c ',
    comment: ' d',
    commentAt: 13,
    endsInBlock: false
  });
  assert.deepEqual(scanLine('x \u00ab y', 5, odd, false), { region: 'comment', inBlock: true });
  assert.deepEqual(scanLine('y \u00bb z', 5, odd, true), { region: 'code', inBlock: false });
});

test('statement extraction keeps its boundaries', () => {
  const at = (line: string) => extractLineStatements(line, DEFAULT_LIMITS);
  assert.deepEqual(at('=a+b'), [{ text: 'a+b', start: 1, end: 4, assignedTo: undefined }]);
  assert.deepEqual(at('x =a+b='), []);
  assert.deepEqual(at('let v: f64 = a * b;'), [{ text: 'a * b', start: 13, end: 18, assignedTo: 'v' }]);
  assert.deepEqual(at('std::vector<int> v = a + b'), [{ text: 'a + b', start: 21, end: 26, assignedTo: 'v' }]);
  // `a = b` is a bare name, so only the other two count.
  assert.deepEqual(at('a = b; c += d; e = f(g)'), [
    { text: 'c += d', start: 7, end: 13, assignedTo: undefined },
    { text: 'f(g)', start: 19, end: 23, assignedTo: 'e' }
  ]);
  assert.deepEqual(at("y = a * 'b'"), []);
  assert.deepEqual(at('if (a) { b = c * d'), []);
  assert.deepEqual(at(' \t y = \t a\u00e9 * 2 \t'), [{ text: 'a\u00e9 * 2', start: 9, end: 15, assignedTo: 'y' }]);
  assert.deepEqual(at(';;;'), []);
});

test('splitLineComment ends in the same block state as scanLine, in every dialect', () => {
  // The visible-range sweep carries block-comment state from one line to the
  // next using splitLineComment alone, so it must agree with scanLine.
  const pieces = ['a', ' ', '*', '/', '/*', '*/', '//', '#', '"', "'", '`', '\\', '(*', '*)', 'x = 1;', '\u00e9', '"""', "'''"];
  pieces.push('annotation(', ')', '(');
  let seed = 7;
  const next = (n: number) => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return seed % n;
  };
  for (const id of ['c', 'python', 'rust', 'java', 'csharp', 'javascript', 'hpppl', 'julia', 'wolfram', 'modelica', 'stan']) {
    const dialect = dialectFor(id)!;
    for (let i = 0; i < 3000; i++) {
      let line = '';
      const length = next(14);
      for (let k = 0; k < length; k++) line += pieces[next(pieces.length)];
      for (const inBlock of [false, true, ...(dialect.blockStrings ?? [])]) {
        assert.deepEqual(
          splitLineComment(line, dialect, inBlock).endsInBlock,
          scanLine(line, line.length, dialect, inBlock).inBlock,
          `${id} ${JSON.stringify(line)} starting ${inBlock ? `inside ${inBlock}` : 'outside'} a block`
        );
      }
    }
  }
});

test('extractors refuse a line over 20000 characters', () => {
  const line = 'y = sin(x) + ' + 'a'.repeat(20000);
  assert.deepEqual(extractLineStatements(line, DEFAULT_LIMITS), []);
  assert.equal(extractStatement(line, 5, DEFAULT_LIMITS), undefined);
  assert.equal(extractAtCursor(line, 5, DEFAULT_LIMITS), undefined);
  // The same statement on a short line is found.
  assert.equal(extractStatement('y = sin(x) + a', 5, DEFAULT_LIMITS)?.text, 'sin(x) + a');
});

test('a trailing carriage return does not change the statement', () => {
  const [crlf] = extractLineStatements('double y = a * b;\r', DEFAULT_LIMITS);
  const [lf] = extractLineStatements('double y = a * b;', DEFAULT_LIMITS);
  assert.deepEqual(crlf, lf);
  assert.equal(extractLineStatements('y = a * b\r', DEFAULT_LIMITS)[0].text, 'a * b\r');
  assert.deepEqual(splitLineComment('y = a; // c\r', c, false).comment, ' c\r');
});

test('unterminated strings and comments run to the end of the line and no further', () => {
  assert.deepEqual(scanLine('x = "a * b', 10, c, false), { region: 'string', inBlock: false });
  // A string does not carry over to the next line; a block comment does.
  assert.deepEqual(scanLine('y = a * b', 9, c, false), { region: 'code', inBlock: false });
  const open = 'x = a /* ' + 'c*d '.repeat(1000);
  assert.deepEqual(scanLine(open, open.length, c, false), { region: 'comment', inBlock: true });
  assert.equal(splitLineComment(open, c, false).code, 'x = a ');
  // A quote in the statement keeps it from being parsed at all.
  assert.deepEqual(extractLineStatements('x = "a * b', DEFAULT_LIMITS), []);
});

test('a triple-quoted Python string runs on over the lines below it', () => {
  const q = '"""';
  // A line opening one ends inside it; the lines below are string, not code.
  assert.deepEqual(scanLine('s = """', 7, python, false), { region: 'string', inBlock: q });
  assert.deepEqual(scanLine('y = a ** b', 5, python, q), { region: 'string', inBlock: q });
  assert.deepEqual(splitLineComment('y = a ** b', python, q), { code: '', comment: undefined, commentAt: undefined, endsInBlock: q });
  // Only its own delimiter closes it, and an escaped one does not.
  assert.equal(scanLine("x ''' y", 7, python, q).inBlock, q);
  assert.equal(scanLine("x ''' y", 7, python, "'''").inBlock, false);
  assert.equal(scanLine('a \\""" b', 9, python, q).inBlock, q);
  // Past the closing delimiter the scan is in code again.
  assert.deepEqual(scanLine('"""  y = 1', 10, python, q), { region: 'code', inBlock: false });
  assert.deepEqual(scanLine('"""  # c', 8, python, q), { region: 'comment', inBlock: false });
  // A line that began inside the string gives no code, even past its end:
  // what follows the delimiter is only the tail of an expression.
  assert.deepEqual(splitLineComment('""" + y  # c', python, q), { code: '', comment: ' c', commentAt: 10, endsInBlock: false });
  // A string opened and closed on one line stays in the code, as before.
  assert.deepEqual(splitLineComment('y = len("""a""") + 1', python, false), {
    code: 'y = len("""a""") + 1',
    comment: undefined,
    commentAt: undefined,
    endsInBlock: false
  });
  assert.equal(splitLineComment('s = """abc', python, false).code, 's = """abc');
  assert.equal(splitLineComment('s = """abc', python, false).endsInBlock, q);
  // Not tracked when asked not to: the scan is the single-line one.
  assert.deepEqual(scanLine('s = """', 7, python, false, false), { region: 'string', inBlock: false });
  assert.equal(splitLineComment('s = """', python, false, false).endsInBlock, false);
});

test('a multi-line string is only tracked when the replay starts at the top of the file', () => {
  const doc = ['s = """', 'y = a ** b', '"""', 'z = a * b'];
  assert.equal(classifyRegion(doc, 1, 5, python), 'string');
  assert.equal(classifyRegion(doc, 3, 5, python), 'code');
  // The same delimiter opens and closes, so a replay that starts inside a
  // string reads every delimiter the wrong way round. Past the lookback the
  // lines are classified as they were before strings were tracked.
  const long = ['s = """', ...Array.from({ length: 250 }, () => 'text'), '"""', 'y = a * b'];
  assert.equal(classifyRegion(long, long.length - 1, 5, python), 'code');
  assert.equal(classifyRegion(long, 1, 2, python), 'string');
});

test('a block comment that nests closes only at its own depth', () => {
  const nest = { ...c, lineComment: [], blockComment: [['(*', '*)']] as [string, string][], nestedComments: true };
  // An inner comment's close leaves the outer one open.
  assert.deepEqual(scanLine('(* old (* inner *) y = x^2 + 1; *)', 25, nest, false), { region: 'comment', inBlock: 1 });
  assert.deepEqual(splitLineComment('(* old (* inner *) y = x^2 + 1; *) z = a', nest, false).code, '  z = a');
  assert.equal(splitLineComment('(* a (* b *) c', nest, false).endsInBlock, 1);
  assert.equal(splitLineComment('(* a (* b', nest, false).endsInBlock, 2);
  // The depth carries over lines, and only the last close ends it.
  assert.deepEqual(splitLineComment('y = a *) z = b', nest, 2), { code: '', comment: 'y = a *) z = b', commentAt: 0, endsInBlock: 1 });
  assert.deepEqual(splitLineComment('y = a *) z = b', nest, 1).code, ' z = b');
  assert.deepEqual(scanLine('*) w', 4, nest, 1), { region: 'code', inBlock: false });
  // Without the flag the first close ends the comment, as in C.
  const flat = { ...nest, nestedComments: false };
  assert.equal(splitLineComment('(* old (* inner *) y = x; *)', flat, false).code, '  y = x; *)');
  assert.deepEqual(classifyRegion(['(* a', '(* b *)', 'y = 1', '*)', 'z = 2'], 2, 2, nest), 'comment');
  assert.deepEqual(classifyRegion(['(* a', '(* b *)', 'y = 1', '*)', 'z = 2'], 4, 2, nest), 'code');
});

test('a call the language marks to skip is never code, however many lines it runs over', () => {
  const mo = { ...c, stringDelims: ['"'], blockStrings: ['"'], skipCalls: ['annotation'] };
  // On one line: the code around it stays, the call goes, brackets inside
  // its strings and comments included.
  assert.equal(splitLineComment('parameter Real k = 1 annotation(Dialog(group="a(b"));', mo, false).code, 'parameter Real k = 1  ;');
  assert.equal(splitLineComment('k = 1 annotation (x = f(a) /* ) */ // )', mo, false).code, 'k = 1 ');
  // Across lines: open brackets and an open string inside it carry over.
  const doc = ['  annotation(Documentation(info="<html>', '<pre>', 'i = Ids (e - 1)', '</pre></html>"),', '    experiment(StopTime=1.0));', 'y = a * b;'];
  const states: unknown[] = [];
  let state: Parameters<typeof scanLine>[3] = false;
  for (const line of doc) {
    const parts = splitLineComment(line, mo, state);
    states.push(parts.endsInBlock);
    assert.deepEqual(parts.endsInBlock, scanLine(line, line.length, mo, state).inBlock, line);
    if (line !== 'y = a * b;' && line !== '    experiment(StopTime=1.0));') assert.equal(parts.code.trim(), '', line);
    state = parts.endsInBlock;
  }
  assert.deepEqual(states, [{ skip: 2, inner: '"' }, { skip: 2, inner: '"' }, { skip: 2, inner: '"' }, { skip: 1, inner: false }, false, false]);
  assert.equal(splitLineComment(doc[4], mo, { skip: 1, inner: false }).code, ';');
  // Inside it is never code, even with comments shown.
  assert.equal(classifyRegion(doc, 2, 5, mo), 'string');
  assert.equal(classifyRegion(doc, 5, 5, mo), 'code');
  // Only the word itself, followed by its bracket.
  assert.equal(splitLineComment('myannotation(a) = b * c', mo, false).code, 'myannotation(a) = b * c');
  assert.equal(splitLineComment('annotation_x(a) = b * c', mo, false).code, 'annotation_x(a) = b * c');
  assert.equal(splitLineComment('annotation = b * c', mo, false).code, 'annotation = b * c');
  // Elsewhere nothing changes.
  assert.equal(splitLineComment('y = annotation(a) * b;', c, false).code, 'y = annotation(a) * b;');
});

test('a language whose strings need the whole file above is not read past the replay', () => {
  const mo = { ...c, stringDelims: ['"'], blockStrings: ['"'], replayFromTop: true };
  const doc = ['x = 1 "doc', 'i = a * b', '"', 'y = a * b'];
  assert.equal(classifyRegion(doc, 1, 5, mo), 'string');
  assert.equal(classifyRegion(doc, 3, 5, mo), 'code');
  // Past the replay the state is unknown: nothing there is code.
  const long = Array.from({ length: 300 }, () => 'y = a * b');
  assert.equal(classifyRegion(long, 299, 5, mo, 200), 'string');
  assert.equal(classifyRegion(long, 150, 5, mo, 200), 'code');
  assert.equal(classifyRegion(long, 150, 5, mo, 200, false), 'string');
  // Without the flag a far line is still classified, strings untracked.
  assert.equal(classifyRegion(long, 299, 5, { ...mo, replayFromTop: false }, 200), 'code');
});
