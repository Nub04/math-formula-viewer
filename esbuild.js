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
// reason the activation bundle stays under 40 KB while the renderer is 1.6 MB.

const esbuild = require('esbuild');
const fs = require('fs');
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
}

async function main() {
  if (production) {
    await esbuild.build(extensionConfig);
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
