/**
 * AST -> LaTeX.
 *
 * One pass over the tree; every node is rendered exactly once. Each node
 * yields an {@link Emitted} pair of `{ tex, prec }`, and the parent decides
 * from `prec` whether the child's LaTeX needs parentheses. Nothing here
 * touches VS Code or MathJax, so the module is pure and directly testable.
 *
 * Nothing in this file ever passes source text through to LaTeX unfiltered:
 * identifiers go through {@link latexIdent}, numbers through
 * {@link latexNumber}, and an unresolved callee through the sanitising branch
 * of {@link emitCall}. That is the whole of the injection defence.
 */

import { stripDigitSeparators, stripNumericSuffix } from './lexer';
import type {
  ConstSpec,
  Dialect,
  Emitted,
  FuncSpec,
  Node,
  OpSpec
} from './types';

/**
 * Identifier spellings that map onto a LaTeX Greek command of the same name.
 * Lower case first, then the capitals that actually exist in LaTeX (there is
 * no `\Alpha`, so the capitals list is deliberately short).
 */
export const GREEK_LETTERS = new Set<string>([
  'alpha',
  'beta',
  'gamma',
  'delta',
  'epsilon',
  'zeta',
  'eta',
  'theta',
  'iota',
  'kappa',
  'lambda',
  'mu',
  'nu',
  'xi',
  'rho',
  'sigma',
  'tau',
  'upsilon',
  'phi',
  'chi',
  'psi',
  'omega',
  'Gamma',
  'Delta',
  'Theta',
  'Lambda',
  'Xi',
  'Sigma',
  'Phi',
  'Psi',
  'Omega'
]);

/**
 * The non-ASCII letters a dialect can admit into an identifier (HP PPL's
 * `identExtra`), each with the fixed LaTeX it stands for. Anything else
 * outside ASCII is still deleted by {@link latexIdent}.
 */
const SYMBOL_LETTERS: ReadonlyMap<string, string> = new Map([
  ['α', '\\alpha'],
  ['β', '\\beta'],
  ['γ', '\\gamma'],
  ['Δ', '\\Delta'],
  ['θ', '\\theta'],
  ['μ', '\\mu'],
  ['π', '\\pi'],
  ['σ', '\\sigma'],
  ['∞', '\\infty'],
  ['√', '\\surd']
]);

/** True for a character {@link latexIdent} renders as a symbol, such as `Δ`. */
export const isSymbolLetter = (ch: string): boolean => SYMBOL_LETTERS.has(ch);

/** True when `name` contains a character from {@link SYMBOL_LETTERS}. */
function hasSymbol(name: string): boolean {
  for (let i = 0; i < name.length; i++) {
    if (name.charCodeAt(i) >= 128 && SYMBOL_LETTERS.has(name[i])) return true;
  }
  return false;
}

/**
 * {@link latexIdent} for a name that mixes symbols and ASCII, such as HP
 * PPL's `Δx` or `θ1`. Deleting the symbol, as the ASCII filter would, turns
 * `θ1 + 1` into `1 + 1`.
 *
 * Each symbol becomes its fixed command; every run between symbols goes
 * through {@link latexIdent} and its filter as usual. A run of digits, or a
 * run behind `_`, straight after a symbol is its subscript (`θ1` is
 * `\theta_{1}`, `σ_x` is `\sigma_{x}`), as `x1` and `a_b` are for ASCII.
 */
function latexSymbolIdent(name: string): string {
  const parts: string[] = [];
  let afterSymbol = false;
  let i = 0;
  while (i < name.length) {
    const symbol = SYMBOL_LETTERS.get(name[i]);
    if (symbol) {
      parts.push(symbol);
      afterSymbol = true;
      i++;
      continue;
    }
    let j = i;
    while (j < name.length && !SYMBOL_LETTERS.has(name[j])) j++;
    const run = name.slice(i, j);
    i = j;
    const sub = run.startsWith('_') ? run.slice(1) : /^[0-9]+$/.test(run) ? run : undefined;
    if (afterSymbol && sub) {
      parts[parts.length - 1] += `_{${latexIdent(sub)}}`;
    } else {
      const tex = latexIdent(run);
      if (tex !== '\\square') parts.push(tex);
    }
    afterSymbol = false;
  }
  return parts.join(' ') || '\\square';
}

/**
 * Render an identifier as LaTeX.
 *
 * The first thing this does - before any structural decision - is delete
 * every character outside `[A-Za-z0-9_]`. That single line is what stops a
 * backslash, brace or other control character in the source from reaching the
 * TeX engine, so it must stay first.
 *
 * After sanitising: an interior underscore splits `base_sub` into
 * `base_{sub}` (both halves recursively rendered), a known Greek name becomes
 * the matching command, a trailing digit run becomes a subscript, a single
 * character is emitted bare, and anything longer is wrapped in `\mathit{}`.
 */
export function latexIdent(name: string): string {
  if (hasSymbol(name)) return latexSymbolIdent(name);
  const cleaned = name.replace(/[^A-Za-z0-9_]/g, '');
  if (!cleaned) return '\\square';

  const underscore = cleaned.indexOf('_');
  if (underscore > 0 && underscore < cleaned.length - 1) {
    // The base can carry a subscript of its own (`x1` is `x_{1}`), and a
    // second `_` straight after it is a TeX "double subscript" error, so a
    // subscripted base is braced first, as for a chained index.
    const base = latexIdent(cleaned.slice(0, underscore));
    return `${base.includes('_') ? `{${base}}` : base}_{${latexIdent(cleaned.slice(underscore + 1))}}`;
  }

  const bare = cleaned.replace(/_/g, '');
  if (!bare) return '\\square';
  if (GREEK_LETTERS.has(bare)) return `\\${bare}`;

  const trailingDigits = /^([A-Za-z]+)([0-9]+)$/.exec(bare);
  return trailingDigits
    ? `${latexIdent(trailingDigits[1])}_{${trailingDigits[2]}}`
    : bare.length === 1
      ? bare
      : `\\mathit{${bare}}`;
}

/**
 * Render a numeric literal as LaTeX.
 *
 * Digit separators are removed, a type suffix is dropped, `1.5e-3` becomes
 * `1.5 \times 10^{-3}`, and anything left over is filtered down to digits and
 * dots. An input that sanitises away to nothing renders as `0`.
 *
 * The suffix has to be removed by name rather than by stripping trailing
 * letters: `1.0f64` ends in a digit, so a naive filter keeps the `64` and
 * silently renders the literal as `1.064`.
 */
export function latexNumber(text: string): string {
  let stripped = stripDigitSeparators(text);
  stripped = stripNumericSuffix(stripped);
  const scientific = /^([0-9.]+)[eE]([+-]?[0-9]+)$/.exec(stripped);
  return scientific
    ? `${scientific[1]} \\times 10^{${scientific[2]}}`
    : stripped.replace(/[^0-9.]/g, '') || '0';
}

/**
 * Strip a C float/long function suffix, so `sqrtf` can find `sqrt`.
 *
 * Returns `undefined` when there is nothing to strip. The `__` guard keeps
 * CUDA intrinsics such as `__sinf` intact - those have their own table
 * entries and must not be rewritten to `__sin`.
 */
export function stripCSuffix(name: string): string | undefined {
  if (!name.startsWith('__') && name.length > 2 && (name.endsWith('f') || name.endsWith('l'))) {
    return name.slice(0, -1);
  }
}

/** A name split at its last `.` or `::` separator. */
export interface QualifiedName {
  /** Everything before the separator. */
  prefix: string;
  /** The final segment. */
  last: string;
  /**
   * Which separator the split happened at.
   *
   * This is the difference between a receiver and a namespace. `a.len()` calls
   * a method on the *value* `a`, so dropping `a` loses an operand; `A::new()`
   * names a type or module path, which carries no value and is right to drop.
   */
  sep: '.' | '::';
}

/**
 * Split a qualified name at its last separator, preferring whichever of `.`
 * or `::` occurs later. Returns `undefined` for an unqualified name.
 */
export function splitQualified(name: string): QualifiedName | undefined {
  const dot = name.lastIndexOf('.');
  const colons = name.lastIndexOf('::');
  if (!(dot < 0 && colons < 0)) {
    return dot > colons
      ? { prefix: name.slice(0, dot), last: name.slice(dot + 1), sep: '.' }
      : { prefix: name.slice(0, colons), last: name.slice(colons + 2), sep: '::' };
  }
}

/**
 * Per-dialect cache of the namespace list sorted longest-first. Dialect
 * objects are module-level singletons, so a WeakMap keyed on the dialect
 * costs nothing and keeps the sort out of the hot path.
 */
const namespaceOrder = new WeakMap<Dialect, string[]>();

/** The dialect's namespaces, longest first, so `numpy.` wins over `np.`. */
export function sortedNamespaces(dialect: Dialect): string[] {
  let sorted = namespaceOrder.get(dialect);
  if (!sorted) {
    sorted = [...dialect.namespaces].sort((a, b) => b.length - a.length);
    namespaceOrder.set(dialect, sorted);
  }
  return sorted;
}

/** What {@link resolveFunction} found. */
export interface ResolvedFunction {
  /** The matching table entry. */
  spec: FuncSpec;
  /**
   * Set only when the match came from the method-position rule: the name's
   * prefix becomes argument one, so `v.dot(w)` written as `v.dot` resolves
   * against `dot/2` with `v` supplied as the first argument.
   */
  receiver?: string;
}

/**
 * Look up `name` at `arity` in the dialect's function table.
 *
 * The order is documented behaviour and callers depend on it:
 *
 *  1. exact `name/arity`;
 *  2. `name` with each dialect namespace prefix stripped, longest namespace
 *     first, also retrying with the C suffix removed;
 *  3. the last qualified segment at the same arity;
 *  4. the last qualified segment at `arity + 1`, with the prefix promoted to
 *     argument one (method position);
 *  5. `name` with its C float/long suffix stripped.
 */
export function resolveFunction(
  dialect: Dialect,
  name: string,
  arity: number
): ResolvedFunction | undefined {
  const lookup = (fn: string, n: number): FuncSpec | undefined =>
    own(dialect.functions, `${fn}/${n}`);

  let spec = lookup(name, arity);
  if (spec) return { spec };

  for (const namespace of sortedNamespaces(dialect)) {
    if (name.startsWith(namespace)) {
      const rest = name.slice(namespace.length);
      const unsuffixed = stripCSuffix(rest);
      spec = lookup(rest, arity) ?? (unsuffixed ? lookup(unsuffixed, arity) : undefined);
      if (spec) return { spec };
    }
  }

  const qualified = splitQualified(name);
  if (qualified) {
    const unsuffixed = stripCSuffix(qualified.last);
    spec = lookup(qualified.last, arity) ?? (unsuffixed ? lookup(unsuffixed, arity) : undefined);
    if (spec) return { spec };

    spec = lookup(qualified.last, arity + 1) ?? (unsuffixed ? lookup(unsuffixed, arity + 1) : undefined);
    if (spec) return { spec, receiver: qualified.prefix };
  }

  const unsuffixed = stripCSuffix(name);
  if (unsuffixed) {
    spec = lookup(unsuffixed, arity);
    if (spec) return { spec };
  }
}

/**
 * Read one entry from a dialect table, ignoring anything inherited.
 *
 * Every key that reaches these tables is an identifier lifted out of source
 * text, so a plain `table[key]` is a prototype-chain lookup on hostile input:
 * a variable named `constructor` finds `Object`, a function named `toString`
 * finds a method, and both are truthy. The caller then reads `.latex` off it,
 * gets `undefined`, and splices the literal string "undefined" into the TeX.
 */
function own<T>(table: Record<string, T>, key: string): T | undefined {
  return Object.prototype.hasOwnProperty.call(table, key) ? table[key] : undefined;
}

/** Wrap `tex` in scaling parentheses. */
export const paren = (tex: string): string => `\\left(${tex}\\right)`;

/** A child's LaTeX, parenthesized unless it is atomic (`prec === 100`). */
export const atomOrParen = (child: Emitted): string => (child.prec < 100 ? paren(child.tex) : child.tex);

/** The precedence of `+` and `-`, the same in every dialect. */
const ADDITIVE = 20;

/**
 * A child's LaTeX as the operand after a minus sign needs it: parenthesized
 * when it binds no tighter than `+` and `-` (a sum, a difference, a modulo, a
 * comparison) or when it opens with a sign of its own, so `a-(b-c)` and
 * `a-(-b)` keep their group while `a-b \cdot c` and `a-\frac{b}{c}` need none.
 */
export const termOrParen = (child: Emitted): string =>
  child.prec <= ADDITIVE || child.tex.startsWith('-') || child.tex.startsWith('+')
    ? paren(child.tex)
    : child.tex;

/** The precedence of exponentiation (and of the postfix `!`) in every dialect. */
const POWER = 60;

/**
 * A child's LaTeX as the operand of a loosely set operator such as `\bmod`
 * needs it: parenthesized unless it reads as one unit, which is an atom, a
 * power, or a fraction or floor ({@link Emitted.delimited}). `(a \cdot b)
 * \bmod c` keeps its group; `\frac{a}{b} \bmod c` and `a \bmod b^{2}` need none.
 */
export const unitOrParen = (child: Emitted): string =>
  child.prec === 100 || child.prec === POWER || child.delimited ? child.tex : paren(child.tex);

/** A trailing `#(n)`, `#[n]`, `#<n>`, `#{n}` or `#n` placeholder: the template's last child. */
const TRAILING_PLACEHOLDER = /#(?:\((\d+)\)|\[(\d+)\]|<(\d+)>|\{(\d+)\}|(\d))$/;

/**
 * The child a template ends with, as its index and the index of its form in
 * {@link applyTemplate}'s order (raw, paren, prec, term, unit); `undefined`
 * when text follows the last placeholder.
 */
function trailingChild(template: string): { child: number; form: number } | undefined {
  const m = TRAILING_PLACEHOLDER.exec(template);
  if (!m) return undefined;
  const group = [1, 2, 3, 4, 5].find(g => m[g] !== undefined) ?? 5;
  return { child: Number(m[group]) - 1, form: group % 5 };
}

/**
 * The open form of an expansion (see {@link Emitted.open}): when the template
 * ends with a child placed bare and that child is open, the same expansion
 * with the child's open form in its place. Undefined otherwise.
 *
 * `forms` are the five arrays handed to {@link applyTemplate}, in its order.
 */
function openForm(template: string, children: Emitted[], forms: string[][]): string | undefined {
  const tail = trailingChild(template);
  if (!tail) return undefined;
  const child = children[tail.child];
  if (child?.open === undefined || forms[tail.form][tail.child] !== child.tex) return undefined;
  const open = child.open;
  const [raw, parened, prec, term, unit] = forms.map(form =>
    form.map((text, j) => (j === tail.child && text === child.tex ? open : text))
  );
  return applyTemplate(template, raw, parened, prec, term, unit);
}

/**
 * Expand a dialect template against five pre-rendered forms of the children.
 *
 * The template is walked once, left to right, and dispatches on the two
 * characters after a `#`:
 *
 *  - `#(n)` takes from `paren`: the child parenthesized unless atomic;
 *  - `#[n]` takes from `prec`: the child parenthesized by the ordinary
 *    precedence rule the caller already applied;
 *  - `#<n>` takes from `term`: the child parenthesized only where a term
 *    after a minus sign would need it (see {@link termOrParen});
 *  - `#{n}` takes from `unit`: the child parenthesized unless it reads as
 *    one unit (see {@link unitOrParen});
 *  - `#n`   takes from `raw`: the template supplies its own grouping.
 *
 * An index that names a child which was not supplied expands to the empty
 * string rather than throwing.
 */
export function applyTemplate(
  template: string,
  raw: string[],
  paren: string[],
  prec: string[],
  term: string[],
  unit: string[]
): string {
  let out = '';
  for (let i = 0; i < template.length; i++) {
    if (template[i] !== '#') {
      out += template[i];
      continue;
    }
    const marker = template[i + 1];
    if (marker === '(') {
      const close = template.indexOf(')', i);
      out += paren[Number(template.slice(i + 2, close)) - 1] ?? '';
      i = close;
    } else if (marker === '[') {
      const close = template.indexOf(']', i);
      out += prec[Number(template.slice(i + 2, close)) - 1] ?? '';
      i = close;
    } else if (marker === '<') {
      const close = template.indexOf('>', i);
      out += term[Number(template.slice(i + 2, close)) - 1] ?? '';
      i = close;
    } else if (marker === '{') {
      const close = template.indexOf('}', i);
      out += unit[Number(template.slice(i + 2, close)) - 1] ?? '';
      i = close;
    } else {
      out += raw[Number(marker) - 1] ?? '';
      i++;
    }
  }
  return out;
}

/**
 * Render one node.
 *
 * Returns the node's LaTeX together with the precedence at which that LaTeX
 * binds. `100` means atomic - a number, a name, an index, or anything a
 * function template rendered into a self-contained shape. `0` is the fallback
 * used when an operator is not in the dialect's table, which forces the
 * parent to parenthesize.
 */
export function emitNode(node: Node, dialect: Dialect): Emitted {
  switch (node.t) {
    case 'num': {
      // A scientific literal renders as the product `m \times 10^{k}`. It
      // binds like an atom against every operator, but a template that
      // attaches a superscript or a `!` to it (`#(n)`) must group it, or
      // `pow(1e-3, 2)` becomes `10^{-3}^{2}`, which TeX rejects.
      const tex = latexNumber(node.v);
      return { tex, prec: tex.includes('\\times') ? 99 : 100 };
    }

    case 'name': {
      const qualified = splitQualified(node.v);
      const constant: ConstSpec | undefined =
        own(dialect.constants, node.v) ??
        (qualified ? own(dialect.constants, qualified.last) : undefined);
      return {
        tex: constant ? constant.latex : latexIdent(qualified ? qualified.last : node.v),
        prec: 100
      };
    }

    case 'group':
      return emitNode(node.inner, dialect);

    case 'index': {
      const target = emitNode(node.target, dialect);
      const subscript = node.args.map(arg => emitNode(arg, dialect).tex).join(',');
      // A base that already carries a subscript has to be braced before it can
      // take another: `B_{64}` indexed again is `B_{64}_{i}`, which is not
      // ugly LaTeX but illegal LaTeX ("double subscript"), and MathJax refuses
      // the whole formula. Same for a chained `a[i][j]`. An open big operator
      // is grouped first, or its subscript reads as the operand's:
      // `\sum x_{0}` sums `x_{0}`.
      const base = target.prec < 100 ? paren(target.tex) : (target.open ?? target.tex);
      return { tex: `${base.includes('_') ? `{${base}}` : base}_{${subscript}}`, prec: 100 };
    }

    case 'unary': {
      const spec: OpSpec | undefined = dialect.prefix[node.op];
      const arg = emitNode(node.arg, dialect);
      if (!spec) return { tex: `${node.op}${atomOrParen(arg)}`, prec: 0 };
      const byPrec = arg.prec < spec.prec ? paren(arg.tex) : arg.tex;
      // A sign in front of a literal never needs a group, scientific or not.
      const guarded = node.arg.t === 'num' ? arg.tex : atomOrParen(arg);
      const forms = [[arg.tex], [guarded], [byPrec], [termOrParen(arg)], [unitOrParen(arg)]];
      return {
        tex: applyTemplate(spec.latex, forms[0], forms[1], forms[2], forms[3], forms[4]),
        prec: spec.prec,
        open: openForm(spec.latex, [arg], forms)
      };
    }

    case 'binary': {
      const spec: OpSpec | undefined = dialect.infix[node.op];
      const left = emitNode(node.l, dialect);
      const right = emitNode(node.r, dialect);
      if (!spec) return { tex: `${left.tex} ${node.op} ${right.tex}`, prec: 0 };

      // An operator that renders one operand bare (Rust's `as` cast) is that
      // operand, precedence included. Reporting the cast's own precedence
      // instead let `(a + b) as f64 * c` lose its group: `a + b \cdot c`.
      const passed = passThrough(spec.latex);
      if (passed === 1) return left;
      if (passed === 2) return right;

      // The side that binds tighter needs one more than the operator's own
      // precedence before it can go unparenthesized.
      const leftFloor = spec.assoc === 'left' ? spec.prec : spec.prec + 1;
      const rightFloor = spec.assoc === 'left' ? spec.prec + 1 : spec.prec;
      // An operator that binds tighter than `+` and `-` would be read into an
      // open left operand's big operator, so that operand takes its open form.
      // A `+` or `-` after a sum ends it, as convention reads it.
      const leftBare = left.open !== undefined && spec.prec > ADDITIVE ? left.open : left.tex;
      const unlessBare = (text: string): string => (text === left.tex ? leftBare : text);
      const leftByPrec = left.prec < leftFloor ? paren(left.tex) : leftBare;
      const rightByPrec = right.prec < rightFloor ? paren(right.tex) : right.tex;
      const forms = [
        [left.tex, right.tex],
        [unlessBare(atomOrParen(left)), atomOrParen(right)],
        [leftByPrec, rightByPrec],
        [unlessBare(termOrParen(left)), termOrParen(right)],
        [unlessBare(unitOrParen(left)), unitOrParen(right)]
      ];

      return {
        tex: applyTemplate(spec.latex, forms[0], forms[1], forms[2], forms[3], forms[4]),
        prec: spec.bindsAs ?? spec.prec,
        open: openForm(spec.latex, [left, right], forms),
        delimited: spec.delimited
      };
    }

    case 'method': {
      const resolved = resolveFunction(dialect, node.name, node.args.length + 1);
      const args = [emitNode(node.recv, dialect), ...node.args.map(arg => emitNode(arg, dialect))];
      return emitCall(resolved, node.name, args);
    }

    case 'call': {
      const resolved = resolveFunction(dialect, node.name, node.args.length);
      const args: Emitted[] = [];
      const qualified = splitQualified(node.name);
      if (resolved?.receiver) {
        args.push(emitNode({ t: 'name', v: resolved.receiver }, dialect));
      } else if (!resolved && qualified?.sep === '.') {
        // An unresolved method call still has a receiver, and it is an operand
        // of the expression: dropping it renders `adj_a.len()` as `len()`,
        // which is not just terse but wrong. A `::` prefix is a module or type
        // path and is correctly dropped.
        args.push(emitNode({ t: 'name', v: qualified.prefix }, dialect));
      }
      for (const arg of node.args) args.push(emitNode(arg, dialect));
      return emitCall(resolved, node.name, args);
    }

    default:
      return { tex: '\\square', prec: 100 };
  }
}

/**
 * Render a resolved (or unresolved) call from its already-emitted arguments.
 *
 * A resolved call expands its template. An unresolved one falls back to
 * `\operatorname{...}` over the sanitised final segment of the name; if the
 * name sanitises away to nothing, only the argument list survives.
 */
export function emitCall(
  resolved: ResolvedFunction | undefined,
  name: string,
  args: Emitted[]
): Emitted {
  if (resolved) {
    const { latex } = resolved.spec;
    const last = trailingChild(latex)?.child;
    const raw = args.map(arg => arg.tex);
    // An argument that must be atomic (`#(n)`: a power's base, a factorial's
    // operand) takes its open form when the template writes something after it.
    const guarded = args.map((arg, i) =>
      arg.prec < 100 ? paren(arg.tex) : i !== last && arg.open !== undefined ? arg.open : arg.tex
    );
    const forms = [raw, guarded, guarded, args.map(termOrParen), args.map(unitOrParen)];
    const tex = applyTemplate(latex, forms[0], forms[1], forms[2], forms[3], forms[4]);
    return {
      tex,
      prec: resolved.spec.prec ?? 100,
      open: resolved.spec.open ? paren(tex) : openForm(latex, args, forms)
    };
  }

  const qualified = splitQualified(name);
  const safeName = (qualified ? qualified.last : name).replace(/[^A-Za-z0-9]/g, '');
  const joined = args.map(arg => arg.tex).join(',\\;');
  return safeName
    ? { tex: `\\operatorname{${safeName}}\\left(${joined}\\right)`, prec: 100 }
    : { tex: paren(joined), prec: 100 };
}

/**
 * True for a template that emits one operand and nothing around it.
 *
 * Several operators exist in the tables only so that source *parses*, not
 * because they mean anything mathematically: Rust's `&`/`*` prefixes are
 * borrow and dereference, and `as` is a cast whose template keeps just the
 * left side. All of them render to their operand unchanged.
 *
 * Such an operator must not count as evidence of mathematics, or
 * `to_isosig(&mine)` — a borrow passed to an unresolved function — reads as a
 * formula and gets drawn.
 */
function isTransparent(latex: string): boolean {
  const compact = latex.replace(/\s+/g, '');
  return (
    compact === '#1' ||
    compact === '#(1)' ||
    compact === '#[1]' ||
    compact === '#2' ||
    compact === '#(2)' ||
    compact === '#[2]'
  );
}

/** Which operand a template renders bare and alone (`#1`, `#2`), or 0. */
function passThrough(latex: string): 0 | 1 | 2 {
  const compact = latex.trim();
  return compact === '#1' ? 1 : compact === '#2' ? 2 : 0;
}

/** True when `spec` exists and actually renders an operation. */
function isOperation(spec: OpSpec | undefined): boolean {
  return spec !== undefined && !isTransparent(spec.latex);
}

/**
 * Whether a tree is worth drawing as a formula.
 *
 * The extractor's `isInteresting` gate accepts any statement containing a
 * `(`, which in C almost always means `sin(x)` but in Rust, Java and C# means
 * every constructor, every `.len()` and every `println`. Rendering those
 * produces a screen of `\operatorname{new}()` noise that buries the one line
 * that is actually mathematics.
 *
 * So the real question is asked of the parsed tree instead of the raw text:
 * does it contain arithmetic, or a function this dialect knows to be
 * mathematical? A call the dialect cannot resolve is, by definition, not
 * something this extension has anything to say about.
 *
 * Deliberately NOT sufficient on their own: names, numbers, plain subscripts
 * (`B64[i]` is an array read) and unresolved calls.
 */
export function isMathematical(node: Node, dialect: Dialect): boolean {
  return (
    !callsKeyword(node) &&
    (dialect.chainsComparisons === true || !hasRelationalChain(node)) &&
    hasMathematics(node, dialect)
  );
}

/** The ordering comparisons, which are also the angle brackets of a generic. */
const RELATIONAL: ReadonlySet<string> = new Set(['<', '>', '<=', '>=']);

/**
 * True when an ordering comparison has another one as its unparenthesized
 * left operand: `vector < int > v`, `List < List < Integer >> rows`.
 *
 * Outside Python this is how a generic type parses, never how anyone writes a
 * comparison. A group (`(a < b) > c`) is a `group` node and does not count.
 */
function hasRelationalChain(node: Node): boolean {
  switch (node.t) {
    case 'binary':
      if (RELATIONAL.has(node.op) && node.l.t === 'binary' && RELATIONAL.has(node.l.op)) return true;
      return hasRelationalChain(node.l) || hasRelationalChain(node.r);
    case 'unary':
      return hasRelationalChain(node.arg);
    case 'group':
      return hasRelationalChain(node.inner);
    case 'call':
      return node.args.some(hasRelationalChain);
    case 'method':
      return hasRelationalChain(node.recv) || node.args.some(hasRelationalChain);
    case 'index':
      return hasRelationalChain(node.target) || node.args.some(hasRelationalChain);
    default:
      return false;
  }
}

/**
 * Words that open a statement in at least one dialect and are a function name
 * in none of them.
 *
 * `return (a + b) * c` and `if (x > 0)` parse as calls to a function named
 * `return` or `if`, and the parenthesized argument is arithmetic, so without
 * this the line was drawn as `\operatorname{return}(a + b) \cdot c`. Words
 * that are keywords somewhere but ordinary names elsewhere (`new`, `match`,
 * `delete`, `assert`) are left out.
 */
const STATEMENT_KEYWORDS: ReadonlySet<string> = new Set([
  'if',
  'elif',
  'else',
  'while',
  'for',
  'do',
  'switch',
  'case',
  'return',
  'throw',
  'catch',
  'yield',
  'await',
  'co_return',
  'co_yield',
  'co_await'
]);

/** True when any call in the tree is to a bare statement keyword. */
function callsKeyword(node: Node): boolean {
  switch (node.t) {
    case 'call':
      return STATEMENT_KEYWORDS.has(node.name) || node.args.some(callsKeyword);
    case 'method':
      return callsKeyword(node.recv) || node.args.some(callsKeyword);
    case 'binary':
      return callsKeyword(node.l) || callsKeyword(node.r);
    case 'unary':
      return callsKeyword(node.arg);
    case 'group':
      return callsKeyword(node.inner);
    case 'index':
      return callsKeyword(node.target) || node.args.some(callsKeyword);
    default:
      return false;
  }
}

/** The recursive half of {@link isMathematical}. */
function hasMathematics(node: Node, dialect: Dialect): boolean {
  switch (node.t) {
    case 'binary':
      // A dialect operator is arithmetic, comparison or logic — all of which
      // are worth showing. An operator the dialect does not list, or one that
      // renders to nothing at all, falls through to its operands.
      return (
        isOperation(dialect.infix[node.op]) ||
        hasMathematics(node.l, dialect) ||
        hasMathematics(node.r, dialect)
      );

    case 'unary':
      return isOperation(dialect.prefix[node.op]) || hasMathematics(node.arg, dialect);

    case 'call':
      return (
        resolveFunction(dialect, node.name, node.args.length) !== undefined ||
        node.args.some(arg => hasMathematics(arg, dialect))
      );

    case 'method':
      return (
        resolveFunction(dialect, node.name, node.args.length + 1) !== undefined ||
        hasMathematics(node.recv, dialect) ||
        node.args.some(arg => hasMathematics(arg, dialect))
      );

    case 'group':
      return hasMathematics(node.inner, dialect);

    case 'index':
      // The subscript itself is not evidence, but `a[f(i) + 1]` is.
      return (
        hasMathematics(node.target, dialect) ||
        node.args.some(arg => hasMathematics(arg, dialect))
      );

    default:
      return false;
  }
}

/** Render a whole expression tree to LaTeX. */
export function toLatex(node: Node, dialect: Dialect): string {
  return emitNode(node, dialect).tex;
}

/**
 * Prepare emitted LaTeX for the renderer.
 *
 * Deliberately adds no `\[...\]` delimiters. The renderer hands this string
 * straight to MathJax's `convert()` with `display: true`, and `convert()`
 * takes *bare* TeX — a delimiter reaching it is not a delimiter at all but an
 * undefined control sequence, which the `noundefined` package then draws as
 * literal red `\[` and `\]` on either side of the formula.
 */
export function wrapDisplay(tex: string): string {
  return tex;
}
