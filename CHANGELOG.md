# Changelog

## Unreleased

### Engine

- The engine was rewritten. Each language is now syntax only (operators, precedences, comment and string rules) in a JSON table under `dist/dialects/`, read on that language's first use and checked field by field; a table of the wrong shape is refused once and reported in the output channel. Function names, constants and notation come from one shared vocabulary, with a short override list per language.
- The engine (`dist/engine.js`), the renderer and the document chunk load on first use and are released after five to ten idle minutes. The activation bundle holds only the language manifest and the providers.
- Results are cached: rendered SVG, LaTeX per statement, the answer at each hover position and the formulas of each screen drawn inline, each capped by entries and by size. A repeat hover reads no line of the document.
- Any fault the extension did not expect is written once to the output channel. A MathJax error is reported by its message.

### Languages

- Sixteen more languages: Go, Kotlin, Swift, Scala, Dart, Zig, Julia, MATLAB and Octave, R, Fortran in free and fixed form, Lua, GLSL, HLSL, WGSL and Metal, alongside C, C++, CUDA, Python, Rust, Java, C#, JavaScript, TypeScript and HP PPL.
- Stan (`stan`, `stanfunctions`): powers, element-wise `.*`, `./` and `.^`, the transpose `'`, left division and truncating `%/%` and `%`. A bound in a type (`real<lower=0> s = ...`) assigns nothing. `y ~ normal(mu, sigma)` is drawn `y \sim \mathcal{N}(\mu, \sigma^{2})` from a closed table of nine distributions, read only on the right of `~`; any other distribution is drawn generically. `target += ...` is drawn as an update.
- Modelica (`modelica`, `optimica`): an equation whose left side is an expression (`m*der(v) = F - k*v`) is drawn whole, `der(x)` as a time derivative. Description strings, documentation strings that run over lines and `annotation(...)` are never drawn. `^` and the relations do not associate. Component references keep their component.
- SageMath (`sage`, `sagemath`, and Python documents in a `.sage` or `.sagews` file): `^` is a power, `^^` the exclusive or, and `f(x) = x^2` a function definition. Plain Python files are read as before.
- Wolfram Language (`wolfram`): calls written `f[x]`, implicit multiplication (`2 x y`, never across a line break), `Log[b, x]` with the base first, built-in names matched exactly as capitalised, Part `v[[i]]`, `*^` exponents, pattern definitions `f[x_] := ...`, nested comments, and `;` split only outside brackets and outside `/;` and `;;`.
- A call whose callee has no name to draw is no longer drawn as its argument list alone: `λ(x)` is drawn with its letter, and `café(x)`, `π(x)` and an element `fs[0]` called on `x` are left undrawn, in every language.
- Block comments that nest are tracked by depth, multi-line strings that share a one-line delimiter are replayed from the top of the file (in Modelica and Wolfram, from line 1, for up to 5,000 lines and 1,000,000 characters, with nothing drawn below that), and a call marked as never code is skipped across lines.
- Lean 4 (`lean4`): the statements of `theorem`, `lemma`, `example` and `def` are drawn, over several lines if need be, by a term reader that is loaded only for Lean files. ℕ subtraction, division and remainder are drawn as truncated, floored and `\bmod` where the types make that certain, and the statement is left undrawn where they do not.

### Documents

- Math in Markdown and LaTeX documents and in notebook Markdown cells is drawn on hover, and display math inline. The document's own macros are expanded by the scanner under fixed bounds, with their LaTeX scoping. `markdown.math.enabled` and `markdown.math.macros` are honoured, except in notebooks, whose renderer ignores the macros setting. The LaTeX hover is left to LaTeX Workshop while its preview is on.
- Nothing is drawn for a region that cannot be read with certainty: an unknown or redefined macro, a definition under a conditional, an environment the document redefines, the built-ins `\usepackage{physics}` changes, any command after `\input`, `\include` or a package or class outside a short known list, and any command in a notebook cell once another cell defines one. A formula that does not render shows no hover.

### Correctness

Where the meaning of a line is not certain from the line, it is now left undrawn. Among the rules added:

- A statement that continues on another line, or a line that continues one above, is not drawn.
- An assignment that reads its own target is drawn with a left arrow (`x \leftarrow x \cdot 2 + 1`). A Modelica equation keeps `=`.
- MATLAB, Octave, Julia, Modelica and Stan `.^` is drawn as the element-wise power `A^{\circ 2}`.
- Integer division is drawn as truncating where the language makes that certain: Julia `div`, JavaScript BigInt, Rust integer literals, a real value given to a C integer declaration. MATLAB integer types, Fortran integer powers with a negative exponent, fixed-form Fortran implicit integers and a float conversion of a quotient that may be of integers are left undrawn.
- Euclidean remainders (Dart `%`, Rust `rem_euclid` and `div_euclid`) are drawn only for a positive divisor. Wrapping arithmetic is drawn modulo 2^n only on an unsigned type, and Lean's wrapping types are left undrawn.
- A shader product of values that may be vectors or matrices is not drawn as a dot. A GLSL remainder of a negative value is left undrawn.
- `np.max(x, axis=0)` and similar reductions keep their axis or are left undrawn, a random generator's `binomial` and `beta` are drawn by name, `norm(...).pdf(x)`, `cmath.polar` and `cv2.norm` are left undrawn, and a two-argument `gamma` is drawn by name except in Stan, where it is the Gamma distribution.
- `b' / A` is drawn as a right division in Stan, MATLAB and Julia.
- e and i are drawn upright. `I` is the imaginary unit in Sage and is left undrawn in MATLAB and Octave, Sage's `euler_gamma` is the constant, and a bare `inf` is a variable where the language has no such constant.
- HP PPL's `MOD` and `NTHROOT` are left undrawn, as their precedence and argument order are not confirmed.
- The Lean reader refuses a line or statement over the length limit before it is cached, and its cache is capped by size. A damaged term table is refused once.
