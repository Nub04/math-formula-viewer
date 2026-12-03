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
 * Neither function applies a regular expression to source text.
 */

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
  /** First characters of line-comment markers, block openers and string delimiters. */
  code: string;
}

const scanLeadCache = new WeakMap<Dialect, ScanLeads>();

function scanLeads(dialect: Dialect): ScanLeads {
  let leads = scanLeadCache.get(dialect);
  if (!leads) {
    leads = {
      close: dialect.blockComment.map(([, c]) => c[0] ?? '').join(''),
      code:
        dialect.lineComment.map((m) => m[0] ?? '').join('') +
        dialect.blockComment.map(([o]) => o[0] ?? '').join('') +
        dialect.stringDelims.join('')
    };
    scanLeadCache.set(dialect, leads);
  }
  return leads;
}

/** What the single-line scanner reports back to its caller. */
export interface LineScan {
  /** The region the scan stopped in. */
  region: Region;
  /** Whether a block comment is still open at the point the scan stopped. */
  inBlock: boolean;
}

/**
 * Classify the character at `column` on line `lineIndex`.
 *
 * Block comments can be opened many lines above the cursor, so up to
 * `lookback` preceding lines are replayed in full to recover the block-comment
 * state at the start of the target line; only then is the target line scanned,
 * and only as far as `column`.
 */
export function classifyRegion(
  lines: string[],
  lineIndex: number,
  column: number,
  dialect: Dialect,
  lookback = 200
): Region {
  let inBlock = false;
  const from = Math.max(0, lineIndex - lookback);
  for (let i = from; i < lineIndex; i++) {
    inBlock = scanLine(lines[i] ?? '', (lines[i] ?? '').length, dialect, inBlock).inBlock;
  }
  return scanLine(lines[lineIndex] ?? '', column, dialect, inBlock).region;
}

/**
 * Scan one line from its start up to (but not including) `column`, tracking
 * block-comment and string state, and report where the scan ended up.
 *
 * Exported for tests: replaying lines through this directly is how the
 * multi-line behaviour of `classifyRegion` is checked.
 */
export function scanLine(line: string, column: number, dialect: Dialect, inBlock: boolean): LineScan {
  const leads = scanLeads(dialect);
  let i = 0;
  let quote = '';
  while (i < line.length) {
    const ch = line[i];
    if (i >= column) break;
    if (inBlock) {
      if (leads.close.indexOf(ch) < 0) {
        i++;
        continue;
      }
      const close = dialect.blockComment.find(([, c]) => line.startsWith(c, i));
      if (close) {
        inBlock = false;
        i += close[1].length;
        continue;
      }
      i++;
      continue;
    }
    if (quote) {
      if (ch === '\\') {
        i += 2;
        continue;
      }
      if (ch === quote) quote = '';
      i++;
      continue;
    }
    if (leads.code.indexOf(ch) < 0) {
      i++;
      continue;
    }
    if (dialect.lineComment.some((m) => line.startsWith(m, i))) {
      return { region: i >= column ? 'code' : 'comment', inBlock };
    }
    const open = dialect.blockComment.find(([o]) => line.startsWith(o, i));
    if (open) {
      inBlock = true;
      i += open[0].length;
      continue;
    }
    if (dialect.stringDelims.includes(ch)) {
      quote = ch;
      i++;
      continue;
    }
    i++;
  }
  if (inBlock) return { region: 'comment', inBlock };
  if (quote) return { region: 'string', inBlock };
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
  /** Whether a block comment is still open at the end of the line. */
  endsInBlock: boolean;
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
 * @param inBlock whether a block comment is already open at the line's start
 */
export function splitLineComment(line: string, dialect: Dialect, inBlock: boolean): LineParts {
  const codeParts: string[] = [];
  let codeFrom = inBlock ? -1 : 0;
  let comment: string | undefined;
  let commentAt: number | undefined;
  let bodyStart = inBlock ? 0 : -1;
  let quote = '';
  let i = 0;
  const leads = scanLeads(dialect);

  while (i < line.length) {
    const ch = line[i];
    if (inBlock) {
      if (leads.close.indexOf(ch) < 0) {
        i++;
        continue;
      }
      const close = dialect.blockComment.find(([, c]) => line.startsWith(c, i));
      if (close) {
        if (comment === undefined && bodyStart >= 0) {
          comment = line.slice(bodyStart, i);
          commentAt = bodyStart;
        }
        inBlock = false;
        bodyStart = -1;
        i += close[1].length;
        codeFrom = i;
        continue;
      }
      i++;
      continue;
    }
    if (quote) {
      if (ch === '\\') {
        i += 2;
        continue;
      }
      if (ch === quote) quote = '';
      i++;
      continue;
    }
    if (leads.code.indexOf(ch) < 0) {
      i++;
      continue;
    }
    const lineMarker = dialect.lineComment.find((m) => line.startsWith(m, i));
    if (lineMarker) {
      if (codeFrom >= 0) codeParts.push(line.slice(codeFrom, i));
      commentAt = i + lineMarker.length;
      comment = line.slice(commentAt);
      return { code: codeParts.join(' '), comment, commentAt, endsInBlock: false };
    }
    const open = dialect.blockComment.find(([o]) => line.startsWith(o, i));
    if (open) {
      if (codeFrom >= 0) codeParts.push(line.slice(codeFrom, i));
      codeFrom = -1;
      inBlock = true;
      i += open[0].length;
      bodyStart = i;
      continue;
    }
    if (dialect.stringDelims.includes(ch)) {
      quote = ch;
      i++;
      continue;
    }
    i++;
  }

  if (codeFrom >= 0) codeParts.push(line.slice(codeFrom));
  if (inBlock && comment === undefined && bodyStart >= 0) {
    comment = line.slice(bodyStart);
    commentAt = bodyStart;
  }
  return { code: codeParts.join(' '), comment, commentAt, endsInBlock: inBlock };
}

/**
 * Every statement on a line, without needing a cursor to point at one.
 *
 * {@link extractStatement} answers "which statement is the caret in", which is
 * the wrong question when the whole visible screen is being rendered at once.
 * This walks the `;`-separated segments instead and asks the same extractor
 * about each one, so `a = f(x); b = g(y);` yields both.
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
  for (let i = 0; i <= line.length && found.length < cap; i++) {
    if (i !== line.length && line[i] !== ';') continue;
    if (i > from) {
      // The segment is already known to be [from, i). Handing it over directly
      // matters: asking extractStatement to find it again rescans the line from
      // offset 0 for every segment, which made one 20 KB line of short
      // statements cost a quarter of a second, per line, per redraw.
      const statement = statementInSegment(line, from, i, limits);
      if (statement) found.push(statement);
    }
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

/** Operator characters that make a neighbouring `=` part of a longer operator. */
const COMPOUND_LEAD = new Set(['=', '!', '<', '>', '+', '-', '*', '/', '%', '&', '|', '^']);

/**
 * Offset of a type-annotation `:` in a declaration's left-hand side, or `-1`.
 *
 * Only a top-level colon counts. `::` is a path separator, not an annotation
 * (`std::vector<int> v` must keep using the trailing-identifier rule), and a
 * colon nested in `<>`, `()` or `[]` belongs to something else — a map type,
 * a lambda, a slice.
 */
function annotationColon(lhs: string): number {
  let depth = 0;
  for (let i = 0; i < lhs.length; i++) {
    const ch = lhs[i];
    if (ch === '<' || ch === '(' || ch === '[') depth++;
    else if (ch === '>' || ch === ')' || ch === ']') depth--;
    else if (ch === ':' && depth === 0) {
      if (lhs[i + 1] === ':') {
        i++; // a '::' path separator; step over both characters
        continue;
      }
      if (lhs[i - 1] === ':') continue;
      return i;
    }
  }
  return -1;
}

/**
 * True once `text` contains something worth rendering as a formula: an
 * operator or a call. A bare identifier or a lone literal renders to itself,
 * which is just visual noise.
 */
function isInteresting(text: string): boolean {
  let sawWord = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '(') return true;
    if (!isWordChar(ch) && ch !== ' ' && ch !== '\t' && ch !== '.') {
      // '.' alone is a decimal point or a qualifier, not an operator.
      if (sawWord) return true;
    }
    if (isWordChar(ch)) sawWord = true;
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

  let segment = line.slice(segStart, segEnd);
  if (segment.includes('"') || segment.includes("'")) return;
  // Braces mean this is a block header, not an expression.
  if (segment.includes('{') || segment.includes('}')) return;

  // A single top-level '=' splits declaration/target from expression.
  let eq = -1;
  let depth = 0;
  for (let i = 0; i < segment.length; i++) {
    const ch = segment[i];
    if (ch === '(' || ch === '[') depth++;
    else if (ch === ')' || ch === ']') depth--;
    else if (ch === '=' && depth === 0) {
      const before = segment[i - 1] ?? '';
      const after = segment[i + 1] ?? '';
      if (COMPOUND_LEAD.has(before) || after === '=') {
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
    const lhs = segment.slice(0, eq);
    let e = annotationColon(lhs);
    if (e < 0) e = lhs.length;
    while (e > 0 && !isWordChar(lhs[e - 1])) e--;
    let s = e;
    while (s > 0 && isWordChar(lhs[s - 1])) s--;
    if (e > s) assignedTo = lhs.slice(s, e);
    exprStart = segStart + eq + 1;
  }

  let text = line.slice(exprStart, segEnd);

  // Trim, and record where the trimmed text actually starts.
  let lead = 0;
  while (lead < text.length && (text[lead] === ' ' || text[lead] === '\t')) lead++;
  let trail = text.length;
  while (trail > lead && (text[trail - 1] === ' ' || text[trail - 1] === '\t')) trail--;
  const start = exprStart + lead;
  const end = exprStart + trail;
  text = text.slice(lead, trail);

  if (!text) return;
  if (text.length > limits.maxChars) return;
  if (!isInteresting(text)) return;

  // The cursor is inside the segment by construction, and that is the right
  // bound: hovering the declared name, or even the type, should still show the
  // formula that name is being given.
  return { text, start, end, assignedTo };
}
