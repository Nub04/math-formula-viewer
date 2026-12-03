/**
 * The dialect registry.
 *
 * Adding a language means adding one `Dialect` module and listing it in
 * `dialects` below; nothing else in the pipeline needs to change. The lookup
 * table is built once at module load by walking each dialect's `languages`,
 * so a language id claimed by two dialects resolves to the later one.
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

/**
 * VS Code language id -> owning dialect. Exported so the activation code can
 * enumerate the language ids it must register providers for.
 */
export const dialectByLanguage = new Map<string, Dialect>();

for (const dialect of dialects) {
  for (const language of dialect.languages) {
    dialectByLanguage.set(language, dialect);
  }
}

/**
 * Look up the dialect that handles a VS Code language id.
 *
 * @returns the dialect, or `undefined` when the language is unsupported.
 */
export function dialectFor(languageId: string): Dialect | undefined {
  return dialectByLanguage.get(languageId);
}
