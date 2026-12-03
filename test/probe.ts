/**
 * Expression probe: source text in, LaTeX out, and a real MathJax verdict.
 *
 * The emitter can produce LaTeX that is structurally plausible and still
 * illegal — `B_{64}_{i}` is the obvious family — so this does not stop at
 * printing the TeX. Each result is pushed through the shipped renderer, whose
 * `formatError` throws rather than drawing an error box, which turns "MathJax
 * rejects this" into a test failure instead of a red glyph in the editor.
 *
 * Run:  node out/probe.js
 */

import { dialectFor } from '../src/dialects/index';
import { isMathematical, latexIdent, toLatex, wrapDisplay } from '../src/emit';
import { extractLineStatements } from '../src/extract';
import { Parser } from '../src/parser';
import { DEFAULT_LIMITS } from '../src/types';

/** `math` must render; `noise` must be refused by the mathematical-content gate. */
type Expect = 'math' | 'noise';

const CASES: Array<[string, string, Expect]> = [
  // --- receiver must survive an unresolved method call ---
  // (these are noise by the gate, but the emitted TeX must still be honest
  //  when a hover or a resolved sibling call does put them on screen)
  ['rust', 'let n = adj_a.len() + 1;', 'math'],
  ['rust', 'let k = self.next() % 3;', 'math'],
  ['java', 'int n = list.size() * 2;', 'math'],
  // --- assigned name must not come from a generic argument ---
  ['rust', 'let mut theirs: HashSet<Canon> = compute(a + b);', 'math'],
  ['java', 'Map<String, Integer> counts = compute(a + b);', 'math'],
  ['csharp', 'List<double> xs = scale(a * b);', 'math'],
  ['python', 'total: float = a + b', 'math'],
  ['c', 'std::vector<int> v = scale(a * b);', 'math'],
  // --- subscript / superscript stacking must stay legal ---
  ['rust', 'let i = B64[rng.below(64)] + 1;', 'math'],
  ['c', 'double v = pow(r, 2) * 3;', 'math'],
  ['python', 'y = x**2**3', 'math'],
  ['c', 'double q = pow(pow(x, 2), 3);', 'math'],
  ['python', 'z = a[i][j] + 1', 'math'],
  ['c', 'double x1_new = x1_old + dx1_dt * h;', 'math'],
  ['python', 'v2_rel = v2_abs - u1_x', 'math'],
  ['hpppl', 'Δv:=a*Δt + θ1 + σ_x + √x;', 'math'],
  // --- numeric literals must not be mangled ---
  ['rust', 'let x = 1.0f64 + 2.5f32;', 'math'],
  ['rust', 'let n = 1_000_000 * 2;', 'math'],
  ['c', 'double d = 1.5e-3 * 2.0f;', 'math'],
  ['java', 'long big = 1_000L + 2;', 'math'],
  ['c', 'double v = pow(1e-3, 2);', 'math'],
  ['python', 'y = 2.5e3**n', 'math'],
  // --- genuine mathematics must keep working ---
  ['rust', 'let d = (x*x + y*y).sqrt();', 'math'],
  ['rust', 'let h = x.hypot(y);', 'math'],
  ['c', 'double y = a * b + sin(x) / pow(r, 2);', 'math'],
  ['python', 'y = math.sqrt(a**2 + b**2)', 'math'],
  ['java', 'double y = Math.sqrt(a * a + b * b);', 'math'],
  ['csharp', 'double y = Math.Pow(x, 2) + 1;', 'math'],
  // --- noise that must NOT render at all ---
  ['rust', 'let rd = std::io::BufReader::new(f);', 'noise'],
  ['rust', 'let sc = CanonScratch::new();', 'noise'],
  ['rust', 'Ok(t)', 'noise'],
  ['rust', 'theirs.insert(c);', 'noise'],
  ['rust', 'let n = adj_a.len();', 'noise'],
  ['rust', 'rep.props_checked += 1;', 'noise'],
  ['java', 'System.out.println(x);', 'noise'],
  ['java', 'String name = person.getName();', 'noise'],
  ['csharp', 'var client = new HttpClient();', 'noise'],
  ['javascript', 'const el = document.getElementById("x");', 'noise'],
  ['javascript', 'const rows = table.querySelectorAll("td");', 'noise'],
  // collection methods that collide with the names of real maths
  ['rust', 'b.truncate(k);', 'noise'],
  ['rust', 'let s = v.len();', 'noise'],
  // ...but the real spellings must survive the collision fix
  ['csharp', 'double t = Math.Truncate(x) + 1;', 'math'],
  ['rust', 'let t = x.trunc() + 1.0;', 'math'],
  ['c', 'double t = trunc(x) * 2;', 'math'],
  // borrows and casts are parse aids, never evidence of mathematics
  ['rust', 'let back = crate::isosig::to_isosig(&mine);', 'noise'],
  ['rust', 'let c = my_nbrs.difference(&theirs).count();', 'noise'],
  ['rust', 'let f = (x as f64) / (n as f64);', 'math'],
  // a subtracted argument is grouped only where subtraction needs it
  ['c', 'double d = fdim(a, b * c) + fdim(a, -b) + fdim(a, b / c);', 'math'],
  ['rust', 'let d = a.abs_diff(b * c) + a.abs_diff(b - c);', 'math'],
  // a big operator is grouped only where what follows would be read into it
  ['python', 'y = 2 * np.sum(x) - np.sum(a * b) + sum(x)**2', 'math'],
  ['python', 'y = -sum(x) * sum(y) * 3', 'math'],
  ['hpppl', 'Y:=2*SUM(A)+PRODUCT(A+B)^2;', 'math'],
  ['python', 'y = sum(x)[i] * 2 + np.sum(x)[0][1] + np.transpose(sum(x))', 'math'],
  ['rust', 'let y = v.sum()[0];', 'math'],
  ['hpppl', 'Y:=SUM(A)[1]*PRODUCT(A)[2];', 'math'],
  // a fraction or a power beside a modulo needs no group
  ['c', 'int r = a / b % c + a % pow(b, 2) + a * b % c;', 'math'],
  ['python', 'r = a // b % c + a % b**2 - (a % b) * c', 'math'],
  ['hpppl', 'R:=A MOD B^2;', 'math']
];

interface Rendered {
  renderToDataUri(latex: string, color: string): Promise<{ dataUri: string; bytes: number }>;
}

async function main(): Promise<void> {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const renderer = require('../dist/render.js') as Rendered;

  let failures = 0;
  for (const [language, source, expect] of CASES) {
    const dialect = dialectFor(language);
    if (!dialect) {
      console.log(`  FAIL NO DIALECT ${language}`);
      failures++;
      continue;
    }
    // Exactly the extension's chain: extract -> parse -> gate -> emit.
    const statements = extractLineStatements(source, DEFAULT_LIMITS);
    let latex: string | undefined;
    let shown = '';
    for (const statement of statements) {
      try {
        const tree = Parser.parse(statement.text, dialect, DEFAULT_LIMITS);
        if (!isMathematical(tree, dialect)) continue;
        const body = toLatex(tree, dialect);
        latex = wrapDisplay(
          statement.assignedTo ? `${latexIdent(statement.assignedTo)} = ${body}` : body
        );
        shown = statement.text;
        break;
      } catch {
        /* try the next statement on the line */
      }
    }

    if (!latex) {
      const ok = expect === 'noise';
      if (!ok) failures++;
      console.log(`  ${ok ? 'ok  ' : 'FAIL'} [${language}] ${source}`);
      console.log(`         -> suppressed${ok ? '' : '  (expected a formula)'}`);
      continue;
    }

    let verdict = 'MathJax OK';
    let ok = expect === 'math';
    if (!ok) failures++;
    try {
      await renderer.renderToDataUri(latex, '#cccccc');
    } catch (err) {
      verdict = `MathJax REJECTED: ${err instanceof Error ? err.message : String(err)}`;
      ok = false;
      failures++;
    }
    console.log(`  ${ok ? 'ok  ' : 'FAIL'} [${language}] ${source}`);
    console.log(`         stmt ${shown}`);
    console.log(`         tex  ${latex}`);
    console.log(`         ${verdict}${expect === 'noise' ? '  (expected suppression!)' : ''}`);
  }
  console.log(`\nprobe: ${CASES.length - failures}/${CASES.length} passed, ${failures} failed`);
  if (failures > 0) process.exitCode = 1;
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
