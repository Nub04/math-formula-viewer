/**
 * The dialect registry: VS Code language id -> dialect, loaded on first use.
 *
 * Production build (`node esbuild.js --production`): esbuild defines
 * `process.env.MFV_DIALECTS` as "json" and `DIALECT_MANIFEST` as the
 * `{ languageId: dialectId }` map, so the activation bundle carries only that
 * map. A dialect's tables are read from `dist/dialects/<id>.json` the first
 * time a document in one of its languages needs them, and a language the
 * user never opens costs nothing but its manifest entry.
 *
 * Everywhere else (unit tests, probe, watch build) the TypeScript modules in
 * `./all` are used directly. The two paths are an if/else on purpose: esbuild
 * drops the `require('./all')` from the production bundle only when it sits
 * in the dead branch of a folded condition (code after an early `return` is
 * still bundled).
 */

import { readFileSync } from 'fs';
import { join } from 'path';
import type { Dialect } from '../types';

declare const DIALECT_MANIFEST: Record<string, string>;

/** Language id -> dialect id. */
let manifest: Record<string, string>;
/** Reads one dialect by id. May throw; `dialectFor` catches. */
let load: (dialectId: string) => Dialect;

if (process.env.MFV_DIALECTS === 'json') {
  manifest = DIALECT_MANIFEST;
  load = (id) => {
    const dialect = JSON.parse(readFileSync(join(__dirname, 'dialects', `${id}.json`), 'utf8')) as Dialect;
    // A file that is not the table it is named for is treated as unreadable.
    if (typeof dialect !== 'object' || dialect === null || dialect.id !== id) {
      throw new Error(`dialects/${id}.json does not hold dialect ${id}`);
    }
    return dialect;
  };
} else {
  const { dialects } = require('./all') as typeof import('./all');
  manifest = {};
  const byId = new Map<string, Dialect>();
  for (const dialect of dialects) {
    byId.set(dialect.id, dialect);
    for (const language of dialect.languages) manifest[language] = dialect.id;
  }
  load = (id) => byId.get(id)!;
}

/** Dialect id -> dialect, or null when it could not be loaded. */
const loaded = new Map<string, Dialect | null>();

/** True when some dialect claims `languageId`. Never loads a dialect. */
export function hasDialect(languageId: string): boolean {
  return Object.prototype.hasOwnProperty.call(manifest, languageId);
}

/** Every language id some dialect claims. Never loads a dialect. */
export function languageIds(): string[] {
  return Object.keys(manifest);
}

/**
 * Look up the dialect that handles a VS Code language id, loading it on
 * first use.
 *
 * @returns the dialect, or `undefined` when the language is unsupported or
 *          its table could not be read. A table that cannot be read is
 *          logged once to the extension host console and not retried: the
 *          language then renders nothing rather than anything partial.
 */
export function dialectFor(languageId: string): Dialect | undefined {
  if (!hasDialect(languageId)) return undefined;
  const id = manifest[languageId];
  let dialect = loaded.get(id);
  if (dialect === undefined) {
    try {
      dialect = load(id) ?? null;
    } catch (err) {
      console.error(`math-formula-viewer: dialect ${id} could not be loaded`, err);
      dialect = null;
    }
    loaded.set(id, dialect);
  }
  return dialect ?? undefined;
}
