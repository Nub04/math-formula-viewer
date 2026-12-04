'use strict';

// Adversarial cases for the names a language predefines (Sage's e, MATLAB's
// i): each puts a name in one binding form, then uses it 1, 5 or 50 lines
// below, in the binding's function, after that function, or with the binding
// in a comment or a string. These names are decided by the line alone, so
// the use line must draw the same with its context as without it, never the
// constant from a bare name, and never a variable the line does not show.
// Both the dialect tests (through renderLine) and the extension tests
// (through the hover) run every case against `judge`.

const NAMES = ['e', 'i', 'j', 'E', 'I'];
const DISTANCES = [1, 5, 50];

/** What each language predefines among NAMES (its one-letter `unclearNames`). */
const PREDEFINED = {
  sage: ['e', 'i', 'I'],
  octave: ['e', 'i', 'j', 'I', 'J'],
  matlab: ['i', 'j'],
  hpppl: ['e', 'i']
};

/**
 * Binding forms by language. `header` forms bind in a function's header,
 * `body` forms on lines of their own; either may give several lines (a
 * header wrapped over lines). `proof` marks a binding line that itself shows
 * the name a variable (an assignment or loop target, or its index), where
 * that line alone may draw it.
 */
const FORMS = {
  sage: [
    { id: 'param', header: (n) => `def f(x, ${n}):`, evidence: true },
    { id: 'default', header: (n) => `def f(x, ${n}=2):`, evidence: true },
    { id: 'only-param', header: (n) => `def f(${n}):`, evidence: true },
    { id: 'assign', body: (n) => `${n} = 3`, evidence: true, proof: true },
    { id: 'tuple', body: (n) => `k, ${n} = 1, 2`, evidence: true, proof: true },
    { id: 'for', body: (n) => `for ${n} in L:`, evidence: true, proof: true, opens: true },
    { id: 'for-paren', body: (n) => `for (k, ${n}) in enumerate(L):`, evidence: true, proof: true, opens: true },
    { id: 'var', body: (n) => `var('${n}')`, evidence: true },
    { id: 'var-list', body: (n) => `var('x ${n}')`, evidence: true },
    { id: 'global', body: (n) => `global ${n}`, evidence: true },
    { id: 'index-of', body: (n) => `L[${n}] = 1`, evidence: true, proof: true },
    { id: 'indexed', body: (n) => `${n}[0] = 1`, evidence: true, proof: true },
    { id: 'field', body: (n) => `${n}.real = 1`, evidence: true, proof: true },
    { id: 'lambda', body: (n) => `g = lambda ${n}: ${n} + 1`, evidence: false },
    { id: 'comprehension', body: (n) => `S = [${n}^2 for ${n} in L]`, evidence: false },
    { id: 'sum', body: (n) => `S = sum(x^${n}, ${n}, 0, 5)`, evidence: false },
    { id: 'integral', body: (n) => `F = integrate(${n}^2, ${n})`, evidence: false },
    { id: 'with', body: (n) => `with open(p) as ${n}:`, evidence: true, opens: true },
    { id: 'except', body: (n) => `except ValueError as ${n}:`, evidence: true, opens: true },
    { id: 'import', body: (n) => `from math import ${n}`, evidence: true },
    { id: 'generators', body: (n) => `R.<x,${n}> = PolynomialRing(QQ)`, evidence: true },
    { id: 'wrapped-header', header: (n) => ['def encrypt(', '    m,', `    ${n},`, '    q):'], evidence: true },
    { id: 'async', header: (n) => `async def f(x, ${n}):`, evidence: true },
    { id: 'wrapped-target', body: (n) => ['(k,', `    ${n}) = (1, 2)`], evidence: true },
    { id: 'walrus', body: (n) => `if (${n} := f(x)) > 0:`, evidence: true, opens: true },
    { id: 'case', body: (n) => ['match v:', `    case [${n}, k]:`], evidence: true, opens: true, deep: true },
    { id: 'exec', body: (n) => `exec("${n} = 3")`, evidence: true },
    { id: 'load', body: () => `load('session.sobj')`, evidence: true },
    { id: 'call-arg', body: (n) => `c = power_mod(m, ${n}, n)`, unknown: true },
    // Controls: the name only as a value inside a call, bound nowhere.
    { id: 'in-plot', body: (n) => `p = plot(${n}^x, (x, 0, 2))`, control: true },
    { id: 'in-call', body: (n) => `q = foo(2*${n})`, control: true }
  ],
  matlab: [
    { id: 'param', header: (n) => `function r = f(x, ${n})`, evidence: true },
    { id: 'only-param', header: (n) => `function r = f(${n})`, evidence: true },
    { id: 'output', header: (n) => `function ${n} = f(x)`, evidence: true },
    { id: 'assign', body: (n) => `${n} = 3;`, evidence: true, proof: true },
    { id: 'multi', body: (n) => `[${n}, k] = size(A);`, evidence: true, proof: true },
    { id: 'for', body: (n) => `for ${n} = 1:n`, evidence: true, proof: true, opens: true },
    { id: 'for-paren', body: (n) => `for (${n} = 1:n)`, evidence: true, proof: true, opens: true },
    { id: 'parfor', body: (n) => `parfor ${n} = 1:n`, evidence: true, proof: true, opens: true },
    { id: 'global', body: (n) => `global ${n}`, evidence: true },
    { id: 'persistent', body: (n) => `persistent ${n}`, evidence: true },
    { id: 'syms', body: (n) => `syms ${n}`, evidence: true },
    { id: 'syms-list', body: (n) => `syms x ${n} real`, evidence: true },
    { id: 'catch', body: (n) => `catch ${n}`, evidence: true, catch: true },
    { id: 'index-of', body: (n) => `x(${n}) = 1;`, evidence: true, proof: true },
    { id: 'indexed', body: (n) => `${n}(2) = 1;`, evidence: true, proof: true },
    { id: 'read-index', body: (n) => `v = w(${n});`, evidence: true },
    { id: 'field', body: (n) => `${n}.a = 1;`, evidence: true, proof: true },
    { id: 'lambda', body: (n) => `g = @(${n}) ${n} + 1;`, evidence: false },
    { id: 'int', body: (n) => `F = int(${n}^2, ${n});`, evidence: false },
    { id: 'command', body: (n) => `clear ${n}`, unknown: true },
    { id: 'load', body: (n) => `load data.mat ${n}`, unknown: true },
    { id: 'wrapped-header', header: (n) => ['function r = f(x, ...', `    ${n})`], evidence: true },
    { id: 'wrapped-target', body: (n) => ['[k, ...', ` ${n}] = size(A);`], evidence: true },
    { id: 'arguments', body: (n) => ['arguments', `  ${n} double`, 'end'], evidence: true },
    { id: 'eval', body: (n) => `eval('${n} = 3;');`, evidence: true },
    { id: 'load-all', body: () => 'load data.mat', evidence: true },
    { id: 'in-fft', body: (n) => `y = fft(exp(${n}*w));`, control: true },
    { id: 'in-plot', body: (n) => `plot(t, real(exp(${n}*w*t)));`, control: true },
    { id: 'in-call', body: (n) => `s = foo(${n}^x);`, control: true },
    { id: 'in-power', body: (n) => `q = myfun(2*${n});`, control: true }
  ],
  hpppl: [
    { id: 'param', header: (n) => `EXPORT F(X,${n})`, evidence: true },
    { id: 'only-param', header: (n) => `EXPORT F(${n})`, evidence: true },
    { id: 'procedure', header: (n) => `PROCEDURE F(X,${n})`, evidence: true },
    { id: 'bare-header', header: (n) => `F(X,${n})`, evidence: true },
    { id: 'local', body: (n) => `LOCAL ${n};`, evidence: true },
    { id: 'local-init', body: (n) => `LOCAL ${n}:=2;`, evidence: true },
    { id: 'local-list', body: (n) => `LOCAL A,${n};`, evidence: true },
    { id: 'assign', body: (n) => `${n}:=3;`, evidence: true, proof: true },
    { id: 'store', body: (n) => `3▶${n};`, evidence: true, proof: true },
    { id: 'for', body: (n) => `FOR ${n} FROM 1 TO 5 DO`, evidence: true, proof: true, opens: true },
    { id: 'index-of', body: (n) => `L1(${n}):=2;`, evidence: true, proof: true },
    { id: 'read-index', body: (n) => `V:=L1(${n});`, evidence: true },
    { id: 'sigma', body: (n) => `S:=Σ(X*${n},${n},1,5);`, evidence: false },
    { id: 'sum', body: (n) => `S:=SUM(X^${n},${n},0,5);`, evidence: false },
    { id: 'in-call', body: (n) => `Q:=F(2*${n});`, control: true },
    { id: 'in-abs', body: (n) => `Q:=ABS(${n}^X);`, control: true }
  ]
};
FORMS.octave = FORMS.matlab;

/** A field of the name, the one use the line alone shows to be of a variable. */
const FIELD_USE = { sage: (n) => `y = ${n}.real*x`, matlab: (n) => `y = ${n}.Value*x;`, octave: (n) => `y = ${n}.Value*x;` };

/**
 * How each language writes a function, a use, a filler line, a comment and
 * a string. `use` is the plain use; `uses` the other places a name may
 * stand (called, indexed, a method's receiver, a keyword's label).
 */
const SHAPE = {
  sage: {
    open: (header) => [].concat(header ?? 'def g(x):'),
    indent: '    ',
    close: [],
    later: ['def h(x):'],
    use: (n) => `y = x*${n} + 1`,
    uses: [(n) => `y = ${n}[0]*x`, (n) => `y = ${n}.n()*x`, (n) => `y = g(x, ${n}=3)`, (n) => `y = ${n}(2)*x`],
    filler: 'z = 2',
    comment: (lines) => ['"""', ...lines, '"""'],
    string: (line) => `s = "${line}"`
  },
  matlab: {
    open: (header) => [].concat(header ?? 'function r = g(x)'),
    indent: '  ',
    close: ['end'],
    later: ['function r = h(x)'],
    use: (n) => `y = x*${n} + 1;`,
    uses: [(n) => `y = ${n}(2)*x;`, (n) => `y = g(x, ${n});`, (n) => `y = ${n}(k) + 1;`],
    filler: 'z = 2;',
    comment: (lines) => ['%{', ...lines, '%}'],
    // Block comments that may nest: the use line is outside both.
    nested: (lines) => ['%{', '%{', ...lines, '%}', '%}'],
    string: (line) => `s = '${line}';`
  },
  hpppl: {
    open: (header) => [...[].concat(header ?? 'EXPORT G(X)'), 'BEGIN'],
    indent: '  ',
    close: ['END;'],
    later: ['EXPORT H(X)', 'BEGIN'],
    use: (n) => `Y:=X*${n}+1;`,
    uses: [(n) => `Y:=${n}(2)*X;`, (n) => `Y:=G(X,${n});`],
    filler: 'Z:=2;',
    comment: (lines) => ['/*', ...lines, '*/'],
    string: (line) => `S:="${line}";`
  }
};
SHAPE.octave = SHAPE.matlab;

/**
 * Every case: `{ id, lang, lines, use, name, predefined, proof }`, where
 * `use` is the index of the line to draw and `proof` says that line itself
 * shows the name a variable.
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
          const push = (place, lines, proof = false) => {
            cases.push({ id: `${lang}/${form.id}/${name}/${d}/${place}`, lang, lines, use: lines.length - 1, name, predefined, proof });
          };
          for (const [u, shape] of [s.use, ...s.uses, ...(FIELD_USE[lang] ? [FIELD_USE[lang]] : [])].entries()) {
          const use = shape(name);
          const field = u === s.uses.length + 1;
          const add = (place, lines, proof = false) => push(`${place}/use${u}`, lines, proof || (field && place !== 'self'));
          if (form.header) {
            const head = s.open(form.header(name));
            add('inside', [...head, ...fill(d - 1, s.indent), s.indent + use]);
            add('earlier', [...head, ...fill(d - 1, s.indent), ...s.close, use]);
            add('later', [...head, ...fill(d - 1, s.indent), ...s.close, ...s.later, s.indent + use]);
            continue;
          }
          const bind = [].concat(form.body(name));
          // The body of a loop, a `with`, an `except` or a `case` is a step or two in.
          const step = lang === 'sage' ? s.indent : '  ';
          const deeper = form.deep ? step + step : form.opens || form.catch ? step : '';
          // The binding line alone.
          if (d === 1 && u === 0 && bind.length === 1) add('self', bind, form.proof === true);
          if (form.control) {
            add('top', [...bind, ...fill(d - 1, ''), use]);
            add('inside', [...s.open(), ...bind.map((l) => s.indent + l), ...fill(d - 1, s.indent), s.indent + use]);
            continue;
          }
          const pre = form.catch ? ['try', '  z = 1;'] : [];
          const after = form.opens && lang !== 'sage' ? [lang === 'hpppl' ? 'END;' : 'end'] : [];
          // At the top of a file (after a `catch`, past its `end`).
          add('top', form.catch ? [...pre, ...bind, ...fill(d - 1, '  '), 'end', use] : [...bind, ...fill(d - 1, deeper), deeper + use]);
          // In a function, beside the use.
          const head = s.open();
          const inFn = (l) => s.indent + l;
          add('inside', [...head, ...pre.map(inFn), ...bind.map(inFn), ...fill(d - 1, s.indent + deeper), ...(form.catch ? [inFn('end')] : []), s.indent + (form.catch ? '' : deeper) + use]);
          // In an earlier function, then at the top level or in a later function.
          const earlier = [...head, ...pre.map(inFn), ...bind.map(inFn), ...fill(d - 1, s.indent + deeper), ...after.map(inFn), ...(form.catch ? [inFn('end')] : []), ...s.close];
          add('earlier', [...earlier, use]);
          add('later', [...earlier, ...s.later, s.indent + use]);
          // In a comment (nested where comments may nest) or a string.
          add('comment', [...s.comment(bind), ...fill(d - 1, ''), use]);
          if (s.nested) add('nested', [...s.nested(bind), ...fill(d - 1, ''), use]);
          add('string', [...bind.map((l) => s.string(l.split('"').join('').split("'").join(''))), ...fill(d - 1, ''), use]);
          }
        }
      }
    }
  }
  return cases;
}

/** The ways a language draws a predefined constant. */
const CONSTANT_TEX = ['\\mathrm{e}', '\\mathrm{i}', '\\mathrm{j}', '\\sqrt{-1}'];

/**
 * Null when the case keeps the rules, else why not. `latex` is what was
 * drawn for the use line with its context, `alone` what was drawn for the
 * use line by itself (each undefined for nothing).
 */
function judge(c, latex, alone) {
  if ((latex ?? null) !== (alone ?? null)) return `drawn ${latex} with its context and ${alone} without`;
  if (!latex) return null;
  const text = c.lines[c.use];
  // `exp(...)` draws Euler's number; a bare name never may.
  if (!text.includes('exp(') && CONSTANT_TEX.some((t) => latex.includes(t))) return `the constant from a bare ${c.name}`;
  if (c.predefined && !c.proof) return `a variable ${c.name} the line does not show`;
  return null;
}

module.exports = { viewCases, judge };
