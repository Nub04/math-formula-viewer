# Changelog

## Unreleased

- Lean 4 (`lean4`): the statements of `theorem`, `lemma`, `example` and `def` are drawn, over several lines if need be, by a term reader that is loaded only for Lean files. ℕ subtraction, division and remainder are drawn as truncated, floored and `\bmod` where the types make that certain, and the statement is left undrawn where they do not.
