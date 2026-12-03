/**
 * The Java dialect.
 *
 * Data only: no logic lives here. Java spells the elementary functions exactly
 * as the shared table does, so this module is the `Math.`/`StrictMath.`
 * namespace list plus the handful of methods that have no counterpart
 * elsewhere.
 *
 * Deliberate, do not "correct": `^` is bitwise XOR in Java — there is no
 * exponentiation operator at all — so it renders as `\oplus` and powers only
 * ever come from `Math.pow`.
 */

import type { Dialect, FuncSpec } from '../types';
import { bracePrefix, braceInfix, elementary, mathConstants } from './common';

/** `java.lang.Math` methods with no entry in the shared table. */
const javaFunctions: Record<string, FuncSpec> = {
  ...elementary,
  'floorDiv/2': { latex: '\\left\\lfloor \\frac{#1}{#2} \\right\\rfloor' },
  'floorMod/2': { latex: '#(1)\\bmod #(2)', prec: 19 },
  'nextUp/1': { latex: '\\operatorname{nextUp}\\left(#1\\right)' },
  'nextDown/1': { latex: '\\operatorname{nextDown}\\left(#1\\right)' },
  'ulp/1': { latex: '\\operatorname{ulp}\\left(#1\\right)' },
  'scalb/2': { latex: '#(1)\\cdot 2^{#2}', prec: 30 },
  'copySign/2': { latex: '\\operatorname{sgn}\\left(#2\\right)\\left|#1\\right|' },
  'addExact/2': { latex: '#[1] + #[2]', prec: 20 },
  'subtractExact/2': { latex: '#[1] - #[2]', prec: 20 },
  'multiplyExact/2': { latex: '#[1] \\cdot #[2]', prec: 30 }
};

/** The Java dialect. */
export const javaDialect: Dialect = {
  id: 'java',
  languages: ['java'],
  lineComment: ['//'],
  blockComment: [['/*', '*/']],
  stringDelims: ['"', "'"],
  docMarkers: ['///', '/**'],
  namespaces: ['java.lang.Math.', 'StrictMath.', 'Math.'],
  prefix: bracePrefix,
  infix: braceInfix,
  functions: javaFunctions,
  constants: mathConstants
};
