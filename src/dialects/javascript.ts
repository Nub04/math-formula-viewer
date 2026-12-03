/**
 * The JavaScript / TypeScript dialect.
 *
 * Data only: no logic lives here. TypeScript is included because it is the
 * same expression grammar and the same `Math.` namespace; a type annotation
 * lives outside the expression the extractor hands over, so nothing extra is
 * needed to support it.
 *
 * Deliberate, do not "correct":
 *   - `**` is real exponentiation here (unlike C, Java and C#) and is
 *     right-associative, so `2 ** 3 ** 2` is `2^{3^{2}}`.
 *   - `^` is still bitwise XOR and still renders as `\oplus`.
 *   - The backtick is a string delimiter, so a template literal is treated as
 *     a string and never rendered as mathematics.
 */

import type { ConstSpec, Dialect, FuncSpec, OpSpec } from '../types';
import { bracePrefix, braceInfix, elementary, mathConstants } from './common';

/** `Math` methods with no entry in the shared table. */
const jsFunctions: Record<string, FuncSpec> = {
  ...elementary,
  'fround/1': { latex: '\\operatorname{fround}\\left(#1\\right)' },
  'imul/2': { latex: '#[1] \\cdot #[2]', prec: 30 },
  'clz32/1': { latex: '\\operatorname{clz32}\\left(#1\\right)' },
  'hypot/4': { latex: '\\sqrt{#(1)^{2}+#(2)^{2}+#(3)^{2}+#(4)^{2}}' }
};

/** `**` is the one operator JavaScript adds to the shared brace set. */
const jsInfix: Record<string, OpSpec> = {
  ...braceInfix,
  '**': { prec: 60, assoc: 'right', latex: '#(1)^{#2}' }
};

/** `Math.*` plus the `Number` limits that read as mathematics. */
const jsConstants: Record<string, ConstSpec> = {
  ...mathConstants,
  POSITIVE_INFINITY: { latex: '\\infty' },
  NEGATIVE_INFINITY: { latex: '-\\infty' },
  EPSILON: { latex: '\\varepsilon' }
};

/** The JavaScript / TypeScript dialect. */
export const javascriptDialect: Dialect = {
  id: 'javascript',
  languages: ['javascript', 'javascriptreact', 'typescript', 'typescriptreact'],
  lineComment: ['//'],
  blockComment: [['/*', '*/']],
  stringDelims: ['"', "'", '`'],
  docMarkers: ['///', '/**'],
  namespaces: ['globalThis.Math.', 'Math.', 'Number.'],
  prefix: bracePrefix,
  infix: jsInfix,
  functions: jsFunctions,
  constants: jsConstants
};
