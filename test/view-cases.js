'use strict';

// Adversarial cases for the names a language predefines (Sage's e, MATLAB's
// i): each puts a name in one binding form, then uses it 1, 5 or 50 lines
// below, in the binding's function, after that function, or with the binding
// in a comment or a string. Both the dialect tests (through renderLine) and
// the extension tests (through the hover) run every case against `judge`.

const NAMES = ['e', 'i', 'j', 'E', 'I'];
const DISTANCES = [1, 5, 50];

/** What each language predefines among NAMES (mirrors `viewConstants`). */
const PREDEFINED = {
  sage: ['e', 'i', 'I'],
  octave: ['e', 'i', 'j', 'I', 'J'],
  matlab: ['i', 'j'],
  hpppl: ['e', 'i']
};

/**
 * Binding forms by language. `header` forms bind in a function's header,
 * `body` forms on a line of their own. `evidence` is false where the binding
 * is local to its line (a lambda, a comprehension, a sum's index) and so
 * says nothing of the name elsewhere.
 */
const FORMS = {
  sage: [
    { id: 'param', header: (n) => `def f(x, ${n}):`, evidence: true },
    { id: 'default', header: (n) => `def f(x, ${n}=2):`, evidence: true },
    { id: 'only-param', header: (n) => `def f(${n}):`, evidence: true },
    { id: 'assign', body: (n) => `${n} = 3`, evidence: true },
    { id: 'tuple', body: (n) => `k, ${n} = 1, 2`, evidence: true },
    { id: 'for', body: (n) => `for ${n} in L:`, evidence: true, opens: true },
    { id: 'for-paren', body: (n) => `for (k, ${n}) in enumerate(L):`, evidence: true, opens: true },
    { id: 'var', body: (n) => `var('${n}')`, evidence: true },
    { id: 'var-list', body: (n) => `var('x ${n}')`, evidence: true },
    { id: 'global', body: (n) => `global ${n}`, evidence: true },
    { id: 'index-of', body: (n) => `L[${n}] = 1`, evidence: true },
    { id: 'indexed', body: (n) => `${n}[0] = 1`, evidence: true },
    { id: 'field', body: (n) => `${n}.real = 1`, evidence: true },
    { id: 'lambda', body: (n) => `g = lambda ${n}: ${n} + 1`, evidence: false },
    { id: 'comprehension', body: (n) => `S = [${n}^2 for ${n} in L]`, evidence: false },
    { id: 'sum', body: (n) => `S = sum(x^${n}, ${n}, 0, 5)`, evidence: false },
    { id: 'integral', body: (n) => `F = integrate(${n}^2, ${n})`, evidence: false },
    { id: 'with', body: (n) => `with open(p) as ${n}:`, evidence: true, opens: true },
    { id: 'except', body: (n) => `except ValueError as ${n}:`, evidence: true, opens: true },
    { id: 'import', body: (n) => `from math import ${n}`, evidence: true },
    { id: 'generators', body: (n) => `R.<x,${n}> = PolynomialRing(QQ)`, evidence: true },
    { id: 'call-arg', body: (n) => `c = power_mod(m, ${n}, n)`, unknown: true },
    // Controls: the name only as a value inside a call, bound nowhere.
    { id: 'in-plot', body: (n) => `p = plot(${n}^x, (x, 0, 2))`, control: true },
    { id: 'in-call', body: (n) => `q = foo(2*${n})`, control: true }
  ],
  matlab: [
    { id: 'param', header: (n) => `function r = f(x, ${n})`, evidence: true },
    { id: 'only-param', header: (n) => `function r = f(${n})`, evidence: true },
    { id: 'output', header: (n) => `function ${n} = f(x)`, evidence: true },
    { id: 'assign', body: (n) => `${n} = 3;`, evidence: true },
    { id: 'multi', body: (n) => `[${n}, k] = size(A);`, evidence: true },
    { id: 'for', body: (n) => `for ${n} = 1:n`, evidence: true, opens: true },
    { id: 'for-paren', body: (n) => `for (${n} = 1:n)`, evidence: true, opens: true },
    { id: 'parfor', body: (n) => `parfor ${n} = 1:n`, evidence: true, opens: true },
    { id: 'global', body: (n) => `global ${n}`, evidence: true },
    { id: 'persistent', body: (n) => `persistent ${n}`, evidence: true },
    { id: 'syms', body: (n) => `syms ${n}`, evidence: true },
    { id: 'syms-list', body: (n) => `syms x ${n} real`, evidence: true },
    { id: 'catch', body: (n) => `catch ${n}`, evidence: true, catch: true },
    { id: 'index-of', body: (n) => `x(${n}) = 1;`, evidence: true },
    { id: 'indexed', body: (n) => `${n}(2) = 1;`, evidence: true },
    { id: 'read-index', body: (n) => `v = w(${n});`, evidence: true },
    { id: 'field', body: (n) => `${n}.a = 1;`, evidence: true },
    { id: 'lambda', body: (n) => `g = @(${n}) ${n} + 1;`, evidence: false },
    { id: 'int', body: (n) => `F = int(${n}^2, ${n});`, evidence: false },
    { id: 'command', body: (n) => `clear ${n}`, unknown: true },
    { id: 'load', body: (n) => `load data.mat ${n}`, unknown: true },
    { id: 'in-fft', body: (n) => `y = fft(exp(${n}*w));`, control: true },
    { id: 'in-plot', body: (n) => `plot(t, real(exp(${n}*w*t)));`, control: true },
    { id: 'in-call', body: (n) => `s = foo(${n}^x);`, control: true },
    { id: 'in-power', body: (n) => `q = myfun(2*${n});`, control: true }
  ],
  hpppl: [
    { id: 'param', header: (n) => `EXPORT F(X,${n})`, evidence: true },
    { id: 'only-param', header: (n) => `EXPORT F(${n})`, evidence: true },
    { id: 'procedure', header: (n) => `PROCEDURE F(X,${n})`, evidence: true },
    { id: 'local', body: (n) => `LOCAL ${n};`, evidence: true },
    { id: 'local-init', body: (n) => `LOCAL ${n}:=2;`, evidence: true },
    { id: 'local-list', body: (n) => `LOCAL A,${n};`, evidence: true },
    { id: 'assign', body: (n) => `${n}:=3;`, evidence: true },
    { id: 'store', body: (n) => `3▶${n};`, evidence: true },
    { id: 'for', body: (n) => `FOR ${n} FROM 1 TO 5 DO`, evidence: true, opens: true },
    { id: 'index-of', body: (n) => `L1(${n}):=2;`, evidence: true },
    { id: 'read-index', body: (n) => `V:=L1(${n});`, evidence: true },
    { id: 'sigma', body: (n) => `S:=Σ(X*${n},${n},1,5);`, evidence: false },
    { id: 'sum', body: (n) => `S:=SUM(X^${n},${n},0,5);`, evidence: false },
    { id: 'in-call', body: (n) => `Q:=F(2*${n});`, control: true },
    { id: 'in-abs', body: (n) => `Q:=ABS(${n}^X);`, control: true }
  ]
};
FORMS.octave = FORMS.matlab;

/** How each language writes a function, a use, a filler line, a comment and a string. */
const SHAPE = {
  sage: {
    open: (header) => [header ?? 'def g(x):'],
    indent: '    ',
    close: [],
    later: ['def h(x):'],
    use: (n) => `y = x*${n} + 1`,
    filler: 'z = 2',
    comment: (line) => ['"""', line, '"""'],
    string: (line) => `s = "${line}"`
  },
  matlab: {
    open: (header) => [header ?? 'function r = g(x)'],
    indent: '  ',
    close: ['end'],
    later: ['function r = h(x)'],
    use: (n) => `y = x*${n} + 1;`,
    filler: 'z = 2;',
    comment: (line) => ['%{', line, '%}'],
    string: (line) => `s = '${line}';`
  },
  hpppl: {
    open: (header) => [header ?? 'EXPORT G(X)', 'BEGIN'],
    indent: '  ',
    close: ['END;'],
    later: ['EXPORT H(X)', 'BEGIN'],
    use: (n) => `Y:=X*${n}+1;`,
    filler: 'Z:=2;',
    comment: (line) => ['/*', line, '*/'],
    string: (line) => `S:="${line}";`
  }
};
SHAPE.octave = SHAPE.matlab;

/**
 * Every case: `{ id, lang, lines, use, name, bound, scoped, predefined }`,
 * where `use` is the index of the line to draw, `bound` says the code in view
 * binds the name, and `scoped` says the binding is evidence in the use's own
 * scope.
 */
function viewCases() {
  const cases = [];
  for (const lang of Object.keys(FORMS)) {
    const s = SHAPE[lang];
    const fill = (k, indent) => Array.from({ length: k }, () => indent + s.filler);
    for (const form of FORMS[lang]) {
      for (const name of NAMES) {
        const predefined = PREDEFINED[lang].includes(name);
        for (const d of DISTANCES) {
          const add = (place, lines, bound, scoped) => {
            cases.push({ id: `${lang}/${form.id}/${name}/${d}/${place}`, lang, lines, use: lines.length - 1, name, bound, scoped: scoped && form.evidence === true, predefined });
          };
          const use = s.use(name);
          // The body of a loop, a `with` or an `except` is one step in.
          const deeper = form.opens && lang === 'sage' ? s.indent : form.opens || form.catch ? '  ' : '';
          if (form.header) {
            const head = s.open(form.header(name));
            add('inside', [...head, ...fill(d - 1, s.indent), s.indent + use], true, true);
            add('earlier', [...head, ...fill(d - 1, s.indent), ...s.close, use], true, false);
            add('later', [...head, ...fill(d - 1, s.indent), ...s.close, ...s.later, s.indent + use], true, false);
            continue;
          }
          const bind = form.body(name);
          if (form.control) {
            // Bound nowhere: never a variable, on its own line or below, in a function or not.
            if (d === 1) add('self', [bind], false, false);
            add('top', [bind, ...fill(d - 1, ''), use], false, false);
            add('inside', [...s.open(), s.indent + bind, ...fill(d - 1, s.indent), s.indent + use], false, false);
            continue;
          }
          const pre = form.catch ? ['try', '  z = 1;'] : [];
          const after = form.opens && lang !== 'sage' ? [lang === 'hpppl' ? 'END;' : 'end'] : [];
          // At the top of a file with no function in view (after a `catch`, past its `end`).
          const body = form.catch ? [...pre, bind, ...fill(d - 1, '  '), 'end', use] : [bind, ...fill(d - 1, deeper), deeper + use];
          add('top', body, true, true);
          // In a function, beside the use.
          const head = s.open();
          const inFn = (l) => s.indent + l;
          add('inside', [...head, ...pre.map(inFn), inFn(bind), ...fill(d - 1, s.indent + deeper), ...(form.catch ? [inFn('end')] : []), s.indent + (form.catch ? '' : deeper) + use], true, true);
          // In an earlier function, then at the top level or in a later function.
          const earlier = [...head, ...pre.map(inFn), inFn(bind), ...fill(d - 1, s.indent + deeper), ...after.map(inFn), ...(form.catch ? [inFn('end')] : []), ...s.close];
          add('earlier', [...earlier, use], true, false);
          add('later', [...earlier, ...s.later, s.indent + use], true, false);
          // In a comment or a string: nothing binds the name.
          add('comment', [...s.comment(bind), ...fill(d - 1, ''), use], false, false);
          add('string', [s.string(bind.split('"').join('').split("'").join('')), ...fill(d - 1, ''), use], false, false);
        }
      }
    }
  }
  return cases;
}

/** The ways a language draws a predefined constant. */
const CONSTANT_TEX = ['\\mathrm{e}', '\\mathrm{i}', '\\mathrm{j}', '\\sqrt{-1}'];

/**
 * Null when `latex` (what was drawn for the case's use line, or undefined)
 * keeps the rules, else why not: the constant where the code in view binds
 * the name, or a variable where it is predefined and not bound in scope.
 */
function judge(c, latex) {
  if (!latex) return null;
  const constant = CONSTANT_TEX.some((t) => latex.includes(t));
  if (constant && c.bound) return `the constant, though the code in view binds ${c.name}`;
  if (!constant && c.predefined && !c.scoped) return `a variable ${c.name}, with no binding in scope`;
  return null;
}

module.exports = { viewCases, judge };
