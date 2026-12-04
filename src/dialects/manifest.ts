/**
 * Which languages have a syntax, without loading any: the one piece of the
 * dialect registry on the activation path.
 *
 * Production build: esbuild defines `MFV_JSON_DIALECTS` as `true` and
 * `DIALECT_MANIFEST` as the `{ languageId: dialectId }` map. Everywhere else
 * (unit tests, probe, watch build) neither is defined and the map is derived
 * from `./syntax`. The switch is a build-time constant, never the
 * environment: `typeof` of an undefined name is safe at runtime, and esbuild
 * folds `typeof true` so the dead branch is dropped from the bundle.
 */

declare const MFV_JSON_DIALECTS: boolean;
declare const DIALECT_MANIFEST: Record<string, string>;

/** Language id -> dialect id. */
let manifest: Record<string, string>;

if (typeof MFV_JSON_DIALECTS === 'boolean' && MFV_JSON_DIALECTS) {
  manifest = DIALECT_MANIFEST;
} else {
  const { syntaxes } = require('./syntax') as typeof import('./syntax');
  manifest = {};
  for (const spec of syntaxes) {
    for (const language of spec.languages) manifest[language] = spec.id;
  }
}

/** True when some dialect claims `languageId`. Never loads a dialect. */
export function hasDialect(languageId: string): boolean {
  return Object.prototype.hasOwnProperty.call(manifest, languageId);
}

/** Every language id some dialect claims. Never loads a dialect. */
export function languageIds(): string[] {
  return Object.keys(manifest);
}

/** The id of the dialect that claims `languageId`, or `undefined`. */
export function dialectIdFor(languageId: string): string | undefined {
  return hasDialect(languageId) ? manifest[languageId] : undefined;
}
