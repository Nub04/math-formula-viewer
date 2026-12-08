# Math Formula Viewer

Source code, releases and issues: [github.com/Nub04/math-formula-viewer](https://github.com/Nub04/math-formula-viewer)

Renders math expressions in source code as formulas, in a hover or inline at the
cursor. One parser, one emitter, one shared vocabulary of mathematical names,
and per language nothing but its syntax. The math of Markdown and LaTeX
documents, and of notebook Markdown cells, is drawn the same way (see
Documents).

## Languages

| Language | VS Code language ids | Overrides |
|---|---|---|
| C, C++, CUDA | `c`, `cpp`, `cuda`, `cuda-cpp` | `saturate` is a user function; `I` is the imaginary unit in a `double complex` declaration; `INFINITY` is the constant; `std::max(a, b, comp)` takes a comparator; Eigen's `.array()` and `.matrix()` change what `*` means and are not drawn |
| Python | `python` | `np.multiply`, `torch.mul` and `tf.multiply` are element-wise, `A \odot B`; SciPy's `constants.h` and `scipy.constants.epsilon_0` are the constants h and ε₀, and its `constants.e` the elementary charge e, not Euler's number; `epsilon_0` and `mu_0` under any other module alias or object (`sc.epsilon_0`) are not drawn; `solve` is A^{-1} b only under `linalg` (SymPy's finds roots); `np.log(x, out)` and `np.power(a, b, out)` take an output array and are not drawn; SymPy's `sp.I` is the imaginary unit |
| Rust | `rust` | |
| Java | `java` | `Collections.max(xs, cmp)` takes a comparator |
| C# | `csharp` | `double.Epsilon` is the smallest subnormal; LINQ's one-argument `Max`, `Min` and `Sum` take a selector |
| JavaScript, TypeScript | `javascript`, `javascriptreact`, `typescript`, `typescriptreact` | `Infinity` is the constant; d3's `max` and `min` take an accessor |
| HP PPL | `hpppl`, `hp-ppl`, `hpprime`, `hpprgm` | `LOG(x)` is base 10; `MOD` and `NTHROOT` are not drawn (their precedence and argument order are not confirmed); `Σ(X*K, K, 1, N)` and `SUM` of more than one argument bind an index and are not drawn; `e` and `i` are drawn only as a variable the line shows |
| Go | `go` | `math.Mod` truncates |
| Kotlin | `kotlin` | `a.inv()` is the bitwise complement and is not drawn |
| Swift | `swift` | |
| Scala | `scala` | `xs.sum` and `x.abs` without parentheses are the operators; `**`, which Scala does not define, is not drawn |
| Dart | `dart` | |
| Zig | `zig` | `std.math.log(T, b, x)` takes the base first |
| Julia | `julia` | `log(b, x)` takes the base first; `length` counts elements; two-argument `maximum` and `minimum` take a function first; `x::Float64 = ...` annotates x; a name with a combining accent over one letter (`ŷ`, `x̂`) or superscript digits at its end (`σ²`) is drawn with them, and a power of it in parentheses, `(σ²)^2`; `a²b` is one name and is not drawn |
| MATLAB, Octave | `matlab`, `octave` | `length` counts elements; `power(A, 2)` is element-wise and drawn by name; `e`, `I` and `J` are variables in MATLAB; `i` and `j` (and in Octave `e`, `I` and `J`) are drawn only as a variable the line shows, and `1i` as the imaginary unit; `%{ ... %}` is a block comment |
| R | `r` | `t(x)` is the transpose; `Mod(z)` is the modulus; `length` counts elements; `solve(A, b)` is A^{-1} b and `solve(A)` the inverse |
| Fortran, free form | `FortranFreeForm`, `fortran`, `fortran90`, `fortran-modern` | `MOD` truncates; `SIGN(a, b)` is copysign; `REAL(x)` and `REAL(x, kind)` convert |
| Fortran, fixed form | `FortranFixedForm`, `fortran_fixed-form` | the same four entries as free form |
| Lua | `lua` | |
| GLSL | `glsl`, `vert`, `frag`, `comp`, `geom`, `tesc`, `tese` | |
| HLSL | `hlsl` | |
| WGSL | `wgsl` | |
| Metal | `metal` | |
| Lean 4 | `lean4` | `max`, `min` and `abs`; `Nat.choose`, `Nat.factorial`, `Nat.gcd` and `Nat.lcm`; `Real.logb` is generic; `Finset.range`, `range`, `Finset.Icc` and `Finset.Ico` as the bounds of a sum; `π` and `Real.pi` |
| Stan | `stan`, `stanfunctions` | `inv(x)` is 1/x; `pi()`, `e()`, `sqrt2()`, `positive_infinity()` and `negative_infinity()` are constants |
| Modelica | `modelica`, `optimica` | `der(x)` is the time derivative; `div` truncates; `integer` is the floor |
| SageMath | `sage`, `sagemath`, and `python` in a `.sage` or `.sagews` file | `oo` is infinity; `e`, `i` and `I` are drawn only as a variable the line shows |
| Wolfram Language | `wolfram` | `Pi`, `E`, `Infinity` and `EulerGamma` are the constants; `Log[b, x]` takes the base first; two-argument `ArcTan`, `Length`, `LogGamma` and `Solve` are generic |

The design is algorithm first. Per language there is only syntax data, one
`SyntaxSpec` each in `src/dialects/syntax.ts`: comment and string delimiters,
literal forms (number suffixes, exponent letters, imaginary literals),
operators with their precedence and meaning, how names are qualified (`::`,
`.`, `%`, `$`), and how a statement assigns, declares and states a condition.
An operator's meaning is syntax too: `^` is XOR in C and a power in Lua, `%`
truncates in C and floors in Python, and the table says which.

What syntax cannot say is the Overrides column: places where a language's
standard library, or a library its code commonly calls (`d3.max`), gives a
shared name a different meaning. Without them the
shared reading would draw something wrong. The shared `log(a, b)` is the
logarithm of `a` to base `b`, as in Python, so Julia's `log(2, x)` would come
out as the logarithm of 2 to base x. The shared `mod` floors, so Fortran's
`MOD(-7, 2)` would get the wrong sign. The overrides live in a separate
`conventions` map on the spec, so they can be counted and kept small: 54
entries in 16 of the 28 specs, of which Fortran's four appear twice, once per
source form, plus Lean's 14 (see Lean 4 below). The four computer-algebra
and modelling languages added last hold 19 of them, 9 for Wolfram. They are not only about
log base, argument order and modulo sign. `length` counting elements, R's
`t` and `Mod`, Fortran's `SIGN` and `REAL`, and C's `saturate` are overrides
as well. An override either names another entry of the shared vocabulary,
or says `generic`, which means the name is drawn as a plain function call,
or says that a bare name is the language's own constant (JavaScript's
`Infinity`, C's `INFINITY`), or says `refuse`: the call takes a function
the line cannot show to be one (a selector, comparator or accessor, as in
C#'s `xs.Max(f)` or Java's `Collections.max(xs, cmp)`), so it is not
drawn. One ties a name to a type: C's `I` is the
imaginary unit only in a statement declared `double complex` or
`float complex`, because that type needs `complex.h`, which defines `I`.
Elsewhere `I` may be a current. Another names a type's limit: C#'s
`double.Epsilon` is the smallest subnormal, where every other language's
`EPSILON` is the machine epsilon. An override reads the language's own
spelling, never a vendor intrinsic: CUDA's `__saturatef` still clamps.

Everything else is shared. No language has a function table, and the engine
has no branch on a language's id. Some shared rules still know about
particular spellings: statement keywords such as `if`, `return` and `print`
are listed once for all languages (`statement.ts`, `emit.ts`), and a few
vocabulary entries read differently under a namespace (C++ `std::norm` is
the squared magnitude). A few syntax flags also drive a reading:

- `quotePostfix` (MATLAB, Octave, Julia, Stan). `/` is right division, so it
  is drawn `X B^{-1}` when the divisor is visibly a matrix expression, or
  when the dividend is (`b' / A`) and the divisor is not a number. A
  quotient declared a matrix (Stan's `matrix[N, N] C = B / A;`) is not
  drawn, as the operands may be matrices the line does not mark.
- `indexParens` (MATLAB, Octave, Fortran). `x(i)` is an index when the name is
  one letter.
- `ternary: 'python'`. A Python block header can carry a statement after its
  colon.
- `intQuotient` (C family, Java, C#, Rust, Go, Kotlin, Scala, Zig, Fortran,
  Metal; not Swift, whose literals take their type from context, nor GLSL,
  HLSL and WGSL, whose specs do not state how integer division rounds). `/` between two values the line shows to be
  integers (literals, conversions to an integer type, and counts: Go's
  `len(xs)`, C's `strlen(s)`, Rust's `xs.len()`) truncates:
  `x = 7 / 2;` is drawn `\operatorname{trunc}(7/2)`. A member named like a
  count (`v.size()`, `arr.length`, `xs.count`, `dt.count()`) in a
  division is not drawn unless the other side is a real literal or a
  value converted to a real (`(double) sum`, `sum.toDouble()`): it may
  be a field or a method of any type, and `xs.sum / xs.size` on integers
  truncates.
- `unstatedQuotient` (GLSL, HLSL, WGSL). Integer division exists but its
  rounding is not stated, so `/` between two values the line shows to be
  integers is not drawn: `float r = 7 / 2;` is neither 3.5 nor a known 3.
- `contextQuotient` (Swift). A literal takes its type from context, so only a
  declaration that writes no type and holds integers alone divides them as
  integers: `let r = 7 / 2` is `\operatorname{trunc}(7/2)`, while
  `let r: Double = 7 / 2` and `let r = 7 / 2 + 0.5` stay fractions. Where
  the line shows no context for the literals (`let r = 7 / 2 * x`,
  `r = 7 / 2`, `Double(7 / 2)`), the line is not drawn.
- A one-word type annotation is a declared type, where the language's `/`
  depends on types: `let y: i32 = n / 2;` in Rust, `val q: Int = n / 2` in
  Kotlin and `var q int = n / 2` in Go are integer declarations, and so is
  `let r: Int = 7 / 2` in Swift. Python's `x: int = n / 2` still divides
  exactly.
- JavaScript's `f.apply(...)`, `f.call(...)` and `f.bind(...)` invoke f and
  are not drawn: their first argument is the receiver, not an operand.
- The bitwise complement (`~a`, Go's `^a` and `a &^ b`) is not drawn:
  `\sim a` reads as "distributed as" and `\lnot a` as the logical negation.
- A line whose later statement assigns a name an earlier one read
  (`y = x + 1; x = y * 2;`, `c = 2 * pi * r; pi = 3`) is not drawn: side by
  side, its formulas would read as simultaneous equations.
- A factorization on the left of `\` (Julia's `qr(A) \ b`, MATLAB's
  `decomposition(A) \ b`) or a factorization's `.solve(b)` (Eigen, nalgebra)
  is not drawn: drawn as written it would invert the factorization's call.
- Arithmetic in an integer type of 8 or 16 bits, declared
  (`uint8_t y = 255 + 1;`, `let y: u8 = a + b;`) or converted to (Go's
  `uint8(200) + uint8(100)`, MATLAB's `uint8(250) + 10`), is not drawn: it
  wraps, or in MATLAB saturates, within reach of ordinary values.
- An integer type's member whose value is not known (`Integer.MAX_VALUE`,
  Kotlin's `Int.MAX_VALUE`, Swift's `Int.max`, C#'s `int.MaxValue`) is not
  drawn as a bare name: it would lose its type, and `+ 1` past it wraps, as
  `Math.abs(Integer.MIN_VALUE)` does. A floating type's limits are drawn.
- A declared type can change what an operator means, and then nothing is
  drawn: a string type's `+` concatenates (`std::string y = a + b;`,
  `String y = a + b;`, `const y: string = a + b;`), a library type's `%`
  is not a remainder (Armadillo's element-wise `arma::mat C = A % B;`), and
  glm's `*` and `/` act component-wise on vectors (`glm::vec3 c = a * b;`),
  as CUDA's do on its vector types (`float3 y = a * b;`). A glm matrix's
  `*` is the matrix product and is drawn (`glm::mat4 mvp = proj * view;`);
  its `/` is not, nor is a shading language's matrix quotient
  (`mat4 m = a / b;`, `float4x4 m = a / b;`), which divides component by
  component. A sum with a borrowed operand (Rust's `a + &b`, which
  joins Strings) is not drawn either.
- `intBits` (Julia 64, Rust and Fortran 32). The width of an unsuffixed
  integer literal, where integer arithmetic wraps. A power of integer
  literals past the width of its type (the literal's suffix, or this) is
  not drawn: Julia's `2^64` is 0, and Rust's `2u8.pow(9)` overflows.
- `colonsAnnotate` (Julia). `x::Float64 = a * 2` gives x the type after
  `::`; elsewhere, as in Fortran's `real :: x`, the names follow the `::`.
- `macroCalls` (C family, GLSL, HLSL, Metal). An all-caps call
  (`SQUARE(a + b)`, `MAX(a, b)`) is a preprocessor macro whose body is not
  on the line, so it is not drawn. A pointer's `*p` and `&x` and a pointer
  declaration (`int *q = p + 1;`) are not drawn either.
- `parenlessCalls` (Scala). A parenless member may be a method call, so
  `xs.sum` and `x.abs` are the sum and the absolute value. Elsewhere
  `obj.sum` and `p.abs` are fields named so and are drawn as fields, while
  members that are only ever properties (Kotlin's `absoluteValue`) keep
  their notation.
- `blockCommentLines` (MATLAB, Octave). Block comment delimiters count
  only alone on their line (`%{` and `%}`); elsewhere `%` starts a line
  comment. MATLAB's block comments are read as nesting, which the
  MathWorks documentation does not settle; read so, a line between an
  inner and an outer `%}` is left undrawn.
- `arrayTransposes` (Python). NumPy's and torch's `A.T` and `A.mT` are the
  transpose and `A.mH` the adjoint, spelled so. `A.H`, the adjoint of a
  torch tensor and anyone's field `H`, is not drawn. Elsewhere, and for a
  lower-case `obj.t`, the member is a field.
- `strictArithmetic` (Rust, Swift, Go). Arithmetic never mixes number types,
  so a value shown to be an integer by a conversion makes `/` an integer
  division: `x as i32 / y` is `\operatorname{trunc}(\operatorname{trunc}(x)/y)`,
  as is Swift's `Int(x) / y`. A literal alone does not decide it (Swift's and
  Go's literals take their type from context).
- `unsignedTypes` (Rust, Swift, Zig). Wrapping arithmetic (Swift `&+`, Zig
  `+%`, Rust `wrapping_add`) is drawn `(a + b) \bmod 2^{n}` only where the
  line shows an unsigned type: a declaration (`let y: u32 = ...`) or the
  namespace (`u32::wrapping_add(a, b)`). On a signed type the result wraps
  to a negative value, which the residue does not show, so nothing is drawn. A
  value written negative and cast to an unsigned type (`-1i32 as u32`)
  wraps too and is not drawn.
- A conversion to a float of a quotient whose operands the line does not show
  to be floats is not drawn where integer division truncates: Go's
  `float64(n / 2)`, Swift's `Double(n / 2)`, Kotlin's `(n / 2).toDouble()`,
  Java's `(double)(a / b)`, Rust's `(a / b) as f64` and `f64::from(a / b)`,
  and GLSL's `float(a / b)` and HLSL's `(float)(a / b)`, whose integer
  division rounds as the spec does not say, divide first, perhaps as
  integers. `float64(n) / 2` and `(double) a / b` are drawn.
- `implicitIntegers` (Fortran, fixed and free form). A name beginning with I to N is
  an integer unless declared otherwise, so a division or a negative power of
  such names and integer literals (`Y = N / 2`, `K ** (-1)`) may be integer
  arithmetic and is not drawn; `X / 2` and `N / 2.0` are. A line does not
  show whether its unit says `IMPLICIT NONE`, so free-form code is read the
  same way.
- `narrowsImplicitly` (C, C++, CUDA, HLSL, Metal). A real value given to an
  integer declaration is converted by truncation, so `int k = x * 0.5;` is
  `k = \operatorname{trunc}(x \cdot 0.5)` and `int r = sqrt(x);` is
  `\operatorname{trunc}(\sqrt{x})`. A real constant (`M_PI`, `DBL_EPSILON`)
  and C's floating forms (`fabs`, `fmax`, `fmod`) count as real. A value with no
  floating literal, no real constant and no call that may return a real
  (`int n = a + b;`, `int k = floor(x);`) is taken to be an integer already.
  An integer type may be one word (`unsigned k = ...`), and a declaration
  with no value earlier on the line counts (`int k; k = x * 0.5;`). A truth
  value declared from a number (`bool b = x * 0.5;`) is not drawn, since it
  stands for whether the number is nonzero.
- `integerLiterals` (Rust). An integer literal is never a float (`x / 2`
  with `x: f64` does not compile), so a `/` with one divides integers:
  `(lo + hi) / 2` is `\operatorname{trunc}((lo + hi)/2)`. Beside a float
  literal or a cast to a float the line is not drawn.
- `bigIntSuffix` and `bigIntTypes` (JavaScript). A BigInt (`7n`,
  `BigInt(a)`, a `bigint` declaration) never mixes with a Number, so a `/`
  with one divides integers: `7n / 2n` is `\operatorname{trunc}(7/2)`.
- `caseInsensitive` (Fortran, HP PPL). The shared vocabulary is reached in
  any case (`SQRT`, `Sqrt`), and in Fortran `PI` and `pi` are one variable.
  With `caseSensitiveNames` (HP PPL) only built-in names ignore case: `A`
  and `a` are two variables, so `PI := pi*2` keeps `pi` the constant.
- `braceLists` (C, C++, CUDA). A braced list that is a call's only argument
  is an initializer list of its arguments, drawn only into a notation of any
  arity: `std::max({a, b, c})` is `\max(a, b, c)`. Elsewhere a brace is a
  block or an object, and the line is not drawn.
- `lambda` (`=>` in JavaScript, TypeScript, C#, Scala and Dart; `->` in Java
  and Julia; `|x|` in Rust). A lambda with plain parameter names, written as a
  call's argument, is drawn `x \mapsto body`, its parameters read as variables
  (`e` is not Euler's number there). Rust's `move |x| body` is the same
  closure. A call passed one counts as mathematics only by the lambda's body,
  so `items.filter(x => x.done)` is not drawn. A lambda whose body is a test
  (a relation, a connective or a negation, `p => p.age >= 18`) is a predicate
  for a query on a collection, and the line is not drawn. Nor is a notation
  passed a lambda: `xs.Max(x => x * 2)` is the largest f(x) over xs, not the
  max of xs and a function.

### How a name is read

There are no per-language function lists. A name is decomposed by rule
(`src/names.ts`) and the pieces are looked up in one closed notation
vocabulary (`src/vocab.ts`). It has 135 notations, each a mathematical object
with its own typography (a root, a floor, a binomial, a norm, a named special
function), plus 111 alias spellings that no rule can derive (`fabs`, `tgamma`,
`nchoosek`), 24 constant atoms from which names such as `M_PI_2` and
`FRAC_1_SQRT_2` are read, the limits of the two IEEE binary formats (a
floating type's `MAX`, and C#'s `Epsilon`), and 26 words that are
mathematics but have no notation of their own (`softmax`, `lerp`, `fft`). Those 26 are drawn
generically and are listed only so that a line made of them counts as a
formula. A notation is added only for mathematics that has one. A library's
spelling that no rule reaches becomes an alias of an existing notation, and
no language gets an entry of its own. The rules:

| Rule | Examples |
|---|---|
| namespaces and case | `std::sqrt`, `Math.Sqrt`, `math.sqrt`, `np.sqrt`, `SQRT` |
| type suffixes | `sqrtf`, `fabsl`, `powi`, `f64::sqrt` |
| CUDA forms | `__fsqrt_rn`, `__expf`, `hsqrt`, `h2exp` |
| method position | `x.sqrt()`, `a.abs_diff(b)`, `x.truncatingRemainder(dividingBy: y)`, and chains from a one-letter value: `A.T.conj()`, `A.T.T` |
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

### Stan, Modelica, SageMath and Wolfram Language

These four are read by the same statement reader, parser and emitter as
the C family, with a few more pieces of syntax that a spec switches on.

**Stan.** `^` and `.^` are right-associative powers, `.^` drawn as the
component-wise power `A^{\circ 2}`, `.*` and `./` are drawn `\odot` and `\oslash`, `'` is the transpose, `\` the left division,
and `%/%` and `%` truncate, as in C++; `7 / 2` between integers truncates
too. A bound in a type (`real<lower=0> s = sqrt(v);`) is part of the type,
so its `=` assigns nothing. `target += normal_lpdf(y | mu, sigma)` is drawn
as an update, with `\mid`. A sampling statement `y ~ dist(...)` draws its
distribution from a closed table of nine, only on the right of `~`:
`normal` as `\mathcal{N}(\mu, \sigma^{2})` (Stan's second parameter is the
standard deviation, so the variance drawn is its square), `multi_normal` as
`\mathcal{N}(\mu, \Sigma)`, `uniform` as `\mathcal{U}`, and `bernoulli`,
`binomial`, `poisson`, `beta`, `cauchy` and `dirichlet` by name. Any other
distribution is drawn by the generic rule, never from the function
vocabulary, so `theta ~ beta(1, 1)` is the Beta distribution while
`beta(p, q)` called is the Beta function B(p, q). In every language, `beta`, `gamma`
and `binomial` are the special functions only when bare or under a math
library (`math`, `special`, `std`, `sympy`, `mpmath`, ...). Under any
other qualifier (`stats.beta`, `torch.distributions.Beta`, `gen.binomial`),
capitalised outside Wolfram (Julia's `Beta(a, b)` type), or with a method
called on them (`beta(a, b).pdf(x)`), or passed to a sampler or a density
(`rand(beta(a, b))`, `pdf(gamma(a), x)`), they may be distributions and
are not drawn.

**Modelica.** In an equation section `lhs = rhs` is an equation: a left
side that is an expression rather than a target (`m*der(v) = F - k*v`,
`x^2 + y^2 = r^2`, `0 = a*b + c`) is drawn whole. `der(x)` is
`\frac{\mathrm{d}x}{\mathrm{d}t}`, a notation reached only through this
override, so a `der` or `ddt` in C stays a user function. `^` and the
relations do not associate: `x^2^3` and `a < b < c` are not legal and not
drawn. A component reference keeps its component (`p.v` is `p_{v}`, and
`R1.v - R2.v` is never `v - v`); only paths under `Modelica.` are a
library. A description string after a declaration or an equation is cut
off. Strings run over lines, and `annotation(...)` is skipped from its word
to its closing bracket however many lines that takes, with strings and
comments inside it honoured, so documentation HTML is never drawn. Because a
`"` string and a one-line string look alike, the state is only known from
the top of the file: it is replayed from line 1 for up to 5,000 lines, and
below that nothing is drawn.

**SageMath.** Python as Sage's preparser reads it: `^` is a power
(right-associative, as `**`), `^^` is the exclusive or, and `f(x) = x^2`
defines a callable, drawn `f(x) = x^{2}`. Implicit multiplication stays off,
as it is by default. Plain Python is unchanged: a `python` document is read
as SageMath only when its file name ends in `.sage` or `.sagews`.

**Wolfram Language.** Calls are `f[x]`, and parentheses only group:
`c(x + 1)` is `c \cdot (x + 1)`, and `Sin(x)` is the symbol `Sin` times `x`,
drawn so. Operands side by side multiply at the level of `*`, never across
a line break: `2 x^2 - 3 x` and `x/2 y` (which is `(x/2) y`). A product
whose right side opens with a bracket, or is a number, is drawn with
`\cdot`. `Log[b, x]` takes the base first. Built-in names are matched
exactly as spelled, capitalised: `Sin[x]` is the sine, `sin[x]` and
`SIN[x]` are a user's functions, and `pi` is a variable, `Pi` the constant.
`v[[i]]` is an element, `1.5*^-3` is 1.5 × 10⁻³, and `1.5e-3` is 1.5 e − 3.
`f[x_, y_] := ...` is a definition, drawn `f(x, y) = ...`. Comments nest,
strings run over lines (replayed from the top, as for Modelica), and `;`
separates statements only outside brackets and outside `/;` and `;;`.

Left undrawn on purpose: in Wolfram, lists and iterators (`Sum[f, {k, 1,
n}]`, `Integrate[f, {x, a, b}]`, `Table`, `Plot`), rules and replacements
(`->`, `/.`), pure functions (`#^2 &`), `f@x` and `x // f`, `f'[x]`,
patterns other than plain blanks (`x_Real`, `x__`, `/;`), `If`, `Module`,
`Which` and the other statement calls, `f[x][y]`, and string options. In
Modelica, `if` expressions, `connect`, declarations with modifiers
(`Real v(start = 0) = ...`), and bare-number bindings. In Stan, truncation
(`T[0, ]`), distributions of no arguments (`std_normal()`), `log2()` and
`log10()` (ln 2 and ln 10), and bare declarations. In SageMath, `var(...)`,
generator syntax `R.<x> = ...`, ranges `[1..10]`, and `2x` (implicit
multiplication off).

Known gaps: a Wolfram line that continues onto the next line inside
brackets is not drawn, and neither is a Modelica equation split over
lines. Wolfram's `GCD` and `LCM`, written in capitals, are drawn generically.
SageMath's `sum(f, k, a, b)`, `diff` and `integral` are drawn generically.

### Lean 4

In Lean a formula is a declaration's statement, so Lean is read by its own
term reader (`src/terms/`), loaded the first time a Lean document needs a
formula and never by any other language. Its table in `syntax.ts` holds
Lean's spellings with Lean's own precedences (`infixl:65 " + "`,
`prefix:max "√"`, the `term:67` body of `∑`), and the same shared
vocabulary, sanitizer and generic `\operatorname{name}(args)` rule as every
other language draw the result.

What is drawn: the statement of a `theorem`, `lemma` or `example`, between
its top-level `:` and `:=`, and the body of a `def` or `abbrev`, labelled
with its name and explicit arguments (`f(x) = ...`). A statement may span
several lines. The hover draws it from any of its lines and the inline
preview draws it once, on the line holding the `:=` (for a `def`, on the
last line of its body). Application is juxtaposition (`f x y`), and the
binders `∀`, `∃`, `fun`, `∑ x ∈ s`, `∏` and `∫ x in a..b` are drawn with
their domains. `‖x‖`, `|x|`, `⌊x⌋`, `⌈x⌉`, `x⁻¹`, `n !`, `∘`, `•` and the
relations are drawn as notation.

Whether `-`, `/` and `%` truncate depends on the number type Lean's
elaborator picks for the whole tree of `+ - * / %`, after it casts every
leaf up to the largest leaf type and the expected type. The reader follows
that model on what the declaration says: binder types, ascriptions such as
`(x : ℝ)`, a `def`'s result type, and the types of `Real.` functions and
the overrides above. In ℕ, `a - b` is drawn `a \mathbin{\dot{-}} b`, `a / b`
as a floor and `a % b` as `a \bmod b`. In a field, `/` is a fraction. With
anything else, a `-`, `/` or `%` leaves the statement undrawn: ℤ division
and remainder, a type the reader does not know (`ℝ≥0`, `Fin n`, a variable
`E`), a cast `↑n` whose target unification decides, the argument of an
unqualified `exp`, and a sum that truncates inside a larger tree. An
exponent is typed on its own, so `x ^ (1 / 2)` is drawn with `⌊1/2⌋`. A value of a type
whose arithmetic wraps (`Fin n`, `ZMod n`, `BitVec n`, `UInt8` to `UInt64`,
`USize`, `Int8` to `Int64`, `ISize`) leaves any arithmetic on it undrawn,
`+` and `*` included: `a + 1 > a` is false for `a : Fin 5` at 4.

Also left undrawn: field notation (`h.le`, `s.sum f`), projections (`p.1`),
`f(x)` without a space (not an application in Lean), `n!` (one name),
`have` and `calc` steps, `∂μ` integrals, sections `(· + 1)`, a statement
touching a string, a statement over 12 lines or over the length limit, and
anything inside a comment, where `/- -/` nests. `cos` and `exp` without
`Real.` are drawn generically, since what they mean depends on `open`.
Haskell, OCaml, F# and Rocq are not included.

Known gaps in Lean: a declaration inside a `/-` comment opened more than 200
lines above it is drawn (see the comment lookback under Correctness notes);
a tree with a real leaf is read as a field even when
another leaf, of a type the reader does not know, is larger still (`EReal`,
whose subtraction is not the field's). `Real.log x`, `Real.sqrt x` and
`x / y` follow Mathlib's total definitions (the log of |x|, 0 below zero,
0 for y = 0), and are drawn as `\ln x`, `\sqrt{x}` and a fraction all the
same. A division by a written 0 (`x / 0 = 0`) is the convention itself and
is not drawn.

## Documents

| Document | VS Code language id | Hover | Inline preview |
|---|---|---|---|
| Markdown, notebook Markdown cells | `markdown` | yes | display math |
| LaTeX | `latex` | only while LaTeX Workshop's hover is off or it is not installed | display math |

The math in these files is TeX already, so there is no parser and no
dialect: `src/texmath.ts` finds the math regions, expands the document's
own macros and hands the TeX to the same renderer. Every scan is a
character loop; no regular expression touches the document.

- Markdown follows the rules of the KaTeX plugin VS Code's preview uses:
  `$...$` (not after or before a word character, so `$5 and $6` is text),
  `$$...$$` inline and as a block, and ```` ```math ```` fences. `\[...\]`
  and `\(...\)` are not math in the preview, so they are not math here.
  Code spans, fenced and indented code, HTML comments and tags, autolinks,
  bare URLs and link destinations (the address in parentheses after a
  link's text) are skipped. Right after
  an opening HTML tag such as `<span>` no `$...$` opens, as in the plugin,
  until the next line, tag, code span or link. In a notebook Markdown cell a
  bare `\begin{...}` block after a blank line is math as well, as in the
  notebook renderer. `markdown.math.enabled` and `markdown.math.macros` are
  honoured, except that a notebook ignores `markdown.math.macros`, as VS
  Code's notebook renderer does. That renderer keeps one macro table for
  all cells, so once another Markdown cell of the notebook defines a
  command, a formula that uses any command is not drawn.
- LaTeX: `$`, `$$`, `\(...\)`, `\[...\]` and the `equation`, `align`,
  `gather`, `multline`, `flalign`, `alignat` and `eqnarray` environments
  (starred too), and `math` and `displaymath`. `%` comments, `verbatim`-like
  environments and `\verb`, `\lstinline`, `\mintinline`, `\url` and `\path`
  are skipped.
- LaTeX Workshop already shows a formula hover in `.tex` files, so this
  hover stays out while `latex-workshop.hover.preview.enabled` is true (its
  default). The inline preview, which LaTeX Workshop does not have, is
  drawn either way.
- The inline preview draws display math only, one formula per line, at the
  end of the line where it ends. Inline math in prose would put a formula
  beside every paragraph; it still has a hover.
- Jupyter code cells are ordinary documents in their language, so the code
  hover already works there; `onNotebook:jupyter-notebook` starts the
  extension when a notebook opens.

A document's macros never reach MathJax. `\newcommand`, `\renewcommand`,
`\DeclareRobustCommand`, `\DeclareMathOperator`, and `\def` and `\gdef` with
`#1`..`#9` parameters are read by the scanner and expanded there, as TeX
reads them: an argument never runs into a control word of the body (`\to#1`
with `p` is `\to p`, not `\top`). Scope follows TeX. In LaTeX a definition
ends with its group: braces, an environment other than `document`,
`\begingroup`, or the formula it is in; `\gdef`, `\xdef` and `\global` reach
past every group. In Markdown a definition carries to later formulas, as
KaTeX's `globalGroup` does in the preview, unless it is inside braces in its
formula.

Whatever is not certain makes its name unrenderable:

- a definition that is not modelled: `\let`, `\edef`, `\xdef`, `\futurelet`,
  delimited `\def` parameters, and every other definer, known by its shape
  (`\RenewDocumentCommand`, `\DeclarePairedDelimiter`, `\newrobustcmd`,
  `\NewCommandCopy`, `\mathchardef`, ...). A redefined environment renders
  nothing, nor its command form (`\pmatrix`);
- `\providecommand` of a name the document has not defined (a built-in of
  that name would win in LaTeX, and only MathJax's built-ins are known);
- `\newcommand` or `\DeclareMathOperator` of a name already defined: by the
  document, by `markdown.math.macros`, or as one of the built-ins of MathJax's
  `base` and `ams` packages (`src/builtins.ts`, checked against MathJax by
  the unit tests). LaTeX and KaTeX both report the error and keep the old
  meaning;
- a definition whose running is not known: in braces right after a command,
  which may be an argument run anywhere (`\AtBeginDocument{...}`), from the
  closing brace on; under a conditional (`\ifx ... \fi`); through
  `\csname`; inside a stored macro body, which runs where the macro is used;
  and, in Markdown, after other math in its formula, since KaTeX stops at the
  first error.

`\iffalse ... \fi` is skipped, as TeX skips it. After `\usepackage{physics}`,
`\div` renders nothing, and so do `\sin`, `\log` and the other functions
physics gives a `[power]` argument when a `[` follows them; a unit test
derives both lists from MathJax's own physics package. A definition body is
read to its closing brace however long it is: one over 1,000 characters is
not kept, and an unclosed one takes the rest of the file, as in TeX.

After expansion a formula that still holds a definer, `\begingroup`,
`\endgroup`, `\global`, `\require`, `\mmlToken`, `\ref` or `\eqref` renders
nothing; `\label{...}` is dropped. The renderer refuses definitions and
unknown control sequences on its own as well and resets what a formula can
change after every render (see Security posture).

What renders nothing, because the region cannot be read with certainty: an
unclosed region, a region that crosses a blank line, unbalanced braces, an
unknown or unrenderable macro, and the rest of a paragraph after a
malformed region or an unclosed `\verb` (the pairing of later dollars is
unknown). An unclosed `$$` block in Markdown runs to the end of the
document, as in the preview, so nothing after it renders. A document
formula that cannot be drawn shows no hover, not its TeX. (In code, a
hover whose LaTeX the renderer cannot draw shows that LaTeX as text.)

Bounds: a document over 1,000,000 characters renders nothing; a region is
at most 3,000 characters and 80 lines; LaTeX groups nest at most 100 deep
(deeper, nothing renders); at most 200 definitions are kept,
2,000 names tracked and 1,000 characters per body (past the first two
limits, nothing renders); `markdown.math.macros` takes at most 200 entries;
expansion stops at 500 macros per formula, 1,000 per call and 4,000
characters (the renderer's own input cap); one call returns at most 200
regions. `mathViewer.maxExpressionLength` (400 by default) applies to code
only. A formula in a document has the limits above instead: up to 3,000
characters and 80 lines, and 4,000 characters once its macros are
expanded. A hover
scans the document from its first line, because only a
scan in order knows the verbatim state and the macros in force: 1.7 ms on
line 5,990 of a 6,000-line Markdown file. Nothing of the scan is kept; its
answer goes into the same hover and screen caches as code, keyed by the
document version and a counter bumped on every change to the settings
above, and the TeX itself carries the expanded macros, so the render cache
needs no other key.

`test/fuzz-docs.js` runs in `npm test`: input families built against a
linear scan (backtick runs of many lengths in one paragraph, unclosed
openers on every line, escaped dollars, unclosed `\verb`, `\url`, link
destinations, tags, quoted attributes and autolinks, unclosed definition
bodies and defaults, conditionals and groups on every line, expansion in
every formula) at n and 4n characters, where the time must grow about
linearly; seeded random documents of TeX and Markdown pieces, whose
formulas must be bounded and free of state-changing commands, and whatever
the real renderer draws of them inert; and code formulas, which must render
byte for byte the same after every fuzzed document formula. A `--long` run
(3,000 random documents, 800,000-character families, `formulasIn` and
`formulaAt` timed together) passed with the slowest family at 29 ms (fence
openers); an unclosed `\def\a{` repeated takes 1.4 ms.

Known gaps, where a formula can still be drawn with a meaning the document
does not give it:

- Files the document reads are not read: macros from `\input`, `\include`,
  `\import`, `\subfile`, or a class or package outside a short list of
  common ones known to leave the math built-ins alone. Such a file may
  redefine any command, so after one, a formula that uses any command
  renders nothing (`$x + y$` still draws). Of public packages only `physics`
  is modelled. The main file of a multi-file project is not read while a
  chapter is open, so a built-in it redefines is drawn with its built-in
  meaning there.
- `markdown.math.macros` is read for the window, not per folder: in a
  multi-root workspace whose folders set it differently, every folder gets
  the window's value.
- KaTeX, which draws the Markdown preview, has built-ins MathJax lacks
  (`\R`, for one). `\newcommand` of such a name is an error in the preview,
  which keeps KaTeX's meaning, but here the document's definition is drawn.
- In Markdown, math in an image's alt text (the bracketed text after `!`)
  is drawn on hover; the preview does not draw it.
- The notebook inline preview was checked against a stand-in for the VS
  Code API (`test/unit/fake-vscode.ts`), not in a running VS Code.

## Measured

All numbers from this machine, Node 26, production build, `scripts/memory-bench.js`
with 7 runs (heap after forced GC, median), measured after the fifth
round of release fixes listed in the changelog. Rows marked "stub" replace MathJax with a two-line stand-in, so they
measure the engine alone; rows marked "MathJax" use the real
`dist/render.js`. The activation row is from the stub processes (the
MathJax processes measure 71 KB). All figures are Node's; the extension
host runs Electron's V8.

| | |
|---|---|
| Activation bundle `dist/extension.js` | 12.9 KB, 5.2 KB gzipped (language manifest and providers only) |
| Engine `dist/engine.js` (lazy, first formula) | 104.1 KB, 34.9 KB gzipped |
| Term chunk `dist/terms.js` (lazy, first Lean formula) | 25.5 KB, 9.1 KB gzipped; never loaded by other languages |
| Document chunk `dist/docs.js` (lazy, first Markdown or LaTeX formula) | 31.0 KB, 11.5 KB gzipped (6.0 KB of it the list of MathJax built-ins); never loaded by code hovers |
| Language syntax (lazy) | 29 JSON files, 33.4 KB, each read on its language's first use |
| Renderer chunk (lazy) | 1.57 MB, 558 KB gzipped |
| Heap after activation | 77 KB |
| Heap after one C++ hover, stub | 935 KB |
| Heap after the first Lean hover as well, stub | +189 KB (the term chunk and the Lean table) |
| Heap after a hover in all 53 language ids, stub | ~2420 KB |
| Heap after the first render, MathJax | 6.48 MB |
| Heap after idle release, MathJax | 3.97 MB; 3.97 to 4.04 MB after three more reload-and-release cycles |
| First hover, cold (engine, C table, MathJax, render) | ~71 ms |
| First new hover after an idle release | ~18 ms, or ~69 ms once V8 has emptied its compilation cache |
| Repeat hover, cached, line 301 of a 400-line file | 0.6 µs (31 µs before the hover cache) |
| Markdown only: heap after the first formula, MathJax | 5.60 MB; 3.33 MB after idle release |
| Markdown only: first hover, cold (document chunk, MathJax, 6,000-line scan, render) | ~66 ms |

The release fixes (the refusals, the self-update arrow, upright constants,
the notebook and input rules, the Lean bounds) took the engine from 81.7 KB
to 91.4 KB, the document chunk from 28.9 KB to 31.0 KB and the heap after
one C++ hover from 803 KB to 853 KB, on the same bench. The second round
(the refusals of distributions, overflow, radix literals, pointers and
macros, the declared-type and whole-line rules) took the engine to 99.7 KB
and that heap to 911 KB. The 0.4.2 fixes (the inline pass budget, the
check of numeric settings and the size limit in the renderer) took the
activation bundle from 13,235 to 13,860 bytes (5,374 to 5,648 gzipped) and
the heap after one C++ hover from 934 KB to 937 KB, on the same bench with
5 runs. The later 0.4.2 fixes (the limit enforced while a render runs, the
short first try, the order of slow formulas, the cancelling of passes) took
the activation bundle to 15,638 bytes (6,351 gzipped). That heap measured
933 KB in one session, and 941 KB in a later one, in which the build before
the last of these fixes measured 940 KB.

The limit on one render costs about 0.3 ms a render, for the watchdog Node
starts for each timed call: the 1,276 formulas of the test corpus took
1,454 ms instead of 1,037 ms, the median formula 0.97 ms instead of 0.64 ms
(`dist/render.js` alone, 5 fresh processes each, median). This is accepted.
A worker thread terminated at the limit was measured as the other way to
stop a render: it keeps the extension host free while a render runs, but
it used 13 to 15 MB more memory, took about 90 ms to start again after each
stop, and cost about the same per render (the corpus took 1,056 ms against
678 ms in process, in that measurement). It is not used.

The short first try has a cost for a screen whose formulas all draw. Once
one formula on screen has run into the 250 ms limit, every other formula
that takes more than 20 ms is drawn after the ones that take less. One slow
formula above 60 matrices of about 1,400 characters (about 30 ms each
here): the first request drew the matrices from the thirteenth on, the
first of them after about 0.61 s, and left the twelve just below the slow
formula for the next request. The build without the short first try drew
the top ones first, after about 0.41 s. A slow formula, five matrices of
about 2,800 characters, a slow formula and five more: the first matrices
were drawn after about 0.66 s against 0.47 s. With the test suite's
stand-in renderer and formulas of 40 ms in the same order, the first ones
were painted after about 0.69 s against 0.42 s, and all ten after about
1.2 s against 0.92 s.

What Stan, Modelica, SageMath and Wolfram cost a session that opens none of
them, against the Lean build (same bench, 7 runs): 372 bytes of activation
bundle (193 gzipped) and 1.7 KB of heap after activation (70.4 to 72.1 KB),
for seven manifest entries and activation events and the check that reads a
`.sage` file opened as Python. Their syntax files (1.0 to 1.7 KB each) are
read only by their own documents, and they need no chunk. What every
language pays is the engine's new code: 7.2 KB (2.3 KB gzipped), of which
1.9 KB is the line-state work (nested comments, strings and skipped calls
carried over lines) and the rest the readers for bracket calls, implicit
multiplication, patterns, equations, bounded types and sampling
statements. The heap after one C++ hover went from 758 KB to 803 KB:
13 KB with the line-state work alone (benched at that commit) and 32 KB
more with the language readers. No cache or table was added beyond the
nine distributions and one notation.

What Lean costs a session that never opens a Lean file, against the build
before it (same bench, 7 runs): 392 bytes of activation bundle (125
gzipped), 525 bytes of engine, 0.5 KB of heap after activation (69.9 to
70.4 KB) and 3.9 KB after the first C++ hover (753.6 to 757.5 KB), for the
manifest entry, the activation event, the hover and preview calls and the
loader. `dist/terms.js` is not loaded: the bench fails if it is in
`require.cache` after the C++, Python, Rust, Markdown and LaTeX hovers, and
`test/smoke.js` checks that an idle release drops it with the engine.

What document math costs a session that never opens one: 1,060 bytes of
activation bundle (371 gzipped) and 3.9 KB of heap after activation, for
the two language ids in the hover selector, the activation events and the
calls into `dist/docs.js`. The chunk itself is not loaded: the bench checks
`require.cache` after the C++, Python and Rust hovers. Keeping the
settings, the delimiter choice and the scan calls in the chunk rather than
in `dist/extension.js` took the activation heap from +8.1 KB to +3.9 KB. A
Markdown or LaTeX file now starts the extension, where it did not before:
63 to 69 KB at activation, and the renderer on the first formula drawn.

Memory. Every result is kept in a bounded LRU cache, and what the extension
loads on demand is released when it is idle.

- Four caches, each capped by entry count and by a total weight: rendered
  SVG data URIs (192 entries, 2 MB, keyed by theme colour and LaTeX); LaTeX
  per statement (2,048 entries, 512 KB, keyed by language, length limit and
  text); the answer of each hover position (512 entries, 256 KB); and the
  formulas of each screen drawn inline (32 entries, 256 KB). An entry
  weighs the length of its key and text in UTF-16 code units, plus 16 per
  formula of a screen. For a data URI, which is ASCII, that is its size in
  bytes; for the others it is an estimate, and the entry cap bounds them
  too. The last two
  are keyed by the document and its version, the language, the settings
  they depend on and the position or the visible lines. The version
  matters because whether a line sits inside a block comment depends on the
  lines above it. A repeat hover or a redraw of a screen already drawn
  reads no line of the document and runs no engine code, except in a
  notebook cell, where each one first reads the notebook's other Markdown
  cells for definitions (that check is part of the key).
- A fifth cache, inside the term chunk, keeps Lean's LaTeX per statement:
  512 entries and 1,048,576 characters of keys and results, emptied whole
  when either is reached. It goes with the chunk at an idle release. A
  line or statement over the length limit is refused before its key is
  built, so it never enters the cache.
- Five to ten minutes after the last use of the engine, the document chunk
  or the renderer, all three are dropped from Node's module cache, with the
  syntax tables read so far. The caches hold only strings, so they stay: a formula already drawn
  is still shown without loading anything. A new formula loads what it
  needs again. The renderer is loaded with `require` for this reason (see
  How it works).
- The release was kept because it passed the bar set before measuring it:
  at least 1 MB off the heap after an ordinary forced GC. It takes 2.51 MB
  off, from 6.48 MB to 3.97 MB (in a Markdown-only session, 2.28 MB, from
  5.60 MB to 3.33 MB). The rest goes too under the GC that V8 runs
  under memory pressure (`last-resort`, which also empties its compilation
  cache): after one, the heap is below its level at activation. A reload
  costs ~18 ms while V8 still holds the compiled code, and ~69 ms, about
  the cold cost, once it has dropped it. Three release cycles in a row
  moved the figure after release from 3.97 to 4.04 MB.

A syntax file is checked field by field when it is read (`src/dialects/validate.ts`),
and a file of the wrong shape is refused once per engine load (an idle
release starts a new one): its language renders nothing and the failure
goes to the extension's output channel. Before the check
was added, the heap after one C++ hover was 684 KB; with it, 702 KB, and
most of the difference is the code of the check. The name check, the
integer-division rules and the other fixes of the second review (see
Correctness notes) added 5.4 KB to the engine and took the heap after one
C++ hover from 710 KB to 739 KB on the same bench. They keep no cache or
table, so the growth is the engine's larger code. The third review's fixes
added 1.2 KB to the engine and 739 KB to 744 KB after one C++ hover, again
with no cache. After a hover in every language a back-to-back bench could
not tell them from noise (its runs fall in two groups about 11 KB apart). The rules taken over from an earlier prototype engine (wrapping
arithmetic, C#'s relational pattern, a float type's limits, initializer
lists, lambdas, string options, a call given to several targets) added
5.1 KB to the engine. Measured in one session against the build before
them, they took the heap after one C++ hover from 750 KB to 775 KB and
after a hover in every language from about 1463 KB to about 1525 KB. They
keep no cache, and the one table they add holds two formats under twelve
type names; benched commit by commit, the growth follows the code each
adds, within the bench's 10 KB noise. The fixes from the review of those
rules added 1.0 KB to the engine and no cache. Benched in one session with
5 runs against the build before them, they moved the heap after one C++
hover by 1 KB and after a hover in every language by 3 KB, within the
noise. Loading the renderer with `require` instead of `import()`, benched
against the commit before it, took the heap after one C++ hover from
788 KB to 713 KB; the hover and redraw caches and the release timer, the
rest of the change from 785 KB to 723 KB, added 13 KB to it and 4 KB to
the heap after activation. The fixes of the review of that change (`**`
after a prefix operator in JavaScript, triple-quoted strings, `++` and
`--`) added 0.7 KB to the engine and no cache. Benched in one session with
11 runs against the build before them, they took the heap after one C++
hover from 725 KB to 730 KB and left the heap after a hover in every
language at about 1490 KB.

Lazy JSON against compiling every language into the engine
(`node esbuild.js --production --inline-dialects`), measured while the
renderer was still loaded with `import()`: the engine grows to
84.0 KB, and the heap after one C++ hover grows from 775 KB to 1117 KB
(after all 43 ids, from about 1525 KB to about 1666 KB), because every language's syntax
is built when the engine loads. So the syntax files stay lazy.

Correctness is measured on a labelled corpus of 1,763 source lines, which is
not part of this repository. Each line is labelled with its true mathematical
meaning, or with "render nothing". 1,075 of them were reviewed twice, 100
are regression lines for the traps below, 125 are Lean 4 lines, some of
them several lines long, labelled from Lean's semantics, and 143 are Stan,
Modelica, SageMath and Wolfram lines and calls on a callee that is not a
plain name, 93 are the repros of the release review, 148 those of its
second round, whose labels for drawn lines were written from the output
after it was checked line by line, 42 those of its third round and 37
those of its fourth, both labelled before the output was read; the last six groups are not yet
reviewed by a second reader. Eight labels that said draw e or i from a
bare name were set to "render nothing" in the fifth round, when the rule
below changed: the line alone does not say which reading holds. A
record of several lines in a language other than Lean is read the way the
editor reads that file: the comments, strings and annotations the earlier
lines leave open are carried down, and only the last line is drawn. `tools/run-corpus.js`
renders every line and every output is checked with the shipped MathJax
bundle. A drawn line passes only when its LaTeX equals the label or a
reviewer has recorded that exact LaTeX as saying the same thing (655 equal
the label, 621 are recorded); any other drawn line fails the check, and so
does a recorded LaTeX that is no longer produced:

| | |
|---|---|
| Drawn | 1,276 |
| Correctly silent | 350 |
| Missed (silent where a formula was meant) | 137 |
| Drawn where nothing should be | 0 |
| Invalid TeX or unknown macro | 0 |
| Drawn but wrong, known | 0 |

The second review confirmed four wrong lines, all now drawn right: C's
`complex.h` `I` drawn as a variable named I, twice; CUDA's `saturate(x)`
drawn as `clamp(x, 0, 1)`; and JavaScript's `(x / y) | 0`, which truncates
to an integer, drawn as a bitwise OR. The first review's objection to
`(lo + hi) >>> 1` drawn as `\ggg 1` is met too: the shift is drawn as itself,
and the two corpus lines that wrote `>>>` as `\ggg` now write the shift.
The third review found C's `I` read as the imaginary unit in C++ and CUDA
(`std::complex<double> V = I * Z;`), where no such macro exists; it is now a
name there. The added missed line is C's `010 / 3`, octal 8 over 3, which is
left undrawn (see Correctness notes). The fourth and fifth reviews found
that reading the lines above for e and i drew wrong formulas, one new way
each time (Sage's parameter `e` as Euler's number, HP PPL's summation index
`i` as the imaginary unit, a signature wrapped over lines, a walrus, a
`case` pattern, `eval`). These names are now decided by the line alone
(see Correctness notes), and a generated set of 44,610 binding cases
(`test/view-cases.js`) checks, through the engine and the hover, that the
line draws the same with the code above it as without. The 36 more
missed lines are the cost: the e and i lines of the corpus that no line
proves, such as Sage's `y = 2*e`, and lines like HP PPL's `Σ`, Julia's
`a²b` and GLSL's `mat4 m = a / b;`. Seventeen lines that an earlier
prototype engine drew and this one missed are now drawn by the rules it
used, each a rule and not a case, and none of its wrong readings came along: the six
still missed are Rust's `saturating_sub`, a C# call on `Random.Shared`,
Kotlin's `sumOf { }`, Zig's `@reduce`, a Fortran array-section sum and C's
`010 / 3`. The review of the caches added seven regression lines. Three
hold an increment or a decrement (`int y = --x;`), which was drawn as two
signs, -(-x); such a line is now left undrawn, so they are missed. Two
put a prefix operator before `**` in JavaScript and TypeScript
(`-x ** 2`), a SyntaxError, now left undrawn; one puts the base in
brackets, `(-x) ** 2`, and is drawn; and Python's `--x` is two signs and
is drawn as such.
The follow-up review round added 25 regression lines and changed no output
of the other 1,150. Eleven are drawn as meant (HP PPL's `-A^2` as the negated
square, `PI := pi*2`, `pi = 2; c = pi * r`, Fortran's `PI = Pi * 2`, and
integer annotations and conversions, Scala's parenless `x.toInt` among them,
as integer division) and three are rightly silent. The other eleven are
missed on purpose: a leading zero behind
a separator (`0_10`, `0'10`), a notation passed a selector or comparator
(`xs.Max(f)`, `Collections.max(xs, cmp)`, `maximum(abs, xs)`,
`d3.max(xs, f)`), the Zig width beside `n = 5`, GLSL's and HLSL's
`float r = 7 / 2;` and the label `µ`, assigned or updated.
The release review added 93 lines, one for each line it reported, and
changed 115 outputs of the other 1,443: 77 only by drawing e and i
upright, 17 now left undrawn (Euclidean remainders, signed wrapping,
shader products and HP PPL's `MOD`), and the rest drawn with the
self-update arrow, the Hadamard power or a kept axis. Every changed line
was judged against its meaning, and 16 meanings were rewritten to the
arrow and the Hadamard power. Of the 93 new lines, 59 match their meaning
exactly (drawn as meant, or rightly silent), 13 are drawn generically (a random sample or a reduction drawn as a
call with its arguments), and 21 left undrawn although they have a
meaning.
The Lean lines changed no output of the other 1,175. Of the 125, 87 are
drawn as meant, 15 are rightly silent and 23 are missed. The missed ones
are the refusals listed under Lean 4: ℤ division, `ℝ≥0` subtraction,
subtraction and group division in an unknown type `E`, `↑n / 2` with the
cast's target left to unification, `exp (n / 2)` without `Real.`,
`choose n 2` without `Nat.`, field notation, projections, a Bool `!=`, a
`have` inside a proof, a statement with no `:=`, an integral against `∂μ`, a section, a
`Tendsto` limit, an application of `(f ∘ g)` and a statement longer than
twelve lines.
The Stan, Modelica, SageMath and Wolfram lines and the callee lines changed
no output of the other 1,300. Of the 143, 105 are drawn as meant, 35 are
rightly silent and 3 are missed: Wolfram's `Sum` and `Integrate` over an
iterator list, and Stan's `log2()`, which is ln 2. The callee lines are
`fs[0]` called on `x`, a function-pointer table and an array element called, in
Python, C and JavaScript, left undrawn, and a callee named by one Greek
letter (`λ(x)`), drawn with it; before, `λ(x)` was drawn `(x)` and
`café(x)` was drawn `caf(x)`.
A separate check puts two different names on one line, 64,161 lines in 19
languages (`x0` and `x_0`, `alpha` and `α`, `v.max` and `v_max`, `pi` and
`math.pi`). It found 7,313 lines drawn with the two names alike before the
name check (see Correctness notes) was added, and finds none now.

Bitwise operators alone do not speed up much in JavaScript. The gains come from packing whole numbers and from compact arrays, so each change in the 0.3.3 pass was benchmarked before and after, and any change without a measurable gain was reverted. The search looked at the code that runs once per character. The scanner, statement splitter and lexer now classify characters through 128-entry `Uint8Array` tables and work on index ranges of the line instead of substrings, and expected parse failures are thrown without a stack trace. On a generated 5,000-line C file, median of interleaved runs:

| Phase, 5,000 lines | 0.3.2 | 0.3.3 |
|---|---:|---:|
| Find formulas (scan) | 5.8 ms | 3.1 ms |
| Tokenize the 3,158 statements | 1.7 ms | 0.66 ms |
| Tokenize, parse and emit, uncached | 12.4 ms | 8.1 ms |

The extension scans only the visible lines plus 200 above them on each redraw, so in practice this saves a fraction of a millisecond per redraw. Nothing long-lived got smaller, so there is no memory saving to claim, and the tables add 1.3 KB to the activation bundle. A charCodeAt loop for the `;` split was tried and reverted (about 9%, under the bar).

Nothing on the activation path imports MathJax. `src/render.ts` is a separate
esbuild entry point and is marked external so its `require('./render.js')`
stays a real runtime require rather than being inlined back into the main
bundle. It is a `require` and not an `import()` because Node never drops a
module loaded through its ESM loader, so an imported renderer could never be
released.

Neither the engine, the document chunk nor the syntax tables are on the
activation path. `dist/docs.js` (the settings and delimiter rules of
Markdown and LaTeX, and the scanner) is required like the engine, the first
time a Markdown or LaTeX document needs a formula, and released with it. The
parser, emitter and vocabulary are `dist/engine.js`, required the first time a
supported document needs a formula. The production build writes each
language's syntax to `dist/dialects/<id>.json` and puts only the
`{ languageId: dialectId }` manifest into `dist/extension.js`. A table is read
with `readFileSync` and `JSON.parse` the first time a document in one of its
languages needs it, then kept until the engine is released when idle. A
language nobody opens costs its manifest
entry and nothing else. One hover provider is registered for all languages,
with an array selector.

`scripts/memory-bench.js` measures all of this against the built `dist/`:
run `node esbuild.js --production`, then `node scripts/memory-bench.js`.

`scripts/soak.js` (`npm run soak`) replays a simulated day in rounds, to
find memory that grows with use or stays held after it. It builds the
extension, then runs it in Node with the unit tests' vscode stand-in
(`test/unit/fake-vscode.ts`) and the real renderer, not in VS Code. A
round opens a code document in one language, the formula lines of
`test/dialects.test.js` for another, a Markdown or LaTeX document and 32
Lean statements, with names numbered by round so that every round brings
new formulas, and one of the `test/math_test.*` files, which stays open all
day. It hovers each formula line, scrolls, moves the cursor, edits, shows
two editors side by side, switches and closes. Every 16 rounds it changes
the colour theme, the settings four times and `markdown.math.macros` twice,
and opens two notebooks. Every round has formulas that stop at the 250 ms
and 20 ms limits: one real one every 16 rounds (`\xrightarrow` nested 20
deep), the others simulated by a wrapper around the renderer that answers
with the renderer's own error at once. After each round the script forces
GCs and records the heap, external memory and array buffers, live handles,
pending timers, child processes, listeners and objects not disposed, the
extension's files in `require.cache`, and the entries of every cache and
table (read from a copy built from `src/`, with one line per table that
hands it to the script; `--plain` runs `dist/` itself, and in one run
measured the same heap within 0.01 MB). A second variant opens the same documents, without
the theme, settings and notebook changes and the real 250 ms formula, then
closes everything after each round and moves a fake clock on 11 minutes, so
the idle release and a reload happen every round. The slope is least squares over the second half. The
script exits with 1 when a measure grows faster than its threshold or a
table goes over its cap, and does so when told to keep 4 KB more each
round. The default, 5 runs of each variant, takes about 8 minutes here.

Median of 5 runs, this machine, Node 26.3.1, Linux x64:

| | Ordinary use, 200 rounds | Idle release after each round, 192 rounds |
|---|---|---|
| Work | 23,477 hovers, 21,538 renders, 2,528 stops at 250 ms (24 real), 3,876 at 20 ms | 22,243 hovers, 25,191 renders, 192 releases and reloads |
| Heap outside V8's code spaces | 9.64 MB after round 1, 11.64 MB after the last; +0.41 KB a round | 3.81 MB, 5.87 MB; +1.31 KB a round |
| V8's code spaces | 3.40 MB, 5.73 MB; +4.48 KB a round | 2.72 MB, 3.48 MB; +1.46 KB a round |
| External memory, array buffers | 1.86 MB and 74 KB, flat | 1.86 MB and 70 KB, flat |
| Handles, child processes | 0 | 0 |
| Timers pending | 1, the idle release check | 0 |
| Listeners and objects not disposed | 10 and 2 in every round; 0 after deactivation | the same |
| Extension files in `require.cache` | 5 | 1 after each release |
| Closed editors, released modules still reachable | 0 | 0 and 0 |
| Render cache, 192 entries and 2 MB | full from round 3, weight at the cap from round 8 | round 3, round 139 |
| LaTeX 2,048, hover 512, screen 32 | full from rounds 96, 5 and 3 | rounds 99, 5 and 3 |
| Time-limit strikes 512, short-try stops 512 | full from rounds 64 and 83 | rounds 64 and 43 |
| Lean statements 512 | full from round 16, emptied whole when full | released with the chunk |

No listener, timer, handle, child process or editor is left behind, no
cache or table goes over its cap, and nothing in the extension was changed.
The heap does grow, 4.86 KB a round over rounds 105 to 200. Of that, 4.48
KB is V8's code spaces. A diff of heap snapshots after rounds 104 and 200
shows machine code, deoptimization data and inline-cache handlers for
functions V8 optimized in between: the extension's, MathJax's and the
script's own. It levels off: in one run of 400 rounds, 3.9, 2.5 and 0.6 KB
a round over rounds 97 to 192, 193 to 288 and 289 to 400. The rest of the
heap grows 0.37 to 0.44 KB a round in two sets of five runs; the script
alone, with the extension turned off, 0.10 KB. With idle gaps it grows 1.31 KB a
round, 1.04 KB of it the render cache's weight, still rising under its 2 MB
cap as larger formulas replace smaller ones. In one run of 384 rounds with
idle gaps, the heap outside the code spaces less that weight grew 0.01 KB a
round over rounds 193 to 384, and the code spaces 0.07 KB over rounds 289
to 384.

Idle and after use, heap above its level before activation, same runs:

| | |
|---|---|
| After activation | 97 KB (memory-bench, with its own stand-in: 77 KB) |
| After the first hover, drawn by MathJax | 6.41 MB |
| Round 1, everything open | 13.06 MB |
| A day of 200 rounds, then everything closed and the idle delays passed | 3.79 MB: the result caches 2.71 MB, V8's compilation cache 20 KB, the rest 0.99 MB above activation |
| After each idle release, with idle gaps | 6.53 MB after round 1, 9.20 MB median, 9.35 MB after round 192 |
| Of those 9.35 MB | the result caches 2.27 MB, V8's compilation cache 5.74 MB, the rest 1.24 MB above activation |

The heap does not go back to its level at activation after an idle
release. The result caches stay on purpose (see Memory above). Most of the
rest is V8's compilation cache: the compiled code of the modules just
released, which V8 keeps for the next load of the same file. Forced GCs
leave it (192 of them in one test); a last-resort GC takes it; with
`--no-compilation-cache` it is not there. It is one copy per module: 5.4
MB after one release, 5.7 to 5.8 MB after 192 and after 384. At the end of the 200-round
day only 20 KB of it was left. The 3.97 MB after an idle release in the
table above, where memory-bench draws a single formula, is the same: a
last-resort GC takes it. Of the 1.24 MB that neither emptying the caches
nor a last-resort GC takes, 0.59 MB is V8's code spaces; the same steps
with the extension turned off leave 0.07 MB.

Two things in the script itself held memory and had to be fixed before
these numbers meant anything. With the fake clock an idle gap passes in no
real time, so a function V8 was still optimizing on a background thread
when the release ran kept the modules just released (about 6 MB, at times
12 MB, in 19 of 48 rounds); the script now gives V8 at least 20 ms of real
time before it measures. In VS Code the release comes after minutes of quiet.
And it counts released modules with a `FinalizationRegistry`, not a
`WeakRef`, whose `deref()` keeps its target alive until the current job
ends.

What the script cannot see: Electron's V8 and VS Code's own memory (it
runs in Node with a stand-in), webviews, and anything that runs only on
Windows. Its stops at 250 ms are simulated except one every 16 rounds. It
never causes a fault, so the cap of 64 on faults reported is not tested.

In VS Code 1.149.0 in Windows Sandbox, with 20 rounds of use per pass
(about 11 minutes) and then 11 idle minutes, the extension host's heap
after a forced garbage collection was 7.7 to 7.9 MB higher with 0.4.2 than
with no extension while in use (median, two passes). The idle release came
between idle minutes 8 and 9 and took about 7.2 MB; after 11 idle minutes
0.6 to 0.8 MB was left above no extension. 0.4.1 was 7.67 MB above no
extension while in use, the same as 0.4.2 within the 0.17 MB by which the
two 0.4.2 passes differed. While in use the heap rose about 25 KB a round with either
version (8 KB with no extension), and the idle release took that back.
These figures vary by machine.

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

Lean takes a different route after the dialect lookup: `src/terms/` strips
its own nesting comments, finds the declaration around the line, and
lexes, parses, types and draws its statement with the precedences in its
table (see Lean 4). `src/termload.ts` loads the chunk and hands it the
engine's sanitizer and vocabulary, so they are not bundled twice.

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
a `conventions` entry only when the language's standard library, or a library
its code commonly calls, gives a shared name a different meaning, and add it to the Languages table. The
build writes its JSON and manifest entries, and fails if a spec does not
survive a JSON round trip or if two entries claim the same language id. A
proof language whose formulas are declaration statements, as in Lean, sets
`terms` instead and is read by `src/terms/`.
Template placeholders in the vocabulary:

| | |
|---|---|
| `#n` | raw child, the template supplies the grouping |
| `#(n)` | child parenthesized unless atomic |
| `#[n]` | child parenthesized by the ordinary precedence rule |
| `#<n>` | child as the operand after a minus: grouped if it is a sum, difference or signed |
| `#{n}` | child as the operand of a loosely set operator such as `\bmod` |

## Correctness notes

An assignment that reads its own target is drawn as an update:
`x = x * 2 + 1` is `x \leftarrow x \cdot 2 + 1`, not the equation whose only
solution is -1, and the same holds for `a, b = b, a + b` and `x(i) = x(i) * 2`.
A Modelica equation (`x = 2*x + 1` in an equation section) is an equation and
keeps `=`; Modelica's `:=` is an assignment.

In GLSL, WGSL and Metal, `*` multiplies numbers, scales, multiplies
matrices or multiplies vectors component-wise, by the operands' types, and
`a \cdot b` between two vectors would read as their dot product. It is
drawn `\cdot` only where the line shows a number: a literal or constant on
one side, a conversion to a number type (`f32(k)`), `dot` or `length`, a
name another statement of the line declares a number (`float s = 2.0;
auto y = s * r;`), a statement that declares a number
(`float y = a * b;`, though not inside `length` or `distance`, whose
argument is a vector), or a subscript.
Otherwise (`vec3 y = a * b;`, `p = mvp * vec4f(pos, 1.0)`) it is not drawn.
HLSL's `*` is always component-wise and is drawn `\odot`, or `\cdot` for a
number.

The component-wise power `.^` (MATLAB, Octave, Julia, Stan, Modelica) is
drawn `A^{\circ 2}`, the Hadamard power, so `A.^-1` is never read as the
inverse `A^{-1}`; a number raised component-wise (`2 .^ A`) is not drawn.

A formula is read from one line, so a statement that is not whole on its
line is not drawn on any of its lines: one that ends with an operator, a
comma, an open bracket or a continuation mark (`...`, `&`, `\`); one that
begins with a binary operator, a member, a closing bracket or Fortran's `&`
(`+ m * g * h;`, `.map(f)`); and, where a statement ends with `;` (the C
family, Java, C#, Rust, Dart, Zig, the shading languages, Stan and Modelica;
syntax flag `terminated`), an assignment with no `;` yet. Hover and the
inline pass also look at the nearest code line on each side, up to three
lines away: `const y = a * b` in JavaScript is not drawn above `- c * d`, nor
a line below `y = a + b ...`. Such statements are not put together across
lines; they are left undrawn. A trailing `:` opens a block or ends a label
(`if x > 0:`, `case 1:`, `public:`), so the statement under it is drawn;
the lines of a block comment are read with the comment's state, so a ` */`
or ` * doc` line is no operator; and in Python and SageMath (syntax flag
`newlineEnds`), where only an open bracket or a `\` carries a statement
on, no line begins as a continuation (`@decorator`, `*rest, last = xs`).

Every operator carries its meaning in the language's entry. `^` is XOR
(`\oplus`) in the C family, Python, Rust, Java, C#, JavaScript and Go, and a
power in HP PPL, Julia, MATLAB, R and Lua. `%` truncates in C, Java, JavaScript
and Go and is drawn `\operatorname{rem}(a, b)`; it floors in Python and Lua
and is drawn `a \bmod b`. Dart's `%` and Rust's `rem_euclid` and `div_euclid`
are Euclidean, which agrees with `\bmod` and the floor only for a positive
divisor (Dart `7 % -3` is 1, Python's is -2), so they are drawn only when
the divisor is written as a positive number or π (`a % 3`,
`theta.rem_euclid(2.0 * PI)`). In C, C++, CUDA, Go, Swift, GLSL and Metal
`%` takes integers only (GLSL leaves it undefined for a negative operand,
and HLSL, whose `%` also takes floats, unless both sides have one sign, so
`-7 % 3` is not drawn in either), so a division that is its operand is an integer
division: `a / b % c` is `\operatorname{rem}(\operatorname{trunc}(a/b), c)`,
and a floating-point literal there is not drawn. GLSL, HLSL and WGSL do not say
how integer division rounds (`unstatedQuotient`): in all three a division of
two values the line shows to be integers is not drawn, whatever the result
is given to (`float r = 7 / 2;`, `int(x) / 2`), and neither is an integer
declaration's quotient (`int r = n / 2;`). Java's and JavaScript's
`>>>` is drawn as the shift itself, `\mathbin{>\!\!>\!\!>}`: `\ggg` is
the relation "very much greater than", and the floor of a halving is right
only for an operand the line cannot show to be non-negative. `x | 0`, the
JavaScript idiom for truncation, is drawn `\operatorname{trunc}(x)`.
An integer literal with a leading zero (`010`) is octal in the C family, Java,
JavaScript, Go, GLSL, HLSL and Metal, an error in Python, and ten in Rust.
Drawn as written it always reads ten, so a line that holds one is not drawn
in any language. A flag for the octal languages alone cost about 15 KB of
heap after a hover in every language, for lines that are rare.

Two different names on one line are never drawn alike. Names are drawn
in the usual style (`x0` and `x_0` as x with 0 below, `alpha` as α, a bare
`pi` as π), and every name, array element and constant a statement draws is
recorded. Where two different sources would look the same, as `x0`, `x_0`
and `x[0]` would, or `alpha` beside `α`, or a variable `pi` beside
`math.pi`, the names involved are spelled out as written
(`\mathit{x0} - \mathit{x\_0}`) and the statement is drawn again. The
constant e beside a variable named e is drawn `\exp(1)` (an exponential
`\exp(x)`), and the imaginary unit beside a variable named i is drawn
`\sqrt{-1}`. A bare `inf` or `nan` is the constant only where the language defines it
(MATLAB, Julia's and R's `Inf`); in C, Java and the rest it is a
variable. Python defines no bare `inf`: it is numpy's or a variable, so a
line that reads one it does not assign is not drawn (`math.inf` is drawn). Euler's number and the imaginary unit are always drawn
upright, `\mathrm{e}` and `\mathrm{i}`, so a variable named e or i (italic)
never looks like them on its own line either. Sage's `euler_gamma` and
`golden_ratio` are γ and φ. Names a
language predefines as e or i, and that programs often reuse, are decided
by the line alone: Sage's `e`, `i` and `I`, Octave's `e`, `i`, `j`, `I`
and `J`, HP PPL's `e` and `i`, and MATLAB's `i` and `j`. (MATLAB defines
no `e`, `I` or `J`, so there they are plain variables; Euler's number is
`exp(1)`.) Such a name is drawn only as a variable, and only where the
line shows one: an assignment target, a name in the index of one
(`g1(i) = ...`, `A(i,j) = ...`), a loop target on the line
(`for i = 1:n; z(i) = i^2; end`), or an object with a field (`e.Value`).
A right-hand `x(i)` is no proof, as `x` may be a function. Called,
indexed or as a keyword's label (Octave's `e(2)`, Sage's `e[0]`,
`g(x, i=3)`), such a name is not drawn either. Any other line
holding one of these names is not drawn, and the lines above are not
read for them: whether a parameter, a declaration, a loop or `eval` binds
the name, or nothing does, takes more than one line to tell. So Sage's
`f(x) = x^2 + e^x`, MATLAB's `exp(i*w*t)` and `k = i + 1` inside a loop
are not drawn. Spellings that are certain on the line are drawn as the
constants: `1i`, `2j`, `exp(1)`, SymPy's `sp.I`, `math.e`, Julia's `ℯ` and
`im`. If spelling out still leaves two alike, nothing is drawn. The
statements of one line are drawn side by side, so the same holds across
them: `const n = a * 2; const w: u8 = a +% b;` in Zig would draw the variable n
beside the width n of `\bmod 2^{n}`, and nothing is drawn. A statement that
is not drawn still counts by the names it assigns, which the reader sees in
the code beside the formula, so `const n = 5; const w: u8 = a +% b;` is not drawn
either; nor are two wrapping operations in different statements, whose
widths may differ. One source also keeps one look across the line: a name
one statement has to spell out is spelled out in all of them
(`x0 = a * 2; y = x_0 + x0`). Where case is ignored a name may be written in
two cases, but `Pi` beside `PI` in Fortran is spelled out rather than drawn
as the letter Π. A
name any statement on the line assigns to or indexes is never a constant
(`pi = pi + 1`, `pi[k]`, `pi = 2; c = pi * r`), and a bare name shaped like a
constant formula (`PI_2`, `E_1`) is a variable; only a library's spelling
(`M_PI_2`) is the fraction.

A call on anything but a name (`f(a)(b)`, an element `fs[0]` called on `x`, Scala's curried
`xs.foldLeft(0.0)((a, b) => a + b)`) has no callee to draw, and is not
drawn. Nor is a call whose name has a letter with no glyph here
(`café(x)`) or is a constant's sign (`π(x)`): such a call was drawn as its
argument list alone, `\left(x\right)`, or under a name cut short. A
callee named by one Greek letter is drawn as that letter, `\lambda(x)`. Where comparisons do not chain, a comparison compared again is a
truth value and is bracketed: `a < b == flag` in C is `(a < b) = flag`,
never the chain a < b = flag. In Python, which chains them, the chain is
drawn bare unless brackets were written. No HP source says whether HP PPL
chains them, so there a comparison compared again without brackets is not
drawn (`chainsUnknown`).

A line inside a triple-quoted string (Python's `"""` and `'''`, Julia's
`"""`) is not drawn, whatever `previewInComments` says, and neither is the
line that closes one. Such a string opens and closes with the same
delimiter, so a scan that starts inside one reads every delimiter the wrong
way round, and only the lines above are scanned (200 of them). The strings
are therefore followed only while the screen or the hovered line is within
the first 200 lines of the file; below that, the lines are read as before,
one at a time.

Block comments are followed the same way, from 200 lines above the first
line read (Modelica and Wolfram excepted, which replay from the top). A
block comment opened further up than that is not seen, so a formula on a
line inside it, more than 200 lines below its opening, is drawn as code.
This holds in Lean too, whose reader looks 200 lines above a declaration.

`log` is natural everywhere except where a convention says otherwise: base 10
in HP PPL, base first in Julia and Zig. `atan2(y, x)` takes its arguments in
that order everywhere.

A cast's type operand must be a type name: Swift's `as` binds looser than
`/`, so `7 as Double / 2` casts to `Double / 2`, and the line is not drawn.
Rust's `as` to a floating type is parsed and then discarded:
`total as f64 / count as f64` renders as a plain fraction. That cast is noise
in a formula, but it has to be *parsed* or the whole line fails. A cast to an
integer type truncates, as a C `(int)` cast does: `x as i32 / 2` is
`\operatorname{trunc}(\operatorname{trunc}(x)/2)`. That reading holds for a
value inside the target type's range. Outside it Rust saturates a float
(`-x as u32` is 0 for x = 2.0) and wraps an integer (`(i - 1) as usize` at
i = 0 is 2^64 - 1), as C's `(unsigned)` cast is modular or undefined; the
line cannot show the range, so an index such as `a[i as usize]` is drawn
`a_{\operatorname{trunc}(i)}`, which is right for the indices it can hold.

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
  letters, in `emit.ts`) accepts only ASCII letters from it. The Lean
  reader in `src/terms/` uses no regular expression at all, and checks
  every meaning in its table against a closed list when it first reads it.
- Every input is bounded before work starts: characters, tokens, nesting depth,
  node count, LaTeX length, and output size. A formula drawn wider or taller
  than 4096 px is refused like any formula that cannot be drawn
  (`\hspace{1000000em}x` was drawn 15,837,113 px wide). The check fails
  closed: a width or height that is not a plain number of `ex` is refused
  as well, since from 1e21 on MathJax writes sizes with an exponent. The one
  other form allowed is a width of `100%` (a formula with `\tag`) whose
  `min-width` passes the same check. A numeric setting whose value is not a
  number takes its default.
- One render is stopped once it has run for 250 ms, while it runs: the
  render runs under a `vm` script timeout, and after a stop the MathJax
  pipeline is dropped and built again, so nothing a stopped render left
  behind reaches the next formula (`test/render-state.js`). Loading the
  renderer is not counted. Nested `\xrightarrow` 22 deep, 309 characters,
  took about 18 s; it is stopped after about 252 ms. A formula stopped this
  way is skipped for the rest of the request and the formulas after it are
  drawn; later requests render it after all other formulas, and the second
  time it runs into the limit its failure is cached like any other, so
  hovers stop paying for it. That table holds 512 formulas, by a hash of
  each. Once a request has run into the limit, each formula it has not
  tried before gets a short first try, stopped at 20 ms, for at most 12
  such stops a request; a formula stopped there gets the full limit after
  the others, in screen order. A formula known to be slow is rendered only
  in a pass that rendered no new formula, so what that pass drew is painted
  first. Nothing tells a slow formula from one that takes 50 ms before it
  has run, so the request goes on past the first two deferred formulas
  that run into the full limit; after that, each deferred formula left gets
  one more short try, and one stopped again waits for a later request.
  So a formula that needs 20 to 250 ms waits for the next cursor move,
  scroll or edit once three slow formulas in all are above it. With the
  test suite's stand-in renderer, it was drawn on the next request with six
  slow formulas above it, and on the one after that with twelve. With 13 to
  18 above it, it was drawn in the first request: the 12 short stops were
  used up before it, so it had the full limit at once. With 19 or more, the
  eight passes of the request ended before it.
  `test/freeze.js` draws two nested `\xrightarrow` above ten matrices of
  about 2,800 characters, about 50 ms each here: matrices are drawn in the
  first request (here all ten, in all eight passes of the request; on a
  slower machine the last ones are drawn in the next). It also draws ten nested `\xrightarrow` above two ordinary
  formulas: these are painted in the first request, after one full stop and
  nine short ones (about 0.46 s here); before, only in the third. That
  request then stops two more of the slow ones at the full limit, and later
  requests go on through the rest. With more than 18 slow formulas above
  them the ordinary ones wait for a later request. The timer costs about
  0.3 ms a render, and the short first try delays formulas that take more
  than 20 ms on a screen with a slow one (see Measured).
- An inline pass spends at most about 150 ms rendering, and yields to the
  event loop before each render, so other work and a newer pass can run in
  between. A scroll, an edit or a change of settings or theme stops a pass
  that is still rendering, at its next render; so do closing the editor,
  switching to an editor the extension does not read, and deactivation. A
  pass that runs out of time paints what it has, and the next pass of the
  same request goes on from there, as long as each gets further than the
  last (or past a slow formula, as described above) and for at most eight
  passes. An editor that stays on screen while a
  webview or a panel takes the focus keeps its pass and its redraw. `test/freeze.js` draws a file of 60
  display matrices of about 1,400 characters each. Before 0.4.2 one pass
  rendered them all and held the extension host for about 1.2 s; now a
  timer runs between every two renders of a pass, and no stretch without
  one was longer than 64 ms here. It also draws nested `\xrightarrow` 20
  deep, which took about 5 s: on hover and inline the longest stretch
  without a timer tick was about 255 ms, and the two formulas below it
  were drawn in the same request.
- Identifiers reach LaTeX only through three functions that drop anything
  outside `[A-Za-z0-9_]` (and `.` in an operator name), after a fixed table
  turns Greek letters into their control sequences, so source text cannot
  inject a control sequence. The third, `literalIdent`, spells a name out as
  written where two names would otherwise look alike: it keeps ASCII letters
  and digits, writes `_`, `.`, `:`, `%`, `$` and `->` as fixed escapes
  (`\_`, `.`, `{:}`, `\%`, `\$`, `{\to}`) and deletes everything else.
- A string literal is drawn only where a notation reads a label (a norm's
  kind, `norm(A, 'fro')`) or as an argument of a known mathematical word drawn
  generically (`np.convolve(x, h, mode='same')`); never as a first argument
  or an operand (`console.log(total, "items")` is not a logarithm), and only
  when it is at most 32 ASCII letters, digits and spaces with no escape:
  `\text{“fro”}`. Any other string leaves the line undrawn.
- MathJax runs with an explicit package allowlist. `html` is excluded, which is
  what supplies `\href`, `\class`, `\style`, and `\data`. Verified: a
  `\href{javascript:...}` in a comment produces inert output. `noundefined`
  is excluded too, so an unknown control sequence is a TeX error and the
  formula is not drawn, instead of showing the name in red.
- The renderer loads only `base` and `ams`. Without `newcommand` and
  `configmacros`, `\newcommand`, `\def`, `\let` and `\newenvironment` are
  unknown control sequences, so a formula cannot define anything. After every
  formula, drawn or failed, the renderer clears the tables a formula can still
  write to (`\DeclareMathOperator`, labels and equation numbers), so no
  formula changes how a later one is drawn (`test/render-state.js`).
- `maxMacros` and `maxBuffer` bound the expansion of MathJax's own macros.
- Document math is raw TeX from the file, so it is the one input that does
  not come through the identifier sanitizer. It is handled in three layers.
  The scanner expands the document's macros itself, under the bounds in
  Documents, and refuses a formula that still holds a definer or a
  state-changing command (`\mmlToken` among them, which sets MathML
  attributes such as `href` and `style`). The renderer has no definer
  packages and resets after every formula, so a definition that got past
  the scanner fails to render and could not outlive its formula anyway.
  And every SVG is sanitized and checked inert, as for code.
  `test/render-state.js` checks the renderer side; `test/fuzz-docs.js`
  checks that code formulas render byte for byte the same after thousands
  of fuzzed document formulas.
- Generated SVG is sanitized. Script, `foreignObject`, `iframe`, and `image`
  elements are removed, event handler attributes and every `style` attribute
  are stripped (MathJax's drawing uses none; CSS can spell `url(` with
  escapes), any `url(...)` that is not a same-document fragment becomes
  `none`, and `href` is narrowed to same-document fragments so MathJax's
  glyph cache still resolves while nothing can reach outside the file. The
  inert check after it refuses any of these that survive. Verified: no dangling references and
  no external URLs beyond the two XML namespace declarations.
- `MarkdownString.isTrusted` is left false, so no `command:` link can be
  embedded in a hover.
- `capabilities.untrustedWorkspaces` is `limited`: in Restricted Mode every
  setting of the extension takes the user's settings only
  (`restrictedConfigurations`). Each can raise what the extension costs:
  `enable` and `inlinePreview` turn work on, `inlineScope` widens it to the
  whole screen, `maxInlineFormulas` and `maxExpressionLength` allow more and
  longer formulas, `previewInComments` reads comments and strings, and a
  lower `debounceMs` redraws sooner. The extension's own settings take no
  TeX or code: they are switches, a scope name and three numeric limits. It also reads VS Code's `markdown.math.macros`, which takes
  TeX and is read from workspace settings even in an untrusted workspace, as
  the Markdown preview reads it. It is bounded and inert: at most 200 entries
  and 1,000 characters a body, expanded by this scanner's own bounded
  expander before rendering, and the renderer refuses definitions and
  unknown control sequences whatever their source. It never applies in a
  notebook.
- One runtime dependency. No dependency on another extension.

## Build

```
npm install
npm run build       # dist/extension.js, dist/engine.js, dist/render.js, dist/dialects/*.json
npm run test        # unit, smoke, probe and per-language tests
npm run typecheck
```
