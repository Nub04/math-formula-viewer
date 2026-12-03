/**
 * One source line in, the formulas it means out.
 *
 * This is the whole per-line pipeline without VS Code: split off the comment,
 * find the statements, parse each one, ask whether it is mathematics, and
 * emit it with its label. The extension, the tests and the corpus runner all
 * go through here, so what the editor draws and what the tests check cannot
 * drift apart.
 */

import { dialectFor } from './dialects/index';
import { isMathematical, latexIdent, toLatex, wrapDisplay } from './emit';
import { extractLineStatements, splitLineComment, type StatementExtraction } from './extract';
import { Parser } from './parser';
import { DEFAULT_LIMITS, type Dialect, type Limits } from './types';

/**
 * The display LaTeX for one extracted statement, or `undefined` when it is
 * not drawn. Never throws: a line that does not parse is simply not a formula.
 */
export function statementLatex(statement: StatementExtraction, dialect: Dialect, limits: Limits = DEFAULT_LIMITS): string | undefined {
  try {
    const tree = Parser.parse(statement.text, dialect, limits);
    if (!isMathematical(tree, dialect)) return undefined;
    const body = toLatex(tree, dialect);
    return wrapDisplay(statement.assignedTo ? `${latexIdent(statement.assignedTo)} = ${body}` : body);
  } catch {
    return undefined;
  }
}

/**
 * Every formula on the code half of `line`, in order. Empty when the line
 * holds none, or when the language has no syntax this extension knows.
 */
export function lineFormulas(languageId: string, line: string, limits: Limits = DEFAULT_LIMITS): string[] {
  const dialect = dialectFor(languageId);
  if (!dialect) return [];
  const parts = splitLineComment(line, dialect, false);
  if (!parts.code.trim()) return [];
  const out: string[] = [];
  for (const statement of extractLineStatements(parts.code, limits)) {
    const latex = statementLatex(statement, dialect, limits);
    if (latex) out.push(latex);
  }
  return out;
}

/** {@link lineFormulas} joined the way the corpus runner wants: `\quad` between, `null` for none. */
export function renderLine(languageId: string, line: string, limits: Limits = DEFAULT_LIMITS): string | null {
  const formulas = lineFormulas(languageId, line, limits);
  return formulas.length ? formulas.join(' \\quad ') : null;
}
