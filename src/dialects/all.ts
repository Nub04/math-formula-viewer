/**
 * Every language, imported eagerly, in its runtime form.
 *
 * The production bundle never imports this file: `esbuild.js` loads it at
 * build time and writes each compact syntax to `dist/dialects/<id>.json`.
 * Tests and the watch build reach it through `./index`.
 */

import type { Dialect } from '../types';
import { hydrate } from './hydrate';
import { syntaxes } from './syntax';

export { syntaxes };

/** Every language the extension knows about, in registration order. */
export const dialects: Dialect[] = syntaxes.map(hydrate);
