# Math Formula Viewer

Renders math expressions in source code as formulas, in a hover or inline at the
cursor. One parser, one emitter, one shared vocabulary of mathematical names,
and per language nothing but its syntax.

## Languages

| Language | VS Code language ids | Overrides |
|---|---|---|
| C, C++, CUDA | `c`, `cpp`, `cuda`, `cuda-cpp` | |
| Python | `python` | |
| Rust | `rust` | |
| Java | `java` | |
| C# | `csharp` | |
| JavaScript, TypeScript | `javascript`, `javascriptreact`, `typescript`, `typescriptreact` | |
| HP PPL | `hpppl`, `hp-ppl`, `hpprime`, `hpprgm` | `LOG(x)` is base 10 |
| Go | `go` | `math.Mod` truncates |
| Kotlin | `kotlin` | |
| Swift | `swift` | |
| Scala | `scala` | |
| Dart | `dart` | |
| Zig | `zig` | `std.math.log(T, b, x)` takes the base first |
| Julia | `julia` | `log(b, x)` takes the base first; `length` counts elements |
| MATLAB, Octave | `matlab`, `octave` | `length` counts elements |
| R | `r` | `t(x)` is the transpose; `Mod(z)` is the modulus; `length` counts elements |
| Fortran, free form | `FortranFreeForm`, `fortran`, `fortran90`, `fortran-modern` | `MOD` truncates; `SIGN(a, b)` is copysign; `REAL(x)` and `REAL(x, kind)` convert |
| Fortran, fixed form | `FortranFixedForm`, `fortran_fixed-form` | the same four entries as free form |
| Lua | `lua` | |
| GLSL | `glsl`, `vert`, `frag`, `comp`, `geom`, `tesc`, `tese` | |
| HLSL | `hlsl` | |
| WGSL | `wgsl` | |
| Metal | `metal` | |

The design is algorithm first. Per language there is only syntax data, one
`SyntaxSpec` each in `src/dialects/syntax.ts`: comment and string delimiters,
literal forms (number suffixes, exponent letters, imaginary literals),
operators with their precedence and meaning, how names are qualified (`::`,
`.`, `%`, `$`), and how a statement assigns, declares and states a condition.
An operator's meaning is syntax too: `^` is XOR in C and a power in Lua, `%`
truncates in C and floors in Python, and the table says which.

What syntax cannot say is the Overrides column: places where a language's
standard library gives a shared name a different meaning. Without them the
shared reading would draw something wrong. The shared `log(a, b)` is the
logarithm of `a` to base `b`, as in Python, so Julia's `log(2, x)` would come
out as the logarithm of 2 to base x. The shared `mod` floors, so Fortran's
`MOD(-7, 2)` would get the wrong sign. The overrides live in a separate
`conventions` map on the spec, so they can be counted and kept small: 17
entries in 8 of the 23 specs, of which Fortran's four appear twice, once per
source form. They are not only about
log base, argument order and modulo sign. `length` counting elements, R's
`t` and `Mod`, and Fortran's `SIGN` and `REAL` are overrides as well. An
override either names another entry of the shared vocabulary or says
`generic`, which means the name is drawn as a plain function call.

Everything else is shared. No language has a function table, and the engine
has no branch on a language's id. Some shared rules still know about
particular spellings: statement keywords such as `if`, `return` and `print`
are listed once for all languages (`statement.ts`, `emit.ts`), and a few
vocabulary entries read differently under a namespace (C++ `std::norm` is
the squared magnitude). A few syntax flags also drive a reading:

- `quotePostfix` (MATLAB, Octave, Julia). `/` is right division, so it is drawn
  `X B^{-1}` when the divisor is visibly a matrix expression.
- `indexParens` (MATLAB, Octave, Fortran). `x(i)` is an index when the name is
  one letter.
- `ternary: 'python'`. A Python block header can carry a statement after its
  colon.

### How a name is read

There are no per-language function lists. A name is decomposed by rule
(`src/names.ts`) and the pieces are looked up in one closed notation
vocabulary (`src/vocab.ts`). It has 128 notations, each a mathematical object
with its own typography (a root, a floor, a binomial, a norm, a named special
function), plus 111 alias spellings that no rule can derive (`fabs`, `tgamma`,
`nchoosek`), 24 constant atoms from which names such as `M_PI_2` and
`FRAC_1_SQRT_2` are read, and 26 words that are mathematics but have no
notation of their own (`softmax`, `lerp`, `fft`). Those 26 are drawn
generically and are listed only so that a line made of them counts as a
formula. A notation is added only for mathematics that has one. A library's
spelling that no rule reaches becomes an alias of an existing notation, and
no language gets an entry of its own. The rules:

| Rule | Examples |
|---|---|
| namespaces and case | `std::sqrt`, `Math.Sqrt`, `math.sqrt`, `np.sqrt`, `SQRT` |
| type suffixes | `sqrtf`, `fabsl`, `powi`, `f64::sqrt` |
| CUDA forms | `__fsqrt_rn`, `__expf`, `hsqrt`, `h2exp` |
| method position | `x.sqrt()`, `a.abs_diff(b)`, `x.truncatingRemainder(dividingBy: y)` |
| modifiers | `rsqrt`, `asinh`/`arcsinh`, `expm1`, `cbrt`, `norm3d`, `j0f` |

Everything else is drawn generically. A name the vocabulary does not know,
whether it is a user function or a library function, is drawn
`\operatorname{name}(args)` with every argument. Identifiers are italic names
with numeric subscripts, indexing is drawn as subscripts, and a field access
keeps its object. A line whose syntax is not understood, or whose meaning
depends on types that are not on the line, is not drawn at all.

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
| Engine `dist/engine.js` (lazy, first formula) | 57.2 KB, 20.2 KB gzipped |
| Language syntax (lazy) | 23 JSON files, 20.9 KB, each read on its language's first use |
| Renderer chunk (lazy) | 1.58 MB, 560 KB gzipped |
| Heap after activation | 61 KB |
| Heap after one C++ hover | 702 KB |
| Heap after a hover in all 43 language ids | ~1390 KB, 1373 to 1399 KB from run to run |
| LaTeX to SVG, cold | ~100 ms, once per session |

A syntax file is checked field by field when it is read (`src/dialects/validate.ts`),
and a file of the wrong shape is refused once: its language renders nothing
and the failure goes to the extension's output channel. Before the check
was added, the heap after one C++ hover was 684 KB. It is now 702 KB, and
most of the difference is the code of the check.

Lazy JSON against compiling every language into the engine
(`node esbuild.js --production --inline-dialects`): the engine grows to
71.1 KB, and the heap after one C++ hover grows from 702 KB to 1031 KB
(after all 43 ids, from about 1390 KB to about 1530 KB), because every language's syntax
is built when the engine loads. So the syntax files stay lazy.

Correctness is measured on a labelled corpus of 1,075 source lines, which is
not part of this repository. Each line is labelled with its true mathematical
meaning, or with "render nothing". `tools/run-corpus.js` renders every line
and every output is checked with the shipped MathJax bundle:

| | |
|---|---|
| Drawn | 892 |
| Correctly silent | 161 |
| Missed (silent where a formula was meant) | 22 |
| Drawn where nothing should be | 0 |
| Invalid TeX or unknown macro | 0 |
| Drawn but wrong, confirmed by a second review | 4 |

The four wrong lines: C's `complex.h` `I` drawn as a variable named I, twice;
CUDA's `saturate(x)` drawn as `clamp(x, 0, 1)`; and JavaScript's
`(x / y) | 0`, which truncates to an integer, drawn as a bitwise OR.
The first review also marked Java's `(lo + hi) >>> 1`, drawn as `\ggg 1`,
as wrong. It is not counted: the corpus itself writes `>>>` as `\ggg` on two
other lines, which the same review marked correct, and the drawing keeps the
unsigned shift.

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

The steps read the language's syntax and nothing else about the language.
Names, constants and notation come from the one shared vocabulary. The
per-language overrides (see Languages) are consulted in one place,
`names.ts`, when a name is looked up. `src/line.ts` is the whole per-line pipeline with no editor
attached. The extension runs it, and so do the tests and the corpus runner.

`nice -n 19 node tools/run-corpus.js <corpus.jsonl> <out.jsonl>` bundles the per-line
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
identical, and so is the rest of the list above. A single tolerant Pratt parser
covers all of them once each language's operators, delimiters and statement
forms live in a data file. Tree-sitter is
more accurate but costs one to three megabytes per grammar.

## Adding a language

Add one `SyntaxSpec` to `src/dialects/syntax.ts` and an `onLanguage:<id>`
activation event for each of its language ids. No function names: if the
language spells a function in a way the name rules do not reach, the fix
belongs in `src/names.ts` or `src/vocab.ts`, where every language gets it. Add
a `conventions` entry only when the language's standard library gives a shared
name a different meaning, and add it to the Languages table. The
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
- No regular expression is applied to source text. The comment split, the
  statement split and the tokenizer are linear scanners and use none. After
  tokenizing, regular expressions on 43 lines of `emit.ts`, `names.ts`,
  `line.ts`, `statement.ts` and `parser.ts` test or rewrite one token (an
  identifier or a number) or LaTeX built from one, always after the input
  limits below. Not all of them are anchored. One nests a quantifier (the
  PascalCase test in `names.ts`), but each repetition must begin with a
  capital letter, so it still matches in linear time. The syntax tables are
  checked without one, and the one expression built from a table (exponent
  letters, in `emit.ts`) accepts only ASCII letters from it.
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
- `capabilities.untrustedWorkspaces` is `supported`. No setting takes TeX or
  code: the settings are switches, a scope name and three numeric limits.
- One runtime dependency. No dependency on another extension.

## Build

```
npm install
npm run build       # dist/extension.js, dist/engine.js, dist/render.js, dist/dialects/*.json
npm run test        # unit, smoke, probe and per-language tests
npm run typecheck
```
