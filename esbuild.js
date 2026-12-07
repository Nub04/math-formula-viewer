'use strict';

// Five bundles, deliberately.
//
//   dist/extension.js  the activation path: settings, providers, the
//                      { languageId: dialectId } manifest
//   dist/engine.js     lexer, parser, emitter, shared vocabulary and the
//                      syntax loader, loaded by a runtime require the first
//                      time a code document is hovered or scanned
//   dist/terms.js      the term chunk for proof languages (Lean 4), loaded
//                      by a runtime require from the engine the first time
//                      such a document needs it
//   dist/docs.js       math in LaTeX and Markdown documents (settings and
//                      the scanner), loaded by a runtime require the first
//                      time such a document is hovered or scanned
//   dist/render.js     MathJax, loaded lazily by a runtime require
//
// src/extension.ts reaches the renderer through `require('./render.js')`,
// the engine through `require('./engine')` and the document chunk through
// `require('./docs')`. Marking them external is what keeps them runtime
// loads instead of esbuild inlining them back into the activation bundle, so
// they have to resolve, at runtime, next to dist/extension.js.
//
// The production build also writes every language's syntax to
// dist/dialects/<id>.json and bakes only the manifest into the bundles (see
// src/dialects/manifest.ts). A language's syntax is read the first time a
// document in it needs it, so adding a language adds tens of bytes to the
// activation bundle and nothing to the activation heap.

const esbuild = require('esbuild');
const assert = require('assert');
const fs = require('fs');
const Module = require('module');
const path = require('path');

const production = process.argv.includes('--production');
// For measurement only: `--inline-dialects` compiles every language's syntax
// into dist/engine.js instead of dist/dialects/*.json (see the readme).
const inlineDialects = process.argv.includes('--inline-dialects');

/** @type {import('esbuild').BuildOptions} */
const common = {
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node18',
  minify: production,
  sourcemap: !production,
  logLevel: 'warning'
};

/** @type {import('esbuild').BuildOptions} */
const extensionConfig = {
  ...common,
  entryPoints: ['src/extension.ts'],
  outfile: 'dist/extension.js',
  external: ['vscode', './render.js', './engine', './docs']
};

/** @type {import('esbuild').BuildOptions} */
const engineConfig = {
  ...common,
  entryPoints: ['src/engine.ts'],
  outfile: 'dist/engine.js',
  external: ['./terms']
};

/** @type {import('esbuild').BuildOptions} */
const termsConfig = {
  ...common,
  entryPoints: ['src/terms/index.ts'],
  outfile: 'dist/terms.js'
};

/** @type {import('esbuild').BuildOptions} */
const docsConfig = {
  ...common,
  entryPoints: ['src/docs.ts'],
  outfile: 'dist/docs.js'
};

/** @type {import('esbuild').BuildOptions} */
const rendererConfig = {
  ...common,
  entryPoints: ['src/render.ts'],
  outfile: 'dist/render.js'
};

/**
 * Load src/dialects/all.ts at build time, write each dialect as
 * dist/dialects/<id>.json, and return the language-id manifest.
 *
 * Fails the build when a dialect does not survive a JSON round trip (a
 * function, a Map, an `undefined` value or a non-finite number in a table),
 * when a dialect id is not a plain lower-case file name, or when two
 * dialects claim the same language id.
 */
async function writeDialects() {
  const entry = path.join(__dirname, 'src', 'dialects', 'all.ts');
  const result = await esbuild.build({
    entryPoints: [entry],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    write: false,
    logLevel: 'warning'
  });
  const mod = new Module(entry);
  mod._compile(result.outputFiles[0].text, entry);
  const { syntaxes: dialects } = mod.exports;

  const dir = path.join(__dirname, 'dist', 'dialects');
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  const manifest = {};
  for (const dialect of dialects) {
    if (!/^[a-z0-9-]+$/.test(dialect.id)) throw new Error(`dialect id ${JSON.stringify(dialect.id)} is not a plain file name`);
    if (fs.existsSync(path.join(dir, `${dialect.id}.json`))) throw new Error(`two dialects have the id ${dialect.id}`);
    const json = JSON.stringify(dialect);
    assert.deepStrictEqual(JSON.parse(json), dialect, `dialect ${dialect.id} does not survive JSON`);
    fs.writeFileSync(path.join(dir, `${dialect.id}.json`), json);
    for (const language of dialect.languages) {
      if (Object.prototype.hasOwnProperty.call(manifest, language) || language === '__proto__') {
        throw new Error(`language ${language} claimed by ${manifest[language]} and ${dialect.id}`);
      }
      manifest[language] = dialect.id;
    }
  }
  return manifest;
}

function report(outfile) {
  const file = path.resolve(__dirname, outfile);
  let bytes;
  try {
    bytes = fs.statSync(file).size;
  } catch {
    console.log(`  ${outfile}  (not written)`);
    return;
  }
  const kb = bytes / 1024;
  const size = kb >= 1024 ? `${(kb / 1024).toFixed(2)} MB` : `${kb.toFixed(1)} KB`;
  console.log(`  ${outfile}  ${size}  (${bytes} bytes)`);
}

function reportAll() {
  console.log(production ? 'build (production):' : 'build (development):');
  report(extensionConfig.outfile);
  report(engineConfig.outfile);
  report(termsConfig.outfile);
  report(docsConfig.outfile);
  report(rendererConfig.outfile);
  if (production && !inlineDialects) {
    const dir = path.join(__dirname, 'dist', 'dialects');
    const files = fs.readdirSync(dir);
    const bytes = files.reduce((n, f) => n + fs.statSync(path.join(dir, f)).size, 0);
    console.log(`  dist/dialects/  ${files.length} files, ${(bytes / 1024).toFixed(1)} KB, each read on first use`);
  }
}

async function main() {
  if (production) {
    const manifest = await writeDialects();
    const define = {
      MFV_JSON_DIALECTS: 'true',
      DIALECT_MANIFEST: JSON.stringify(manifest)
    };
    await esbuild.build({ ...extensionConfig, define });
    await esbuild.build({
      ...engineConfig,
      define: inlineDialects ? { ...define, MFV_JSON_DIALECTS: 'false' } : define
    });
    if (inlineDialects) fs.rmSync(path.join(__dirname, 'dist', 'dialects'), { recursive: true, force: true });
    await esbuild.build(termsConfig);
    await esbuild.build(docsConfig);
    await esbuild.build(rendererConfig);
    reportAll();
    return;
  }

  const contexts = await Promise.all([
    esbuild.context(extensionConfig),
    esbuild.context(engineConfig),
    esbuild.context(termsConfig),
    esbuild.context(docsConfig),
    esbuild.context(rendererConfig)
  ]);
  await Promise.all(contexts.map((ctx) => ctx.watch()));
  reportAll();
  console.log('watching...');
}

// scripts/soak.js builds its own copy with these options.
module.exports = { common, extensionConfig, engineConfig, termsConfig, docsConfig, rendererConfig };

if (require.main === module) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
