# Math Formula Viewer

Renders math expressions in source code as formulas, in a hover or inline at the
cursor. One parser, one emitter, and a data-only table per language.

## Languages

| Dialect | VS Code language ids | Reached through |
|---|---|---|
| C family | `c`, `cpp`, `cuda`, `cuda-cpp` | `<cmath>`, CUDA intrinsics |
| Python | `python` | `math.`, `np.`, `numpy.`, `torch.` |
| Rust | `rust` | method position (`x.sqrt()`), `f64::`, `std::f64::consts::` |
| Java | `java` | `Math.`, `StrictMath.` |
| C# | `csharp` | `Math.`, `MathF.`, `System.Math.` (PascalCase) |
| JavaScript | `javascript`, `typescript`, and the two `*react` ids | `Math.`, `Number.` |
| HP PPL | `hpppl`, `hp-ppl`, `hpprime`, `hpprgm` | HP Prime built-ins |

Fixtures for each live in `test/`.

### HP Prime

HP PPL is the one dialect that overrides `^` to mean exponentiation, treats
`LOG` as base 10 and `LN` as natural, accepts `AND`/`OR`/`NOT`/`MOD` as word
operators, and folds case so `SIN` and `sin` both resolve. It is also the only
dialect that sets `identExtra`, which widens the lexer's identifier alphabet so
literal `π` and `√` lex as names instead of failing.

There is no single agreed language id for HP PPL, so the dialect claims four
plausible spellings. If a `.hpprgm` file renders nothing, check the language
shown in the VS Code status bar: if it is something else, add that id to
`languages` in `src/dialects/hpppl.ts` and to `activationEvents`.

## Measured

All numbers from this machine, Node 22, production build.

| | |
|---|---|
| Activation bundle | 25.0 KB, 9.6 KB gzipped |
| Dialect tables (lazy) | 7 JSON files, 36.3 KB, each read on its language's first use |
| Renderer chunk (lazy) | 1.58 MB, 562 KB gzipped |
| Heap after activation | 127 KB (Node 26, before any hover; was 269 KB) |
| Heap after one C++ hover | 325 KB (Node 26, stub renderer; was 443 KB) |
| Parse and emit, uncached | ~70 µs |
| LaTeX to SVG, warm | ~1.3 ms |
| LaTeX to SVG, cold | ~100 ms, once per session |
| Typical SVG | 2.5 KB simple, 13 KB deeply nested |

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

The dialect tables are not on the activation path either. The production
build writes each dialect to `dist/dialects/<id>.json` and puts only the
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
  -> extract.ts    bounded scan outward from the cursor to a complete call
  -> extract.ts    classify: is this code, a comment, or a string literal
  -> lexer.ts      linear tokenizer, no regex applied to source text
  -> parser.ts     Pratt parser driven by the dialect's operator table
  -> emit.ts       AST to LaTeX, one pass, each node rendered exactly once
  -> render.ts     LaTeX to SVG, lazy, sanitized, cached
  -> hover or decoration, as an SVG data URI
```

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

Write one file in `src/dialects/` implementing `Dialect`, list it in
`src/dialects/all.ts`, and add an `onLanguage:<id>` activation event for each
of its language ids. No parser, emitter or build changes: the build writes
its JSON table and manifest entries. Tables are data only, and the build
fails if one does not survive a JSON round trip or if two dialects claim the
same language id. Template placeholders:

| | |
|---|---|
| `#n` | raw child, the template supplies the grouping |
| `#(n)` | child parenthesized unless atomic |
| `#[n]` | child parenthesized by the ordinary precedence rule |

Resolution tries the exact `name/arity`, then with dialect namespaces stripped
(`std::`, `math.`, `np.`), then the last qualified segment, then method position,
where `x.sqrt()` resolves against `sqrt/1` with the receiver as argument one.
For C it also strips a trailing `f` or `l`, so `sinf` finds `sin`.

## Correctness notes

`^` maps to `\oplus`, not exponentiation, in every dialect except HP PPL. In C,
C++, CUDA, Rust, Java, C#, JavaScript and Python it is bitwise XOR, and
rendering it as a superscript would produce a silently wrong formula. On an HP
Prime it genuinely is a power, so that dialect — and only that dialect —
overrides it. Exponentiation elsewhere is `**` (Python, JavaScript), `pow`, or
`powi`/`powf` (Rust).

`log` is likewise not one function: natural in C, Java and JavaScript,
natural-with-optional-base in Python (`math.log`), `ln` in Rust, and base 10 in
HP PPL, where the natural log is `LN`. `atan2(y, x)` takes its arguments in
that order everywhere.

Rust's `as` is parsed and then discarded: `total as f64 / count as f64` renders
as a plain fraction. The cast is noise in a formula, but it has to be *parsed*
or the whole line fails.

Without type information the emitter cannot tell scalar multiplication from a
matrix product, so `a * b` renders as `a \cdot b` regardless. The output is an
approximation of intent, not a proof.

## Security posture

- No `eval`, no `new Function`, no `child_process`. The code being previewed is
  parsed, never executed.
- No network access.
- No telemetry.
- No regular expression is applied to source text. The tokenizer is a linear
  scanner, which removes catastrophic backtracking as a class.
- Every input is bounded before work starts: characters, tokens, nesting depth,
  node count, LaTeX length, and output size.
- Identifiers reach LaTeX only through one function that drops anything outside
  `[A-Za-z0-9_]`, so source text cannot inject a control sequence.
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
npm run build       # dist/extension.js, dist/render.js, dist/dialects/*.json
npm run test        # 34 assertions covering parsing, emission, limits
npm run typecheck
```
