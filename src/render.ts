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
  convert(latex: string): string;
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
  RegisterHTMLHandler(adaptor);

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

  engine = {
    convert(latex: string): string {
      try {
        const node: LiteElement = doc.convert(latex, {
          display: true,
          em: EM_PX,
          ex: EX_PX,
          containerWidth: 640
        });
        return adaptor.outerHTML(node);
      } finally {
        resetState(tex);
      }
    }
  };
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

/**
 * Render one LaTeX string to a `data:image/svg+xml;base64,...` URI.
 *
 * @param latex the formula, already emitted by `emit.ts`
 * @param color a `#rrggbb` (or `#rgb`/`#rrggbbaa`) colour for the glyphs
 */
export async function renderToDataUri(latex: string, color: string): Promise<RenderResult> {
  if (latex.length > 4000) {
    throw new Error('formula too long');
  }
  const active = await getEngine();
  const started = Date.now();
  const html = active.convert(latex);
  if (Date.now() - started > 250) {
    throw new Error('render exceeded time budget');
  }
  const drawn = unwrapSvg(html);
  // A formula with `\tag` is drawn `width="100%"`, and its own width is a
  // `min-width` in the style of the root tag, which the sanitizer removes;
  // it is held to the same limit as any other width (see MAX_PX).
  const minWidth = drawn.slice(0, drawn.indexOf('>') + 1).match(/\sstyle\s*=\s*"[^"]*\bmin-width:\s*([0-9.]+)ex/i);
  let tooLarge = minWidth !== null && !(parseFloat(minWidth[1]) * EX_PX <= MAX_PX);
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
  // call declared. A width/height in any other form is left untouched — still
  // valid XML, still an intrinsic size (`width="100%"`, for a formula with
  // `\tag`). A width or height over MAX_PX refuses the formula.
  svg = svg.replace(/<svg\b([^>]*)>/, (_match, attributes: string) => {
    let rest = attributes;
    let pixelSize = '';
    for (const name of ['width', 'height']) {
      const exAttr = new RegExp(`\\s${name}="([0-9.]+)ex"`, 'i');
      const found = rest.match(exAttr);
      if (found) {
        const px = parseFloat(found[1]) * EX_PX;
        if (!(px <= MAX_PX)) tooLarge = true;
        pixelSize += ` ${name}="${px.toFixed(1)}"`;
        rest = rest.replace(exAttr, '');
      }
    }
    rest = rest.replace(/\sstyle\s*=\s*"[^"]*"/gi, '').replace(/\spreserveAspectRatio="[^"]*"/gi, '');
    return `<svg${rest}${pixelSize} preserveAspectRatio="xMinYMin meet">`;
  });
  if (tooLarge) {
    throw new Error(`rendered formula wider or taller than ${MAX_PX} px`);
  }
  if (svg.length > 524288) {
    throw new Error('rendered output too large');
  }
  assertInert(svg);
  return {
    dataUri: `data:image/svg+xml;base64,${Buffer.from(svg, 'utf8').toString('base64')}`,
    bytes: svg.length
  };
}
