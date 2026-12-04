# Math Formula Viewer

Renders math expressions in source code as formulas, in a hover or inline at the
cursor. One parser, one emitter, one shared vocabulary of mathematical names,
and per language nothing but its syntax.

## Languages

C, C++, CUDA, Python, Rust, Java, C#, JavaScript and TypeScript, HP PPL, Go,
Kotlin, Swift, Scala, Dart, Zig, Julia, MATLAB, Octave, R, Fortran (free and
fixed form), Lua, GLSL, HLSL, WGSL and Metal. `src/dialects/syntax.ts` lists
the VS Code language ids each one claims.

A language's entry holds only syntax: comment and string delimiters, literal
forms (number suffixes, exponent letters, imaginary literals), operators with
their precedence and meaning, how names are qualified (`::`, `.`), and how a
statement assigns, declares and conditions. Where a language gives a shared
function name a different meaning (`mod` truncates in Go and Fortran, `log`
takes its base first in Julia, `LOG` is base 10 on an HP Prime) the entry says
so in a separate `conventions` map: 17 entries over 8 of the 23 files
(Fortran's four appear twice, once per source form).

### How a name is read

There are no per-language function lists. A name is decomposed by rule and
the pieces are looked up in one vocabulary (`src/vocab.ts`, `src/names.ts`):

| Rule | Examples |
|---|---|
| namespaces and case | `std::sqrt`, `Math.Sqrt`, `math.sqrt`, `np.sqrt`, `SQRT` |
| type suffixes | `sqrtf`, `fabsl`, `powi`, `f64::sqrt` |
| CUDA forms | `__fsqrt_rn`, `__expf`, `hsqrt`, `h2exp` |
| method position | `x.sqrt()`, `a.abs_diff(b)`, `x.truncatingRemainder(dividingBy: y)` |
| modifiers | `rsqrt`, `asinh`/`arcsinh`, `expm1`, `cbrt`, `norm3d`, `j0f` |

A name the vocabulary does not know is still drawn when it is mathematics:
`\operatorname{name}(args)` with every argument, identifiers as italic names
with numeric subscripts, indexing as subscripts, and a field access with its
object kept. A line whose syntax is not understood is not drawn at all.

### HP Prime

There is no single agreed language id for HP PPL, so the entry claims four
plausible spellings. If a `.hpprgm` file renders nothing, check the language
shown in the VS Code status bar: if it is something else, add that id to
`languages` in `src/dialects/syntax.ts` and to `activationEvents`.

## Measured

All numbers from this machine, Node 26, production build, `scripts/memory-bench.js`
with 11 runs (heap after forced GC, stub renderer, median).

| | |
|---|---|
| Activation bundle `dist/extension.js` | 8.2 KB, 3.5 KB gzipped (language manifest and providers only) |
| Engine `dist/engine.js` (lazy, first formula) | 55.0 KB, 19.5 KB gzipped |
| Language syntax (lazy) | 23 JSON files, 20.9 KB, each read on its language's first use |
| Renderer chunk (lazy) | 1.58 MB, 562 KB gzipped |
| Heap after activation | 60 KB |
| Heap after one C++ hover | 676 KB |
| Heap after a hover in all 46 language ids | 1355 KB |
| LaTeX to SVG, cold | ~100 ms, once per session |

Lazy JSON against compiling every language into the engine
(`node esbuild.js --production --inline-dialects`): the engine grows to
70.9 KB, and the heap after one C++ hover grows from 676 KB to 1023 KB
(after all 46 ids, from 1355 KB to 1525 KB), because every language's syntax
is built when the engine loads. So the syntax files stay lazy.

Bitwise operators alone do not speed up much in JavaScript. The gains come from packing whole numbers and from compact arrays, so each change in the 0.3.3 pass was benchmarked before and after, and any change without a measurable gain was reverted. The search looked at the code that runs once per character. The scanner, statement splitter and lexer now classify characters through 128-entry `Uint8Array` tables and work on index ranges of the line instead of substrings, and expected parse failures are thrown without a stack trace. On a generated 5,000-line C file, median of interleaved runs:

| Phase, 5,000 lines | 0.3.2 | 0.3.3 |
|---|---:|---:|
| Find formulas (scan) | 5.8 ms | 3.1 ms |
| Tokenize the 3,158 statements | 1.7 ms | 0.66 ms |
| Tokenize, parse and emit, uncached | 12.4 ms | 8.1 ms |

The extension scans only the visible lines plus 200 above them on each redraw, so in practice this saves a fraction of a millisecond per redraw. Nothing long-lived got smaller, so there is no memory saving to claim, and the tables add 1.3 KB to the activation bundle. A charCodeAt loop for the `;` split was tried and reverted (about 9%, under the bar).

Nothing on the activation path imports MathJax. `src/render.ts` is a separate
esbuild entry point and is marked external so the dynamic import stays a real
runtime require rather than being inlined back into the main bundle.

Neither the engine nor the syntax tables are on the activation path. The
parser, emitter and vocabulary are `dist/engine.js`, required the first time a
supported document needs a formula. The production build writes each
language's syntax to `dist/dialects/<id>.json` and puts only the
`{ languageId: dialectId }` manifest into `dist/extension.js`. A table is read
with `readFileSync` and `JSON.parse` the first time a document in one of its
languages needs it, then kept. A language nobody opens costs its manifest
entry and nothing else. One hover provider is registered for all languages,
with an array selector.

`scripts/memory-bench.js` measures all of this against the built `dist/`:
run `node esbuild.js --production`, then `node scripts/memory-bench.js`.

## How it works

```
line text
  -> extract.ts    comment and string split, using the language's delimiters
  -> statement.ts  statements and their targets, read through the syntax
  -> lexer.ts      linear tokenizer, no regex applied to source text
  -> parser.ts     Pratt parser driven by the language's operator table
  -> names.ts      name decomposition against the shared vocabulary
  -> emit.ts       AST to LaTeX, one pass, each node rendered exactly once
  -> render.ts     LaTeX to SVG, lazy, sanitized, cached
  -> hover or decoration, as an SVG data URI
```

`node tools/run-corpus.js <corpus.jsonl> <out.jsonl>` bundles the per-line
pipeline from the current source, runs it over a corpus of `{id, lang, line}`
records and writes one `{id, latex}` each.

### Why SVG and not KaTeX HTML

A VS Code hover renders Markdown, so math has to arrive as an image. SVG
delivered through a data URI is loaded as an image, and images do not render
`<foreignObject>` content, which is what KaTeX's HTML output relies on.
Path-based SVG is the only output that survives that boundary, and it carries
its own glyph outlines so no web fonts are needed. KaTeX HTML would only work
inside a webview.

### Why a hand-written parser and not tree-sitter

The math subset of C, C++, CUDA, Rust, Java, JavaScript, and Python is nearly
identical. A single tolerant Pratt parser covers all of them once the operator
table, comment delimiters, and symbol map live in a data file. Tree-sitter is
more accurate but costs one to three megabytes per grammar.

## Adding a language

Add one `SyntaxSpec` to `src/dialects/syntax.ts` and an `onLanguage:<id>`
activation event for each of its language ids. No function names: if the
language spells a function in a way the name rules do not reach, the fix
belongs in `src/names.ts` or `src/vocab.ts`, where every language gets it. The
build writes its JSON and manifest entries, and fails if a spec does not
survive a JSON round trip or if two entries claim the same language id.
Template placeholders in the vocabulary:

| | |
|---|---|
| `#n` | raw child, the template supplies the grouping |
| `#(n)` | child parenthesized unless atomic |
| `#[n]` | child parenthesized by the ordinary precedence rule |
| `#<n>` | child as the operand after a minus: grouped if it is a sum, difference or signed |
| `#{n}` | child as the operand of a loosely set operator such as `\bmod` |

## Correctness notes

Every operator carries its meaning in the language's entry. `^` is XOR
(`\oplus`) in the C family, Python, Rust, Java, C#, JavaScript and Go, and a
power in HP PPL, Julia, MATLAB, R and Lua. `%` truncates in C, Java, JavaScript
and Go and is drawn `\operatorname{rem}(a, b)`; it floors in Python, Lua and
Dart and is drawn `a \bmod b`.

`log` is natural everywhere except where a convention says otherwise: base 10
in HP PPL, base first in Julia and Zig. `atan2(y, x)` takes its arguments in
that order everywhere.

Rust's `as` is parsed and then discarded: `total as f64 / count as f64` renders
as a plain fraction. The cast is noise in a formula, but it has to be *parsed*
or the whole line fails.

Without type information the emitter cannot tell scalar multiplication from a
matrix product, so `a * b` renders as `a \cdot b` regardless. Where the types
decide the meaning and are not on the line, the line is not drawn: in
`int i = x / dx;` the division could be integer or real. The output is an
approximation of intent, not a proof.

## Security posture

- No `eval`, no `new Function`, no `child_process`. The code being previewed is
  parsed, never executed.
- No network access.
- No telemetry.
- The tokenizer is a linear scanner. The regular expressions that remain see
  one character or one identifier at a time, after the input limits below,
  and none of them nests a quantifier.
- Every input is bounded before work starts: characters, tokens, nesting depth,
  node count, LaTeX length, and output size.
- Identifiers reach LaTeX only through two functions that drop anything
  outside `[A-Za-z0-9_]` (and `.` in an operator name), after a fixed table
  turns Greek letters into their control sequences, so source text cannot
  inject a control sequence.
- MathJax runs with an explicit package allowlist. `html` is excluded, which is
  what supplies `\href`, `\class`, `\style`, and `\data`. Verified: a
  `\href{javascript:...}` in a comment produces inert output.
- `maxMacros` and `maxBuffer` bound macro expansion. Verified: `\def\a{\a\a}\a`
  is rejected rather than hanging the editor.
- Generated SVG is sanitized. Script, `foreignObject`, `iframe`, and `image`
  elements are removed, event handler attributes are stripped, and `href` is
  narrowed to same-document fragments so MathJax's glyph cache still resolves
  while nothing can reach outside the file. Verified: no dangling references and
  no external URLs beyond the two XML namespace declarations.
- `MarkdownString.isTrusted` is left false, so no `command:` link can be
  embedded in a hover.
- `capabilities.untrustedWorkspaces` is `limited`, and `mathViewer.macros` is a
  restricted configuration. A repository can supply workspace settings, so
  macros from an untrusted workspace are ignored.
- One runtime dependency. No dependency on another extension.

## Build

```
npm install
npm run build       # dist/extension.js, dist/engine.js, dist/render.js, dist/dialects/*.json
npm run test        # unit, smoke, probe and per-language tests
npm run typecheck
```
