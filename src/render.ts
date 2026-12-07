/**
 * LaTeX -> SVG rendering.
 *
 * This module is a separate esbuild entry point (`dist/render.js`) because it
 * pulls in the whole of MathJax. `extension.ts` reaches it through a runtime
 * `require('./render.js')` so that activation never pays for MathJax unless a
 * formula actually has to be drawn, and drops it from Node's module cache
 * again once it has been idle for a while.
 *
 * The output of MathJax is not trusted blindly: everything that comes back is
 * pushed through `unwrapSvg` -> `sanitizeSvg` -> colour injection before it is
 * turned into a `data:` URI, and both the input LaTeX and the resulting SVG are
 * size-capped.
 *
 * Must not import 'vscode'.
 */

import { Script } from 'vm';

import { mathjax } from 'mathjax-full/js/mathjax.js';
import { TeX } from 'mathjax-full/js/input/tex.js';
import { SVG } from 'mathjax-full/js/output/svg.js';
import { liteAdaptor } from 'mathjax-full/js/adaptors/liteAdaptor.js';
import { RegisterHTMLHandler } from 'mathjax-full/js/handlers/html.js';
// Each configuration module registers its package with MathJax when it is
// loaded. Importing these two directly, rather than `AllPackages`, keeps the
// other ~30 TeX packages (mhchem, physics, bussproofs, ...) out of the bundle:
// they were loaded and registered on every first render only to be filtered
// out of the package list below.
import 'mathjax-full/js/input/tex/base/BaseConfiguration.js';
import 'mathjax-full/js/input/tex/ams/AmsConfiguration.js';
import { MapHandler } from 'mathjax-full/js/input/tex/MapHandler.js';
import type { LiteElement } from 'mathjax-full/js/adaptors/lite/Element.js';

import type { RenderResult } from './types';

/**
 * The one thing the initialised MathJax pipeline is used for: LaTeX in,
 * serialized HTML (containing the `<svg>`) out.
 */
interface RenderEngine {
  /** Throws {@link RenderStopped} when the render runs into `limitMs`. */
  convert(latex: string, limitMs: number): string;
}

/**
 * Lazily built on first render, then reused for as long as this module is
 * loaded. The extension releases the module when idle (see `extension.ts`),
 * and the next render builds a new pipeline in a fresh copy.
 */
let engine: RenderEngine | undefined;

/**
 * The font metrics MathJax renders against, in pixels. `EX_PX` is also the
 * factor that converts the ex-unit sizes MathJax puts on the root `<svg>` tag
 * into the absolute pixel sizes baked into the data URI.
 */
const EM_PX = 14;
const EX_PX = 7;

/**
 * Widest and tallest formula drawn, in pixels. TeX can ask for any size
 * (`\hspace{1000000em}x` came out 15,837,113 px wide), and the hover and
 * the editor would be asked to lay out an image that size. A larger formula
 * is refused like any other that cannot be drawn. An em is about 15.8 px in
 * the drawing, so this is about 258 em; the widest formula the correctness
 * corpus draws is 425 px.
 */
const MAX_PX = 4096;

/**
 * Longest one render may run, in milliseconds. The render is stopped when it
 * gets there, not measured once it returns: each level of a nested
 * `\xrightarrow` about doubles the cost, and depth 22 (309 characters) took
 * about 18 s. The inline pass budget in `extension.ts` counts on no render
 * running longer than this.
 */
const RENDER_LIMIT_MS = 250;

/** The message of a render stopped at RENDER_LIMIT_MS; `extension.ts` matches it. */
const TIME_LIMIT_MESSAGE = 'render exceeded time budget';

/**
 * The limit of a short first try (`{ quick: true }`). Once one formula in a
 * redraw has run into RENDER_LIMIT_MS, `extension.ts` tries each formula it
 * has not tried before under this limit first, and defers the ones it stops,
 * so that formulas which draw in a few milliseconds are not left behind ten
 * slow ones at 250 ms each. A stop here says only that the formula takes
 * longer than this; the deferred formula gets RENDER_LIMIT_MS later.
 */
const QUICK_LIMIT_MS = 20;

/** The message of a render stopped at QUICK_LIMIT_MS; `extension.ts` matches it. */
const QUICK_LIMIT_MESSAGE = 'render exceeded the short time limit';

/** A render stopped at its limit. */
class RenderStopped extends Error {}

/** How one render is to be run. */
export interface RenderOptions {
  /** A short first try: stop at QUICK_LIMIT_MS instead of RENDER_LIMIT_MS. */
  quick?: boolean;
}

/**
 * Where {@link runBounded} puts the work for the script to call: a key in the
 * global symbol registry, set for the length of one render only.
 */
const BOUNDED_WORK = Symbol.for('mathFormulaViewer.boundedRender');

/**
 * Node stops a script run with a `timeout` once the time is up, together with
 * every function the script calls, wherever it was defined. The script only
 * calls the work. It is compiled once and run in this context, so errors from
 * the work stay this realm's `Error`s. Each run costs about 0.1 ms, for the
 * watchdog Node starts for the timeout.
 */
const boundedScript = new Script("globalThis[Symbol.for('mathFormulaViewer.boundedRender')]()");

/** Run `work`, synchronous, and stop it after `limitMs` (a whole number of ms). */
function runBounded<T>(work: () => T, limitMs: number): T {
  const scope = globalThis as unknown as Record<symbol, unknown>;
  scope[BOUNDED_WORK] = work;
  try {
    return boundedScript.runInThisContext({ timeout: limitMs }) as T;
  } catch (err) {
    if ((err as { code?: unknown } | null)?.code === 'ERR_SCRIPT_EXECUTION_TIMEOUT') {
      throw new RenderStopped(limitMs === RENDER_LIMIT_MS ? TIME_LIMIT_MESSAGE : QUICK_LIMIT_MESSAGE);
    }
    throw err;
  } finally {
    delete scope[BOUNDED_WORK];
  }
}

/**
 * The TeX packages this renderer is willing to load.
 *
 * `html` is deliberately absent: it is the package that defines `\href`,
 * `\class`, `\style` and `\data`, i.e. everything that lets a formula reach
 * back out into the host document. Leaving it out is the first line of
 * defence; `sanitizeSvg` is the second.
 *
 * `noundefined` is absent as well: it draws an unknown control sequence as
 * its name in red, which is a wrong formula, not a formula. Without it an
 * unknown control sequence is a TeX error, and the formula is not drawn.
 *
 * `newcommand` and `configmacros` are absent too. Nothing the extension
 * draws needs a definition: code formulas use only built-in macros, and the
 * document scanner expands a document's own macros before the TeX gets
 * here. Without them `\newcommand`, `\def`, `\let` and `\newenvironment`
 * are unknown control sequences, so a formula cannot define anything.
 * (`\DeclareMathOperator` is part of `ams`; {@link resetState} clears it.)
 */
const ALLOWED_PACKAGES = ['base', 'ams'];

/**
 * The MathJax tables a formula can write to: what `\newcommand`, `\def`,
 * `\let`, `\newenvironment` and `\DeclareMathOperator` define. They are
 * global to the pipeline, so without a reset one formula's definition
 * changes every later formula, in any document and any language.
 */
const DEFINITION_MAPS = ['new-Command', 'new-Delimiter', 'new-Environment', 'ams-declare-ops'];

/**
 * Put the pipeline back as it was built: no definitions, no labels, no
 * equation numbers. Run after every formula, whether it rendered or threw.
 * A table whose shape is not the one this code knows fails the render
 * instead of leaving state behind.
 */
function resetState(tex: TeX<unknown, unknown, unknown>): void {
  tex.reset();
  for (const name of DEFINITION_MAPS) {
    const table = MapHandler.getMap(name) as unknown as { map?: unknown } | undefined;
    if (table === undefined) continue;
    if (!(table.map instanceof Map)) throw new Error(`renderer cannot reset ${name}`);
    table.map.clear();
  }
}

/**
 * Build (or return the already-built) MathJax pipeline.
 *
 * Everything here is done once per load of this module: an idle release
 * drops the module, and the next load builds it again. The adaptor is the
 * lite (no DOM) adaptor, the input jax is TeX restricted to
 * `ALLOWED_PACKAGES`, and the output jax is SVG with a local font cache so
 * that each rendered formula is self-contained and can stand alone inside a
 * data URI.
 */
async function getEngine(): Promise<RenderEngine> {
  if (engine) {
    return engine;
  }

  const adaptor = liteAdaptor();
  const handler = RegisterHTMLHandler(adaptor);

  const tex = new TeX({
    packages: ALLOWED_PACKAGES,
    maxMacros: 200,
    maxBuffer: 32 * 1024,
    // Do not let MathJax swallow a TeX error into a rendered error box; the
    // caller wants to know that nothing was produced.
    formatError: (_jax: unknown, error: unknown): never => {
      throw error;
    }
  });
  const svg = new SVG({ fontCache: 'local' });
  const doc = mathjax.document('', { InputJax: tex, OutputJax: svg });
  // A render stopped part way never gets to its reset, but the new TeX input
  // above made its own empty definition tables as it was configured, in
  // place of the old ones (test/render-state.js checks the canaries after
  // each stop).

  const built: RenderEngine = {
    convert(latex: string, limitMs: number): string {
      let stopped = false;
      try {
        return runBounded(() => {
          const node: LiteElement = doc.convert(latex, {
            display: true,
            em: EM_PX,
            ex: EX_PX,
            containerWidth: 640
          });
          return adaptor.outerHTML(node);
        }, limitMs);
      } catch (err) {
        stopped = err instanceof RenderStopped;
        throw err;
      } finally {
        if (stopped) {
          // Stopped part way, at any point inside MathJax: nothing in this
          // pipeline is trusted again. The next render builds a new one.
          mathjax.handlers.unregister(handler);
          if (engine === built) engine = undefined;
        } else {
          resetState(tex);
        }
      }
    }
  };
  engine = built;
  return engine;
}

/**
 * Remove everything from an SVG that could execute, fetch, or navigate.
 *
 * In order: paired active elements, self-closing active elements, `on*` event
 * handler attributes, any `href`/`xlink:href` that is not a same-document
 * fragment, every `style` attribute, and any `url(...)` that is not a
 * same-document fragment.
 *
 * MathJax's own drawing uses no `style` inside the SVG (the one on the root
 * tag is dropped anyway, see {@link renderToDataUri}); only `\mmlToken` can
 * put one there, and CSS can spell `url(` with escapes, so none is kept. A
 * `url(` can also arrive in `fill` and `stroke` (`mathbackground`,
 * `mathcolor`), relative or quoted as `&quot;`: any that does not start with
 * `#` becomes `none`.
 */
export function sanitizeSvg(svg: string): string {
  return svg
    .replace(/<\s*(script|foreignObject|iframe|image)\b[\s\S]*?<\s*\/\s*\1\s*>/gi, '')
    .replace(/<\s*(script|foreignObject|iframe|image)\b[^>]*\/?>/gi, '')
    .replace(/\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(
      /(\s(?:xlink:)?href\s*=\s*)(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi,
      (
        _match: string,
        prefix: string,
        doubleQuoted: string | undefined,
        singleQuoted: string | undefined,
        bare: string | undefined
      ): string => {
        const value = doubleQuoted ?? singleQuoted ?? bare ?? '';
        return value.startsWith('#') && /^#[A-Za-z0-9_.:-]+$/.test(value)
          ? `${prefix}"${value}"`
          : '';
      }
    )
    .replace(/\sstyle\s*=\s*(?:"[^"]*"|'[^']*')/gi, '')
    .replace(/url\(\s*(?!(?:['"]|&quot;|&#0*3[49];|&apos;)?\s*#)[^)]*\)/gi, 'none');
}

/**
 * Assert that a sanitized SVG really is inert, and throw if it is not.
 *
 * {@link sanitizeSvg} is a set of regexes over serialized markup, and regexes
 * over markup are exactly the kind of defence that fails quietly when the
 * input takes a shape they did not anticipate. This is the audit *after* the
 * fact: it does not try to clean anything, it only refuses to emit a document
 * that still contains something executable. A throw here surfaces in the
 * extension's log and costs the user a formula; a miss would put an active
 * SVG into a webview.
 */
export function assertInert(svg: string): void {
  const offences: Array<[RegExp, string]> = [
    // `use` is deliberately absent: the local font cache emits `<use>` against
    // same-document `<path>` ids, and that is the mechanism that makes each
    // formula self-contained. Its href is already fragment-only by the time
    // this runs, which the external-reference rule below re-checks.
    [/<\s*(script|foreignObject|iframe|image|set|animate)\b/i, 'active element'],
    [/\son[a-z]+\s*=/i, 'event handler attribute'],
    [/javascript\s*:/i, 'javascript: URL'],
    [/<!\s*ENTITY/i, 'entity declaration'],
    // Any href that is not a same-document fragment; sanitizeSvg strips these,
    // so one surviving means a shape it did not match.
    [/\s(?:xlink:)?href\s*=\s*(?!"#)/i, 'external reference'],
    [/\sstyle\s*=/i, 'style attribute'],
    [/url\(\s*(?!(?:['"]|&quot;|&#0*3[49];|&apos;)?\s*#)/i, 'off-document url']
  ];
  for (const [pattern, what] of offences) {
    if (pattern.test(svg)) throw new Error(`sanitized svg still contains ${what}`);
  }
}

/**
 * Pull the bare `<svg>...</svg>` out of whatever wrapper markup MathJax
 * serialized around it.
 */
export function unwrapSvg(html: string): string {
  const start = html.indexOf('<svg');
  const end = html.lastIndexOf('</svg>');
  if (start < 0 || end < 0) {
    throw new Error('renderer produced no svg');
  }
  return html.slice(start, end + 6);
}

/**
 * Stamp the caller's colour onto the root `<svg>` tag. Anything that is not a
 * plain 3-to-8 digit hex colour is rejected outright so that nothing can be
 * smuggled into the tag through this parameter.
 */
function injectColor(svg: string, color: string): string {
  const safe = /^#[0-9a-fA-F]{3,8}$/.test(color) ? color : '#cccccc';
  return svg.replace('<svg ', `<svg color="${safe}" fill="${safe}" `);
}

/** A size as MathJax writes it for a formula of sane size: a plain number of ex. */
const PLAIN_EX = /^\d+(?:\.\d+)?ex$/;

/** `value` in pixels, when it is a plain number of ex; otherwise `undefined`. */
function plainExToPx(value: string | undefined): number | undefined {
  return value !== undefined && PLAIN_EX.test(value) ? parseFloat(value) * EX_PX : undefined;
}

/**
 * True when the size on MathJax's root `<svg>` tag can be read and is within
 * MAX_PX on both axes. A size in any other form is refused, not passed: from
 * 1e21 on MathJax writes `2.262443438914027e+21ex`, which a looser pattern
 * read as no size at all. The one other form allowed is a width of exactly
 * `100%` (a formula with `\tag`), whose own width is then the `min-width` of
 * the root style; that must be a plain size within the limit too.
 */
function rootSizeAllowed(root: string): boolean {
  const attribute = (name: string): string | undefined => root.match(new RegExp(`\\s${name}="([^"]*)"`))?.[1];
  const height = plainExToPx(attribute('height'));
  if (height === undefined || height > MAX_PX) return false;
  const width = attribute('width');
  const ownWidth = width === '100%' ? attribute('style')?.match(/(?:^|;)\s*min-width:\s*([^;]*?)\s*(?:;|$)/)?.[1] : width;
  const px = plainExToPx(ownWidth);
  return px !== undefined && px <= MAX_PX;
}

/**
 * Render one LaTeX string to a `data:image/svg+xml;base64,...` URI.
 *
 * @param latex the formula, already emitted by `emit.ts`
 * @param color a `#rrggbb` (or `#rgb`/`#rrggbbaa`) colour for the glyphs
 * @param options `quick` for a short first try (see QUICK_LIMIT_MS)
 */
export async function renderToDataUri(latex: string, color: string, options?: RenderOptions): Promise<RenderResult> {
  if (latex.length > 4000) {
    throw new Error('formula too long');
  }
  const active = await getEngine();
  const started = Date.now();
  const html = active.convert(latex, options?.quick === true ? QUICK_LIMIT_MS : RENDER_LIMIT_MS);
  // Kept behind the limit enforced while the render runs (runBounded).
  if (Date.now() - started > RENDER_LIMIT_MS) {
    throw new Error(TIME_LIMIT_MESSAGE);
  }
  const drawn = unwrapSvg(html);
  if (!rootSizeAllowed(drawn.slice(0, drawn.indexOf('>') + 1))) {
    throw new Error(`rendered formula wider or taller than ${MAX_PX} px`);
  }
  let svg = injectColor(sanitizeSvg(drawn), color);
  // Rewrite the root tag MathJax produced. Two of its habits break the image
  // outright once it is a `data:` URI, which Chromium parses as strict XML:
  //
  //   - it puts its own `style="vertical-align: ..."` on the tag, so appending
  //     a second style attribute makes the tag invalid XML and every consumer
  //     shows a broken-image icon instead of the formula;
  //   - it sizes the tag in `ex` units, which scale with whatever font the
  //     host happens to use — but the size cannot simply be dropped, because
  //     decoration icons (`content: url(...)`) refuse to draw an SVG that has
  //     no intrinsic size at all.
  //
  // So: MathJax's style goes away entirely, and the ex-unit width/height are
  // re-expressed as absolute pixels using the same ex metric the `convert`
  // call declared. The only other form rootSizeAllowed lets through,
  // `width="100%"` for a formula with `\tag`, is left untouched: still valid
  // XML, still an intrinsic size.
  svg = svg.replace(/<svg\b([^>]*)>/, (_match, attributes: string) => {
    let rest = attributes;
    let pixelSize = '';
    for (const name of ['width', 'height']) {
      const exAttr = new RegExp(`\\s${name}="([0-9.]+)ex"`, 'i');
      const found = rest.match(exAttr);
      if (found) {
        pixelSize += ` ${name}="${(parseFloat(found[1]) * EX_PX).toFixed(1)}"`;
        rest = rest.replace(exAttr, '');
      }
    }
    rest = rest.replace(/\sstyle\s*=\s*"[^"]*"/gi, '').replace(/\spreserveAspectRatio="[^"]*"/gi, '');
    return `<svg${rest}${pixelSize} preserveAspectRatio="xMinYMin meet">`;
  });
  if (svg.length > 524288) {
    throw new Error('rendered output too large');
  }
  assertInert(svg);
  return {
    dataUri: `data:image/svg+xml;base64,${Buffer.from(svg, 'utf8').toString('base64')}`,
    bytes: svg.length
  };
}
