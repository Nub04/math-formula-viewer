/**
 * Diagnostic: why does (or doesn't) a given file show formulas?
 *
 * Replays exactly what the viewport scanner in `extension.ts` does — same
 * `splitLineComment` -> `extractLineStatements` -> parse -> emit chain, same
 * per-half ordering — but instead of rendering, it reports a verdict for every
 * line and a tally of the reasons lines were skipped.
 *
 * Run:  node out/why-not.js <file> <languageId> [--comments]
 */

import { readFileSync } from 'fs';

import { dialectFor } from '../src/dialects/index';
import { isMathematical, latexIdent, toLatex, wrapDisplay } from '../src/emit';
import { extractLineStatements, scanLine, splitLineComment, type BlockState } from '../src/extract';
import { Parser } from '../src/parser';
import { DEFAULT_LIMITS } from '../src/types';
import type { Dialect, Limits } from '../src/types';

/** Same furniture strip the extension applies to a comment body. */
function stripCommentDecor(text: string): string {
  let i = 0;
  while (i < text.length && (text[i] === '*' || text[i] === '/' || text[i] === '!' || text[i] === ' ' || text[i] === '\t')) {
    i++;
  }
  return text.slice(i);
}

interface Verdict {
  line: number;
  /** 'render' | 'no-statement' | 'parse-fail' */
  kind: string;
  half?: string;
  text?: string;
  detail?: string;
}

function examine(
  lineText: string,
  inBlock: BlockState,
  dialect: Dialect,
  limits: Limits,
  allowComments: boolean,
  lineNo: number
): Verdict {
  const parts = splitLineComment(lineText, dialect, inBlock);
  const halves: Array<[string, string]> = [];
  if (parts.code.length > 0) halves.push(['code', parts.code]);
  if (allowComments && parts.comment) halves.push(['comment', stripCommentDecor(parts.comment)]);

  let sawStatement = false;
  let lastFailure = '';
  let lastText = '';
  let lastHalf = '';
  for (const [name, half] of halves) {
    for (const statement of extractLineStatements(half, limits)) {
      sawStatement = true;
      lastText = statement.text;
      lastHalf = name;
      try {
        const tree = Parser.parse(statement.text, dialect, limits);
        if (!isMathematical(tree, dialect)) {
          lastFailure = 'not mathematical (no operator, no known math function)';
          continue;
        }
        const body = toLatex(tree, dialect);
        const latex = wrapDisplay(
          statement.assignedTo ? `${latexIdent(statement.assignedTo)} = ${body}` : body
        );
        return { line: lineNo, kind: 'render', half: name, text: statement.text, detail: latex };
      } catch (err) {
        lastFailure = err instanceof Error ? err.message : String(err);
      }
    }
  }
  return sawStatement
    ? { line: lineNo, kind: 'parse-fail', half: lastHalf, text: lastText, detail: lastFailure }
    : { line: lineNo, kind: 'no-statement' };
}

function main(): void {
  const [file, languageId, ...flags] = process.argv.slice(2);
  if (!file || !languageId) {
    console.error('usage: node out/why-not.js <file> <languageId> [--comments]');
    process.exit(2);
  }
  const allowComments = flags.includes('--comments');
  const dialect = dialectFor(languageId);
  if (!dialect) {
    console.log(`NO DIALECT for languageId "${languageId}" — nothing would ever render.`);
    process.exit(0);
  }
  const limits: Limits = { ...DEFAULT_LIMITS };
  const lines = readFileSync(file, 'utf8').split(/\r?\n/);

  console.log(`file=${file}  language=${languageId}  dialect=${dialect.id}  previewInComments=${allowComments}`);
  console.log(`lines=${lines.length}\n`);

  let inBlock: BlockState = false;
  const verdicts: Verdict[] = [];
  for (let i = 0; i < lines.length; i++) {
    const text = lines[i];
    const started = inBlock;
    inBlock = scanLine(text, text.length, dialect, inBlock).inBlock;
    if (!text.trim()) continue;
    verdicts.push(examine(text, started, dialect, limits, allowComments, i + 1));
  }

  const rendered = verdicts.filter((v) => v.kind === 'render');
  const parseFail = verdicts.filter((v) => v.kind === 'parse-fail');
  const noStatement = verdicts.filter((v) => v.kind === 'no-statement');

  console.log(`RENDERED ${rendered.length} line(s):`);
  for (const v of rendered) {
    console.log(`  L${String(v.line).padStart(3)} [${v.half}]  ${v.text}`);
    console.log(`         -> ${v.detail}`);
  }

  console.log(`\nPARSE-FAIL ${parseFail.length} line(s) (statement found, would not parse):`);
  const byReason = new Map<string, number>();
  for (const v of parseFail) {
    byReason.set(v.detail ?? '', (byReason.get(v.detail ?? '') ?? 0) + 1);
  }
  for (const [reason, count] of [...byReason].sort((a, b) => b[1] - a[1])) {
    console.log(`  ${String(count).padStart(3)}x  ${reason}`);
  }
  console.log('  examples:');
  for (const v of parseFail.slice(0, 8)) {
    console.log(`    L${String(v.line).padStart(3)} [${v.half}]  ${v.text}   (${v.detail})`);
  }

  console.log(`\nNO-STATEMENT ${noStatement.length} line(s) (extractor rejected the line outright)`);
  console.log(
    `\nSUMMARY  non-blank=${verdicts.length}  rendered=${rendered.length}  ` +
      `parse-fail=${parseFail.length}  no-statement=${noStatement.length}`
  );
}

main();
