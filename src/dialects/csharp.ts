/**
 * The C# dialect.
 *
 * Data only: no logic lives here.
 *
 * C# is the one brace language here that spells the elementary functions in
 * PascalCase — `Math.Sqrt`, `Math.Atan2`, `MathF.Pow`. Rather than keep a
 * second copy of the shared table in a different case, the table is run
 * through {@link withCaseVariants}, which registers every entry under its
 * lower-case, UPPER-CASE and Capitalized spellings at import time.
 *
 * Deliberate, do not "correct": `^` is bitwise XOR in C# (and logical XOR on
 * bools); `Math.Pow` is the only exponentiation.
 */

import type { Dialect, FuncSpec } from '../types';
import { bracePrefix, braceInfix, elementary, mathConstants, withCaseVariants } from './common';

/** `System.Math` / `System.MathF` methods with no entry in the shared table. */
const csharpExtras: Record<string, FuncSpec> = {
  // `Math.Truncate` is genuinely mathematical here, unlike the collection
  // `truncate` of every other language, so the spelling lives in this dialect
  // rather than the shared table.
  'truncate/1': { latex: '\\operatorname{trunc}\\left(#1\\right)' },
  'clamp/3': { latex: '\\operatorname{clamp}\\left(#1,\\;#2,\\;#3\\right)' },
  'ieeeRemainder/2': { latex: '#(1)\\bmod #(2)', prec: 19 },
  'copySign/2': { latex: '\\operatorname{sgn}\\left(#2\\right)\\left|#1\\right|' },
  'scaleB/2': { latex: '#(1)\\cdot 2^{#2}', prec: 30 },
  'reciprocalEstimate/1': { latex: '\\frac{1}{#1}' },
  'bitIncrement/1': { latex: '\\operatorname{nextUp}\\left(#1\\right)' },
  'bitDecrement/1': { latex: '\\operatorname{nextDown}\\left(#1\\right)' }
};

/** The C# dialect. */
export const csharpDialect: Dialect = {
  id: 'csharp',
  languages: ['csharp'],
  lineComment: ['//'],
  blockComment: [['/*', '*/']],
  stringDelims: ['"', "'"],
  docMarkers: ['///', '/**'],
  namespaces: ['System.Math.', 'System.MathF.', 'MathF.', 'Math.', 'System.'],
  prefix: bracePrefix,
  infix: braceInfix,
  functions: withCaseVariants({ ...elementary, ...csharpExtras }),
  constants: mathConstants
};
