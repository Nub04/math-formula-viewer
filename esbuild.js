'use strict';

// Two bundles, deliberately.
//
//   dist/extension.js  everything on the activation path
//   dist/render.js     MathJax, loaded lazily by a real runtime require
//
// src/extension.ts reaches the renderer through `await import('./render.js')`.
// Marking './render.js' external is what keeps that a runtime require instead
// of esbuild inlining MathJax back into the activation bundle, so './render.js'
// has to resolve, at runtime, next to dist/extension.js. That is the entire
// reason the activation bundle stays near 25 KB while the renderer is 1.6 MB.
//
// The production build also writes every dialect to dist/dialects/<id>.json
// and bakes only the { languageId: dialectId } manifest into extension.js
// (see src/dialects/index.ts). A dialect's tables are read the first time a
// document in one of its languages needs them, so adding a language adds
// tens of bytes to the activation bundle and nothing to the activation heap.

const esbuild = require('esbuild');
const assert = require('assert');
const fs = require('fs');
const Module = require('module');
const path = require('path');

const production = process.argv.includes('--production');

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
  external: ['vscode', './render.js']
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
  const { dialects } = mod.exports;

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
  report(rendererConfig.outfile);
  if (production) {
    const dir = path.join(__dirname, 'dist', 'dialects');
    const files = fs.readdirSync(dir);
    const bytes = files.reduce((n, f) => n + fs.statSync(path.join(dir, f)).size, 0);
    console.log(`  dist/dialects/  ${files.length} files, ${(bytes / 1024).toFixed(1)} KB, each read on first use`);
  }
}

async function main() {
  if (production) {
    const manifest = await writeDialects();
    await esbuild.build({
      ...extensionConfig,
      define: {
        'process.env.MFV_DIALECTS': '"json"',
        DIALECT_MANIFEST: JSON.stringify(manifest)
      }
    });
    await esbuild.build(rendererConfig);
    reportAll();
    return;
  }

  const contexts = await Promise.all([
    esbuild.context(extensionConfig),
    esbuild.context(rendererConfig)
  ]);
  await Promise.all(contexts.map((ctx) => ctx.watch()));
  reportAll();
  console.log('watching...');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
