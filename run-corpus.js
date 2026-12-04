#!/usr/bin/env node
'use strict';
// The corpus runner, as the shared contract names it:
//
//   nice -n 19 node run-corpus.js <corpus.jsonl> <out.jsonl>
//
// Bundles the per-line pipeline (src/line.ts) to out/line.js in this same
// process, then runs tools/run-corpus.js on the arguments given.
const path = require('path');

require('esbuild').buildSync({
  entryPoints: [path.join(__dirname, 'src', 'line.ts')],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  outfile: path.join(__dirname, 'out', 'line.js'),
  logLevel: 'error'
});
require('./tools/run-corpus.js');
