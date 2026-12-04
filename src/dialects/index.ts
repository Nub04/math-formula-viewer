/**
 * The dialect registry: VS Code language id -> dialect, loaded on first use.
 * This module is part of the lazily loaded engine; the activation bundle
 * holds only `./manifest`.
 *
 * Production build (`node esbuild.js --production`): esbuild defines
 * `MFV_JSON_DIALECTS` as `true` and `DIALECT_MANIFEST` as the
 * `{ languageId: dialectId }` map, so the activation bundle carries only that
 * map. A dialect's tables are read from `dist/dialects/<id>.json` the first
 * time a document in one of its languages needs them, and a language the
 * user never opens costs nothing but its manifest entry.
 *
 * Everywhere else (unit tests, probe, watch build) the TypeScript modules in
 * `./all` are used directly, whatever the environment holds: the switch is a
 * build-time constant (see `./manifest`). The two paths are an if/else on purpose: esbuild
 * drops the `require('./all')` from the production bundle only when it sits
 * in the dead branch of a folded condition (code after an early `return` is
 * still bundled).
 */

import { readFileSync } from 'fs';
import { join } from 'path';
import type { Dialect } from '../types';
import { hydrate } from './hydrate';
import { dialectIdFor, hasDialect, languageIds } from './manifest';
import { parseSyntax } from './validate';

declare const MFV_JSON_DIALECTS: boolean;

export { hasDialect, languageIds };

/** Reads one dialect by id. May throw; `dialectFor` catches. */
let load: (dialectId: string) => Dialect;

if (typeof MFV_JSON_DIALECTS === 'boolean' && MFV_JSON_DIALECTS) {
  load = (id) => {
    // A file that is not the table it is named for, or not the shape the
    // engine reads, is treated as unreadable: refused here, once.
    const text = readFileSync(join(__dirname, 'dialects', `${id}.json`), 'utf8');
    return hydrate(parseSyntax(text, id));
  };
} else {
  const { dialects } = require('./all') as typeof import('./all');
  const byId = new Map<string, Dialect>();
  for (const dialect of dialects) byId.set(dialect.id, dialect);
  load = (id) => byId.get(id)!;
}

/** Dialect id -> dialect, or null when it could not be loaded. */
const loaded = new Map<string, Dialect | null>();

/** Receives a dialect that could not be loaded, once per dialect per engine load. */
export type LoadFailureReport = (dialectId: string, err: unknown) => void;

/** Where load failures go when the caller names nowhere: the host console. */
const toConsole: LoadFailureReport = (id, err) => {
  console.error(`math-formula-viewer: dialect ${id} could not be loaded`, err);
};

/**
 * Look up the dialect that handles a VS Code language id, loading it on
 * first use.
 *
 * @param report where a load failure is reported; the extension passes its
 *               output channel. Defaults to the console.
 * @returns the dialect, or `undefined` when the language is unsupported or
 *          its table could not be read or was refused. Such a table is
 *          reported once and not retried while this engine is loaded (the
 *          extension releases the engine when idle, and a reload reads the
 *          table again): the language then renders nothing rather than
 *          anything partial.
 */
export function dialectFor(languageId: string, report: LoadFailureReport = toConsole): Dialect | undefined {
  const id = dialectIdFor(languageId);
  if (id === undefined) return undefined;
  let dialect = loaded.get(id);
  if (dialect === undefined) {
    let failed = false;
    let failure: unknown;
    try {
      dialect = load(id) ?? null;
    } catch (err) {
      dialect = null;
      failed = true;
      failure = err;
    }
    // Remembered before it is reported, so a reporter that throws cannot
    // make the load run again.
    loaded.set(id, dialect);
    if (failed) report(id, failure);
  }
  return dialect ?? undefined;
}
