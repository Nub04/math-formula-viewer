# Changelog

## 0.4.2

Fixes for the findings of a security review. A file in a workspace could
hold the extension host for seconds at a time.

- An inline pass spends at most about 150 ms rendering, and yields to the event loop before each render, so other work and a newer pass can run in between. A pass that runs out of time paints what it has, and the next pass goes on from there, for at most eight passes per cursor move, scroll or edit. A scroll, an edit or a change of settings or theme stops a pass that is still rendering, at its next render. So do closing the editor, switching to an editor the extension does not read, and deactivating the extension; nothing is drawn after deactivation. A file of 60 display formulas of about 2,800 characters each held the extension host for about 2.9 s in one pass; now no stretch without a yield is longer than one render, about 100 ms on the machine it was measured on.
- One render is stopped once it has run for 250 ms, while it runs. Before, the time was checked only once the render returned: nested `\xrightarrow` 22 deep, 309 characters, took about 18 s. It is now stopped after about 252 ms, and the renderer is built again before the next formula. A formula stopped this way is skipped for the rest of that cursor move, scroll or edit, so the formulas after it are still drawn. If it runs into the limit a second time, it is treated as a formula that cannot be drawn, and hovers stop rendering it. The timer costs about 0.3 ms a render: the 1,276 formulas of the test corpus took 1,427 ms instead of 1,023 ms (median of 5 runs), and every one is drawn exactly as before.
- In Restricted Mode every setting of the extension takes only your user settings, not the workspace's: `mathViewer.enable`, `inlinePreview`, `inlineScope`, `maxInlineFormulas`, `debounceMs`, `previewInComments` and `maxExpressionLength`. Each of them can make the extension draw more formulas, longer ones or more often. The extension now declares limited support for untrusted workspaces.
- A formula drawn wider or taller than 4096 px is refused, like any formula that cannot be drawn: a document hover shows nothing, a code hover shows the LaTeX as text, and the inline preview leaves the line undrawn. `\hspace{1000000em}x` was drawn 15,837,113 px wide. With the default `maxExpressionLength` of 400, the widest code formula found was about 2,650 px. A size that is not a plain number is refused too: from 1e21 on MathJax writes sizes with an exponent (`2.262443438914027e+21ex`), which the check had read as no size at all.
- A numeric setting whose value is not a number uses its default. A string gave NaN, which turned off the formula cap and the length limit.
- The packaging ignore list no longer names files from old hand-unpacked builds. The package holds the same files.
- A CI workflow builds and tests the extension on Linux, Windows on x64 and Arm, and macOS, and packages it.

## 0.4.1

- The extension's details page links to its GitHub repository and issue tracker.

## 0.4.0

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

- A statement that continues on another line, or a line that continues one above, is not drawn. A trailing `:` (a block header, `case 1:`, `public:`), a line of a block comment and a Python decorator or `*rest` target do not count as a continuation, in the hover and inline as in the engine.
- An assignment that reads its own target is drawn with a left arrow (`x \leftarrow x \cdot 2 + 1`). A Modelica equation keeps `=`.
- MATLAB, Octave, Julia, Modelica and Stan `.^` is drawn as the element-wise power `A^{\circ 2}`.
- Integer division is drawn as truncating where the language makes that certain: Julia `div`, JavaScript BigInt, Rust integer literals, a count such as Go's `len(xs)`, C's `strlen(s)` or Rust's `xs.len()` over an integer, and a real value given to a C integer declaration, including `unsigned k`, a real constant (`M_PI`, `DBL_EPSILON`), `fabs`, `fmax` and `fmod`, and a declaration with no value earlier on the line. `long double` is a floating type. MATLAB integer types, Fortran integer powers with a negative exponent, Fortran implicit integers in either form, a `bool` declared from a number, a member named like a count (`v.size()`, `arr.length`, `dt.count()`) in a division, and a float conversion of a quotient that may be of integers (also GLSL's `float(a/b)`, HLSL's `(float)(a/b)` and Rust's `f64::from(a/b)`) are left undrawn.
- Euclidean remainders (Dart `%`, Rust `rem_euclid` and `div_euclid`) are drawn only for a positive divisor. Wrapping arithmetic is drawn modulo 2^n only on an unsigned type, and Lean's wrapping types are left undrawn.
- A shader product of values that may be vectors or matrices is not drawn as a dot; a name another statement of the line declares a number counts as one. A CUDA vector product (`float3 y = a*b`) and a product inside `length` or `distance` are left undrawn, and so is a GLSL or HLSL remainder of a negative value.
- `np.max(x, axis=0)` and similar reductions keep their axis or are left undrawn, a random generator's `binomial` and `beta` are drawn by name, `norm(...).pdf(x)`, `cmath.polar` and `cv2.norm` are left undrawn, and a two-argument `gamma` is drawn by name except in Stan, where it is the Gamma distribution. `beta`, `gamma` and `binomial` are the special functions only bare or under a math library: `stats.beta(a, b)`, Julia's `Beta(a, b)`, `rand(Binomial(n, p))` and `beta(a, b).pdf(x)` are left undrawn.
- `b' / A` is drawn as a right division in Stan, MATLAB and Julia, and Stan's `matrix[N, N] C = B / A` is left undrawn.
- e and i are drawn upright where the line spells them for certain. MATLAB defines no `e`, `I` or `J`, so there they are variables. Sage's `e`, `i` and `I`, Octave's `e`, `i`, `j`, `I` and `J`, HP PPL's `e` and `i` and MATLAB's `i` and `j` are decided by the line alone: drawn as a variable only where the line shows one (an assignment target, a name in the index of one such as `g1(i) = ...`, a loop target on the line, a field such as `e.Value`), and otherwise not drawn. Called, indexed or as a keyword's label (`e(2)`, `e[0]`, `g(x, i=3)`) they are not drawn either. The lines above are not read for them, so Sage's `f(x) = x^2 + e^x`, MATLAB's `exp(i*w*t)` and `k = i + 1` inside a loop are not drawn; `1i`, `2j`, `exp(1)` and `sp.I` are. MATLAB's `%{ ... %}` and Octave's `#{ ... #}` are block comments, alone on their lines; MATLAB's are read as nesting. A generated set of 44,610 cases (`test/view-cases.js`) checks through the engine and the hover that these names draw the same with the code above as without. Sage's `euler_gamma` is the constant, a bare `inf` is a variable where the language has no such constant, and Python's bare `inf` and `nan` are left undrawn unless the line assigns them.
- HP PPL's `MOD` and `NTHROOT` are left undrawn, as their precedence and argument order are not confirmed.
- SciPy's `constants.epsilon_0` and `constants.h` are drawn as the constants, and its `constants.e` as the elementary charge. A chain from a one-letter value keeps its receiver (`A.T.conj()`, `A.T.T`). `np.multiply(A, B)` and `torch.mul(A, B)` are drawn `A \odot B`, and MATLAB's `power(A, 2)` by name.
- A field named `sum` or `abs` (`obj.sum`, `p.abs`) is drawn as a field, except in Scala, where a member without parentheses may be the method.
- `solve` is the linear solve only under a linear-algebra library or in R; SymPy's and Sage's `solve` and a solve through a factorization (`qr(A) \ b`, `.ldlt().solve(b)`) are left undrawn.
- Left undrawn: hexadecimal, binary and octal literals in Julia; a power of integer literals that overflows its type (Julia's `2^64`, Rust's `2u8.pow(9)`); a negative value cast to an unsigned type; Kotlin's `a.inv()`; the bitwise complement `~a` and Go's `^a`; an integer type's limit such as `Integer.MAX_VALUE`; arithmetic in 8- and 16-bit integer types; Scala's `**`; all-caps C macros and C pointers; JavaScript's `apply`, `call` and `bind`; Lean's `x / 0` over ℝ; and a line whose later statement assigns a name an earlier one read (`y = x + 1; x = y * 2;`).
- A declared type that changes an operator leaves the statement undrawn: a string's `+`, Armadillo's `%` and glm's `*`. A number type under a namespace (`std::size_t`) is still a number type.
- HP PPL's `Σ(X*K, K, 1, N)` and a `SUM` of more than one argument bind their index and are left undrawn.
- Julia's `x::Float64 = ...` is read as an annotated assignment.
- Julia names with a combining accent over one letter (`ŷ`, `x̂`) or superscript digits at their end (`σ²`) are drawn, and a power of one in parentheses (`(σ²)^2`); `a²b`, one name, is left undrawn.
- Left undrawn: a NumPy, CuPy, JAX or torch element-wise function given an output array (`np.log(x, out)`, `np.power(a, b, out)`); NumPy's `A.H`; Eigen's `.array()` and `.matrix()`; `epsilon_0` and `mu_0` under an unknown alias (`sc.epsilon_0`); a sum with a borrowed operand (Rust's `a + &b`); a count member in a division unless the other side is a real literal or a value converted to a real (`(double) sum / xs.length` is drawn, `xs.sum / xs.size` is not); `torch.pow(a, b, c)`; a shading language's matrix quotient (`mat4 m = a / b;`); and JavaScript's `toFixed`, `toPrecision` and the like, which give a string.
- Drawn again: `A.mT` as the transpose and `A.mH` as the adjoint (`obj.t` and JavaScript's `obj.T` are now fields); a product declared a glm matrix (`glm::mat4 mvp = proj * view;`); `np.max(x)` and `np.min(x)` of one array.
- The Lean reader refuses a line or statement over the length limit before it is cached, and its cache is capped by size. A damaged term table is refused once.

## 0.3.4

- The publisher is now `Nub04`, matching the GitHub account, instead of `Nub-04`. This changes the extension id to `Nub04.math-formula-viewer`, so VS Code treats it as a new extension: install this version, then uninstall the old copy listed under `Nub-04`. Settings are kept, since they are stored under the extension's setting names, not under the id.
