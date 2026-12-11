/**
 * Cursor-context extraction and comment/string classification.
 *
 * Two jobs live here, and both of them run on every hover and every cursor
 * move, so both are hard-bounded:
 *
 *  1. `extractAtCursor` grows a span outward from the cursor until it has a
 *     complete call expression, never looking further than `limits.maxChars`
 *     in either direction.
 *  2. `classifyRegion` decides whether an offset is code, a comment or a
 *     string literal, by replaying a bounded window of previous lines through
 *     the same single-line scanner.
 *
 * The state carried from one line to the next is a {@link BlockState}: a
 * block comment, or a string that runs on over lines (Python's `"""`). Such
 * a string opens and closes with the same spelling, so a replay that starts
 * inside one reads every delimiter the wrong way round; it is tracked only
 * when the replay starts at the first line of the document.
 *
 * Neither function applies a regular expression to source text.
 */

import { isSymbolLetter } from './emit';
import { DEFAULT_LIMITS, type Dialect, type Extraction, type Limits, type Region } from './types';

/**
 * True for characters that may appear inside an identifier, including digits.
 *
 * This is deliberately coarser than the lexer's identifier rules: the
 * extractor only needs to know where a word ends, and `$` is accepted so
 * dialects that allow it in identifiers are not truncated mid-name.
 */
export const isWordChar = (c: string): boolean =>
  (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c === '_' || c === '$';

/** {@link isWordChar} by char code, for the statement scanners. */
const WORD_CODE = (() => {
  const table = new Uint8Array(128);
  for (let c = 0; c < 128; c++) if (isWordChar(String.fromCharCode(c))) table[c] = 1;
  return table;
})();

/** {@link isWordChar} on a char code; NaN (past either end) is not one. */
const isWordCode = (c: number): boolean => c < 128 && WORD_CODE[c] === 1;

/**
 * The characters that can start something the line scanners care about.
 *
 * `scanLine` and `splitLineComment` used to probe every marker list at every
 * character (`some`/`find` with a fresh closure each time). Almost every
 * character in a line starts nothing at all, so the scanners now look the
 * character up in these short strings first and only probe the marker lists
 * on a hit. The decisions are unchanged; only the misses got cheap.
 */
interface ScanLeads {
  /** First characters of every block-comment closer. */
  close: string;
  /** First characters of line-comment markers, block openers and string delimiters, multi-line ones included. */
  code: string;
  /** ASCII lookup of the two strings above: bit LEAD_CODE and bit LEAD_CLOSE. */
  ascii: Uint8Array;
}

const LEAD_CODE = 1;
const LEAD_CLOSE = 2;

/** True when char code `c` is in `chars`; `ascii` holds the same set under `bit`. */
function isLead(c: number, chars: string, ascii: Uint8Array, bit: number): boolean {
  return c < 128 ? (ascii[c] & bit) !== 0 : chars.indexOf(String.fromCharCode(c)) >= 0;
}

const scanLeadCache = new WeakMap<Dialect, ScanLeads>();

function scanLeads(dialect: Dialect): ScanLeads {
  let leads = scanLeadCache.get(dialect);
  if (!leads) {
    // Where comments nest, an opener inside one matters as much as a closer.
    const close = dialect.blockComment.map(([o, c]) => (c[0] ?? '') + (dialect.nestedComments ? o[0] ?? '' : '')).join('');
    const code =
      dialect.lineComment.map((m) => m[0] ?? '').join('') +
      dialect.blockComment.map(([o]) => o[0] ?? '').join('') +
      dialect.stringDelims.join('') +
      (dialect.blockStrings ?? []).map((d) => d[0] ?? '').join('') +
      (dialect.skipCalls ?? []).map((w) => w[0] ?? '').join('');
    const ascii = new Uint8Array(128);
    for (let k = 0; k < code.length; k++) {
      const c = code.charCodeAt(k);
      if (c < 128) ascii[c] |= LEAD_CODE;
    }
    for (let k = 0; k < close.length; k++) {
      const c = close.charCodeAt(k);
      if (c < 128) ascii[c] |= LEAD_CLOSE;
    }
    leads = { close, code, ascii };
    scanLeadCache.set(dialect, leads);
  }
  return leads;
}

/**
 * What is open where a line starts or ends: nothing (`false`), a block
 * comment (`true`, or its depth where comments nest), or a multi-line
 * string, named by its delimiter.
 */
export type BlockState = boolean | string | number | Skipped;

/**
 * Inside a call the language marks to skip (Modelica's `annotation(...)`):
 * how many brackets are open, and whether a comment (`true`) or a string
 * (its delimiter) is open inside them.
 */
export interface Skipped {
  skip: number;
  inner: boolean | string;
}

/**
 * One step inside a skipped call at `i`. Brackets inside its strings and
 * comments do not count, and its strings run on over lines. The state is
 * `false` once its last bracket closes.
 */
function skipStep(line: string, i: number, dialect: Dialect, state: Skipped): [number, BlockState] {
  const inner = state.inner;
  if (typeof inner === 'string') {
    if (line.charCodeAt(i) === 92) return [i + 2, state];
    return line.startsWith(inner, i) ? [i + inner.length, { skip: state.skip, inner: false }] : [i + 1, state];
  }
  if (inner) {
    const close = blockCloser(line, i, dialect);
    return close ? [i + close[1].length, { skip: state.skip, inner: false }] : [i + 1, state];
  }
  const open = blockOpener(line, i, dialect);
  if (open) return [i + open[0].length, { skip: state.skip, inner: true }];
  if (dialect.lineComment.some((m) => line.startsWith(m, i))) return [line.length, state];
  const ch = line[i];
  const quote = dialect.blockStrings?.find((d) => line.startsWith(d, i)) ?? (dialect.stringDelims.includes(ch) ? ch : undefined);
  if (quote) return [i + quote.length, { skip: state.skip, inner: quote }];
  if (ch === '(') return [i + 1, { skip: state.skip + 1, inner: false }];
  if (ch === ')') return [i + 1, state.skip > 1 ? { skip: state.skip - 1, inner: false } : false];
  return [i + 1, state];
}

/**
 * Where a call to skip starts at `i` (a word of `skipCalls`, not inside a
 * longer name, and its `(`), the index past the bracket; else -1.
 */
function skipAt(line: string, i: number, dialect: Dialect): number {
  if (!dialect.skipCalls || isWordCode(line.charCodeAt(i - 1))) return -1;
  const word = dialect.skipCalls.find((w) => line.startsWith(w, i) && !isWordCode(line.charCodeAt(i + w.length)));
  if (!word) return -1;
  let j = i + word.length;
  while (line[j] === ' ' || line[j] === '\t') j++;
  return line[j] === '(' ? j + 1 : -1;
}

/**
 * The block comment opening at `i`, if any. Where block comments take lines
 * of their own (MATLAB's `%{`), only a line holding the opener alone opens one.
 */
function blockOpener(line: string, i: number, dialect: Dialect): [string, string] | undefined {
  const open = dialect.blockComment.find(([o]) => line.startsWith(o, i));
  return open && (!dialect.blockCommentLines || line.trim() === open[0]) ? open : undefined;
}

/** The block comment closing at `i`, if any (alone on its line where {@link blockOpener} asks so). */
function blockCloser(line: string, i: number, dialect: Dialect): [string, string] | undefined {
  const close = dialect.blockComment.find(([, m]) => line.startsWith(m, i));
  return close && (!dialect.blockCommentLines || line.trim() === close[1]) ? close : undefined;
}

/** True when a state is inside a block comment, at any depth. */
const inComment = (state: BlockState): boolean => state === true || typeof state === 'number';

/**
 * One step inside a block comment at `i`: the state after a closer (one
 * level out where comments nest), after an opener where they nest (one
 * level in), or unchanged, with the index past what was read.
 */
function commentStep(line: string, i: number, dialect: Dialect, state: BlockState): [number, BlockState] {
  if (dialect.nestedComments) {
    const open = blockOpener(line, i, dialect);
    if (open) return [i + open[0].length, (state as number) + 1];
  }
  const close = blockCloser(line, i, dialect);
  if (!close) return [i + 1, state];
  const depth = typeof state === 'number' ? state - 1 : 0;
  return [i + close[1].length, depth > 0 ? depth : false];
}

/** What the single-line scanner reports back to its caller. */
export interface LineScan {
  /** The region the scan stopped in. */
  region: Region;
  /** What is still open at the point the scan stopped. */
  inBlock: BlockState;
}

/**
 * Classify the character at `column` on line `lineIndex`.
 *
 * Block comments can be opened many lines above the cursor, so up to
 * `lookback` preceding lines are replayed in full to recover the block-comment
 * state at the start of the target line; only then is the target line scanned,
 * and only as far as `column`.
 *
 * @param fromTop `lines[0]` is the first line of the document. Multi-line
 *   strings are tracked only when the replay starts there.
 */
export function classifyRegion(
  lines: string[],
  lineIndex: number,
  column: number,
  dialect: Dialect,
  lookback = 200,
  fromTop = true
): Region {
  let inBlock: BlockState = false;
  const from = Math.max(0, lineIndex - lookback);
  const strings = fromTop && from === 0;
  // Its strings share a delimiter with one-line strings, so a replay that
  // starts below the top cannot tell code from string: nothing is code.
  if (dialect.replayFromTop && !strings) return 'string';
  for (let i = from; i < lineIndex; i++) {
    inBlock = scanLine(lines[i] ?? '', (lines[i] ?? '').length, dialect, inBlock, strings).inBlock;
  }
  return scanLine(lines[lineIndex] ?? '', column, dialect, inBlock, strings).region;
}

/**
 * Scan one line from its start up to (but not including) `column`, tracking
 * block-comment and string state, and report where the scan ended up.
 *
 * Exported for tests: replaying lines through this directly is how the
 * multi-line behaviour of `classifyRegion` is checked.
 *
 * @param strings track multi-line strings; when false their delimiters are
 *   read as ordinary quotes that end with the line.
 */
export function scanLine(line: string, column: number, dialect: Dialect, inBlock: BlockState, strings = true): LineScan {
  const leads = scanLeads(dialect);
  const ascii = leads.ascii;
  const blockStrings = strings ? dialect.blockStrings : undefined;
  let i = 0;
  // Char code of the open string's delimiter, -1 when outside a string.
  let quote = -1;
  while (i < line.length) {
    if (i >= column) break;
    const c = line.charCodeAt(i);
    if (typeof inBlock === 'object') {
      [i, inBlock] = skipStep(line, i, dialect, inBlock);
      continue;
    }
    if (typeof inBlock === 'string') {
      if (c === 92) {
        // backslash
        i += 2;
        continue;
      }
      if (c === inBlock.charCodeAt(0) && line.startsWith(inBlock, i)) {
        i += inBlock.length;
        inBlock = false;
        continue;
      }
      i++;
      continue;
    }
    if (inBlock) {
      if (!isLead(c, leads.close, ascii, LEAD_CLOSE)) {
        i++;
        continue;
      }
      [i, inBlock] = commentStep(line, i, dialect, inBlock);
      continue;
    }
    if (quote >= 0) {
      if (c === 92) {
        // backslash
        i += 2;
        continue;
      }
      if (c === quote) quote = -1;
      i++;
      continue;
    }
    if (!isLead(c, leads.code, ascii, LEAD_CODE)) {
      i++;
      continue;
    }
    if (
      !blockOpener(line, i, dialect) !== undefined &&
      dialect.lineComment.some((m) => line.startsWith(m, i))
    ) {
      return { region: i >= column ? 'code' : 'comment', inBlock };
    }
    const open = blockOpener(line, i, dialect);
    if (open) {
      inBlock = dialect.nestedComments ? 1 : true;
      i += open[0].length;
      continue;
    }
    const long = blockStrings?.find((d) => line.startsWith(d, i));
    if (long) {
      inBlock = long;
      i += long.length;
      continue;
    }
    if (dialect.stringDelims.includes(line[i])) {
      quote = c;
      i++;
      continue;
    }
    const skipped = skipAt(line, i, dialect);
    if (skipped >= 0) {
      inBlock = { skip: 1, inner: false };
      i = skipped;
      continue;
    }
    i++;
  }
  // A skipped call is never drawn, even where comments are.
  if (typeof inBlock === 'string' || typeof inBlock === 'object') return { region: 'string', inBlock };
  if (inComment(inBlock)) return { region: 'comment', inBlock };
  if (quote >= 0) return { region: 'string', inBlock };
  return { region: 'code', inBlock };
}

/** A line split into its code and (first) comment halves. */
export interface LineParts {
  /**
   * The executable part of the line. Text on either side of a mid-line block
   * comment is joined with a space, so tokens separated by `a /*c*​/ b` do not
   * fuse into one.
   */
  code: string;
  /** Body of the first comment on the line, with its opening marker removed. */
  comment?: string;
  /** Offset in the original line at which `comment` starts. */
  commentAt?: number;
  /** What is still open at the end of the line. */
  endsInBlock: BlockState;
}

/**
 * Split one line into code and comment.
 *
 * Same single-pass, regex-free scan as {@link scanLine}, but it reports the
 * two halves instead of a single verdict. Rendering a whole screen of formulas
 * needs this: the code half is what gets parsed normally, and the comment half
 * is what `mathViewer.previewInComments` opts into. Both are needed on the
 * same line, since `y = a*b; // the interesting one` has a formula on each
 * side of the marker.
 *
 * A line that starts inside a multi-line string has no code half at all:
 * past the string's end there is only the tail of an expression.
 *
 * @param inBlock what is already open at the line's start
 * @param strings track multi-line strings, as in {@link scanLine}
 */
export function splitLineComment(line: string, dialect: Dialect, inBlock: BlockState, strings = true): LineParts {
  const codeParts: string[] = [];
  const blockStrings = strings ? dialect.blockStrings : undefined;
  const noCode = typeof inBlock === 'string';
  let codeFrom = inBlock ? -1 : 0;
  let comment: string | undefined;
  let commentAt: number | undefined;
  let bodyStart = inComment(inBlock) ? 0 : -1;
  // Char code of the open string's delimiter, -1 when outside a string.
  let quote = -1;
  let i = 0;
  const leads = scanLeads(dialect);
  const ascii = leads.ascii;

  while (i < line.length) {
    const c = line.charCodeAt(i);
    if (typeof inBlock === 'object') {
      [i, inBlock] = skipStep(line, i, dialect, inBlock);
      if (inBlock === false) codeFrom = i;
      continue;
    }
    if (typeof inBlock === 'string') {
      if (c === 92) {
        // backslash
        i += 2;
        continue;
      }
      if (c === inBlock.charCodeAt(0) && line.startsWith(inBlock, i)) {
        i += inBlock.length;
        inBlock = false;
        continue;
      }
      i++;
      continue;
    }
    if (inBlock) {
      if (!isLead(c, leads.close, ascii, LEAD_CLOSE)) {
        i++;
        continue;
      }
      const at = i;
      [i, inBlock] = commentStep(line, i, dialect, inBlock);
      if (inBlock === false) {
        if (comment === undefined && bodyStart >= 0) {
          comment = line.slice(bodyStart, at);
          commentAt = bodyStart;
        }
        bodyStart = -1;
        codeFrom = i;
      }
      continue;
    }
    if (quote >= 0) {
      if (c === 92) {
        // backslash
        i += 2;
        continue;
      }
      if (c === quote) quote = -1;
      i++;
      continue;
    }
    if (!isLead(c, leads.code, ascii, LEAD_CODE)) {
      i++;
      continue;
    }
    // A block opener that begins with a line marker (`#=` in Julia, `--[[`
    // in Lua) is the block comment.
    const blockFirst = blockOpener(line, i, dialect);
    const lineMarker = blockFirst ? undefined : dialect.lineComment.find((m) => line.startsWith(m, i));
    if (lineMarker) {
      if (codeFrom >= 0) codeParts.push(line.slice(codeFrom, i));
      commentAt = i + lineMarker.length;
      comment = line.slice(commentAt);
      return { code: noCode ? '' : codeParts.join(' '), comment, commentAt, endsInBlock: false };
    }
    const open = blockOpener(line, i, dialect);
    if (open) {
      if (codeFrom >= 0) codeParts.push(line.slice(codeFrom, i));
      codeFrom = -1;
      inBlock = dialect.nestedComments ? 1 : true;
      i += open[0].length;
      bodyStart = i;
      continue;
    }
    // A multi-line string stays in the code, as a one-line string does.
    const long = blockStrings?.find((d) => line.startsWith(d, i));
    if (long) {
      inBlock = long;
      i += long.length;
      continue;
    }
    if (dialect.stringDelims.includes(line[i])) {
      quote = c;
      i++;
      continue;
    }
    const skipped = skipAt(line, i, dialect);
    if (skipped >= 0) {
      if (codeFrom >= 0) codeParts.push(line.slice(codeFrom, i));
      codeFrom = -1;
      inBlock = { skip: 1, inner: false };
      i = skipped;
      continue;
    }
    i++;
  }

  if (codeFrom >= 0) codeParts.push(line.slice(codeFrom));
  if (inComment(inBlock) && comment === undefined && bodyStart >= 0) {
    comment = line.slice(bodyStart);
    commentAt = bodyStart;
  }
  return { code: noCode ? '' : codeParts.join(' '), comment, commentAt, endsInBlock: inBlock };
}

/**
 * Every statement on a line, without needing a cursor to point at one.
 *
 * {@link extractStatement} answers "which statement is the caret in", which is
 * the wrong question when the whole visible screen is being rendered at once.
 * This walks the `;`-separated segments instead and asks the same extractor
 * about each one, so `a = f(x); b = g(y);` yields both.
 *
 * For the tests only; the extension's bundle leaves it out.
 *
 * @param cap most statements to return from one line; a line with more than a
 *   handful of them is punctuation, not mathematics.
 */
export function extractLineStatements(
  line: string,
  limits: Limits = DEFAULT_LIMITS,
  cap = 4
): StatementExtraction[] {
  if (line.length > 20000) return [];
  const found: StatementExtraction[] = [];
  let from = 0;
  while (found.length < cap) {
    let i = line.indexOf(';', from);
    if (i < 0) i = line.length;
    if (i > from) {
      // The segment is already known to be [from, i). Handing it over directly
      // matters: asking extractStatement to find it again rescans the line from
      // offset 0 for every segment, which made one 20 KB line of short
      // statements cost a quarter of a second, per line, per redraw.
      const statement = statementInSegment(line, from, i, limits);
      if (statement) found.push(statement);
    }
    if (i === line.length) break;
    from = i + 1;
  }
  return found;
}

/**
 * Grow a span outward from `character` on `line` until it covers a complete
 * expression, or give up.
 *
 * Leftward the scan absorbs the identifier under the cursor and any number of
 * `.`/`::` qualification steps. Rightward it absorbs the rest of the
 * identifier and, if the next non-blank character is `(`, bracket-matches to
 * the closing parenthesis. A quote character inside the argument list, or an
 * unbalanced bracket, aborts the whole extraction: those are cases the lexer
 * has no chance with.
 */
export function extractAtCursor(line: string, character: number, limits: Limits = DEFAULT_LIMITS): Extraction | undefined {
  if (line.length > 20000) return;
  let cursor = character;
  // Hovering just past the end of an identifier should still work.
  if (!isWordChar(line[cursor] ?? '')) cursor = character - 1;
  if (!isWordChar(line[cursor] ?? '')) return;

  let start = cursor;
  const leftBound = Math.max(0, character - limits.maxChars);
  while (start > leftBound && isWordChar(line[start - 1])) start--;
  for (;;) {
    if (start > leftBound + 1 && line[start - 1] === '.' && isWordChar(line[start - 2])) {
      for (start -= 2; start > leftBound && isWordChar(line[start - 1]); ) start--;
      continue;
    }
    if (start > leftBound + 2 && line.startsWith('::', start - 2) && isWordChar(line[start - 3])) {
      for (start -= 3; start > leftBound && isWordChar(line[start - 1]); ) start--;
      continue;
    }
    break;
  }

  let end = cursor;
  const rightBound = Math.min(line.length, character + limits.maxChars);
  while (end < rightBound && isWordChar(line[end])) end++;
  let probe = end;
  while (probe < rightBound && (line[probe] === ' ' || line[probe] === '\t')) probe++;
  let isCall = false;
  if (line[probe] === '(') {
    let depth = 0;
    let scan = probe;
    for (; scan < rightBound; scan++) {
      const ch = line[scan];
      if (ch === '(' || ch === '[') depth++;
      else if (ch === ')' || ch === ']') {
        depth--;
        if (depth === 0) {
          scan++;
          break;
        }
      } else if (ch === '"' || ch === "'") return;
    }
    if (depth !== 0) return;
    end = scan;
    isCall = true;
  }

  const text = line.slice(start, end);
  if (text.length > limits.maxChars) return;
  return { text, start, end, isCall };
}

/** A whole statement's worth of expression, recovered from around the cursor. */
export interface StatementExtraction {
  /** The expression source, with any declaration and assignment removed. */
  text: string;
  /** Inclusive start offset of `text` in the line. */
  start: number;
  /** Exclusive end offset of `text` in the line. */
  end: number;
  /** Name assigned by this statement, when it was an assignment. */
  assignedTo?: string;
}

/**
 * A character of an assigned name: a word character, or one of the symbols
 * `latexIdent` can draw. HP PPL names such as `Δv` carry those, and cutting
 * the name at the symbol labelled the formula `v`.
 */
const isNameCode = (c: number): boolean => isWordCode(c) || (c >= 128 && isSymbolLetter(String.fromCharCode(c)));

/** Operator characters that make a neighbouring `=` part of a longer operator. */
const COMPOUND_LEAD = new Set(['=', '!', '<', '>', '+', '-', '*', '/', '%', '&', '|', '^']);

/** {@link COMPOUND_LEAD} by char code. */
const COMPOUND_LEAD_CODE = (() => {
  const table = new Uint8Array(128);
  for (const ch of COMPOUND_LEAD) table[ch.charCodeAt(0)] = 1;
  return table;
})();

/**
 * Offset of a type-annotation `:` in a declaration's left-hand side, or `-1`.
 *
 * Only a top-level colon counts. `::` is a path separator, not an annotation
 * (`std::vector<int> v` must keep using the trailing-identifier rule), and a
 * colon nested in `<>`, `()` or `[]` belongs to something else — a map type,
 * a lambda, a slice.
 */
function annotationColon(line: string, from: number, to: number): number {
  let depth = 0;
  for (let i = from; i < to; i++) {
    const c = line.charCodeAt(i);
    if (c === 60 || c === 40 || c === 91) depth++; // < ( [
    else if (c === 62 || c === 41 || c === 93) depth--; // > ) ]
    else if (c === 58 && depth === 0) {
      // ':'
      if (i + 1 < to && line.charCodeAt(i + 1) === 58) {
        i++; // a '::' path separator; step over both characters
        continue;
      }
      if (i > from && line.charCodeAt(i - 1) === 58) continue;
      return i;
    }
  }
  return -1;
}

/**
 * Words that, leading a statement, make its first top-level `:` the end of a
 * block header or label rather than a type annotation.
 *
 * Only words that can never begin an annotated declaration belong here.
 * `public`/`private`/`protected` are TypeScript field modifiers
 * (`private area: number = w * h`) and `default` is an ordinary Python name
 * (`default: float = a * b`), so those stay out, though in C++ and in a C
 * `switch` they can end in a label colon too. `case` is a Python name and a
 * TypeScript field name as well (`case: int = a * b`), so it opens a block
 * only with a label between it and the colon: see {@link STANDALONE_LEADS}.
 */
const BLOCK_LEADS: ReadonlySet<string> = new Set([
  'case',
  'if',
  'elif',
  'else',
  'while',
  'for',
  'with',
  'try',
  'except',
  'finally'
]);

/**
 * The {@link BLOCK_LEADS} words that open a block with nothing before the
 * colon: `else:`, `try:`, `finally:` and a bare `except:`. Every other lead
 * takes a label or a condition first (`case 1:`, `if c:`), so with the colon
 * straight after it the word is the name being annotated.
 */
const STANDALONE_LEADS: ReadonlySet<string> = new Set(['else', 'try', 'except', 'finally']);

/**
 * True when `line.slice(from, to)` starts with a {@link BLOCK_LEADS} word
 * that is not followed straight by its colon (unless it is one of the
 * {@link STANDALONE_LEADS}).
 *
 * In `case 1: y = a * b` and Python's `if c: y = a * b` the colon closes a
 * label or a header, and the statement after it is an ordinary assignment to
 * `y`. Read as an annotation, the formula was labelled `1` or `c` instead.
 */
function opensBlock(line: string, from: number, to: number): boolean {
  let s = from;
  while (s < to && (line.charCodeAt(s) === 32 || line.charCodeAt(s) === 9)) s++;
  let e = s;
  while (e < to && isWordCode(line.charCodeAt(e))) e++;
  const word = line.slice(s, e);
  if (e === s || !BLOCK_LEADS.has(word)) return false;
  let c = e;
  while (c < to && (line.charCodeAt(c) === 32 || line.charCodeAt(c) === 9)) c++;
  return line.charCodeAt(c) !== 58 || STANDALONE_LEADS.has(word);
}

/**
 * True once `line.slice(from, to)` contains something worth rendering as a
 * formula: an operator or a call. A bare identifier or a lone literal renders
 * to itself, which is just visual noise.
 */
function isInteresting(line: string, from: number, to: number): boolean {
  let sawWord = false;
  for (let i = from; i < to; i++) {
    const c = line.charCodeAt(i);
    if (c === 40) return true; // '('
    const word = isWordCode(c);
    if (!word && c !== 32 && c !== 9 && c !== 46) {
      // '.' alone is a decimal point or a qualifier, not an operator.
      if (sawWord) return true;
    }
    if (word) sawWord = true;
  }
  return false;
}

/**
 * Recover the whole expression the cursor sits in, rather than just the call
 * under it.
 *
 * `extractAtCursor` deliberately grows only as far as one complete call, so on
 * a line like `double y = a * b + sin(x) / pow(r, 2);` it can only ever produce
 * `sin(x)` or `pow(r, 2)` — hovering the interesting part of the line, the
 * formula itself, produced nothing at all. This finds the statement instead:
 * it splits the line on `;`, takes the segment containing the cursor, drops any
 * declaration and assignment prefix, and hands back the right-hand side plus
 * the name it was assigned to.
 *
 * A segment containing a quote is rejected outright: string literals are not
 * expressions, and `std::cout << "y = " << y` must not render as one.
 */
export function extractStatement(
  line: string,
  character: number,
  limits: Limits = DEFAULT_LIMITS
): StatementExtraction | undefined {
  if (line.length > 20000) return;
  if (character < 0 || character > line.length) return;

  // The segment between semicolons that contains the cursor.
  let segStart = 0;
  let segEnd = line.length;
  for (let i = 0; i < line.length; i++) {
    if (line[i] !== ';') continue;
    if (i >= character) {
      segEnd = i;
      break;
    }
    segStart = i + 1;
  }
  return statementInSegment(line, segStart, segEnd, limits);
}

/**
 * The statement in `line.slice(segStart, segEnd)`, a segment that contains no
 * top-level `;`. Shared by {@link extractStatement}, which finds the segment
 * around a cursor, and {@link extractLineStatements}, which walks them all.
 */
function statementInSegment(
  line: string,
  segStart: number,
  segEnd: number,
  limits: Limits
): StatementExtraction | undefined {
  if (segEnd - segStart > limits.maxChars) return;

  // Quotes mean a string literal; braces mean a block header, not an expression.
  for (let i = segStart; i < segEnd; i++) {
    const c = line.charCodeAt(i);
    if (c === 34 || c === 39 || c === 123 || c === 125) return; // " ' { }
  }

  // A single top-level '=' splits declaration/target from expression.
  let eq = -1;
  let depth = 0;
  for (let i = segStart; i < segEnd; i++) {
    const c = line.charCodeAt(i);
    if (c === 40 || c === 91) depth++; // ( [
    else if (c === 41 || c === 93) depth--; // ) ]
    else if (c === 61 && depth === 0) {
      // '='
      const before = i > segStart ? line.charCodeAt(i - 1) : -1;
      const after = i + 1 < segEnd ? line.charCodeAt(i + 1) : -1;
      if ((before >= 0 && before < 128 && COMPOUND_LEAD_CODE[before] === 1) || after === 61) {
        // ==, <=, >=, !=, +=, ... none of which is a plain assignment.
        eq = -1;
        break;
      }
      if (eq !== -1) return; // chained assignment; not worth guessing at
      eq = i;
    }
  }

  let assignedTo: string | undefined;
  let exprStart = segStart;
  if (eq >= 0) {
    // The assigned name is the last identifier before '=', which skips any
    // declaration keywords and type names ("double y" -> "y").
    //
    // Except when the type follows the name rather than preceding it. In
    // `let mut theirs: HashSet<Canon> = ...` the last identifier before '='
    // is the generic argument `Canon`, so the formula gets labelled with a
    // type name. A top-level ':' means annotation syntax (Rust, TypeScript,
    // Python), and the name is the last identifier before *that* instead.
    let e = opensBlock(line, segStart, eq) ? -1 : annotationColon(line, segStart, eq);
    if (e < 0) e = eq;
    // Any other character outside ASCII belongs to a name it cannot draw
    // (`café`, `λ`). That label is left off, rather than shown cut short
    // (`caf`), or taken from the word before it (`double`).
    let undrawable = false;
    while (e > segStart && !isNameCode(line.charCodeAt(e - 1))) {
      if (line.charCodeAt(e - 1) >= 128) undrawable = true;
      e--;
    }
    let s = e;
    while (s > segStart && isNameCode(line.charCodeAt(s - 1))) s--;
    if (s > segStart && line.charCodeAt(s - 1) >= 128) undrawable = true;
    if (e > s && !undrawable) assignedTo = line.slice(s, e);
    exprStart = eq + 1;
  }

  // Trim, and record where the trimmed text actually starts.
  let start = exprStart;
  while (start < segEnd && (line.charCodeAt(start) === 32 || line.charCodeAt(start) === 9)) start++;
  let end = segEnd;
  while (end > start && (line.charCodeAt(end - 1) === 32 || line.charCodeAt(end - 1) === 9)) end--;

  if (end === start) return;
  if (end - start > limits.maxChars) return;
  if (!isInteresting(line, start, end)) return;
  const text = line.slice(start, end);

  // The cursor is inside the segment by construction, and that is the right
  // bound: hovering the declared name, or even the type, should still show the
  // formula that name is being given.
  return { text, start, end, assignedTo };
}
