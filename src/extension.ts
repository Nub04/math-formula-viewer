/**
 * Activation entry point.
 *
 * This is the only module that is allowed to import `vscode`, and the only one
 * that is allowed to reach the renderer. Everything MathJax lives behind a
 * single `await import('./render.js')`, which esbuild is told to treat as
 * external (see `esbuild.js`), so the activation bundle stays around 20 KB and
 * MathJax is paid for only when a formula actually has to be drawn.
 *
 * Nothing on this path may statically import `./render` or `mathjax-full`.
 */

import * as vscode from 'vscode';

import { LruCache } from './cache';
import { dialectByLanguage } from './dialects/index';
import { isMathematical, latexIdent, toLatex, wrapDisplay } from './emit';
import {
  classifyRegion,
  extractAtCursor,
  extractLineStatements,
  extractStatement,
  scanLine,
  splitLineComment
} from './extract';
import { Parser } from './parser';
import { DEFAULT_LIMITS, type Dialect, type Limits, type RenderResult } from './types';

/**
 * The slice of the renderer chunk this module uses.
 *
 * Declared structurally rather than imported, so that the only reference to
 * `./render.js` in this file is the runtime `import()` call below.
 */
interface RenderModule {
  renderToDataUri(latex: string, color: string): Promise<RenderResult>;
}

/**
 * Rendered SVG data URIs, keyed by theme colour + NUL + LaTeX.
 *
 * Sized for a screenful of distinct formulas rather than a whole session's
 * worth: a rendered SVG is 4-20 KB, so 192 of them is comfortably more than
 * any viewport holds, and the ceiling is what stops a long scroll through a
 * numerics file from parking megabytes of base64 in the extension host.
 */
const renderCache = new LruCache<string>(192, 2 * 1024 * 1024);

/**
 * Expression text -> display LaTeX, with `''` recording "this is not a
 * formula".
 *
 * Scrolling re-examines the same lines constantly, and the negative entries
 * matter as much as the positive ones: without them every prose comment and
 * every `return 0;` on screen is re-lexed and re-parsed on each scroll tick.
 * Entries are small (a few hundred bytes), so this buys a large hit rate for
 * very little memory.
 */
const latexCache = new LruCache<string>(2048, 512 * 1024);

/** The renderer chunk. Resolved on first render, then kept for the session. */
let renderModule: RenderModule | undefined;

/** The single decoration type used for inline previews. */
let decorationType: vscode.TextEditorDecorationType | undefined;

/** Pending inline-preview redraw. */
let debounceTimer: ReturnType<typeof setTimeout> | undefined;

/**
 * Bumped on every redraw request. A redraw awaits the renderer once per
 * formula, so a scroll that arrives mid-pass would otherwise let a stale pass
 * finish last and paint the previous screen's formulas over the new one.
 */
let decorationGeneration = 0;

/** Diagnostics channel, created on first failure or on `mathViewer.showOutput`. */
let outputChannel: vscode.OutputChannel | undefined;

/**
 * `context.subscriptions`, captured in `activate` so that the lazily-created
 * output channel can still register itself for disposal.
 */
let extensionSubscriptions: vscode.Disposable[] | undefined;

/** Effective settings for one operation. */
export interface ViewerConfig {
  /** Master switch; when off nothing is computed at all. */
  enable: boolean;
  /** Whether the inline end-of-line preview is drawn as well as the hover. */
  inline: boolean;
  /**
   * Which lines get an inline preview: only the one the caret is on, or every
   * formula currently on screen.
   */
  inlineScope: 'cursorLine' | 'visibleRange';
  /** Cursor idle time, in ms, before the inline preview is redrawn. */
  debounceMs: number;
  /** Whether expressions inside comments and strings are rendered too. */
  inComments: boolean;
  /** Longest expression, in characters, that will be scanned and rendered. */
  maxLength: number;
  /** Most formulas drawn in one pass, so a huge viewport stays bounded. */
  maxInline: number;
}

/**
 * Read the `mathViewer` configuration section.
 *
 * `debounceMs` and `maxExpressionLength` are clamped here rather than trusted:
 * the manifest's `minimum`/`maximum` are advisory only, and a workspace
 * settings file can carry any number at all.
 */
function readConfig(): ViewerConfig {
  const config = vscode.workspace.getConfiguration('mathViewer');
  return {
    enable: config.get<boolean>('enable', true),
    inline: config.get<boolean>('inlinePreview', false),
    inlineScope:
      config.get<string>('inlineScope', 'visibleRange') === 'cursorLine'
        ? 'cursorLine'
        : 'visibleRange',
    debounceMs: Math.min(1000, Math.max(0, config.get<number>('debounceMs', 120))),
    inComments: config.get<boolean>('previewInComments', false),
    maxLength: Math.min(2000, Math.max(20, config.get<number>('maxExpressionLength', 400))),
    maxInline: Math.min(200, Math.max(1, config.get<number>('maxInlineFormulas', 60)))
  };
}

/** The default budgets, with `maxChars` taken from the settings. */
function limitsFor(maxChars: number): Limits {
  return { ...DEFAULT_LIMITS, maxChars };
}

/**
 * Glyph colour for the current theme.
 *
 * The SVG carries no stylesheet, so the colour is baked in at render time; the
 * cache is keyed by it and a theme change clears the cache.
 */
function themeColor(): string {
  const kind = vscode.window.activeColorTheme.kind;
  return kind === vscode.ColorThemeKind.Light || kind === vscode.ColorThemeKind.HighContrastLight
    ? '#1f1f1f'
    : '#cccccc';
}

/** Longest excerpt of an expression written into the log. */
const LOG_EXCERPT = 200;

/** Trim `text` for logging, noting how much was dropped. */
function excerpt(text: string): string {
  return text.length <= LOG_EXCERPT
    ? text
    : `${text.slice(0, LOG_EXCERPT)}… (${text.length} chars total)`;
}

/** The diagnostics channel, created on first use and disposed with the extension. */
function getOutputChannel(): vscode.OutputChannel {
  if (!outputChannel) {
    outputChannel = vscode.window.createOutputChannel('Math Formula Viewer');
    extensionSubscriptions?.push(outputChannel);
  }
  return outputChannel;
}

/**
 * Record a failure without disturbing the user.
 *
 * The shipped build swallowed every failure with a bare `catch { return }`,
 * which is exactly why a fatal bug on the render path was indistinguishable
 * from "this extension does nothing". The control flow is unchanged — a hover
 * that cannot render still simply does not appear, and there is no modal and no
 * `showErrorMessage` — but the failure is now written somewhere it can be read.
 *
 * @param stage   which stage failed, e.g. `parse` or `render`
 * @param context enough detail to identify the expression that failed
 */
function logFailure(stage: string, context: string, err: unknown): void {
  const detail = err instanceof Error ? err.message : String(err);
  const channel = getOutputChannel();
  channel.appendLine(`[${new Date().toISOString()}] ${stage} failed: ${detail}`);
  channel.appendLine(`  ${context}`);
}

/**
 * Turn a cursor position into a display-math LaTeX string.
 *
 * Returns `undefined` whenever there is nothing sensible to show: the extension
 * is off, the language is unsupported, nothing extractable sits under the
 * cursor, the span is not a call, the cursor is in a comment or a string and
 * the user has not opted in, or the expression does not parse.
 */
function computeLatex(
  document: vscode.TextDocument,
  position: vscode.Position
): string | undefined {
  const config = readConfig();
  const dialect = dialectByLanguage.get(document.languageId);
  if (!config.enable || !dialect) return undefined;

  const limits = limitsFor(config.maxLength);
  const lineText = document.lineAt(position.line).text;

  // Two candidates, widest first.
  //
  // `extractAtCursor` grows only as far as one complete call, so on a line like
  // `double y = a * b + sin(x) / pow(r, 2);` the most it can ever produce is
  // `sin(x)` — hovering the formula itself produced nothing at all, even though
  // that is exactly what the extension is for. `extractStatement` recovers the
  // whole assignment; the call under the cursor stays as the fallback for lines
  // that are not assignments.
  const statement = extractStatement(lineText, position.character, limits);
  const call = extractAtCursor(lineText, position.character, limits);

  const candidates: Array<{ text: string; assignedTo?: string }> = [];
  if (statement) candidates.push(statement);
  // A zero-argument call is never a formula: `main()` would render as
  // \operatorname{main}(). It does not earn a fallback.
  if (call?.isCall && !hasEmptyArgs(call.text)) candidates.push({ text: call.text });
  if (candidates.length === 0) return undefined;

  if (!config.inComments) {
    // Block comments can be opened far above the cursor, so a bounded window of
    // previous lines is replayed to recover the comment state.
    const from = Math.max(0, position.line - 200);
    const windowLines: string[] = [];
    for (let line = from; line <= position.line; line++) {
      windowLines.push(document.lineAt(line).text);
    }
    // Classify where the cursor actually is. Classifying the start of the
    // candidate instead would call a fully commented-out line "code", because
    // its first character is the comment marker itself.
    if (classifyRegion(windowLines, position.line - from, position.character, dialect) !== 'code') {
      return undefined;
    }
  }

  for (const candidate of candidates) {
    const latex = latexFor(candidate.text, candidate.assignedTo, dialect, limits);
    if (latex) return latex;
  }
  return undefined;
}

/**
 * Parse and emit one expression, memoized.
 *
 * A failed parse is cached as the empty string rather than discarded. Most
 * characters in a source file are not the start of an expression, so failure
 * is the ordinary outcome and not worth logging — but it is very much worth
 * remembering, because the viewport scanner asks about the same unchanged
 * lines on every scroll tick.
 */
function latexFor(
  text: string,
  assignedTo: string | undefined,
  dialect: Dialect,
  limits: Limits
): string | undefined {
  const key = `${dialect.id}\0${limits.maxChars}\0${assignedTo ?? ''}\0${text}`;
  const hit = latexCache.get(key);
  if (hit !== undefined) return hit || undefined;

  let latex = '';
  try {
    const tree = Parser.parse(text, dialect, limits);
    // Parsing succeeding is not the same as the statement being mathematics.
    // `HashSet::new()` and `theirs.insert(c)` parse perfectly well; drawing
    // them buries the one line on screen that is actually a formula.
    if (isMathematical(tree, dialect)) {
      const body = toLatex(tree, dialect);
      latex = wrapDisplay(assignedTo ? `${latexIdent(assignedTo)} = ${body}` : body);
    }
  } catch {
    latex = '';
  }
  latexCache.set(key, latex, key.length + latex.length);
  return latex || undefined;
}

/** One formula found on one line of the document. */
interface LineFormula {
  line: number;
  latex: string;
}

/** Doc-comment furniture (`*`, `/`, `!`) that precedes the actual prose. */
function stripCommentDecor(text: string): string {
  let i = 0;
  while (i < text.length && (text[i] === '*' || text[i] === '/' || text[i] === '!' || text[i] === ' ' || text[i] === '\t')) {
    i++;
  }
  return text.slice(i);
}

/**
 * The first formula on one line, from its code half and — when enabled — its
 * comment half.
 */
function formulaOnLine(
  text: string,
  inBlockAtStart: boolean,
  dialect: Dialect,
  config: ViewerConfig,
  limits: Limits
): string | undefined {
  const parts = splitLineComment(text, dialect, inBlockAtStart);
  const halves: string[] = [];
  if (parts.code.length > 0) halves.push(parts.code);
  if (config.inComments && parts.comment) halves.push(stripCommentDecor(parts.comment));

  for (const half of halves) {
    for (const statement of extractLineStatements(half, limits)) {
      const latex = latexFor(statement.text, statement.assignedTo, dialect, limits);
      if (latex) return latex;
    }
  }
  return undefined;
}

/** Lines of block-comment context replayed before the first visible line. */
const COMMENT_LOOKBACK = 200;

/**
 * Every formula on screen, in document order.
 *
 * Block-comment state is recovered once for the whole sweep and then carried
 * forward line by line. Classifying each line independently would replay the
 * same 200-line lookback for every line in the viewport, which is the
 * difference between one bounded scan and a quadratic one.
 */
function scanVisibleFormulas(
  editor: vscode.TextEditor,
  dialect: Dialect,
  config: ViewerConfig
): LineFormula[] {
  const limits = limitsFor(config.maxLength);
  const document = editor.document;
  const found: LineFormula[] = [];
  const seen = new Set<number>();

  for (const range of editor.visibleRanges) {
    let inBlock = false;
    const replayFrom = Math.max(0, range.start.line - COMMENT_LOOKBACK);
    for (let line = replayFrom; line < range.start.line; line++) {
      const text = document.lineAt(line).text;
      inBlock = scanLine(text, text.length, dialect, inBlock).inBlock;
    }

    const last = Math.min(range.end.line, document.lineCount - 1);
    for (let line = range.start.line; line <= last; line++) {
      const text = document.lineAt(line).text;
      const startedInBlock = inBlock;
      inBlock = scanLine(text, text.length, dialect, inBlock).inBlock;
      if (found.length >= config.maxInline) return found;
      if (seen.has(line)) continue;
      const latex = formulaOnLine(text, startedInBlock, dialect, config, limits);
      if (latex) {
        seen.add(line);
        found.push({ line, latex });
      }
    }
  }
  return found;
}

/** True when `text` ends in a call whose argument list is empty. */
function hasEmptyArgs(text: string): boolean {
  const open = text.indexOf('(');
  if (open < 0) return false;
  for (let i = open + 1; i < text.length; i++) {
    const ch = text[i];
    if (ch === ')') return true;
    if (ch !== ' ' && ch !== '\t') return false;
  }
  return false;
}

/**
 * Render LaTeX to an SVG data URI, memoized per theme colour.
 *
 * The `import('./render.js')` below is the one and only thing that pulls
 * MathJax into memory, and it happens at most once per session. It must stay a
 * real runtime import of the sibling `render.js` next to the built
 * `dist/extension.js`; `esbuild.js` marks `./render.js` external so the
 * bundler leaves this call alone.
 */
async function renderCached(latex: string): Promise<string | undefined> {
  const key = `${themeColor()}\0${latex}`;
  const hit = renderCache.get(key);
  if (hit) return hit;

  try {
    renderModule = renderModule ?? ((await import('./render.js')) as RenderModule);
    const { dataUri, bytes } = await renderModule.renderToDataUri(latex, themeColor());
    renderCache.set(key, dataUri, bytes);
    return dataUri;
  } catch (err) {
    logFailure('render', JSON.stringify(excerpt(latex)), err);
    return undefined;
  }
}

/** Hover provider: the primary way formulas are surfaced. */
const hoverProvider: vscode.HoverProvider = {
  async provideHover(document, position, token): Promise<vscode.Hover | undefined> {
    const latex = computeLatex(document, position);
    if (!latex || token.isCancellationRequested) return undefined;

    const dataUri = await renderCached(latex);
    // Rendering is the slow step, so the token is checked again on the way out.
    if (token.isCancellationRequested) return undefined;

    const markdown = new vscode.MarkdownString();
    // Nothing in here is trusted: no command links, no raw HTML.
    markdown.isTrusted = false;
    markdown.supportHtml = false;
    if (dataUri) {
      markdown.appendMarkdown(`![formula](${dataUri})`);
    } else {
      // The renderer produced nothing; the LaTeX still beats an empty hover.
      markdown.appendCodeblock(latex, 'latex');
    }
    return new vscode.Hover(markdown);
  }
};

/** The lazily-created decoration type used for every inline preview. */
function inlineDecorationType(): vscode.TextEditorDecorationType {
  decorationType ??= vscode.window.createTextEditorDecorationType({
    rangeBehavior: vscode.DecorationRangeBehavior.ClosedClosed
  });
  return decorationType;
}

/**
 * Redraw the inline preview for `editor`, or clear it.
 *
 * Every early exit clears the decoration first, so a stale formula never
 * lingers beside a line that no longer produces one.
 */
async function updateDecorations(editor: vscode.TextEditor | undefined): Promise<void> {
  if (!editor) return;

  const type = inlineDecorationType();
  const config = readConfig();
  const dialect = dialectByLanguage.get(editor.document.languageId);
  if (!config.enable || !config.inline || !dialect) {
    editor.setDecorations(type, []);
    return;
  }

  // Claim this pass before the first await; anything that lands later wins.
  const generation = ++decorationGeneration;

  // `visibleRanges` is empty for an editor that is not currently on screen,
  // in which case there is nothing to scan and the caret's own line is the
  // only sensible target.
  const targets =
    config.inlineScope === 'visibleRange' && editor.visibleRanges?.length
      ? scanVisibleFormulas(editor, dialect, config)
      : cursorLineFormula(editor);

  const decorations: vscode.DecorationOptions[] = [];
  for (const target of targets) {
    const dataUri = await renderCached(target.latex);
    // A scroll or an edit during the render supersedes this pass entirely;
    // painting now would put the previous screen's formulas on the new one.
    if (generation !== decorationGeneration) return;
    if (!dataUri) continue;
    if (target.line >= editor.document.lineCount) continue;
    const end = editor.document.lineAt(target.line).range.end;
    decorations.push({
      range: new vscode.Range(end, end),
      renderOptions: {
        after: {
          contentIconPath: vscode.Uri.parse(dataUri),
          margin: '0 0 0 1.5em'
        }
      }
    });
  }

  if (generation !== decorationGeneration) return;
  editor.setDecorations(type, decorations);
}

/** The caret line's formula, as a one-element list, for `cursorLine` scope. */
function cursorLineFormula(editor: vscode.TextEditor): LineFormula[] {
  const position = editor.selection.active;
  const latex = computeLatex(editor.document, position);
  return latex ? [{ line: position.line, latex }] : [];
}

/** Coalesce inline redraws while the cursor is still moving. */
function scheduleUpdate(editor: vscode.TextEditor | undefined): void {
  if (debounceTimer) clearTimeout(debounceTimer);
  debounceTimer = setTimeout(() => {
    debounceTimer = undefined;
    updateDecorations(editor);
  }, readConfig().debounceMs);
}

export function activate(context: vscode.ExtensionContext): void {
  extensionSubscriptions = context.subscriptions;

  // One hover provider per language id the dialect registry claims.
  for (const language of dialectByLanguage.keys()) {
    context.subscriptions.push(vscode.languages.registerHoverProvider(language, hoverProvider));
  }

  context.subscriptions.push(
    vscode.window.onDidChangeTextEditorSelection((e) => scheduleUpdate(e.textEditor)),
    vscode.window.onDidChangeActiveTextEditor((e) => scheduleUpdate(e)),
    // Scrolling brings entirely different formulas on screen, so the viewport
    // scope lives or dies on this one.
    vscode.window.onDidChangeTextEditorVisibleRanges((e) => scheduleUpdate(e.textEditor)),
    vscode.workspace.onDidChangeTextDocument((e) => {
      const editor = vscode.window.activeTextEditor;
      if (editor && e.document === editor.document) scheduleUpdate(editor);
    }),
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration('mathViewer')) scheduleUpdate(vscode.window.activeTextEditor);
    }),
    vscode.window.onDidChangeActiveColorTheme(() => {
      // The glyph colour is baked into every cached SVG.
      renderCache.clear();
      scheduleUpdate(vscode.window.activeTextEditor);
    }),
    vscode.commands.registerCommand('mathViewer.toggleInlinePreview', async () => {
      const config = vscode.workspace.getConfiguration('mathViewer');
      await config.update('inlinePreview', !config.get<boolean>('inlinePreview', false), true);
      scheduleUpdate(vscode.window.activeTextEditor);
    }),
    vscode.commands.registerCommand('mathViewer.showOutput', () => {
      getOutputChannel().show(true);
    }),
    {
      dispose: () => {
        if (debounceTimer) clearTimeout(debounceTimer);
      }
    }
  );
}

export function deactivate(): void {
  decorationType?.dispose();
  renderCache.clear();
  latexCache.clear();
}
