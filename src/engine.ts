/**
 * The formula engine: everything between a line of text and its LaTeX.
 *
 * Loaded on first use by `extension.ts` (a runtime `require('./engine')`
 * in the production build, where it is `dist/engine.js`), so activating the
 * extension costs only the language manifest. The parser, the emitter, the
 * shared vocabulary and the syntax loader arrive together the first time a
 * document in a supported language is hovered or scanned.
 */

export { dialectFor } from './dialects/index';
export { classifyRegion, extractAtCursor, scanLine, splitLineComment } from './extract';
export { codeOf, continuesAbove, expressionLatex, formulasInCode, opensBelow, viewContext, VIEW_LINES } from './line';
export { termEngine } from './termload';
