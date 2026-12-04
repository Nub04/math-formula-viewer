/**
 * The editor side of math in LaTeX and Markdown documents: which settings
 * apply, which delimiter rules a document takes, and what a hover or an
 * inline pass draws. The scanning itself is in `texmath.ts`.
 *
 * This is the entry point of the `dist/docs.js` chunk, required by
 * `extension.ts` the first time a LaTeX or Markdown document is hovered or
 * drawn, and released with the engine when idle. Everything here is kept
 * off the activation path, so a session with only code files pays for none
 * of it. The result caches stay in `extension.ts`, so a formula already
 * found is still answered after a release.
 *
 * `vscode` is passed in by the caller rather than imported: `extension.ts`
 * is the only module that imports it.
 */

import type * as VSCode from 'vscode';

import { displayFormulas, formulaAt, type DocKind, type ScanOptions } from './texmath';

// The scanner itself, for the tests that run against the built chunk.
export { displayFormulas, formulaAt, formulasIn } from './texmath';

/** A formula and the line the inline preview draws it at (where it ends). */
export interface DocLineFormula {
  line: number;
  latex: string;
}

/** The settings of other extensions that decide what a document renders. */
interface DocSettings {
  /** The settings generation they were read in (see {@link settings}). */
  epoch: number;
  /**
   * Scan options for a Markdown document: `markdown.math.macros`, as the
   * preview uses them. Undefined when `markdown.math.enabled` is off: the
   * preview then draws no math, and neither does this.
   */
  markdown: ScanOptions | undefined;
  /**
   * `latex-workshop.hover.preview.enabled`. LaTeX Workshop already shows a
   * formula hover in `.tex` files, so this one stays out while it does. The
   * setting reads `undefined` when LaTeX Workshop is not installed, and
   * then this hover shows.
   */
  latexWorkshopHover: boolean;
}

let cached: DocSettings | undefined;

/**
 * The settings, read once per generation. `extension.ts` bumps `epoch` when
 * VS Code reports a change to them, and keys its cached results by it too.
 */
function settings(vscode: typeof VSCode, epoch: number): DocSettings {
  if (cached?.epoch !== epoch) {
    const markdown = vscode.workspace.getConfiguration('markdown');
    cached = {
      epoch,
      markdown: markdown.get<boolean>('math.enabled', true) === false
        ? undefined
        : { settingsMacros: markdown.get<Record<string, unknown>>('math.macros') },
      latexWorkshopHover: vscode.workspace.getConfiguration('latex-workshop').get<boolean>('hover.preview.enabled') === true
    };
  }
  return cached;
}

/** Which delimiter rules apply: notebook Markdown cells also take bare `\begin{...}` blocks. */
function kindOf(document: VSCode.TextDocument): DocKind {
  if (document.languageId === 'latex') return 'latex';
  return document.uri?.scheme === 'vscode-notebook-cell' ? 'notebook-markdown' : 'markdown';
}

/** Scan options for `document`, or undefined when its math is off. */
function optionsFor(vscode: typeof VSCode, epoch: number, document: VSCode.TextDocument): ScanOptions | undefined {
  return document.languageId === 'latex' ? {} : settings(vscode, epoch).markdown;
}

/** True when the hover in `document` is left to LaTeX Workshop. */
export function hoverIsTaken(vscode: typeof VSCode, epoch: number, document: VSCode.TextDocument): boolean {
  return document.languageId === 'latex' && settings(vscode, epoch).latexWorkshopHover;
}

/** The math region under `position`, if any. */
export function formulaUnder(
  vscode: typeof VSCode,
  epoch: number,
  document: VSCode.TextDocument,
  position: VSCode.Position
): DocLineFormula | undefined {
  const options = optionsFor(vscode, epoch, document);
  const found = options && formulaAt(document, kindOf(document), position.line, position.character, options);
  return found ? { line: found.endLine, latex: found.tex } : undefined;
}

/** What the inline preview draws on screen (see `displayFormulas`). */
export function formulasOnScreen(
  vscode: typeof VSCode,
  epoch: number,
  editor: VSCode.TextEditor,
  max: number
): DocLineFormula[] {
  const document = editor.document;
  const options = optionsFor(vscode, epoch, document);
  if (!options) return [];
  let from = Infinity;
  let to = -1;
  for (const range of editor.visibleRanges) {
    from = Math.min(from, range.start.line);
    to = Math.max(to, range.end.line);
  }
  return to < 0 ? [] : displayFormulas(document, kindOf(document), from, to, max, options);
}
