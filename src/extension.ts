/**
 * Activation entry point.
 *
 * This is the only module that is allowed to import `vscode`, and the only one
 * that is allowed to reach the renderer. Everything MathJax lives behind a
 * single runtime `require('./render.js')`, which esbuild is told to treat as
 * external (see `esbuild.js`), so the activation bundle stays small and
 * MathJax is paid for only when a formula actually has to be drawn.
 *
 * Nothing on this path may statically import `./render` or `mathjax-full`.
 */

import * as vscode from 'vscode';

import { LruCache } from './cache';
import { hasDialect, languageIds } from './dialects/manifest';
import type * as EngineModule from './engine';
import type { BlockState, LineParts } from './extract';
import type * as DocsModule from './docs';
import { DEFAULT_LIMITS, type Dialect, type Limits, type RenderResult } from './types';

/**
 * The slice of the renderer chunk this module uses.
 *
 * Declared structurally rather than imported, so that the only reference to
 * `./render.js` in this file is the runtime `require` call below.
 */
interface RenderModule {
  renderToDataUri(latex: string, color: string, options?: { quick?: boolean }): Promise<RenderResult>;
}

/**
 * Rendered SVG data URIs, keyed by theme colour + NUL + LaTeX, with `''`
 * recording "this formula cannot be rendered".
 *
 * Sized for a screenful of distinct formulas rather than a whole session's
 * worth: a rendered SVG is 4-20 KB, so 192 of them is comfortably more than
 * any viewport holds, and the ceiling is what stops a long scroll through a
 * numerics file from parking megabytes of base64 in the extension host.
 *
 * Entries are weighed by the data URI actually stored, not by the SVG it
 * encodes: base64 is a third larger, so weighing the SVG let the cache hold
 * about 2.7 MB against its 2 MB cap.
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

/**
 * What a hover at one position computed: display LaTeX, with `''` recording
 * "nothing to draw here".
 *
 * {@link latexCache} keeps the parse, but a hover still read up to 200 lines
 * above the cursor to know whether it sits in a block comment, and lexed the
 * line to find its code, before ever reaching that cache: about 30 us a
 * hover deep in a file. This cache sits in front of all of that, so a repeat
 * hover reads no line and runs no engine code. The text is named by the
 * document and its version (an edit always bumps the version, and the
 * comment state depends on lines other than the hovered one), together with
 * the language and every setting the answer depends on.
 */
const hoverCache = new LruCache<string>(512, 256 * 1024);

/**
 * What a viewport scan found: the formulas on screen, keyed like
 * {@link hoverCache} by document version, language and settings, plus the
 * visible line ranges. A scan replays 200 lines of comment state above the
 * screen and splits every visible line; scrolling back to a screen already
 * drawn, or a second editor on the same document, reads no line at all.
 */
const scanCache = new LruCache<readonly LineFormula[]>(32, 256 * 1024);

/** A small number per document, for cache keys. Weak: a closed document takes its number with it. */
const documentNumbers = new WeakMap<vscode.TextDocument, number>();
let lastDocumentNumber = 0;

/** The part of a cache key that names one version of one document in one language. */
function documentKey(document: vscode.TextDocument): string {
  let n = documentNumbers.get(document);
  if (n === undefined) {
    n = ++lastDocumentNumber;
    documentNumbers.set(document, n);
  }
  return `${n}\0${document.version}\0${languageOf(document)}`;
}

/** The renderer chunk. Loaded on first render, released when idle (see {@link releaseWhenIdle}). */
let renderModule: RenderModule | undefined;

/**
 * Documents whose math is already TeX: `latex` (VS Code's built-in latex
 * extension and LaTeX Workshop, `.tex`) and `markdown` (`.md`, and the
 * Markdown cells of a notebook). They have no dialect; everything about
 * them is in the `dist/docs.js` chunk (see {@link docs}).
 */
const DOC_LANGUAGES = ['latex', 'markdown'];

function isDocLanguage(languageId: string): boolean {
  return languageId === 'latex' || languageId === 'markdown';
}

/**
 * The language a document is read in: its own id, except that a SageMath
 * file (`.sage`, `.sagews`) opened as Python, where no SageMath extension
 * gives it an id of its own, is read as SageMath. Plain Python is unchanged.
 */
function languageOf(document: { languageId: string; fileName?: string }): string {
  const id = document.languageId;
  if (id !== 'python' || typeof document.fileName !== 'string') return id;
  const name = document.fileName.toLowerCase();
  return name.endsWith('.sage') || name.endsWith('.sagews') ? 'sage' : id;
}

/** True for a language this extension draws formulas in. */
function supports(languageId: string): boolean {
  return hasDialect(languageId) || isDocLanguage(languageId);
}

/**
 * Bumped when a setting that decides what a document renders changes
 * (`markdown.math.*`, LaTeX Workshop's hover). A document's own macros are
 * part of its text, so its version names them; the settings are not, so
 * every cached document result is keyed by this as well.
 */
let docSettingsEpoch = 0;

/** The single decoration type used for inline previews. */
let decorationType: vscode.TextEditorDecorationType | undefined;

/** Pending inline-preview redraw. */
let debounceTimer: ReturnType<typeof setTimeout> | undefined;

/**
 * The `mathViewer` settings, read once and then kept until VS Code reports a
 * change to the section. The previous build re-read the configuration twice
 * for every cursor move, scroll and keystroke, preview on or off.
 */
let cachedConfig: ViewerConfig | undefined;

/** What one editor's inline preview currently shows. */
interface PaintState {
  /** `document.version` the preview was computed against. */
  version: number | undefined;
  /** Theme colour, line numbers and LaTeX of every formula drawn. */
  key: string;
  /** Number of decorations drawn; 0 when the preview is clear. */
  count: number;
}

/**
 * The last preview sent to each editor. Lets a redraw that would send the
 * same decorations again (a scroll back, a cursor move, a settings change
 * that changes nothing) skip the round trip to the renderer process, and lets
 * a disabled preview skip clearing editors that were never painted.
 */
const painted = new WeakMap<vscode.TextEditor, PaintState>();

/**
 * Bumped when a pass starts, and when settings or the colour theme change. A
 * pass yields between renders, so a scroll that arrives mid-pass would
 * otherwise let a stale pass finish last and paint the previous screen's
 * formulas over the new one.
 */
let decorationGeneration = 0;

/**
 * Per-editor count of redraws asked for. A pass records the count it started
 * from when it finishes (see {@link settled}), so a request that never got its
 * pass, because its timer was cancelled by another editor's event or its pass
 * was superseded, shows up as a mismatch.
 */
const requestSeq = new WeakMap<vscode.TextEditor, number>();

/** Bumped when settings or the colour theme change. */
let paintEpoch = 0;

/**
 * Most time, in milliseconds, one inline pass spends rendering formulas that
 * are not in the render cache. Past it the pass paints what it has and ends;
 * the formulas it did not reach are drawn by the next pass (see
 * {@link MAX_PASSES_PER_REQUEST}). One render is not interrupted, so a pass
 * can run over by at most one render.
 *
 * Without it a workspace file of 60 large display formulas held the
 * extension host for about 3 s on every pass (`test/freeze.js`). A screen of
 * ordinary formulas renders in well under this: the 1,276 formulas the
 * correctness corpus draws render in about 1 s, under 1 ms each.
 */
const PASS_RENDER_BUDGET_MS = 150;

/**
 * Most passes one redraw request runs. A pass that ran out of its budget
 * starts the next at once, which goes on from the formulas already rendered,
 * as long as each pass gets further than the one before, or stopped a
 * deferred formula, or gave deferred formulas their second short try (see
 * {@link DEFERRED_FULL_STOPS}). This caps the chain, so one cursor move,
 * scroll or edit costs at most this many budgets. A screen of 171 formulas from the corpus took 2
 * passes, from a cold start.
 */
const MAX_PASSES_PER_REQUEST = 8;

/** Where a pass stands in the chain one redraw request runs. */
interface PassChain {
  /** Passes run for the request, this one included. */
  passes: number;
  /** Formulas the previous pass of the chain resolved: drawn, or known to fail. */
  resolved: number;
  /**
   * Render-cache keys whose render ran into the renderer's time limit in this
   * request. Each is skipped, and counted as resolved, for the rest of the
   * request, so the formulas after it are drawn; a later request tries it
   * once more, after all other formulas (see {@link timeLimitStrikes}).
   */
  skip: Set<string>;
  /**
   * Render-cache keys stopped on their short first try in this request. Each
   * waits for its full try until every formula not tried before has had its
   * turn (see {@link MAX_SHORT_STOPS}).
   */
  deferred: Set<string>;
  /**
   * Deferred keys stopped again on their second short try (see
   * {@link DEFERRED_FULL_STOPS}). Not tried again in this request.
   */
  retried: Set<string>;
  /** Renders of this request stopped at the renderer's full time limit. */
  stops: number;
  /** Of those, renders of formulas deferred in this request. */
  deferredStops: number;
  /** Renders of this request stopped on their short first try. */
  shortStops: number;
}

/**
 * Once a render of a request has run into the renderer's time limit (250 ms),
 * each formula the request has not tried before is first tried under a short
 * limit (20 ms, `{ quick: true }`). One stopped there waits until every other
 * formula has had its turn, then gets the full limit. Without this, each slow
 * formula used up a pass, and ten of them above two ordinary formulas used up
 * the request before the ordinary ones were reached. One request stops this
 * many short first tries, no more, about one full stop's time; after that,
 * new formulas get the full limit again, so a screen of large formulas that
 * each take more than 20 ms is not left waiting behind short tries. A count,
 * not a time: each stop also builds the renderer again, slower on a slow
 * machine.
 */
const MAX_SHORT_STOPS = 12;

/**
 * Deferred formulas one request lets run into the full time limit. Deferred
 * formulas get their full try in screen order, and nothing tells a slow one
 * from one that takes 40 ms until it has run. Each stop there ends its pass,
 * and the next pass goes on with the formulas after it, up to this many such
 * stops: two slow formulas above one of 40 ms cost two full stops before it
 * is drawn. After that, each deferred formula left gets one more short try
 * instead, and one stopped again waits for a later request. On a busy machine
 * a formula that draws in a few milliseconds can be stopped on its short
 * first try; the second try is for that case. Ten slow formulas cost three
 * full stops in the first request: the first, and two deferred ones. Only
 * formulas deferred in this request count. One stopped on its short try in
 * an earlier request gets its full try, and the passes go on while each
 * gets further, so a later request works through the ones left.
 */
const DEFERRED_FULL_STOPS = 2;

/**
 * A fixed-length stand-in for a render-cache key in the tables below: a key
 * is as long as its formula, up to thousands of characters.
 */
function fingerprint(key: string): string {
  hashing ??= require('crypto') as typeof import('crypto');
  return hashing.createHash('sha256').update(key).digest('base64');
}
let hashing: typeof import('crypto') | undefined;

/**
 * Formulas (by {@link fingerprint}) whose render ran into the renderer's time
 * limit once. The second time one does, its failure is cached like any other
 * (see renderAndCache), so later passes and hovers stop paying for it. A pass
 * renders them after all other formulas. Capped by count, since a file can
 * hold any number of slow formulas.
 */
const timeLimitStrikes = new LruCache<true>(512, 512);

/**
 * Formulas (by {@link fingerprint}) stopped on a short first try. A pass
 * gives them the full limit, after the formulas not tried before.
 */
const shortStops = new LruCache<true>(512, 512);

/** False before activation and after deactivation: nothing is scheduled, rendered or painted. */
let active = false;

/** The editor the waiting redraw or the running pass is for. */
let passEditor: vscode.TextEditor | undefined;

/** Stop the running pass, the passes its request would chain, and any redraw waiting to start. */
function cancelPasses(): void {
  decorationGeneration++;
  if (debounceTimer) clearTimeout(debounceTimer);
  debounceTimer = undefined;
  passEditor = undefined;
}

/** Let timers, other events and a newer pass run before the next render. */
function yieldToEventLoop(): Promise<void> {
  return new Promise<void>((resolve) => setImmediate(resolve));
}

/** Render failures that are worth retrying, so far (a first run into the time limit). */
let transientRenderFailures = 0;

/** What a finished pass was computed against. */
interface SettledPass {
  seq: number;
  version: number;
  epoch: number;
}

/**
 * The last pass for each editor that ran to the end with nothing left to
 * retry or to reach. In `visibleRange` scope a cursor move is skipped only
 * when this still matches the editor: otherwise (an editor that was open
 * before activation, a time-budget failure, a pass that ran out of its render
 * budget, a pre-empted redraw, an edit in another split) the cursor move is
 * what brings the preview up to date, as it did in 0.3.1.
 */
const settled = new WeakMap<vscode.TextEditor, SettledPass>();

/** True when `editor`'s last finished pass is still current. */
function isSettled(editor: vscode.TextEditor): boolean {
  const pass = settled.get(editor);
  return (
    pass !== undefined &&
    pass.seq === (requestSeq.get(editor) ?? 0) &&
    pass.version === editor.document.version &&
    pass.epoch === paintEpoch
  );
}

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
 * The three numbers are checked and clamped here rather than trusted: the
 * manifest's `type`, `minimum` and `maximum` are advisory only, and a
 * workspace settings file can carry any value at all.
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
    debounceMs: numberSetting(config, 'debounceMs', 120, 0, 1000),
    inComments: config.get<boolean>('previewInComments', false),
    maxLength: numberSetting(config, 'maxExpressionLength', 400, 20, 2000),
    maxInline: numberSetting(config, 'maxInlineFormulas', 60, 1, 200)
  };
}

/**
 * A numeric setting, clamped to `min`..`max`. A value that is not a finite
 * number gives the default. Clamping a string gave NaN, which turned the
 * formula cap and the length limit off; `null` and `true` were read as 0 and 1.
 */
function numberSetting(
  config: vscode.WorkspaceConfiguration,
  key: string,
  fallback: number,
  min: number,
  max: number
): number {
  const value: unknown = config.get<unknown>(key, fallback);
  const n = typeof value === 'number' && Number.isFinite(value) ? value : fallback;
  return Math.min(max, Math.max(min, n));
}

/** The settings in effect, read on first use after any change. */
function currentConfig(): ViewerConfig {
  return (cachedConfig ??= readConfig());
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
  const channel = getOutputChannel();
  channel.appendLine(`[${new Date().toISOString()}] ${stage} failed: ${failureDetail(err)}`);
  channel.appendLine(`  ${context}`);
}

/**
 * What a failure says. MathJax's TeX errors are plain objects with a
 * `message`, which `String()` would print as `[object Object]`.
 */
function failureDetail(err: unknown): string {
  if (err instanceof Error) return err.message;
  if (typeof err === 'object' && err !== null && 'message' in err) {
    const message = (err as { message: unknown }).message;
    if (typeof message === 'string') return excerpt(message);
  }
  return excerpt(String(err));
}

/** Faults already reported by {@link logFaultOnce}, by stage and message. */
const reportedFaults = new Set<string>();
const MAX_REPORTED_FAULTS = 64;

/**
 * Report an unexpected fault in reading a line once: the same fault on the
 * next hover or scroll is not written again.
 */
function logFaultOnce(stage: string, context: string, err: unknown): void {
  const key = `${stage}\0${failureDetail(err)}`;
  if (reportedFaults.has(key)) return;
  if (reportedFaults.size >= MAX_REPORTED_FAULTS) return;
  reportedFaults.add(key);
  logFailure(stage, context, err);
}

/**
 * A syntax table that could not be read or was refused. The engine reports
 * each dialect once, and its languages then render nothing.
 */
function logDialectFailure(dialectId: string, err: unknown): void {
  logFailure('load', `dialect ${dialectId}`, err);
}

/** The engine, loaded the first time it is needed, released when idle. */
let engineModule: typeof EngineModule | undefined;

/** The document chunk, loaded the first time a LaTeX or Markdown document needs it, released when idle. */
let docsModule: typeof DocsModule | undefined;

/**
 * The document chunk: settings, delimiter rules and the scanner. A plain
 * runtime `require` in the production build (`./docs` is external there and
 * ships as `dist/docs.js`), so neither activation nor a code file loads it.
 */
/** {@link DocsModule.contextKey}, for a cache key; a failure is reported where the scan runs. */
function docContext(document: vscode.TextDocument): string {
  // Only a notebook cell depends on other documents; anything else must not
  // load the document chunk for a cache lookup.
  if (document.uri?.scheme !== 'vscode-notebook-cell') return '';
  try {
    return docs().contextKey(vscode, document);
  } catch (err) {
    // The key is then one no scan matches, so the hover is computed afresh.
    logFailure('notebook context', JSON.stringify(excerpt(document.uri.toString())), err);
    return '?';
  }
}

function docs(): typeof DocsModule {
  releaseWhenIdle();
  docsModule = docsModule ?? (require('./docs') as typeof DocsModule);
  return docsModule;
}

/**
 * The parser, emitter and vocabulary. A plain runtime `require` in the
 * production build (`./engine` is external there and ships as
 * `dist/engine.js`), so activation never loads them.
 */
function engine(): typeof EngineModule {
  releaseWhenIdle();
  engineModule = engineModule ?? (require('./engine') as typeof EngineModule);
  return engineModule;
}

/**
 * How long the engine and the renderer may go unused before they are
 * released: between this and twice this after the last use.
 */
const IDLE_RELEASE_MS = 5 * 60 * 1000;

/** The pending release check, if any. */
let idleTimer: ReturnType<typeof setTimeout> | undefined;

/** Whether the engine or the renderer was used since {@link idleTimer} was armed. */
let usedSinceArmed = false;

/**
 * Note a use of the engine or the renderer, and make sure a release check
 * is pending. Called on every use, so it only sets a flag; the timer is armed
 * once and re-armed by its own check while uses keep coming.
 */
function releaseWhenIdle(): void {
  // After deactivation no timer is armed.
  if (!active) return;
  if (idleTimer) {
    usedSinceArmed = true;
    return;
  }
  armIdleTimer();
}

function armIdleTimer(): void {
  usedSinceArmed = false;
  idleTimer = setTimeout(onIdleTimer, IDLE_RELEASE_MS);
  // A pending release must never keep the host process alive.
  idleTimer.unref?.();
}

function onIdleTimer(): void {
  idleTimer = undefined;
  if (usedSinceArmed) armIdleTimer();
  else releaseOnDemandModules();
}

/**
 * Drop the renderer (MathJax, several MB once it has drawn) and the engine
 * (parser, emitter, vocabulary and every syntax table read so far), so the
 * collector can take them. Both load again on the next use. The result
 * caches hold only strings, never a module or a table, so they are kept:
 * a formula already computed or drawn is still answered without either.
 */
function releaseOnDemandModules(): void {
  renderModule = undefined;
  engineModule = undefined;
  docsModule = undefined;
  unload('./render.js');
  unload('./engine');
  unload('./terms');
  unload('./docs');
}

/**
 * Remove a lazily required module from Node's module cache and from this
 * module's children, the two places that keep it alive. A specifier that
 * does not resolve to a file (the engine is compiled into the bundle outside
 * the production build) is left alone.
 */
function unload(specifier: string): void {
  let file: string;
  try {
    file = require.resolve(specifier);
  } catch (err) {
    if ((err as { code?: unknown } | null)?.code === 'MODULE_NOT_FOUND') return;
    throw err;
  }
  const loaded = require.cache[file];
  delete require.cache[file];
  const index = loaded ? module.children.indexOf(loaded) : -1;
  if (index >= 0) module.children.splice(index, 1);
}

/**
 * Turn a cursor position into a display-math LaTeX string.
 *
 * Returns `undefined` whenever there is nothing sensible to show: the extension
 * is off, the language is unsupported, nothing extractable sits under the
 * cursor, the span is not a call, the cursor is in a comment and the user has
 * not opted in, the cursor is in a string (a line inside a multi-line string
 * is a string whatever the setting), or the expression does not parse. Returns `null`
 * when the language's table could not be loaded.
 */
function computeLatex(
  document: vscode.TextDocument,
  position: vscode.Position
): string | undefined | null {
  const config = currentConfig();
  if (!config.enable) return undefined;
  if (isDocLanguage(languageOf(document))) return docFormulaAt(document, position)?.latex;
  if (!hasDialect(languageOf(document))) return undefined;
  const key = `${documentKey(document)}\0${config.maxLength}\0${config.inComments ? 1 : 0}\0${position.line}\0${position.character}`;
  const hit = hoverCache.get(key);
  if (hit !== undefined) return hit || undefined;
  const dialect = engine().dialectFor(languageOf(document), logDialectFailure);
  // A table that could not be loaded is remembered by the engine; nothing
  // is cached here for it.
  if (!dialect) return null;
  let latex = '';
  try {
    latex = latexAt(document, position, dialect, config) ?? '';
  } catch (err) {
    // A refused term grammar, or a fault in the engine: reported once, and
    // the hover stays empty.
    logFaultOnce('read', `${languageOf(document)} line ${position.line + 1}`, err);
  }
  hoverCache.set(key, latex, key.length + latex.length);
  return latex || undefined;
}

/**
 * The math region under `position` in a LaTeX or Markdown document: its TeX
 * and the line it ends on (where the inline preview draws it). Cached like a
 * code hover, as `line NUL tex`.
 */
function docFormulaAt(document: vscode.TextDocument, position: vscode.Position): LineFormula | undefined {
  const key = `${documentKey(document)}\0${docSettingsEpoch}${docContext(document)}\0${position.line}\0${position.character}`;
  let entry = hoverCache.get(key);
  if (entry === undefined) {
    entry = '';
    try {
      const found = docs().formulaUnder(vscode, docSettingsEpoch, document, position);
      if (found) entry = `${found.line}\0${found.latex}`;
    } catch (err) {
      logFailure('document math', `${languageOf(document)} line ${position.line + 1}`, err);
    }
    hoverCache.set(key, entry, key.length + entry.length);
  }
  const split = entry.indexOf('\0');
  return split < 0 ? undefined : { line: Number(entry.slice(0, split)), latex: entry.slice(split + 1) };
}

/** {@link computeLatex} without its cache, for a language whose table loaded. */
function latexAt(
  document: vscode.TextDocument,
  position: vscode.Position,
  dialect: Dialect,
  config: ViewerConfig
): string | undefined {
  const limits = limitsFor(config.maxLength);
  // A proof language: the statement of the declaration under the cursor,
  // which may span several lines. Its comments are its own.
  if (dialect.terms) {
    return engine().termEngine().formulaAt((n) => document.lineAt(n).text, document.lineCount, position.line, dialect, limits);
  }
  const lineText = document.lineAt(position.line).text;

  // Two candidates, widest first.
  //
  // `extractAtCursor` grows only as far as one complete call, so on a line like
  // `double y = a * b + sin(x) / pow(r, 2);` the most it can ever produce is
  // `sin(x)` — hovering the formula itself produced nothing at all, even though
  // that is exactly what the extension is for. `extractStatement` recovers the
  // whole assignment; the call under the cursor stays as the fallback for lines
  // that are not assignments.
  const call = engine().extractAtCursor(lineText, position.character, limits);

  if (!config.inComments || dialect.blockStrings || dialect.skipCalls) {
    // Block comments and multi-line strings can be opened far above the
    // cursor, so a bounded window of previous lines is replayed to recover
    // the state. Strings are tracked only when that window starts at the top.
    const lookback = lookbackFor(dialect);
    if (position.line > lookback && dialect.replayFromTop) return undefined;
    if (dialect.replayFromTop && charsAbove(document, position.line + 1) > TOP_REPLAY_CHARS) return undefined;
    const from = Math.max(0, position.line - lookback);
    const windowLines: string[] = [];
    for (let line = from; line <= position.line; line++) {
      windowLines.push(document.lineAt(line).text);
    }
    // Classify where the cursor actually is. Classifying the start of the
    // candidate instead would call a fully commented-out line "code", because
    // its first character is the comment marker itself. With comments opted
    // in, only a line that starts inside a multi-line string is refused.
    const column = config.inComments ? 0 : position.character;
    const region = engine().classifyRegion(windowLines, position.line - from, column, dialect, lookback, from === 0);
    if (config.inComments ? region === 'string' : region !== 'code') return undefined;
  }

  // The statement under the cursor, read through the language's syntax:
  // the line's own formulas. The call under the cursor is the fallback for
  // a line that holds none. A zero-argument call is never a formula.
  const code = engine().codeOf(lineText, dialect);
  const line = code ? latexFor(code, dialect, limits) : undefined;
  if (line && !joinedToNeighbour(document, position.line, dialect, limits, stateBefore(document, Math.max(0, position.line - NEIGHBOUR_LINES), dialect))) return line;
  if (call?.isCall && !hasEmptyArgs(call.text)) return engine().expressionLatex(call.text, dialect, limits, code);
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
function latexFor(code: string, dialect: Dialect, limits: Limits): string | undefined {
  const key = `${dialect.id}\0${limits.maxChars}\0${code}`;
  const hit = latexCache.get(key);
  if (hit !== undefined) return hit || undefined;

  // Parsing succeeding is not the same as the statement being mathematics.
  // `HashSet::new()` and `theirs.insert(c)` parse perfectly well; drawing
  // them buries the one line on screen that is actually a formula. The
  // gate in `line.ts` decides.
  const latex = engine().formulasInCode(code, dialect, limits).join(' \\quad ');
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
  parts: LineParts,
  dialect: Dialect,
  config: ViewerConfig,
  limits: Limits,
  joined: () => boolean
): string | undefined {
  // Fortran fixed form reads columns, which the plain split does not know.
  const code = dialect.fixedForm ? (parts.endsInBlock ? undefined : engine().codeOf(text, dialect)) : parts.code;
  if (code && code.trim().length > 0) {
    const latex = latexFor(code, dialect, limits);
    if (latex && !joined()) return latex;
  }
  if (config.inComments && parts.comment) {
    const latex = latexFor(stripCommentDecor(parts.comment), dialect, limits);
    if (latex) return latex;
  }
  return undefined;
}

/** Lines looked at on each side of a formula for a statement it is part of. */
const NEIGHBOUR_LINES = 3;

/** Block-comment state at the start of a line, and whether strings were followed to get it. */
interface LineStart {
  state: BlockState;
  strings: boolean;
}

/**
 * The block-comment state at the start of line `n`, replayed over the same
 * window a scan uses ({@link lookbackFor}); multi-line strings are followed
 * only when the window starts at the top.
 */
function stateBefore(document: vscode.TextDocument, n: number, dialect: Dialect): LineStart {
  const from = Math.max(0, n - lookbackFor(dialect));
  const strings = from === 0;
  let state: BlockState = false;
  for (let i = from; i < n; i++) {
    const text = document.lineAt(i).text;
    state = engine().scanLine(text, text.length, dialect, state, strings).inBlock;
  }
  return { state, strings };
}

/**
 * True when the statement on line `n` goes on from the nearest code line
 * above (which ends open: `double E = 0.5 * m * v * v` in C, `y = a + b ...`
 * in MATLAB) or into the nearest code line below (which begins as a
 * continuation: `- c * d`). Such a line alone is a fragment and is not
 * drawn. Blank and comment-only lines are passed over, up to
 * {@link NEIGHBOUR_LINES} on each side. `start` is the block-comment state
 * at the first of those lines, so the lines of a block comment (its
 * closing line, the starred lines of a doc comment) are never read as code.
 */
function joinedToNeighbour(document: vscode.TextDocument, n: number, dialect: Dialect, limits: Limits, start: LineStart): boolean {
  const e = engine();
  const from = Math.max(0, n - NEIGHBOUR_LINES);
  const to = Math.min(document.lineCount - 1, n + NEIGHBOUR_LINES);
  const states: BlockState[] = [];
  let state = start.state;
  for (let i = from; i <= to; i++) {
    states.push(state);
    state = e.splitLineComment(document.lineAt(i).text, dialect, state, start.strings).endsInBlock;
  }
  for (let i = n - 1; i >= from; i--) {
    const text = document.lineAt(i).text;
    if (e.codeOf(text, dialect, states[i - from]) === undefined) continue;
    if (e.opensBelow(text, dialect, limits, states[i - from])) return true;
    break;
  }
  for (let i = n + 1; i <= to; i++) {
    const text = document.lineAt(i).text;
    if (e.continuesAbove(text, dialect, limits, states[i - from])) return true;
    if (e.codeOf(text, dialect, states[i - from]) !== undefined) break;
  }
  return false;
}

/** Lines of block-comment context replayed before the first visible line. */
const COMMENT_LOOKBACK = 200;

/**
 * Lines replayed for a language whose state only the top of the file
 * recovers (`replayFromTop`); below them nothing is drawn.
 */
const TOP_REPLAY_LINES = 5000;

/**
 * Characters replayed from the top, at most, for such a language: past
 * them nothing is drawn, so a file of long lines costs no more than one of
 * short ones.
 */
const TOP_REPLAY_CHARS = 1_000_000;

/** The characters of lines 0 to `to` (exclusive), or Infinity past {@link TOP_REPLAY_CHARS}. */
function charsAbove(document: vscode.TextDocument, to: number): number {
  let total = 0;
  for (let line = 0; line < to; line++) {
    total += document.lineAt(line).text.length + 1;
    if (total > TOP_REPLAY_CHARS) return Infinity;
  }
  return total;
}

/** How many lines above a line are replayed to learn what is open there. */
function lookbackFor(dialect: Dialect): number {
  return dialect.replayFromTop ? TOP_REPLAY_LINES : COMMENT_LOOKBACK;
}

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

  if (dialect.terms) {
    // Each statement once, on the line that ends it.
    const terms = engine().termEngine();
    for (const range of editor.visibleRanges) {
      const last = Math.min(range.end.line, document.lineCount - 1);
      const room = config.maxInline - found.length;
      if (room <= 0) break;
      for (const item of terms.formulasIn((n) => document.lineAt(n).text, document.lineCount, range.start.line, last, dialect, limits, room)) {
        if (!seen.has(item.line)) {
          seen.add(item.line);
          found.push(item);
        }
      }
    }
    return found;
  }

  for (const range of editor.visibleRanges) {
    let inBlock: BlockState = false;
    const replayFrom = Math.max(0, range.start.line - lookbackFor(dialect));
    // A multi-line string opens and closes with the same delimiter: tracked
    // only when the replay starts at the top (see `extract.ts`).
    const strings = replayFrom === 0;
    if (dialect.replayFromTop && !strings) continue;
    // Characters read from the top so far, for a language replayed from there.
    const replayed0 = dialect.replayFromTop ? charsAbove(document, range.start.line) : 0;
    if (replayed0 > TOP_REPLAY_CHARS) continue;
    let replayed = replayed0;
    // The state at the start of each line read, for the neighbour check.
    const starts = new Map<number, BlockState>();
    for (let line = replayFrom; line < range.start.line; line++) {
      const text = document.lineAt(line).text;
      starts.set(line, inBlock);
      inBlock = engine().scanLine(text, text.length, dialect, inBlock, strings).inBlock;
    }

    const last = Math.min(range.end.line, document.lineCount - 1, dialect.replayFromTop ? TOP_REPLAY_LINES : Infinity);
    for (let line = range.start.line; line <= last; line++) {
      if (found.length >= config.maxInline) return found;
      const text = document.lineAt(line).text;
      if (dialect.replayFromTop && (replayed += text.length + 1) > TOP_REPLAY_CHARS) break;
      // One scan per line: the split reports the block-comment state at the
      // end of the line as well, which is all a separate `scanLine` pass
      // here used to compute. On a 5 MB minified line that pass alone cost
      // about 50 ms per redraw.
      starts.set(line, inBlock);
      const parts = engine().splitLineComment(text, dialect, inBlock, strings);
      inBlock = parts.endsInBlock;
      if (seen.has(line)) continue;
      const first = Math.max(0, line - NEIGHBOUR_LINES);
      const known = starts.get(first);
      const start = known === undefined ? stateBefore(document, first, dialect) : { state: known, strings };
      const latex = formulaOnLine(text, parts, dialect, config, limits, () => joinedToNeighbour(document, line, dialect, limits, start));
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
 * The `require('./render.js')` below is the one and only thing that pulls
 * MathJax into memory. It must stay a real runtime require of the sibling
 * `render.js` next to the built `dist/extension.js`; `esbuild.js` marks
 * `./render.js` external so the bundler leaves this call alone. It is a
 * `require` and not an `import()`: Node keeps a module loaded through the
 * ESM loader for the life of the process, while a CommonJS module can be
 * dropped from `require.cache` and collected.
 */
async function renderCached(latex: string): Promise<string | undefined> {
  const color = themeColor();
  const key = `${color}\0${latex}`;
  const hit = renderCache.get(key);
  if (hit !== undefined) return hit || undefined;
  return (await renderAndCache(latex, color, key)) || undefined;
}

/** The renderer chunk, loaded on first use (see {@link renderCached}). */
function renderer(): RenderModule {
  releaseWhenIdle();
  renderModule = renderModule ?? (require('./render.js') as RenderModule);
  return renderModule;
}

/**
 * Render a formula that is not in the render cache, and cache the result
 * under `key`. Returns what was cached: the data URI, or `''` for a failure
 * that would happen again; `undefined` for a failure worth retrying, which is
 * not cached.
 */
/**
 * Render `latex` and cache the outcome under `key`. Returns the data URI, `''`
 * for a formula that cannot be drawn, `undefined` for a first run into the
 * time limit, and `null` for a stop on a short first try (`quick`), which is
 * neither cached nor counted as a failure.
 */
async function renderAndCache(latex: string, color: string, key: string, quick = false): Promise<string | undefined | null> {
  try {
    const { dataUri } = await renderer().renderToDataUri(latex, color, quick ? { quick: true } : undefined);
    renderCache.set(key, dataUri, dataUri.length);
    return dataUri;
  } catch (err) {
    if (quick && err instanceof Error && err.message === 'render exceeded the short time limit') {
      shortStops.set(fingerprint(key), true, 1);
      return null;
    }
    // A formula that failed once fails the same way next time (too long, a
    // TeX error, an oversized SVG), and the visible-range preview asks for it
    // again on every scroll, so the failure is remembered. Without this the
    // render was retried and the failure logged on every pass, growing the
    // log without bound. Only the time limit depends on load, so a formula
    // that runs into it is tried once more, on a later request; if it runs
    // into the limit again, that failure is remembered too.
    const timeLimit = isTransientRenderFailure(err);
    const mark = timeLimit ? fingerprint(key) : '';
    const remembered = !timeLimit || timeLimitStrikes.get(mark) !== undefined;
    if (timeLimit) timeLimitStrikes.set(mark, true, 1);
    if (remembered) renderCache.set(key, '', key.length);
    else transientRenderFailures++;
    logFailure('render', JSON.stringify(excerpt(latex)), err);
    return remembered ? '' : undefined;
  }
}

/** True for a render that ran into the renderer's time limit, which may not happen on a quieter turn. */
function isTransientRenderFailure(err: unknown): boolean {
  return err instanceof Error && err.message === 'render exceeded time budget';
}

/** Hover provider: the primary way formulas are surfaced. */
const hoverProvider: vscode.HoverProvider = {
  async provideHover(document, position, token): Promise<vscode.Hover | undefined> {
    // A hover delivered after deactivation renders nothing.
    if (!active) return undefined;
    // LaTeX Workshop's own hover already shows the formula; a second image
    // in the same hover box would only repeat it. The inline preview, which
    // LaTeX Workshop does not have, is unaffected.
    if (languageOf(document) === 'latex' && docs().hoverIsTaken(vscode, docSettingsEpoch, document)) return undefined;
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
    } else if (isDocLanguage(languageOf(document))) {
      // A document's TeX that does not render (an unknown macro) is the
      // author's own text, which may hold a code fence: nothing is shown.
      return undefined;
    } else {
      // The renderer produced nothing; the LaTeX the engine built still
      // beats an empty hover.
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
async function updateDecorations(
  editor: vscode.TextEditor | undefined,
  chain: PassChain = { passes: 1, resolved: 0, skip: new Set(), deferred: new Set(), retried: new Set(), stops: 0, deferredStops: 0, shortStops: 0 }
): Promise<void> {
  if (!editor || !active) return;
  passEditor = editor;

  // Claim this pass before the first await; anything that lands later wins.
  // A settings change bumps the generation as well (see onSettingsChanged),
  // so turning the preview off supersedes a pass that is still rendering.
  const generation = ++decorationGeneration;

  // What this pass is computed against, taken before anything is scanned.
  const pass: SettledPass = {
    seq: requestSeq.get(editor) ?? 0,
    version: editor.document.version,
    epoch: paintEpoch
  };
  const transientBefore = transientRenderFailures;

  const config = currentConfig();
  const wanted = config.enable && config.inline && supports(languageOf(editor.document));
  const targets = wanted ? inlineTargets(editor, config) : undefined;
  if (!targets) {
    clearDecorations(editor);
    settled.set(editor, pass);
    return;
  }

  // The colour is taken once: a theme change can now arrive between two
  // renders, and the paint below must be keyed by the colour it drew in.
  const color = themeColor();
  const drawn: Array<{ line: number; latex: string; dataUri: string }> = [];
  const keyOf = (target: LineFormula): string => `${color}\0${target.latex}`;
  const draw = (target: LineFormula, dataUri: string): void => {
    if (target.line < editor.document.lineCount) drawn.push({ line: target.line, latex: target.latex, dataUri });
  };
  // What is still to render, in turn: formulas not tried before, then those
  // stopped on a short first try, then those that ran into the time limit
  // before (see MAX_SHORT_STOPS and timeLimitStrikes).
  const fresh: LineFormula[] = [];
  const deferred: LineFormula[] = [];
  const struck: LineFormula[] = [];
  for (const target of targets) {
    const key = keyOf(target);
    const hit = renderCache.get(key);
    if (hit !== undefined) {
      if (hit) draw(target, hit);
      continue;
    }
    if (chain.skip.has(key) || chain.retried.has(key)) continue;
    if (chain.deferred.has(key)) {
      deferred.push(target);
      continue;
    }
    // No formula has been slow: nothing to look up, and nothing to hash.
    if (timeLimitStrikes.size === 0 && shortStops.size === 0) {
      fresh.push(target);
      continue;
    }
    const mark = fingerprint(key);
    if (timeLimitStrikes.get(mark) !== undefined) struck.push(target);
    // A stop on a short first try in an earlier request counts only once
    // this request has run into the time limit itself: until then it is in
    // screen order like any other, since a screen of large formulas that
    // the render cache cannot hold would otherwise keep its top ones waiting.
    else if (chain.stops > 0 && shortStops.get(mark) !== undefined) deferred.push(target);
    else fresh.push(target);
  }
  // Time spent rendering in this pass (see PASS_RENDER_BUDGET_MS); whether it
  // rendered a formula not tried before; whether it has stopped rendering;
  // whether it stopped a deferred formula at the full limit, or on its
  // second short try (see DEFERRED_FULL_STOPS).
  let spent = 0;
  let renderedFresh = false;
  let ended = false;
  let stoppedDeferred = false;
  let retried = false;
  // A formula stopped on its short try in an earlier request, not this one,
  // has its turn among the deferred ones but none of their limits: it gets
  // its full try, and the passes go on while each gets further.
  type Turn = 'fresh' | 'deferred' | 'remembered' | 'struck';
  const queue: Array<[Turn, LineFormula]> = [
    ...fresh.map((t): [Turn, LineFormula] => ['fresh', t]),
    ...deferred.map((t): [Turn, LineFormula] => [chain.deferred.has(keyOf(t)) ? 'deferred' : 'remembered', t]),
    ...struck.map((t): [Turn, LineFormula] => ['struck', t])
  ];
  for (const [turn, target] of queue) {
    const key = keyOf(target);
    // The same formula on two lines: the first render decided both. Looked
    // up before the pass can end: a repeat past the point where the budget
    // ran out is drawn by this pass, which may be the last of the request.
    const hit = renderCache.get(key);
    if (hit !== undefined) {
      if (hit) draw(target, hit);
      continue;
    }
    // A formula already known to be slow is rendered only in a pass that
    // rendered no new formula, so what such a pass drew is painted before
    // a render that may run into the time limit.
    if (ended || (turn !== 'fresh' && renderedFresh) || spent >= PASS_RENDER_BUDGET_MS) {
      ended = true;
      continue;
    }
    if (chain.skip.has(key) || chain.retried.has(key) || (turn === 'fresh' && chain.deferred.has(key))) continue;
    // A render runs synchronously; without a yield between them a pass
    // held the thread to its end, and no newer pass could stop it. The
    // yield comes before the first render too: the pass starts inside a
    // timer, and an immediate queued there runs before the next timers,
    // so without it the first two renders ran with no timer between them.
    await yieldToEventLoop();
    // A scroll, a settings change or a theme change during the pass
    // supersedes it entirely; painting now would put the previous screen's
    // formulas on the new one. So does an edit, whose event schedules the
    // pass for the new text. A scroll or an edit is seen here at once, by
    // the request it made, not only once its own pass starts.
    if (
      generation !== decorationGeneration ||
      editor.document.version !== pass.version ||
      (requestSeq.get(editor) ?? 0) !== pass.seq
    ) {
      return;
    }
    // Loading the renderer chunk is not render time: on the first pass of
    // a session it would take a third of the budget. A load that fails is
    // reported by the render below.
    if (!renderModule) {
      try {
        renderer();
      } catch {
        // Reported by renderAndCache.
      }
    }
    // A new formula gets a short first try once the request has run into the
    // time limit; a deferred one gets its full try, or, once the request has
    // stopped DEFERRED_FULL_STOPS of them there, one more short try.
    const quick =
      turn === 'fresh'
        ? chain.stops > 0 && chain.shortStops < MAX_SHORT_STOPS
        : turn === 'deferred' && chain.deferredStops >= DEFERRED_FULL_STOPS;
    const started = performance.now();
    const dataUri = await renderAndCache(target.latex, color, key, quick);
    spent += performance.now() - started;
    if (generation !== decorationGeneration) return;
    if (turn === 'fresh') renderedFresh = true;
    if (dataUri === null) {
      // Stopped on a short try: a first one defers the formula to its full
      // try; a second one leaves it for a later request.
      chain.deferred.add(key);
      if (turn === 'fresh') {
        chain.shortStops++;
      } else {
        chain.retried.add(key);
        retried = true;
      }
    } else if (dataUri === undefined) {
      // Ran into the time limit: skipped for the rest of the request.
      chain.stops++;
      chain.skip.add(key);
      if (turn === 'deferred') {
        chain.deferredStops++;
        stoppedDeferred = true;
      }
    } else if (dataUri) {
      draw(target, dataUri);
    }
  }
  if (generation !== decorationGeneration) return;

  // Where the request stands, and whether a formula is left for the next
  // pass. A formula drawn or known to fail counts 2; one skipped after
  // running into the time limit, or waiting for its full try, counts 1. So
  // a pass that only stops a deferred formula gets no further; the chain
  // goes on after it only for the first DEFERRED_FULL_STOPS such stops, and
  // after a pass of second short tries, each formula's last this request.
  let resolved = 0;
  let unreached = false;
  for (const target of targets) {
    const key = keyOf(target);
    if (renderCache.get(key) !== undefined) {
      resolved += 2;
    } else if (chain.skip.has(key)) {
      resolved++;
    } else {
      unreached = true;
      if (chain.deferred.has(key)) resolved++;
    }
  }

  // Only a pass that had nothing left to retry or to reach may let later
  // cursor moves be skipped. A formula that ran into the time limit earlier
  // in the request is left to retry, from whichever pass skipped it.
  if (transientRenderFailures === transientBefore && !unreached && chain.skip.size === 0) settled.set(editor, pass);

  // Formulas left unreached go to the next pass of this request, at once,
  // while each pass gets further than the last (the render cache holds 2 MB,
  // so a screen of huge formulas can evict its own early ones), or stopped a
  // deferred formula, or gave second short tries, and the chain is short. The next pass takes the debounce timer's slot, so a newer event
  // cancels it and starts a request of its own; a request already waiting
  // keeps its turn. Armed before the paint below, which can return early.
  if (
    unreached &&
    (resolved > chain.resolved || stoppedDeferred || retried) &&
    chain.passes < MAX_PASSES_PER_REQUEST &&
    !debounceTimer &&
    (requestSeq.get(editor) ?? 0) === pass.seq
  ) {
    const next: PassChain = { ...chain, passes: chain.passes + 1, resolved };
    debounceTimer = setTimeout(() => {
      debounceTimer = undefined;
      updateDecorations(editor, next);
    }, 0);
  }

  // The same formulas on the same lines of the same document version are
  // already on screen; sending them again costs a renderer round trip and a
  // Uri.parse of every data URI for nothing. Any edit bumps the version, so
  // decorations VS Code has moved with the text are always redrawn.
  const version = pass.version;
  drawn.sort((a, b) => a.line - b.line);
  let key = color;
  for (const item of drawn) key += `\n${item.line}\0${item.latex}`;
  const previous = painted.get(editor);
  if (previous && previous.version === version && previous.key === key) return;

  const decorations: vscode.DecorationOptions[] = drawn.map((item) => {
    const end = editor.document.lineAt(item.line).range.end;
    return {
      range: new vscode.Range(end, end),
      renderOptions: {
        after: {
          contentIconPath: vscode.Uri.parse(item.dataUri),
          margin: '0 0 0 1.5em'
        }
      }
    };
  });
  editor.setDecorations(inlineDecorationType(), decorations);
  painted.set(editor, { version, key, count: decorations.length });
}

/**
 * The formulas an inline pass draws, or `undefined` when the language's
 * table could not be loaded.
 *
 * `visibleRanges` is empty for an editor that is not currently on screen,
 * in which case there is nothing to scan and the caret's own line is the
 * only sensible target.
 */
function inlineTargets(editor: vscode.TextEditor, config: ViewerConfig): readonly LineFormula[] | undefined {
  const document = editor.document;
  const ranges = config.inlineScope === 'visibleRange' ? editor.visibleRanges : undefined;
  if (!ranges?.length) return cursorLineFormula(editor);
  const isDoc = isDocLanguage(languageOf(document));
  // A document's results also depend on the settings of other extensions.
  let key = isDoc
    ? `${documentKey(document)}\0${docSettingsEpoch}${docContext(document)}\0${config.maxInline}`
    : `${documentKey(document)}\0${config.maxLength}\0${config.inComments ? 1 : 0}\0${config.maxInline}`;
  for (const range of ranges) key += `\0${range.start.line}-${range.end.line}`;
  const hit = scanCache.get(key);
  if (hit) return hit;
  let found: LineFormula[];
  if (isDoc) {
    try {
      found = docs().formulasOnScreen(vscode, docSettingsEpoch, editor, config.maxInline);
    } catch (err) {
      logFailure('document math', `${languageOf(document)} on screen`, err);
      found = [];
    }
  } else {
    const dialect = engine().dialectFor(languageOf(document), logDialectFailure);
    if (!dialect) return undefined;
    try {
      found = scanVisibleFormulas(editor, dialect, config);
    } catch (err) {
      logFaultOnce('read', `${languageOf(document)} on screen`, err);
      found = [];
    }
  }
  let weight = key.length;
  for (const item of found) weight += item.latex.length + 16;
  scanCache.set(key, found, weight);
  return found;
}

/** Remove the inline preview from `editor`, if it shows one. */
function clearDecorations(editor: vscode.TextEditor): void {
  const previous = painted.get(editor);
  if (!previous || previous.count === 0 || !decorationType) return;
  editor.setDecorations(decorationType, []);
  painted.set(editor, { version: editor.document.version, key: '', count: 0 });
}

/**
 * The caret line's formula, as a one-element list, for `cursorLine` scope;
 * `undefined` when the language's table could not be loaded.
 */
function cursorLineFormula(editor: vscode.TextEditor): LineFormula[] | undefined {
  const position = editor.selection.active;
  const document = editor.document;
  if (isDocLanguage(languageOf(document))) {
    // A document formula is drawn at the end of the line where it ends.
    if (!currentConfig().enable) return [];
    const found = docFormulaAt(document, position);
    return found ? [found] : [];
  }
  const latex = computeLatex(document, position);
  if (latex === null) return undefined;
  return latex ? [{ line: position.line, latex }] : [];
}

/**
 * Coalesce inline redraws while the cursor is still moving.
 *
 * Most events need no redraw at all, and those return before a timer is
 * armed: with the preview off (the default) only an editor that still shows
 * an old preview needs a pass, to clear it; and in `visibleRange` scope a
 * cursor move changes nothing on screen once the editor's last pass is
 * current (see {@link isSettled}). A cursor move still redraws an editor that
 * has never had a pass, one whose last pass left a time-budget failure to
 * retry, ran out of its render budget or was pre-empted, one edited since,
 * and one that reports no visible ranges (the pass then falls back to the
 * cursor line).
 *
 * @param cursorOnly true when the event was a selection change
 */
function scheduleUpdate(editor: vscode.TextEditor | undefined, cursorOnly = false): void {
  if (!editor || !active) return;
  const config = currentConfig();
  const showsPreview = (painted.get(editor)?.count ?? 0) > 0;
  if (!config.enable || !config.inline || !supports(languageOf(editor.document))) {
    if (!showsPreview) return;
  } else if (
    cursorOnly &&
    config.inlineScope === 'visibleRange' &&
    editor.visibleRanges?.length &&
    isSettled(editor)
  ) {
    // With no visible ranges the pass falls back to the cursor line, so a
    // cursor move does matter there.
    return;
  }
  requestSeq.set(editor, (requestSeq.get(editor) ?? 0) + 1);
  if (debounceTimer) clearTimeout(debounceTimer);
  passEditor = editor;
  debounceTimer = setTimeout(() => {
    debounceTimer = undefined;
    updateDecorations(editor);
  }, config.debounceMs);
}

/** Drop the cached settings and clear any preview the new settings hide. */
function onSettingsChanged(): void {
  cachedConfig = undefined;
  // A pass still rendering was computed from the old settings. Supersede it,
  // or turning the preview off mid-pass lets it paint once the renders finish.
  decorationGeneration++;
  paintEpoch++;
  const config = currentConfig();
  if (!config.enable || !config.inline) {
    for (const editor of vscode.window.visibleTextEditors ?? []) clearDecorations(editor);
  }
  scheduleUpdate(vscode.window.activeTextEditor);
}

export function activate(context: vscode.ExtensionContext): void {
  extensionSubscriptions = context.subscriptions;
  active = true;

  // One hover provider for every language id the dialect registry claims: a
  // single registration (one adapter, one RPC, one entry in the workbench's
  // hover registry) instead of one per id. Matching is the same, because an
  // array selector scores each language id exactly as it would alone. No
  // dialect table is read here; each is read on its language's first use.
  // The document languages join the same registration; nothing of the
  // document scanner is loaded until one of them is hovered or drawn.
  context.subscriptions.push(vscode.languages.registerHoverProvider([...languageIds(), ...DOC_LANGUAGES], hoverProvider));

  context.subscriptions.push(
    vscode.window.onDidChangeTextEditorSelection((e) => scheduleUpdate(e.textEditor, true)),
    vscode.window.onDidChangeActiveTextEditor((e) => {
      // With no editor, or one the extension does not read, in front, the
      // pass under way and the passes it would chain are of no use, unless
      // their editor is still on screen in another split (a webview or an
      // output panel took the focus).
      if ((!e || !supports(languageOf(e.document))) && passEditor && !(vscode.window.visibleTextEditors ?? []).includes(passEditor)) {
        cancelPasses();
      }
      scheduleUpdate(e);
    }),
    vscode.window.onDidChangeVisibleTextEditors((editors) => {
      // The editor a pass is drawing was closed.
      if (passEditor && !editors.includes(passEditor)) cancelPasses();
    }),
    // Scrolling brings entirely different formulas on screen, so the viewport
    // scope lives or dies on this one.
    vscode.window.onDidChangeTextEditorVisibleRanges((e) => scheduleUpdate(e.textEditor)),
    vscode.workspace.onDidChangeTextDocument((e) => {
      const editor = vscode.window.activeTextEditor;
      if (editor && e.document === editor.document) scheduleUpdate(editor);
    }),
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration('mathViewer')) onSettingsChanged();
      if (e.affectsConfiguration('markdown.math') || e.affectsConfiguration('latex-workshop.hover.preview.enabled')) {
        // What a document renders changed: redraw a preview computed from the old settings.
        docSettingsEpoch++;
        decorationGeneration++;
        paintEpoch++;
        scheduleUpdate(vscode.window.activeTextEditor);
      }
    }),
    vscode.window.onDidChangeActiveColorTheme(() => {
      // The glyph colour is baked into every cached SVG. A pass still
      // rendering draws in the old colour, so it is superseded.
      renderCache.clear();
      decorationGeneration++;
      paintEpoch++;
      scheduleUpdate(vscode.window.activeTextEditor);
    }),
    vscode.commands.registerCommand('mathViewer.toggleInlinePreview', async () => {
      const config = vscode.workspace.getConfiguration('mathViewer');
      await config.update('inlinePreview', !config.get<boolean>('inlinePreview', false), true);
      // The change event normally gets here first; this covers the case where
      // the update resolves before it does.
      onSettingsChanged();
    }),
    vscode.commands.registerCommand('mathViewer.showOutput', () => {
      getOutputChannel().show(true);
    }),
    {
      dispose: () => {
        active = false;
        cancelPasses();
      }
    }
  );

  // The editor that was already open when the extension started raises none
  // of the events above until the user moves, so it gets its first pass now.
  // With the preview off (the default) this returns before reading anything.
  scheduleUpdate(vscode.window.activeTextEditor);
}

export function deactivate(): void {
  // Stops a pass under way at its next check, and the passes it would chain;
  // nothing is scheduled, rendered or painted after this.
  active = false;
  cancelPasses();
  if (idleTimer) clearTimeout(idleTimer);
  idleTimer = undefined;
  decorationType?.dispose();
  decorationType = undefined;
  renderCache.clear();
  latexCache.clear();
  hoverCache.clear();
  scanCache.clear();
  cachedConfig = undefined;
  paintEpoch++;
}
