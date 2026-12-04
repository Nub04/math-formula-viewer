#!/usr/bin/env node
'use strict';
// Corpus runner: nice -n 19 node tools/run-corpus.js <corpus.jsonl> <out.jsonl>
//
// Bundles the per-line pipeline (src/line.ts) to out/line.js first, in this
// same process, so a run always measures the current source and never a
// stale bundle. Then reads only id, lang and line from each record and
// writes one {"id", "latex"} per record, in order. Each line is rendered
// inside its own try/catch: a line that throws is written as null and the
// run goes on.
const fs = require('fs');
const path = require('path');

const [corpusPath, outPath] = process.argv.slice(2);
if (!corpusPath || !outPath) {
  console.error('usage: node tools/run-corpus.js <corpus.jsonl> <out.jsonl>');
  process.exit(2);
}

const root = path.join(__dirname, '..');
const bundle = path.join(root, 'out', 'line.js');
require('esbuild').buildSync({
  entryPoints: [path.join(root, 'src', 'line.ts')],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  outfile: bundle,
  logLevel: 'error'
});
const { renderLine } = require(bundle);

const records = fs.readFileSync(corpusPath, 'utf8').split('\n').filter((l) => l.trim() !== '');
const out = [];
let drawn = 0;
for (const text of records) {
  const { id, lang, line } = JSON.parse(text);
  let latex = null;
  try {
    latex = renderLine(lang, line);
    if (typeof latex !== 'string' || latex.trim() === '') latex = null;
  } catch {
    latex = null;
  }
  if (latex !== null) drawn++;
  out.push(JSON.stringify({ id, latex }));
}
fs.writeFileSync(outPath, out.join('\n') + '\n');
console.log(`${records.length} lines, ${drawn} drawn, ${records.length - drawn} silent -> ${outPath}`);
