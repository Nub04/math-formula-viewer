# Changelog

## Unreleased

- Stan (`stan`, `stanfunctions`): powers, element-wise `.*`, `./` and `.^`, the transpose `'`, left division and truncating `%/%` and `%`. A bound in a type (`real<lower=0> s = ...`) assigns nothing. `y ~ normal(mu, sigma)` is drawn `y \sim \mathcal{N}(\mu, \sigma^{2})` from a closed table of nine distributions, read only on the right of `~`; any other distribution is drawn generically. `target += ...` is drawn as an update.
- Modelica (`modelica`, `optimica`): an equation whose left side is an expression (`m*der(v) = F - k*v`) is drawn whole, `der(x)` as a time derivative. Description strings, documentation strings that run over lines and `annotation(...)` are never drawn. `^` and the relations do not associate. Component references keep their component.
- SageMath (`sage`, `sagemath`, and Python documents in a `.sage` or `.sagews` file): `^` is a power, `^^` the exclusive or, and `f(x) = x^2` a function definition. Plain Python files are read as before.
- Wolfram Language (`wolfram`): calls written `f[x]`, implicit multiplication (`2 x y`, never across a line break), `Log[b, x]` with the base first, built-in names matched exactly as capitalised, Part `v[[i]]`, `*^` exponents, pattern definitions `f[x_] := ...`, nested comments, and `;` split only outside brackets and outside `/;` and `;;`.
- A call whose callee has no name to draw is no longer drawn as its argument list alone: `λ(x)` is drawn with its letter, and `café(x)`, `π(x)` and an element `fs[0]` called on `x` are left undrawn, in every language.
- Block comments that nest are tracked by depth, multi-line strings that share a one-line delimiter are replayed from the top of the file (and nothing is drawn below 5,000 lines), and a call marked as never code is skipped across lines.
- Lean 4 (`lean4`): the statements of `theorem`, `lemma`, `example` and `def` are drawn, over several lines if need be, by a term reader that is loaded only for Lean files. ℕ subtraction, division and remainder are drawn as truncated, floored and `\bmod` where the types make that certain, and the statement is left undrawn where they do not.
