'use strict';

// Bundle a test for Node with the esbuild API.
//
//   node test/bundle.js unit | probe | dialects | why-not
//
// The npm scripts used to run the esbuild command. On the Windows CI runners
// that command wrote no file and still exited 0, so the unit tests reported
// 0 tests and passed, and the probe failed to find its bundle. npm runs a
// script with cmd.exe there, which looks in the current folder before PATH
// and tries each extension in PATHEXT, .js among them, so `esbuild` can find
// this repository's esbuild.js first. `npm run build` runs esbuild.js with
// node and built on Windows; this does the same. It fails when it writes
// fewer files than it was given.

const esbuild = require('esbuild');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const UNIT = path.join(ROOT, 'test', 'unit');

/** @type {Record<string, () => import('esbuild').BuildOptions>} */
const targets = {
  unit: () => ({
    entryPoints: fs
      .readdirSync(UNIT)
      .filter((name) => name.endsWith('.test.ts'))
      .sort()
      .map((name) => path.join(UNIT, name)),
    outbase: UNIT,
    outdir: path.join(ROOT, 'out', 'unit'),
    external: ['vscode', './render.js']
  }),
  probe: () => ({
    entryPoints: [path.join(ROOT, 'test', 'probe.ts')],
    outfile: path.join(ROOT, 'out', 'probe.js'),
    external: ['../dist/render.js']
  }),
  dialects: () => ({
    entryPoints: [path.join(ROOT, 'test', 'dialects.test.js')],
    outfile: path.join(ROOT, 'out', 'dialects.test.js')
  }),
  'why-not': () => ({
    entryPoints: [path.join(ROOT, 'test', 'why-not.ts')],
    outfile: path.join(ROOT, 'out', 'why-not.js')
  })
};

async function main() {
  const name = process.argv[2];
  if (!Object.prototype.hasOwnProperty.call(targets, name)) {
    throw new Error(`usage: node test/bundle.js ${Object.keys(targets).join(' | ')}`);
  }
  const options = targets[name]();
  const entries = /** @type {string[]} */ (options.entryPoints);
  if (entries.length === 0) throw new Error(`${name}: no test files found`);
  const result = await esbuild.build({
    ...options,
    bundle: true,
    platform: 'node',
    format: 'cjs',
    logLevel: 'error',
    metafile: true
  });
  const written = Object.keys(result.metafile.outputs).filter((file) => fs.existsSync(path.resolve(file)));
  if (written.length < entries.length) {
    throw new Error(`${name}: ${entries.length} test files, ${written.length} bundles written`);
  }
}

main().catch((err) => {
  console.error(`test/bundle.js: ${err && err.message ? err.message : err}`);
  process.exit(1);
});
