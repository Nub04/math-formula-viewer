/**
 * Every dialect, imported eagerly.
 *
 * Adding a language means adding one `Dialect` module and listing it in
 * `dialects` below. The production bundle never imports this file:
 * `esbuild.js` loads it at build time, writes each dialect to
 * `dist/dialects/<id>.json` and bakes only the language-id manifest into the
 * activation bundle. Tests and the watch build reach it through `./index`,
 * which falls back to it when no manifest was baked in.
 */

import type { Dialect } from '../types';
import { cDialect } from './c';
import { csharpDialect } from './csharp';
import { hppplDialect } from './hpppl';
import { javaDialect } from './java';
import { javascriptDialect } from './javascript';
import { pythonDialect } from './python';
import { rustDialect } from './rust';

/** Every dialect the extension knows about, in registration order. */
export const dialects: Dialect[] = [
  cDialect,
  pythonDialect,
  rustDialect,
  javaDialect,
  csharpDialect,
  javascriptDialect,
  hppplDialect
];
