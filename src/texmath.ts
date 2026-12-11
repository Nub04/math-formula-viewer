/**
 * Math in documents: LaTeX (`latex`) and Markdown (`markdown`, and the
 * Markdown cells of a notebook).
 *
 * The math in these files is already TeX, so nothing here builds an AST. This
 * module finds the math regions of a document, drops comments, expands the
 * document's own macro definitions, and returns TeX for the renderer.
 *
 * It is bundled into the `dist/docs.js` chunk (see `docs.ts`), required on
 * the first hover or redraw in a LaTeX or Markdown document and released
 * with the engine when idle, so a session with only code files never loads
 * it.
 *
 * Rules kept from the rest of the extension:
 *   - no regular expression is applied to document text: every scan is a
 *     character loop, every loop is bounded, and every search either
 *     consumes what it searched or is bounded by a fixed length, so a whole
 *     scan is linear in the document;
 *   - when unsure, render nothing: an unclosed region, a region that crosses
 *     a paragraph break, unbalanced braces, a macro whose definition could
 *     not be read, or any command that would change renderer state all make
 *     the region render nothing.
 *
 * Why definitions never reach MathJax: the renderer keeps one pipeline for
 * as long as it is loaded. It refuses definitions and resets what a formula
 * can still change after every render (see `render.ts`), and this module
 * reads, expands and strips every definition before the TeX gets there, so a
 * document's macros cannot change a later formula in any other document or
 * language. The TeX returned is self-contained: two documents with
 * different macros give different TeX, so a render cache keyed by the TeX
 * is keyed by the macros as well.
 *
 * Must not import 'vscode'.
 */

import { MATHJAX_COMMANDS } from './builtins';

/** The three document flavours, which differ only in delimiters. */
export type DocKind = 'latex' | 'markdown' | 'notebook-markdown';

/** The slice of a VS Code TextDocument this module reads. */
export interface LineSource {
  readonly lineCount: number;
  lineAt(line: number): { readonly text: string };
}

/** One math region of a document, ready to render. */
export interface DocFormula {
  startLine: number;
  startCol: number;
  endLine: number;
  /** Exclusive. */
  endCol: number;
  /** Display math (`$$`, `\[`, an environment, a math fence) rather than inline. */
  display: boolean;
  /** TeX for the renderer; never empty. */
  tex: string;
}

/** Options for one scan. */
export interface ScanOptions {
  /** `markdown.math.macros`, for Markdown: name (with backslash) to body. */
  settingsMacros?: Readonly<Record<string, unknown>>;
  /**
   * Definitions made outside the text may apply (another cell of a
   * notebook): a formula that uses any command renders nothing.
   */
  foreignDefinitions?: boolean;
}

/** Longest document scanned, in characters. Beyond it nothing renders. */
const MAX_DOC_CHARS = 1_000_000;
/** Longest region, in characters of source, and in lines. */
const MAX_REGION_CHARS = 3000;
const MAX_REGION_LINES = 80;
/** Macro table: real definitions kept, and names tracked in all. */
const MAX_MACROS = 200;
const MAX_NAMES = 2000;
/** Longest macro body kept. */
const MAX_BODY = 1000;
/** Expansion budget per formula, and for all the formulas of one call. */
const MAX_EXPANSIONS = 500;
const MAX_CALL_EXPANSIONS = 1000;
/** The renderer's own input cap: no expansion may grow past it. */
const MAX_TEX = 4000;
/** Most regions returned by one call. */
const MAX_RESULTS = 200;

/**
 * Over all calls, the characters that taking out definitions and expanding
 * macros built or read again (text added piece by piece, what follows an
 * expansion rebuilt, and what a check walked over), and the tables a lookup
 * walked out through. Only the unit tests read it (and reset it), to bound
 * the work one call may do.
 */
export const expansionWork = { chars: 0, tables: 0 };

/** LaTeX environments whose body is math, and that MathJax's base/ams packages accept whole. */
const MATH_ENVS = new Set([
  'equation', 'equation*', 'align', 'align*', 'gather', 'gather*', 'multline', 'multline*',
  'flalign', 'flalign*', 'alignat', 'alignat*', 'eqnarray', 'eqnarray*'
]);
/** LaTeX environments that are math but that MathJax does not know: their body is sent bare. */
const BARE_MATH_ENVS = new Set(['math', 'displaymath']);
/** Environments whose body is not TeX at all. */
const VERBATIM_ENVS = new Set([
  'verbatim', 'verbatim*', 'Verbatim', 'Verbatim*', 'BVerbatim', 'LVerbatim', 'lstlisting',
  'minted', 'comment', 'filecontents', 'filecontents*'
]);
/** Commands that define something, besides those {@link isDefiner} knows by shape. */
const DEFINERS = new Set(['let', 'futurelet', 'undef']);
/** How a defining command starts, when it does not end in `def`. */
const DEFINER_PREFIXES = ['new', 'renew', 'provide', 'Declare', 'New', 'Renew', 'Provide'];
/** And a part of its name that says it defines a command or environment. */
const DEFINER_PARTS = ['ommand', 'nvironment', 'elimiter', 'Math', 'cmd', 'Operator'];
/** The definers `readDefinition` fully understands. */
const MODELLED = new Set(['newcommand', 'renewcommand', 'providecommand', 'DeclareRobustCommand', 'DeclareMathOperator', 'def', 'gdef']);
/**
 * Commands refused in a formula after expansion: anything that would define
 * or change renderer state, `\mmlToken` (which sets MathML attributes such
 * as `href` and `style`), and references, whose number the renderer cannot
 * know and would draw as `???`.
 */
const DENIED = new Set(['begingroup', 'endgroup', 'global', 'require', 'mmlToken', 'ref', 'eqref']);

/**
 * True for a command word that defines something: `\def` and the words
 * ending in `def` (`\gdef`, `\mathchardef`, ...), `\let`, and the LaTeX
 * families by shape (`\newcommand`, `\RenewDocumentCommand`,
 * `\DeclarePairedDelimiter`, `\newrobustcmd`, `\NewCommandCopy`,
 * `\newenvironment`, ...), so that a family not listed here is not drawn
 * with a built-in meaning. `\newline` and `\newpage` define nothing, and
 * `\DeclareMathAlphabet` only picks a font.
 */
function isDefiner(word: string): boolean {
  if (DEFINERS.has(word)) return true;
  if (word.startsWith('if')) return false; // etoolbox's \ifdef{...} tests, it does not define
  if (word.endsWith('def')) return true;
  if (!DEFINER_PREFIXES.some((p) => word.startsWith(p)) || word.startsWith('Provides') || word.includes('MathAlphabet')) return false;
  return DEFINER_PARTS.some((part) => word.includes(part));
}

/** True when `text` writes a command that defines one (`\newcommand`, `\def`, ...). */
export function definesCommands(text: string): boolean {
  for (let i = text.indexOf('\\'); i >= 0; i = text.indexOf('\\', i + 1)) {
    let end = i + 1;
    while (end < text.length && isLetter(text.charCodeAt(end))) end++;
    if (end > i + 1 && isDefiner(text.slice(i + 1, end))) return true;
  }
  return false;
}

/** A macro definition; `null` in the table marks a name that must not render. */
interface Macro {
  nargs: number;
  /** Default for an optional first argument, when it has one. */
  optional?: string;
  body: string;
  /**
   * A built-in left as it is, except that followed by `[` it renders
   * nothing: a package reads `[n]` there as an argument the built-in lacks.
   */
  bracket?: boolean;
}

/**
 * What `\usepackage{physics}` changes in the built-ins. `\div` becomes
 * nabla dot. The functions read `\sin[2](x)` as a power, where the built-in
 * draws the bracket. (Its `\det`, `\Pr`, `\exp`, `\Re` and `\Im` only size
 * their fences or spell the operator: the same formula.) The unit tests
 * derive both lists from MathJax's own physics package.
 */
export const PHYSICS_CHANGED: readonly string[] = ['\\div'];

/**
 * Packages and classes known to leave the math built-ins as MathJax draws
 * them (or, for physics, to change them as above). Any other may redefine
 * anything: see {@link Scopes.unseen}.
 */
const KNOWN_PACKAGES: ReadonlySet<string> = new Set([
  'physics', 'amsmath', 'amssymb', 'amsfonts', 'amsthm', 'mathtools', 'bm', 'mathrsfs', 'dsfont', 'bbm',
  'upgreek', 'esint', 'cancel', 'nicefrac', 'xfrac', 'graphicx', 'graphics', 'hyperref', 'url', 'geometry',
  'xcolor', 'color', 'booktabs', 'array', 'multirow', 'tabularx', 'longtable', 'inputenc', 'fontenc', 'babel',
  'lmodern', 'microtype', 'enumitem', 'fancyhdr', 'float', 'caption', 'subcaption', 'tikz', 'pgfplots',
  'listings', 'minted', 'natbib', 'biblatex', 'cleveref', 'setspace', 'parskip', 'titlesec', 'appendix',
  'algorithm', 'algpseudocode', 'algorithmic', 'algorithm2e', 'textcomp', 'csquotes', 'xparse', 'etoolbox',
  'ifthen', 'calc', 'verbatim', 'comment', 'lipsum', 'blindtext', 'wrapfig', 'placeins', 'footmisc',
  'authblk', 'abstract', 'tocbibind', 'xspace', 'soul', 'ulem', 'fontspec', 'unicode-math', 'times',
  'mathptmx', 'newtxtext', 'newtxmath', 'palatino', 'mathpazo', 'helvet', 'courier', 'amscd', 'tikz-cd',
  'article', 'report', 'book', 'letter', 'amsart', 'amsbook', 'amsproc', 'beamer', 'memoir', 'scrartcl',
  'scrreprt', 'scrbook', 'standalone', 'minimal', 'extarticle', 'IEEEtran', 'revtex4-1', 'revtex4-2',
  'elsarticle', 'llncs', 'acmart'
]);

/** Commands that read another file into the document, which may define anything. */
const INPUT_COMMANDS: ReadonlySet<string> = new Set([
  'input', 'include', 'import', 'subimport', 'subfile', 'inputfrom', 'includefrom', 'subinputfrom',
  'subincludefrom', 'InputIfFileExists', 'documentclass', 'LoadClass'
]);
export const PHYSICS_POWERS: readonly string[] = [
  '\\arccos', '\\arcsin', '\\arctan', '\\cos', '\\cosh', '\\cot', '\\coth', '\\csc',
  '\\ln', '\\log', '\\sec', '\\sin', '\\sinh', '\\tan', '\\tanh'
];

class MacroTable {
  private readonly map = new Map<string, Macro | null>();
  private real = 0;
  /** Set when the table overflowed: from then on nothing renders. */
  private broken = false;

  constructor(readonly parent?: MacroTable) {}

  get(name: string): Macro | null | undefined {
    const own = this.map.get(name);
    if (own !== undefined || !this.parent) return own;
    expansionWork.tables++;
    return this.parent.get(name);
  }

  /** This table's own entry for `name`, without looking outward. */
  own(name: string): Macro | null | undefined {
    return this.map.get(name);
  }

  /** The names this table has its own entries for. */
  names(): IterableIterator<string> {
    return this.map.keys();
  }

  set(name: string, macro: Macro | null): void {
    if (this.map.size >= MAX_NAMES) {
      this.broken = true;
      return;
    }
    if (macro && this.real >= MAX_MACROS) macro = null;
    if (macro) this.real++;
    this.map.set(name, macro);
  }

  /** Drop this table's own entry for `name`, so an outer one shows through. */
  forget(name: string): void {
    this.map.delete(name);
  }

  breakTable(): void {
    this.broken = true;
  }

  isBroken(): boolean {
    return this.broken || (this.parent?.isBroken() ?? false);
  }
}

/** What one call may still spend on expansion, across all its formulas. */
interface Budget {
  expansions: number;
}

/** Where a definition reader reads and records names. */
interface Defs {
  get(name: string): Macro | null | undefined;
  /** Record `name`; `global` for `\gdef`, `\xdef` and a `\global` prefix. */
  set(name: string, macro: Macro | null, global: boolean): void;
}

/** Kinds of open group. */
const PLAIN = 0; // `{...}` that is a group, and math
const ARG = 1; // `{...}` after a command: an argument, run where that command puts it
const ENV = 2; // `\begin...\end`
const SEMI = 3; // `\begingroup...\endgroup`
/** Deepest group nesting followed; past it nothing renders. */
const MAX_DEPTH = 100;

/**
 * The definitions in force at a point of the document, group by group. A
 * group allocates a table only when something is defined in it, and drops it
 * when it closes, as TeX does.
 *
 * Braces right after a command may be an argument, and where an argument
 * runs is up to the command: `\textbf{...}` in a group, `\AtBeginDocument{...}`
 * at the top level, `\@ifundefined{...}{...}` maybe never. A definition there
 * holds inside the braces, and after them its name renders nothing. A global
 * definition anywhere inside such braces renders nothing either.
 *
 * In Markdown (`globalGroup`, as VS Code runs KaTeX) every definition is global.
 *
 * Under a conditional it is not known whether a definition runs: its name
 * renders nothing anywhere.
 */
class Scopes implements Defs {
  cur: MacroTable;
  /** Conditionals open (`\ifx ... \fi`): which branch runs is not known. */
  cond = 0;
  /**
   * Set once a file this scan cannot read is loaded (`\input{macros}`, an
   * unknown package or class): it may define or redefine any command, so
   * from there on a formula that uses one renders nothing.
   */
  unseen = false;
  private readonly kinds: number[] = [];
  private readonly owns: boolean[] = [];
  private args = 0;
  /**
   * For each name, the tables of open groups that hold it, innermost last. A
   * table takes entries only while it is the innermost and is dropped first,
   * so the last one is where a lookup stops. Walking out through the tables
   * of up to 100 groups for every command took about 0.3 s on a line of
   * formulas inside deep groups.
   */
  private readonly holders = new Map<string, MacroTable[]>();

  constructor(readonly root: MacroTable, private readonly globalGroup: boolean) {
    this.cur = root;
  }

  get(name: string): Macro | null | undefined {
    const tables = this.holders.get(name);
    return tables ? tables[tables.length - 1].own(name) : this.root.get(name);
  }

  isBroken(): boolean {
    return this.cur.isBroken();
  }

  /** Open a group. False, and the table broken, when that is too deep. */
  push(kind: number): boolean {
    if (this.kinds.length >= MAX_DEPTH) {
      this.root.breakTable();
      return false;
    }
    this.kinds.push(kind);
    this.owns.push(false);
    if (kind === ARG) this.args++;
    return true;
  }

  /** Close the innermost group when it is of one of `kinds`; otherwise (a TeX error) nothing. */
  pop(...kinds: number[]): void {
    const top = this.kinds[this.kinds.length - 1];
    if (top === undefined || !kinds.includes(top)) return;
    this.kinds.pop();
    if (top === ARG) this.args--;
    if (this.owns.pop() && this.cur.parent) {
      for (const name of this.cur.names()) {
        const tables = this.holders.get(name);
        if (!tables) continue;
        tables.pop();
        if (tables.length === 0) this.holders.delete(name);
      }
      this.cur = this.cur.parent;
    }
  }

  set(name: string, macro: Macro | null, global: boolean): void {
    const depth = this.kinds.length;
    if (this.cond > 0) {
      this.setGlobal(name, null);
      return;
    }
    if (global || this.globalGroup || depth === 0) {
      this.setGlobal(name, this.args > 0 ? null : macro);
      return;
    }
    if (this.kinds[depth - 1] === ARG) this.setGlobal(name, null);
    if (!this.owns[depth - 1]) {
      this.cur = new MacroTable(this.cur);
      this.owns[depth - 1] = true;
    }
    const held = this.cur.own(name) !== undefined;
    this.cur.set(name, macro);
    if (!held && this.cur.own(name) !== undefined) {
      const tables = this.holders.get(name);
      if (tables) tables.push(this.cur);
      else this.holders.set(name, [this.cur]);
    }
  }

  /** A global assignment: it replaces the name in every open group. */
  private setGlobal(name: string, macro: Macro | null): void {
    const tables = this.holders.get(name);
    if (tables) {
      for (const t of tables) t.forget(name);
      this.holders.delete(name);
    }
    this.root.set(name, macro);
  }
}

// ---------------------------------------------------------------- characters

function isLetter(code: number): boolean {
  return (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
}

function isSpace(code: number): boolean {
  return code === 32 || code === 9 || code === 13;
}

function isWordChar(code: number): boolean {
  return isLetter(code) || (code >= 48 && code <= 57) || code === 95 || code > 127;
}

/** End of the control word starting at `i` (which is just after the backslash). */
function wordEnd(s: string, i: number): number {
  while (i < s.length && isLetter(s.charCodeAt(i))) i++;
  return i;
}

/** Index of the `}` closing the group whose `{` is at `open`, or -1. Skips `\{` and `\}`. */
function groupEnd(s: string, open: number, limit: number): number {
  let depth = 0;
  for (let i = open; i < s.length && i - open <= limit; i++) {
    const c = s.charCodeAt(i);
    if (c === 92) {
      i++;
    } else if (c === 123) {
      depth++;
    } else if (c === 125) {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

/** Index of the `]` closing an optional argument at `open`, at brace depth zero, or -1. */
function bracketEnd(s: string, open: number, limit: number): number {
  let depth = 0;
  for (let i = open + 1; i < s.length && i - open <= limit; i++) {
    const c = s.charCodeAt(i);
    if (c === 92) i++;
    else if (c === 123) depth++;
    else if (c === 125) depth--;
    else if (c === 93 && depth === 0) return i;
  }
  return -1;
}

/** First `needle` in `s[from, to)`, or -1. A bounded `indexOf`. */
function findIn(s: string, needle: string, from: number, to: number): number {
  const first = needle.charCodeAt(0);
  const last = Math.min(to, s.length) - needle.length;
  for (let i = from; i <= last; i++) {
    if (s.charCodeAt(i) !== first) continue;
    let k = 1;
    while (k < needle.length && s.charCodeAt(i + k) === needle.charCodeAt(k)) k++;
    if (k === needle.length) return i;
  }
  return -1;
}

/** True when `out[0, i)` ends in a control word (`\` and letters), so a letter at `i` would extend it. */
function endsInControlWord(out: string, i: number): boolean {
  let k = i - 1;
  while (k >= 0 && isLetter(out.charCodeAt(k))) k--;
  expansionWork.chars += i - 1 - k;
  if (k === i - 1 || k < 0 || out.charCodeAt(k) !== 92) return false;
  // `\\le` is a line break followed by text, not a control word.
  let back = k - 1;
  while (back >= 0 && out.charCodeAt(back) === 92) back--;
  return (k - back) % 2 === 1;
}

function skipSpaces(s: string, i: number, newlines: boolean): number {
  while (i < s.length) {
    const c = s.charCodeAt(i);
    if (isSpace(c) || (newlines && c === 10)) i++;
    else break;
  }
  return i;
}

/**
 * Skip the spaces TeX drops between tokens here: spaces and tabs, and at
 * most one line end (two make a paragraph break, which is a token).
 */
function skipTokenSpaces(s: string, i: number): number {
  i = skipSpaces(s, i, false);
  if (s.charCodeAt(i) === 10 && !blankLineAt(s, i + 1)) i = skipSpaces(s, i + 1, false);
  return i;
}

/** End of the control sequence whose backslash is at `i`: a word, or one character. */
function controlEnd(s: string, i: number): number {
  return isLetter(s.charCodeAt(i + 1)) ? wordEnd(s, i + 1) : i + 2;
}

/** True when the command whose backslash is at `i` is prefixed by `\global`. */
function globalBefore(s: string, i: number): boolean {
  let k = i - 1;
  while (k >= 0 && (isSpace(s.charCodeAt(k)) || s.charCodeAt(k) === 10)) k--;
  const at = k - 6;
  if (at < 0 || s.slice(at, k + 1) !== '\\global') return false;
  let back = at - 1;
  while (back >= 0 && s.charCodeAt(back) === 92) back--;
  return (at - back) % 2 === 1;
}

/**
 * True when the control word `word`, ending at `end`, opens a TeX
 * conditional: it starts with `if`, is not `\iff`, and is not followed by a
 * brace (`\ifthenelse{...}` and etoolbox's `\ifdef{...}` are macros with
 * arguments, closed by no `\fi`).
 */
function isConditional(s: string, word: string, end: number): boolean {
  return word.startsWith('if') && word !== 'iff' && s.charCodeAt(skipSpaces(s, end, false)) !== 123;
}

/** After `\newif` ending at `end`: the index past the name it declares (which is no conditional). */
function afterNewif(s: string, end: number): number {
  const at = skipTokenSpaces(s, end);
  return s.charCodeAt(at) === 92 ? controlEnd(s, at) : end;
}

/**
 * Skip the false branch of `\iffalse`, from `from` (just after it): the
 * index past its matching `\fi`, or past a matching `\else` (`orElse`), or
 * the text length when it is not closed (TeX then skips to the end).
 * Nested conditionals are counted, as TeX counts them in skipped text.
 */
function skipFalse(s: string, from: number): { end: number; orElse: boolean } {
  let depth = 0;
  for (let i = from; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c === 37) {
      i = lineEnd(s, i);
      continue;
    }
    if (c !== 92) continue;
    if (!isLetter(s.charCodeAt(i + 1))) {
      i++;
      continue;
    }
    const end = wordEnd(s, i + 1);
    const word = s.slice(i + 1, end);
    if (word === 'fi') {
      if (depth === 0) return { end, orElse: false };
      depth--;
    } else if (word === 'else' && depth === 0) {
      return { end, orElse: true };
    } else if (word === 'newif') {
      i = afterNewif(s, end) - 1;
      continue;
    } else if (isConditional(s, word, end)) {
      depth++;
    }
    i = end - 1;
  }
  return { end: s.length, orElse: false };
}

/** Remove `%` comments (to end of line) from LaTeX text; `\%` is kept. */
function stripComments(s: string): string {
  if (s.indexOf('%') < 0) return s;
  let out = '';
  let from = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c === 92) {
      i++;
    } else if (c === 37) {
      out += s.slice(from, i);
      while (i < s.length && s.charCodeAt(i) !== 10) i++;
      from = i;
    }
  }
  return out + s.slice(from);
}

/** True for `\` followed by letters only, or by one character that is not a letter. */
function isControlSequence(name: string): boolean {
  if (name.length < 2 || name.charCodeAt(0) !== 92) return false;
  if (!isLetter(name.charCodeAt(1))) return name.length === 2;
  return wordEnd(name, 1) === name.length;
}

// ---------------------------------------------------------------- definitions

/**
 * Returned by {@link readDefinition} for a body or default argument that is
 * never closed: TeX reads the rest of the file into it, so nothing after it
 * renders.
 */
const RUNAWAY = -2;

/**
 * Read one definition whose command word ends at `at` (`\newcommand` and
 * friends), record it in `defs`, and return the index after it. Returns -1
 * when the text is not a definition this reader understands; the name, when
 * one could be read, is then recorded as unrenderable. A body is read to its
 * closing brace however long it is, so a scan never reads into it again; one
 * longer than MAX_BODY is not kept, and its name renders nothing.
 */
function readDefinition(s: string, word: string, at: number, defs: Defs, global: boolean, latex: boolean): number {
  const g = global || word === 'gdef' || word === 'xdef';
  let i = at;
  if (word === 'newcommand' || word === 'renewcommand' || word === 'providecommand' || word === 'DeclareRobustCommand' || word === 'DeclareMathOperator') {
    let star = false;
    if (s.charCodeAt(i) === 42) {
      star = true;
      i++;
    }
    i = skipSpaces(s, i, true);
    // The name: {\name} or \name.
    let name: string;
    if (s.charCodeAt(i) === 123) {
      const close = groupEnd(s, i, 200);
      if (close < 0) return -1;
      name = s.slice(i + 1, close).trim();
      i = close + 1;
    } else if (s.charCodeAt(i) === 92) {
      const end = controlEnd(s, i);
      name = s.slice(i, end);
      i = end;
    } else {
      return -1;
    }
    if (name === '\\csname') return poisonCsname(s, i, defs);
    if (!isControlSequence(name)) return -1;
    i = skipSpaces(s, i, true);
    // \newcommand and \DeclareMathOperator of a name that is already
    // defined are errors in LaTeX and in KaTeX, which keep the old meaning:
    // the definition is read to its end, and its name renders nothing.
    const taken = (word === 'newcommand' || word === 'DeclareMathOperator') && isDefinedName(name, defs);

    if (word === 'DeclareMathOperator') {
      if (s.charCodeAt(i) !== 123) {
        defs.set(name, null, g);
        return -1;
      }
      const close = groupEnd(s, i, s.length);
      if (close < 0) {
        defs.set(name, null, g);
        return RUNAWAY;
      }
      const text = s.slice(i + 1, close);
      defs.set(name, taken || text.length > MAX_BODY ? null : { nargs: 0, body: `\\operatorname${star ? '*' : ''}{${text}}` }, g);
      return close + 1;
    }

    let nargs = 0;
    let optional: string | undefined;
    if (s.charCodeAt(i) === 91) {
      const close = bracketEnd(s, i, 10);
      const n = close > 0 ? Number(s.slice(i + 1, close).trim()) : NaN;
      if (!Number.isInteger(n) || n < 0 || n > 9) {
        defs.set(name, null, g);
        return -1;
      }
      nargs = n;
      i = skipSpaces(s, close + 1, true);
      if (s.charCodeAt(i) === 91) {
        const end = bracketEnd(s, i, s.length);
        if (end < 0) {
          defs.set(name, null, g);
          return RUNAWAY;
        }
        optional = s.slice(i + 1, end);
        i = skipSpaces(s, end + 1, true);
      }
    }
    if (s.charCodeAt(i) !== 123) {
      defs.set(name, null, g);
      return -1;
    }
    const close = groupEnd(s, i, s.length);
    if (close < 0) {
      defs.set(name, null, g);
      return RUNAWAY;
    }
    const body = latex ? stripComments(s.slice(i + 1, close)) : s.slice(i + 1, close);
    poisonDefinitions(body, 0, defs);
    if (taken || body.length > MAX_BODY || (optional?.length ?? 0) > MAX_BODY) {
      defs.set(name, null, g);
      return close + 1;
    }
    if (word === 'providecommand') {
      // \providecommand keeps a meaning that already exists. A built-in
      // meaning is unknowable here (MathJax is not loaded), so a name this
      // table does not hold could be either: it renders nothing.
      if (defs.get(name) === undefined) defs.set(name, null, g);
      return close + 1;
    }
    defs.set(name, { nargs, optional, body }, g);
    return close + 1;
  }

  if (word === 'def' || word === 'gdef') {
    i = skipTokenSpaces(s, i);
    if (s.charCodeAt(i) !== 92) return -1;
    const end = controlEnd(s, i);
    const name = s.slice(i, end);
    if (name === '\\csname') return poisonCsname(s, end, defs);
    // Spaces after a control word are not tokens; after a control symbol they are.
    i = isLetter(s.charCodeAt(i + 1)) ? skipTokenSpaces(s, end) : end;
    // Parameter text: only #1#2...#k is understood.
    let nargs = 0;
    while (s.charCodeAt(i) === 35 && s.charCodeAt(i + 1) === 49 + nargs) {
      nargs++;
      i += 2;
    }
    if (s.charCodeAt(i) !== 123) {
      defs.set(name, null, g);
      return -1;
    }
    const close = groupEnd(s, i, s.length);
    if (close < 0) {
      defs.set(name, null, g);
      return RUNAWAY;
    }
    const body = latex ? stripComments(s.slice(i + 1, close)) : s.slice(i + 1, close);
    poisonDefinitions(body, 0, defs);
    defs.set(name, body.length > MAX_BODY ? null : { nargs, body }, g);
    return close + 1;
  }

  // \let, \futurelet, \edef, \xdef: read to their end, but not modelled.
  // Mark the name so a formula that uses it renders nothing.
  if (word === 'let' || word === 'futurelet' || word === 'edef' || word === 'xdef') {
    i = skipTokenSpaces(s, i);
    if (s.charCodeAt(i) !== 92) return -1;
    const end = controlEnd(s, i);
    defs.set(s.slice(i, end), null, g);
    // \futurelet\cs leaves the two tokens it peeks at in place.
    if (word === 'futurelet') return end;
    i = isLetter(s.charCodeAt(i + 1)) ? skipTokenSpaces(s, end) : end;
    if (word === 'let') {
      // <name><optional =><one optional space><token>
      if (s.charCodeAt(i) === 61) i = skipTokenSpaces(s, i + 1);
      const c = s.charCodeAt(i);
      if (c === 92) return controlEnd(s, i);
      return i >= s.length || c === 123 || c === 125 || c === 37 || c === 10 ? -1 : i + 1;
    }
    while (s.charCodeAt(i) === 35 && s.charCodeAt(i + 1) >= 49 && s.charCodeAt(i + 1) <= 57) i += 2;
    if (s.charCodeAt(i) !== 123) return -1;
    const close = groupEnd(s, i, s.length);
    return close < 0 ? RUNAWAY : close + 1;
  }

  // Every other definer (environments, \RenewDocumentCommand, \mathchardef,
  // ...): not modelled, and its syntax not read. Mark the name, when there
  // is one, so a formula that uses it renders nothing.
  const name = definedName(s, i);
  if (name) {
    defs.set(name, null, g);
  } else {
    i = skipTokenSpaces(s, i);
    if (s.charCodeAt(i) === 123) {
      // An environment: `\begin{name}`, and the command `\name` LaTeX
      // defines with it (`\pmatrix{...}` is a command in MathJax too).
      const close = groupEnd(s, i, 200);
      if (close > 0) {
        const env = s.slice(i + 1, close).trim();
        defs.set(envKey(env), null, g);
        defs.set(`\\${env}`, null, g);
      }
    }
  }
  return -1;
}

/**
 * True for a name already defined: by the document (or, in Markdown, the
 * settings), as a built-in the renderer knows, or as a control symbol
 * (`\\,`, `\\!`), which LaTeX defines nearly all of.
 */
function isDefinedName(name: string, defs: Defs): boolean {
  if (defs.get(name) !== undefined) return true;
  return !isLetter(name.charCodeAt(1)) || MATHJAX_COMMANDS.has(name.slice(1));
}

/** The table key for environment `env`: never a control sequence, so it cannot clash with one. */
function envKey(env: string): string {
  return `\\begin{${env}}`;
}

/**
 * `\csname name\endcsname` after a definer, from `at` (after `\csname`):
 * whether `\expandafter` made it define `\name` or it defines `\csname`
 * itself is not followed here, so both render nothing. Always -1.
 */
function poisonCsname(s: string, at: number, defs: Defs): number {
  defs.set('\\csname', null, true);
  const close = findIn(s, '\\endcsname', at, at + 200);
  if (close > 0) defs.set(`\\${s.slice(at, close).trim()}`, null, true);
  return -1;
}

/**
 * The name a definer at `at` (just after its command word) would define, or
 * undefined: `\name`, `{\name}`, or `\name` from `\csname name\endcsname`.
 */
function definedName(s: string, at: number): string | undefined {
  let i = skipTokenSpaces(s, at);
  if (s.charCodeAt(i) === 42) i = skipTokenSpaces(s, i + 1);
  if (s.charCodeAt(i) === 123) i = skipTokenSpaces(s, i + 1);
  if (s.charCodeAt(i) !== 92) return undefined;
  const end = controlEnd(s, i);
  if (s.slice(i, end) !== '\\csname') return s.slice(i, end);
  const close = findIn(s, '\\endcsname', end, end + 200);
  return close > 0 ? `\\${s.slice(end, close).trim()}` : undefined;
}

/**
 * Mark as unrenderable every name that a definer in `s[from, ...)` would
 * define. Used when a definition could not be read: what follows it is not
 * known to run (KaTeX stops at the error), nor known not to.
 */
function poisonDefinitions(s: string, from: number, defs: Defs): void {
  for (let i = from; i < s.length; i++) {
    if (s.charCodeAt(i) !== 92) continue;
    if (!isLetter(s.charCodeAt(i + 1))) {
      i++;
      continue;
    }
    const end = wordEnd(s, i + 1);
    if (isDefiner(s.slice(i + 1, end))) {
      const name = definedName(s, end);
      if (name) defs.set(name, null, true);
    }
    i = end - 1;
  }
}

/**
 * Take every definition out of a formula body, recording each in `table`.
 * Returns the body without them, or undefined when the formula must not
 * render: a definition in it is not modelled, or could not be read (then
 * every name a later definer in it would define is marked unrenderable).
 */
function takeDefinitions(tex: string, scopes: Scopes, latex: boolean): string | undefined {
  if (tex.indexOf('\\') < 0) return tex;
  const out = new TexBuilder();
  let from = 0;
  // Set by a definition that is read but not modelled: the formula renders
  // nothing, but later definitions in it are still recorded.
  let dead = false;
  // Groups open inside the formula. A definition in one is local to it,
  // which one pass of expansion cannot follow: its name renders nothing.
  let depth = 0;
  // After a conditional, whether a definition runs is not known. Nor in
  // Markdown after other math: KaTeX stops at the first error, so it reaches
  // a definition only if what came before it rendered.
  let conditional = false;
  let unsure = false;
  const defs: Defs = {
    get: (name) => scopes.get(name),
    set: (name, macro, global) => {
      if (conditional || unsure) scopes.set(name, null, true);
      else scopes.set(name, depth > 0 && !global ? null : macro, global);
    }
  };
  for (let i = 0; i < tex.length; i++) {
    const c = tex.charCodeAt(i);
    if (c === 123) depth++;
    else if (c === 125) depth--;
    if (c !== 92) continue;
    if (!isLetter(tex.charCodeAt(i + 1))) {
      i++;
      continue;
    }
    const end = wordEnd(tex, i + 1);
    const word = tex.slice(i + 1, end);
    if (word === 'begin' || word === 'left' || word === 'begingroup' || word === 'bgroup') depth++;
    else if (word === 'end' || word === 'right' || word === 'endgroup' || word === 'egroup') depth--;
    else if (isConditional(tex, word, end)) conditional = dead = true;
    if (isDefiner(word)) {
      // While nothing is unsure, what is taken so far holds only braces: it
      // is what came before the earlier definitions, each checked here.
      if (!latex && !unsure) unsure = !onlyBraces(tex.slice(from, i));
      const after = readDefinition(tex, word, end, defs, globalBefore(tex, i), latex);
      if (after < 0) {
        poisonDefinitions(tex, end, defs);
        return undefined;
      }
      if (!MODELLED.has(word)) dead = true;
      out.join(tex.slice(from, i));
      from = after;
      i = after - 1;
    } else {
      i = end - 1;
    }
  }
  if (dead) return undefined;
  return out.end(tex.slice(from), true);
}

/** True when `s` holds nothing but spaces, line ends and braces. */
function onlyBraces(s: string): boolean {
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (!isSpace(c) && c !== 10 && c !== 123 && c !== 125) {
      expansionWork.chars += i + 1;
      return false;
    }
  }
  expansionWork.chars += s.length;
  return true;
}

/**
 * TeX built piece by piece, which knows how it ends without looking back
 * over itself. Joining every piece by walking back over the text built so
 * far took time quadratic in the length of a long run of letters with many
 * seams in it.
 */
class TexBuilder {
  text = '';
  /** Letters at the end of `text`. */
  private letters = 0;
  /** Backslashes in a row before those letters, or at the end of `text` when there are none. */
  private slashes = 0;

  /**
   * Add `piece`, with a space before it when its first letter would
   * otherwise extend a control word that ends `text`. TeX reads a body as
   * tokens, so `\to` followed by `p` stays `\to p`; pasting text must keep
   * that. A space after a control word is swallowed by TeX, so it changes
   * nothing else.
   */
  join(piece: string): void {
    if (isLetter(piece.charCodeAt(0)) && this.endsInControlWord()) this.add(' ');
    this.add(piece);
  }

  /** {@link endsInControlWord} of `text`, without looking back over it. */
  endsInControlWord(): boolean {
    // An odd number of backslashes before letters is a control word.
    return this.letters > 0 && this.slashes % 2 === 1;
  }

  /** Append the last piece, whose letters no later seam reads. */
  end(piece: string, seam: boolean): string {
    if (seam && isLetter(piece.charCodeAt(0)) && this.endsInControlWord()) this.text += ' ';
    expansionWork.chars += piece.length;
    return (this.text += piece);
  }

  /** Add `piece` as it is. */
  add(piece: string): void {
    this.text += piece;
    expansionWork.chars += piece.length;
    for (let k = 0; k < piece.length; k++) {
      const c = piece.charCodeAt(k);
      if (isLetter(c)) {
        this.letters++;
      } else if (c === 92) {
        this.slashes = this.letters > 0 ? 1 : this.slashes + 1;
        this.letters = 0;
      } else {
        this.slashes = 0;
        this.letters = 0;
      }
    }
  }
}

/**
 * Substitute arguments into a macro body: `#n` becomes argument n, `##`
 * becomes `#`. `\#` is a character, not a parameter. Every seam between an
 * argument and what is around it is joined as {@link TexBuilder.join} joins.
 *
 * Undefined when the result would be longer than `max`, which the caller
 * refuses: building stops there. A body of 500 `#1` and an argument of
 * 2,900 letters would otherwise build 1.45 million characters, and walking
 * back over the run of letters at every seam made that take more than a
 * second, for one formula.
 */
function substitute(body: string, args: string[], max: number): string | undefined {
  if (body.indexOf('#') < 0) return body.length > max ? undefined : body;
  const out = new TexBuilder();
  // True while the end of `out` is the end of an argument (or of an empty one).
  let seam = false;
  for (let i = 0; i < body.length; i++) {
    const c = body.charCodeAt(i);
    const d = body.charCodeAt(i + 1);
    let piece: string;
    let arg = false;
    if (c === 92) {
      piece = body.slice(i, i + 2);
      i++;
    } else if (c === 35 && d >= 49 && d <= 57) {
      piece = args[d - 49] ?? '';
      arg = true;
      i++;
    } else if (c === 35 && d === 35) {
      piece = '#';
      i++;
    } else {
      piece = body[i];
    }
    if (seam || arg) out.join(piece);
    else out.add(piece);
    if (out.text.length > max) return undefined;
    seam = arg || (seam && piece === '');
  }
  return out.text;
}

/**
 * Expand the document's macros in `tex`, drop `\label{...}`, and refuse
 * anything that would change renderer state. Undefined when the formula must
 * not render.
 */
function expand(tex: string, scopes: Scopes, budget: Budget): string | undefined {
  if (scopes.isBroken()) return undefined;
  // The text the scan has passed, which is final, is moved out of `out` into
  // `done`, so dropping a label or expanding a macro rebuilds only what
  // follows: rebuilding the whole formula for each of a macro's hundred
  // labels took most of a second.
  const done = new TexBuilder();
  let out = tex;
  let expansions = 0;
  let i = 0;
  while (i < out.length) {
    if (out.charCodeAt(i) !== 92) {
      i++;
      continue;
    }
    const letter = isLetter(out.charCodeAt(i + 1));
    const end = letter ? wordEnd(out, i + 1) : i + 2;
    const name = out.slice(i, end);
    const macro = scopes.get(name);
    if (macro === null) return undefined;
    if (macro?.bracket) {
      if (out.charCodeAt(skipSpaces(out, end, true)) === 91) return undefined;
      i = end;
      continue;
    }
    if (macro) {
      if (++expansions > MAX_EXPANSIONS || --budget.expansions < 0) return undefined;
      const args: string[] = [];
      let k = end;
      let first = 0;
      if (macro.optional !== undefined && macro.nargs > 0) {
        const at = skipSpaces(out, k, true);
        if (out.charCodeAt(at) === 91) {
          const close = bracketEnd(out, at, MAX_TEX);
          if (close < 0) return undefined;
          args.push(out.slice(at + 1, close));
          k = close + 1;
        } else {
          args.push(macro.optional);
        }
        first = 1;
      }
      for (let n = first; n < macro.nargs; n++) {
        k = skipSpaces(out, k, true);
        if (k >= out.length) return undefined;
        const c = out.charCodeAt(k);
        if (c === 123) {
          const close = groupEnd(out, k, MAX_TEX);
          if (close < 0) return undefined;
          args.push(out.slice(k + 1, close));
          k = close + 1;
        } else if (c === 92) {
          const e = isLetter(out.charCodeAt(k + 1)) ? wordEnd(out, k + 1) : k + 2;
          args.push(out.slice(k, e));
          k = e;
        } else if (c === 125) {
          return undefined;
        } else {
          args.push(out[k]);
          k++;
        }
      }
      // Longer than the room the formula has left under MAX_TEX: refused.
      let body = substitute(macro.body, args, MAX_TEX - done.text.length - i - (out.length - k));
      if (body === undefined) return undefined;
      done.add(out.slice(0, i));
      // Keep control words from gluing at either seam: `\le\q` with \q = q
      // must not become `\leq`, and a body ending in `\rVert` must not run
      // into a following letter. A space after a control word is swallowed
      // by TeX, so adding one changes nothing else.
      if (isLetter(body.charCodeAt(0)) && done.endsInControlWord()) body = ' ' + body;
      if (isLetter(out.charCodeAt(k)) && endsInControlWord(body, body.length)) body += ' ';
      if (done.text.length + body.length + (out.length - k) > MAX_TEX) return undefined;
      out = body + out.slice(k);
      i = 0;
      expansionWork.chars += out.length;
      continue; // rescan the expansion
    }
    if (letter) {
      const word = name.slice(1);
      if (word === 'begin') {
        // An environment the document defined renders nothing.
        const at = skipSpaces(out, end, true);
        const close = out.charCodeAt(at) === 123 ? groupEnd(out, at, 200) : -1;
        if (close > 0 && scopes.get(envKey(out.slice(at + 1, close).trim())) === null) return undefined;
      }
      if (word === 'label') {
        const at = skipSpaces(out, end, true);
        if (out.charCodeAt(at) !== 123) return undefined;
        const close = groupEnd(out, at, 200);
        if (close < 0) return undefined;
        expansionWork.chars += close + 1 - i;
        // Joined as TexBuilder.join joins: the text after the label must
        // not run into a control word before it.
        done.add(out.slice(0, i));
        out = out.slice(close + 1);
        i = 0;
        if (isLetter(out.charCodeAt(0)) && done.endsInControlWord()) done.add(' ');
        continue;
      }
      if (DENIED.has(word) || isDefiner(word)) return undefined;
    }
    i = end;
  }
  const text = done.end(out, false);
  return text.trim().length > 0 && text.length <= MAX_TEX ? text : undefined;
}

// ---------------------------------------------------------------- scanning

/** A region found by a scanner, before expansion. */
interface RawRegion {
  start: number;
  end: number;
  display: boolean;
  /** Source TeX, comments already dropped. */
  tex: string;
}

/** Called for every region in document order; false stops the scan. */
type Emit = (r: RawRegion) => boolean;

/** Line and column of offsets in the joined document text. */
class Lines {
  constructor(private readonly starts: number[]) {}

  /** [line, column] of offset `at`. */
  locate(at: number): [number, number] {
    let lo = 0;
    let hi = this.starts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (this.starts[mid] <= at) lo = mid;
      else hi = mid - 1;
    }
    return [lo, at - this.starts[lo]];
  }

  lineStart(line: number): number {
    return this.starts[Math.min(line, this.starts.length - 1)];
  }
}

/** Join lines `0..upTo` of the document, or undefined when it is too large. */
function joinLines(src: LineSource, upTo: number): { text: string; lines: Lines } | undefined {
  const last = Math.min(src.lineCount - 1, upTo);
  const parts: string[] = [];
  const starts: number[] = [];
  let length = 0;
  for (let line = 0; line <= last; line++) {
    const text = src.lineAt(line).text;
    starts.push(length);
    length += text.length + 1;
    if (length > MAX_DOC_CHARS) return undefined;
    parts.push(text);
  }
  return { text: parts.join('\n'), lines: new Lines(starts) };
}

/** True when the line starting at `i` is blank. */
function blankLineAt(s: string, i: number): boolean {
  while (i < s.length) {
    const c = s.charCodeAt(i);
    if (c === 10) return true;
    if (!isSpace(c)) return false;
    i++;
  }
  return true;
}

/** Index of the start of the next blank line after `i` (a paragraph break), or the text length. */
function paragraphEnd(s: string, i: number): number {
  for (let k = s.indexOf('\n', i); k >= 0; k = s.indexOf('\n', k + 1)) {
    if (blankLineAt(s, k + 1)) return k + 1;
  }
  return s.length;
}

/** Index of the end of the line containing `i` (the `\n`, or the text length). */
function lineEnd(s: string, i: number): number {
  const e = s.indexOf('\n', i);
  return e < 0 ? s.length : e;
}

/**
 * The LaTeX scanner. Walks the text once, in order: comments and verbatim are
 * skipped, groups are followed, definitions outside math go into `scopes`,
 * math regions go to `emit`. Stops once `stopAt` is passed.
 */
function scanLatex(s: string, scopes: Scopes, stopAt: number, emit: Emit): void {
  let i = 0;
  const n = s.length;
  // End of the line holding the last inline-verbatim command. Positions only
  // grow, so it is recomputed only once the scan has passed it.
  let eol = -1;
  // True when a `{` here may open an argument: after a control sequence,
  // `}`, `]` or `*`, with only spaces, one line end or comments between.
  let arg = false;
  while (i < n && i <= stopAt) {
    const c = s.charCodeAt(i);
    if (c === 37) {
      // Comment to end of line.
      i = lineEnd(s, i);
      continue;
    }
    if (isSpace(c) || c === 10) {
      if (c === 10 && blankLineAt(s, i + 1)) arg = false;
      i++;
      continue;
    }
    if (c === 123) {
      if (!scopes.push(arg ? ARG : PLAIN)) return;
      arg = false;
      i++;
      continue;
    }
    if (c === 125) {
      scopes.pop(PLAIN, ARG);
      arg = true;
      i++;
      continue;
    }
    if (c === 36) {
      const display = s.charCodeAt(i + 1) === 36;
      const r = scanLatexMath(s, i, display ? i + 2 : i + 1, display ? '$$' : '$');
      if (r && !emit(r)) return;
      // After a malformed region the pairing of later dollars is unknown, so
      // the rest of the paragraph renders nothing.
      i = r ? r.end : paragraphEnd(s, i);
      arg = false;
      continue;
    }
    if (c !== 92) {
      arg = c === 93 || (c === 42 && arg);
      i++;
      continue;
    }
    arg = true;
    const d = s.charCodeAt(i + 1);
    if (!isLetter(d)) {
      if (d === 40 || d === 91) {
        const r = scanLatexMath(s, i, i + 2, d === 40 ? '\\)' : '\\]');
        if (r && !emit(r)) return;
        i = r ? r.end : paragraphEnd(s, i);
        arg = false;
        continue;
      }
      i += 2; // \$ \% \\ \{ ...
      continue;
    }
    const end = wordEnd(s, i + 1);
    const word = s.slice(i + 1, end);
    if (word === 'begin' || word === 'end') {
      const open = skipSpaces(s, end, false);
      if (s.charCodeAt(open) !== 123) {
        i = end;
        continue;
      }
      const close = groupEnd(s, open, 40);
      if (close < 0) {
        i = end;
        continue;
      }
      const env = s.slice(open + 1, close);
      const start = i;
      i = close + 1;
      // `document` opens no group: LaTeX ends the one \begin opened.
      if (word === 'end') {
        if (env !== 'document') scopes.pop(ENV);
        continue;
      }
      if (VERBATIM_ENVS.has(env)) {
        const stop = s.indexOf(`\\end{${env}}`, close + 1);
        i = stop < 0 ? n : stop + env.length + 6;
        arg = false;
        continue;
      }
      if (MATH_ENVS.has(env) || BARE_MATH_ENVS.has(env)) {
        const r = scanLatexMath(s, start, close + 1, env);
        if (r && !emit(r)) return;
        i = r ? r.end : paragraphEnd(s, start);
        arg = false;
        continue;
      }
      if (env !== 'document' && !scopes.push(ENV)) return;
      continue;
    }
    if (word === 'iffalse') {
      const skip = skipFalse(s, end);
      // The \else branch runs; it is still a conditional until its \fi.
      if (skip.orElse) scopes.cond++;
      i = skip.end;
      continue;
    }
    if (word === 'fi') {
      if (scopes.cond > 0) scopes.cond--;
      i = end;
      continue;
    }
    if (word === 'newif') {
      i = afterNewif(s, end);
      continue;
    }
    if (isConditional(s, word, end)) {
      scopes.cond++;
      i = end;
      continue;
    }
    if (word === 'usepackage' || word === 'RequirePackage') {
      i = readPackages(s, end, scopes);
      continue;
    }
    if (INPUT_COMMANDS.has(word)) {
      // A class is a package: one known leaves the built-ins as they are.
      if (word === 'documentclass' || word === 'LoadClass') i = readPackages(s, end, scopes);
      else {
        scopes.unseen = true;
        i = end;
      }
      continue;
    }
    if (word === 'begingroup' || word === 'bgroup') {
      if (!scopes.push(word === 'bgroup' ? PLAIN : SEMI)) return;
      arg = false;
      i = end;
      continue;
    }
    if (word === 'endgroup' || word === 'egroup') {
      scopes.pop(word === 'egroup' ? PLAIN : SEMI);
      i = end;
      continue;
    }
    if (word === 'verb' || word === 'lstinline' || word === 'mintinline' || word === 'url' || word === 'path') {
      // Inline verbatim: `\verb|...|`, `\lstinline{...}`, `\mintinline{lang}{...}`,
      // `\url{...}` (whose `%` and `$` are literal), skipped to the closing
      // delimiter on the same line. When there is none, what follows cannot
      // be read, so the rest of the paragraph renders nothing.
      let k = end;
      if (s.charCodeAt(k) === 42) k++;
      if (k > eol) eol = lineEnd(s, k);
      if (word === 'mintinline' && s.charCodeAt(k) === 123) {
        const close = findIn(s, '}', k, eol);
        if (close < 0) {
          i = paragraphEnd(s, k);
          continue;
        }
        k = close + 1;
      }
      const open = s.charCodeAt(k);
      if (k >= eol || isLetter(open) || isSpace(open)) {
        // `\url` written as a word, or `\verb` at the end of a line.
        i = end;
        continue;
      }
      const stop = findIn(s, open === 123 ? '}' : s[k], k + 1, eol);
      i = stop < 0 ? paragraphEnd(s, k) : stop + 1;
      continue;
    }
    if (isDefiner(word)) {
      const after = readDefinition(s, word, end, scopes, globalBefore(s, i), true);
      if (after === RUNAWAY) return;
      if (after >= 0) arg = false;
      i = after < 0 ? end : after;
      continue;
    }
    i = end;
  }
}

/**
 * `\usepackage[options]{a,b,...}` from `at` (after the command word): apply
 * what a package known to change built-ins changes, and return the index
 * after the list.
 */
function readPackages(s: string, at: number, scopes: Scopes): number {
  let i = skipTokenSpaces(s, at);
  if (s.charCodeAt(i) === 91) {
    const close = bracketEnd(s, i, 500);
    if (close < 0) return at;
    i = skipTokenSpaces(s, close + 1);
  }
  if (s.charCodeAt(i) !== 123) return at;
  const close = groupEnd(s, i, 500);
  if (close < 0) return at;
  for (const name of stripComments(s.slice(i + 1, close)).split(',')) {
    if (!KNOWN_PACKAGES.has(name.trim())) scopes.unseen = true;
    if (name.trim() !== 'physics') continue;
    for (const cs of PHYSICS_CHANGED) scopes.set(cs, null, true);
    for (const cs of PHYSICS_POWERS) scopes.set(cs, { nargs: 0, body: '', bracket: true }, true);
  }
  return close + 1;
}

/**
 * Scan one LaTeX math region whose opener starts at `start` and whose body
 * starts at `from`. `closer` is `$`, `$$`, `\)`, `\]`, or an environment name.
 * Undefined when the region is not well formed: it then renders nothing.
 */
function scanLatexMath(s: string, start: number, from: number, closer: string): RawRegion | undefined {
  const isEnv = closer !== '$' && closer !== '$$' && closer !== '\\)' && closer !== '\\]';
  let depth = 0;
  let lines = 0;
  let body = '';
  let seg = from;
  for (let i = from; i < s.length; i++) {
    if (i - from > MAX_REGION_CHARS) return undefined;
    const c = s.charCodeAt(i);
    if (c === 10) {
      // A paragraph break ends math with an error in TeX: not a region.
      if (++lines > MAX_REGION_LINES || blankLineAt(s, i + 1)) return undefined;
    } else if (c === 37) {
      body += s.slice(seg, i);
      while (i < s.length && s.charCodeAt(i) !== 10 && i - from <= MAX_REGION_CHARS) i++;
      seg = i;
      i--;
    } else if (c === 123) {
      depth++;
    } else if (c === 125) {
      if (--depth < 0) return undefined;
    } else if (c === 36) {
      if (depth > 0) continue; // `\text{... $x$ ...}`
      if (closer === '$' || closer === '$$') {
        if (closer === '$$' && s.charCodeAt(i + 1) !== 36) return undefined;
        body += s.slice(seg, i);
        const end = i + closer.length;
        return body.trim() ? { start, end, display: closer === '$$', tex: body } : undefined;
      }
      return undefined;
    } else if (c === 92) {
      const d = s.charCodeAt(i + 1);
      if (!isLetter(d)) {
        if (depth === 0 && ((closer === '\\)' && d === 41) || (closer === '\\]' && d === 93))) {
          body += s.slice(seg, i);
          return body.trim() ? { start, end: i + 2, display: closer === '\\]', tex: body } : undefined;
        }
        i++;
        continue;
      }
      const end = wordEnd(s, i + 1);
      if (isEnv && s.slice(i + 1, end) === 'end') {
        const open = skipSpaces(s, end, false);
        const close = s.charCodeAt(open) === 123 ? groupEnd(s, open, 40) : -1;
        if (close > 0 && s.slice(open + 1, close) === closer) {
          if (depth !== 0) return undefined;
          body += s.slice(seg, i);
          const tex = BARE_MATH_ENVS.has(closer) ? body : `\\begin{${closer}}${body}\\end{${closer}}`;
          return body.trim() ? { start, end: close + 1, display: closer !== 'math', tex } : undefined;
        }
      }
      i = end - 1;
    }
  }
  return undefined;
}

/** Leading spaces of the line starting at `i` (a tab counts 4), capped at 8. */
function indentAt(s: string, i: number): number {
  let n = 0;
  while (i < s.length && n < 8) {
    const c = s.charCodeAt(i);
    if (c === 32) n++;
    else if (c === 9) n += 4;
    else break;
    i++;
  }
  return n;
}

/** Fence marker at `i` (after indentation): its character and run length, or undefined. */
function fenceAt(s: string, i: number): { ch: number; len: number } | undefined {
  const ch = s.charCodeAt(i);
  if (ch !== 96 && ch !== 126) return undefined;
  let len = 0;
  while (s.charCodeAt(i + len) === ch) len++;
  return len >= 3 ? { ch, len } : undefined;
}

/** True when a line starting at `i` opens a new block that ends an inline paragraph. */
function startsBlock(s: string, i: number): boolean {
  const c = s.charCodeAt(i);
  const d = s.charCodeAt(i + 1);
  if (c === 35 || c === 62) return true; // # heading, > quote
  if ((c === 45 || c === 42 || c === 43) && (d === 32 || d === 9)) return true; // list item
  if (c === 36 && d === 36) return true; // $$ block
  if (s.startsWith('<!--', i)) return true; // HTML comment block
  return fenceAt(s, i) !== undefined;
}

/** Count of `$$` in `s[from, to)`, stopping at 2. */
function countDoubleDollars(s: string, from: number, to: number): { count: number; first: number } {
  const first = findIn(s, '$$', from, to);
  if (first < 0) return { count: 0, first };
  return { count: findIn(s, '$$', first + 2, to) < 0 ? 1 : 2, first };
}

/**
 * The Markdown scanner. Mirrors the delimiter rules of the markdown-it KaTeX
 * plugin VS Code uses (`$`, `$$`, ```` ```math ````, and, in notebooks,
 * bare `\begin{...}` blocks); `\[...\]` and `\(...\)` are not math there, so
 * they are not math here. Fenced and indented code, code spans and HTML
 * comments are skipped.
 */
function scanMarkdown(s: string, notebook: boolean, stopAt: number, emit: Emit): void {
  let i = 0;
  const n = s.length;
  let prevBlank = true;
  while (i < n && i <= stopAt) {
    const eol = lineEnd(s, i);
    if (blankLineAt(s, i)) {
      prevBlank = true;
      i = eol + 1;
      continue;
    }
    const indent = indentAt(s, i);
    let p = i;
    while (p < eol && isSpace(s.charCodeAt(p))) p++;

    // Indented code: four spaces after a blank line. A list continuation is
    // also indented, so this can hide real math; it never shows false math.
    if (indent >= 4 && prevBlank) {
      i = eol + 1;
      continue;
    }

    // An HTML comment block runs to the line that holds `-->`.
    if (indent < 4 && s.startsWith('<!--', p)) {
      const close = s.indexOf('-->', p + 4);
      i = close < 0 ? n : lineEnd(s, close) + 1;
      prevBlank = true;
      continue;
    }

    const fence = indent < 4 ? fenceAt(s, p) : undefined;
    if (fence) {
      const info = s.slice(p + fence.len, eol).trim().toLowerCase();
      // Closing fence: same character, at least as long, nothing after.
      let k = eol + 1;
      let close = -1;
      let lines = 0;
      while (k < n) {
        const e = lineEnd(s, k);
        let q = k;
        while (q < e && isSpace(s.charCodeAt(q))) q++;
        const f = fenceAt(s, q);
        if (f && f.ch === fence.ch && f.len >= fence.len && s.slice(q + f.len, e).trim() === '') {
          close = k;
          break;
        }
        lines++;
        k = e + 1;
      }
      const after = close < 0 ? n : lineEnd(s, close) + 1;
      const space = info.indexOf(' ');
      const word = space < 0 ? info : info.slice(0, space);
      if (word === 'math' && close >= 0 && lines <= MAX_REGION_LINES) {
        const tex = s.slice(eol + 1, close);
        if (tex.trim() && tex.length <= MAX_REGION_CHARS && !emit({ start: i, end: after - 1, display: true, tex })) return;
      }
      i = after;
      prevBlank = true;
      continue;
    }

    // $$ block at the start of a line (the plugin's `blockMath`).
    if (indent < 4 && s.charCodeAt(p) === 36 && s.charCodeAt(p + 1) === 36) {
      const { count, first } = countDoubleDollars(s, p + 2, eol);
      if (count < 2) {
        // One `$$` at the very end of the line: `$$x$$`, a block of one line.
        if (count === 1 && first === eol - 2) {
          const tex = s.slice(p + 2, first);
          if (tex.trim() && tex.length <= MAX_REGION_CHARS && !emit({ start: p, end: eol, display: true, tex })) return;
          i = eol + 1;
          prevBlank = false;
          continue;
        }
        // Otherwise the block runs to the first later line holding `$$`,
        // or to the end of the document. Only a clean close renders: the
        // closing line ends in `$$`, nothing else on the first line
        // carried one, and the region is within bounds.
        let k = eol + 1;
        let lines = 0;
        let end = -1;
        let closeLine = -1;
        while (k < n) {
          const e = lineEnd(s, k);
          const at = findIn(s, '$$', k, e);
          if (at >= 0) {
            let last = e;
            while (last > k && isSpace(s.charCodeAt(last - 1))) last--;
            closeLine = e;
            end = at === last - 2 && findIn(s, '$$', at + 2, e) < 0 ? at : -1;
            break;
          }
          lines++;
          k = e + 1;
        }
        if (closeLine < 0) return; // the rest of the document is math
        const tex = end >= 0 ? s.slice(p + 2, end) : '';
        if (count === 0 && end >= 0 && tex.trim() && tex.length <= MAX_REGION_CHARS && lines <= MAX_REGION_LINES) {
          if (!emit({ start: p, end: end + 2, display: true, tex })) return;
        }
        i = closeLine + 1;
        prevBlank = false;
        continue;
      }
      // Two or more `$$` on the line: inline, handled with the paragraph.
    }

    // Bare \begin{...} block after a blank line, notebooks only.
    if (notebook && prevBlank && indent < 4 && s.startsWith('\\begin', p) && s.charCodeAt(p + 6) === 123) {
      const close = groupEnd(s, p + 6, 40);
      if (close > 0) {
        const env = s.slice(p + 7, close);
        const stop = findIn(s, `\\end{${env}}`, close, p + MAX_REGION_CHARS);
        if (stop > 0) {
          const end = stop + env.length + 6;
          if (!emit({ start: p, end, display: true, tex: s.slice(p, end) })) return;
          i = lineEnd(s, end) + 1;
          prevBlank = false;
          continue;
        }
      }
    }

    // A paragraph: this line and the following non-blank lines that do not
    // start a block of their own. An ATX heading is a block of one line.
    let paraEnd = eol;
    while (s.charCodeAt(p) !== 35 && paraEnd + 1 < n && !blankLineAt(s, paraEnd + 1)) {
      const next = paraEnd + 1;
      let q = next;
      while (q < n && isSpace(s.charCodeAt(q))) q++;
      if (startsBlock(s, q)) break;
      paraEnd = lineEnd(s, next);
    }
    if (!scanInline(s, p, paraEnd, emit)) return;
    prevBlank = false;
    i = paraEnd + 1;
  }
}

/**
 * The backtick runs of one paragraph, by length, so that finding the run
 * that closes a code span is a pointer step rather than a search to the end
 * of the paragraph (which, with runs of many different lengths, made one
 * paragraph quadratic).
 */
class BacktickRuns {
  private readonly runs = new Map<number, number[]>();
  private readonly next = new Map<number, number>();

  constructor(s: string, from: number, to: number) {
    for (let i = from; i < to; i++) {
      if (s.charCodeAt(i) !== 96) continue;
      let len = 1;
      while (i + len < to && s.charCodeAt(i + len) === 96) len++;
      let list = this.runs.get(len);
      if (!list) this.runs.set(len, (list = []));
      list.push(i);
      i += len - 1;
    }
  }

  /** Start of the first run of exactly `len` backticks at or after `from`, or -1. */
  closing(len: number, from: number): number {
    const list = this.runs.get(len);
    if (!list) return -1;
    let k = this.next.get(len) ?? 0;
    while (k < list.length && list[k] < from) k++;
    this.next.set(len, k);
    return k < list.length ? list[k] : -1;
  }
}

/**
 * A bounded `indexOf` over one paragraph that keeps its last answer for each
 * needle. Searches start ever later, so a start inside a range already
 * searched is answered at once, and the scans stay linear in the paragraph.
 */
class Finder {
  private readonly memo = new Map<string, [number, number]>();

  constructor(
    private readonly s: string,
    private readonly to: number
  ) {}

  find(needle: string, from: number): number {
    const m = this.memo.get(needle);
    if (m && from >= m[0] && (m[1] < 0 || from <= m[1])) return m[1];
    const at = findIn(this.s, needle, from, this.to);
    this.memo.set(needle, [from, at]);
    return at;
  }
}

function skipWhite(s: string, i: number, to: number): number {
  while (i < to && (isSpace(s.charCodeAt(i)) || s.charCodeAt(i) === 10)) i++;
  return i;
}

function isTagNameChar(c: number): boolean {
  return isLetter(c) || (c >= 48 && c <= 57) || c === 45;
}

function isAttrChar(c: number): boolean {
  return isTagNameChar(c) || c === 95 || c === 58 || c === 46;
}

/** A character of an unquoted attribute value: not `"'=<>` or a backtick, and above space. */
function isUnquotedChar(c: number): boolean {
  return c > 32 && c !== 34 && c !== 39 && c !== 61 && c !== 60 && c !== 62 && c !== 96;
}

/**
 * Index of the `>` ending the HTML markdown-it's `html_inline` rule reads at
 * `i` (a `<`): an opening tag with its attributes, a closing tag, a
 * processing instruction, a declaration or CDATA. -1 when none is there.
 * (Comments are read before this.) The grammar is markdown-it's, walked one
 * character at a time.
 */
function htmlTagEnd(s: string, i: number, to: number, f: Finder): number {
  let k = i + 1;
  const c = s.charCodeAt(k);
  if (c === 47) {
    k++;
    if (!isLetter(s.charCodeAt(k))) return -1;
    while (k < to && isTagNameChar(s.charCodeAt(k))) k++;
    k = skipWhite(s, k, to);
    return k < to && s.charCodeAt(k) === 62 ? k : -1;
  }
  if (c === 63) {
    const at = f.find('?>', k + 1);
    return at < 0 ? -1 : at + 1;
  }
  if (c === 33) {
    if (s.startsWith('[CDATA[', k + 1)) {
      const at = f.find(']]>', k + 8);
      return at < 0 ? -1 : at + 2;
    }
    return isLetter(s.charCodeAt(k + 1)) ? f.find('>', k) : -1;
  }
  if (!isLetter(c)) return -1;
  while (k < to && isTagNameChar(s.charCodeAt(k))) k++;
  for (;;) {
    const before = k;
    k = skipWhite(s, k, to);
    if (k >= to) return -1;
    const d = s.charCodeAt(k);
    if (d === 62) return k;
    if (d === 47) return s.charCodeAt(k + 1) === 62 && k + 1 < to ? k + 1 : -1;
    // An attribute: after white space, a name, and maybe `= value`.
    if (k === before || !(isLetter(d) || d === 95 || d === 58)) return -1;
    while (k < to && isAttrChar(s.charCodeAt(k))) k++;
    const name = k;
    k = skipWhite(s, k, to);
    if (s.charCodeAt(k) !== 61) {
      k = name;
      continue;
    }
    k = skipWhite(s, k + 1, to);
    const q = s.charCodeAt(k);
    if (q === 34 || q === 39) {
      const at = f.find(q === 34 ? '"' : "'", k + 1);
      if (at < 0) return -1;
      k = at + 1;
    } else {
      const start = k;
      while (k < to && isUnquotedChar(s.charCodeAt(k))) k++;
      if (k === start) return -1;
    }
  }
}

/** Index of the `>` ending an autolink at `i` (`<scheme:...>` or `<user@host>`), or -1. */
function autolinkEnd(s: string, i: number, to: number): number {
  let k = i + 1;
  let at = false;
  while (k < to) {
    const c = s.charCodeAt(k);
    if (c === 62) break;
    if (c <= 32 || c === 60) return -1;
    if (c === 64) at = true;
    k++;
  }
  if (k >= to) return -1;
  if (at) return k;
  // A scheme: a letter, 1 to 31 of letters, digits, `+`, `.`, `-`, then `:`.
  let e = i + 1;
  if (!isLetter(s.charCodeAt(e))) return -1;
  e++;
  while (e < k && (isTagNameChar(s.charCodeAt(e)) || s.charCodeAt(e) === 43 || s.charCodeAt(e) === 46)) e++;
  return s.charCodeAt(e) === 58 && e - i - 1 >= 2 && e - i - 1 <= 32 ? k : -1;
}

/**
 * True for the content of an HTML tag (from `<` at `i` to `>` at `end`) that
 * the KaTeX plugin's /^<\w+.+[^/]>$/ matches: after such an opening tag it
 * reads no `$` math.
 */
function blocksInlineMath(s: string, i: number, end: number): boolean {
  const c = s.charCodeAt(i + 1);
  if (end - i + 1 < 5 || !(isLetter(c) || (c >= 48 && c <= 57) || c === 95) || s.charCodeAt(end - 1) === 47) return false;
  for (let k = i + 2; k <= end - 2; k++) {
    const d = s.charCodeAt(k);
    if (d === 10 || d === 13 || d === 0x2028 || d === 0x2029) return false;
  }
  return true;
}

/** Inline math in `s[from, to)`: code spans, HTML comments, `$$...$$`, `$...$`. False when `emit` asked to stop. */
function scanInline(s: string, from: number, to: number, emit: Emit): boolean {
  let ticks: BacktickRuns | undefined;
  let finder: Finder | undefined;
  let commentsClose = true;
  // Set after an opening tag the plugin's html_inline check matches, until
  // the next token: no `$...$` opens meanwhile.
  let blocked = false;
  let i = from;
  while (i < to) {
    const c = s.charCodeAt(i);
    if (c === 92) {
      i += 2;
      continue;
    }
    if (c === 10) {
      blocked = false; // a line break is a token
      i++;
      continue;
    }
    if (c === 96) {
      // Code span: a run of n backticks, closed by a run of exactly n.
      let len = 0;
      while (i + len < to && s.charCodeAt(i + len) === 96) len++;
      ticks ??= new BacktickRuns(s, from, to);
      const close = ticks.closing(len, i + len);
      if (close >= 0) blocked = false;
      i = close < 0 ? i + len : close + len;
      continue;
    }
    if (c === 60 && commentsClose && s.startsWith('<!--', i)) {
      // An inline HTML comment. Once one is found unclosed, no later one in
      // the paragraph can close either.
      const close = findIn(s, '-->', i + 4, to);
      if (close < 0) commentsClose = false;
      else blocked = false;
      i = close < 0 ? i + 4 : close + 3;
      continue;
    }
    if (c === 60) {
      // An autolink or an HTML tag: what is inside is not math.
      finder ??= new Finder(s, to);
      const link = autolinkEnd(s, i, to);
      const tag = link < 0 ? htmlTagEnd(s, i, to, finder) : -1;
      if (link < 0 && tag < 0) {
        i++;
        continue;
      }
      blocked = tag >= 0 && blocksInlineMath(s, i, tag);
      i = (link < 0 ? tag : link) + 1;
      continue;
    }
    if (c === 93 && s.charCodeAt(i + 1) === 40) {
      // `](`: a link destination, which is not math. Read as one whether or
      // not a `[` opened it: that can only hide math, never show false math.
      finder ??= new Finder(s, to);
      let k = skipWhite(s, i + 2, to);
      if (s.charCodeAt(k) === 60) {
        const gt = finder.find('>', k + 1);
        k = gt < 0 ? k : gt + 1;
      }
      const close = finder.find(')', k);
      if (close < 0) {
        i++;
        continue;
      }
      blocked = false;
      i = close + 1;
      continue;
    }
    if (c === 58 && s.charCodeAt(i + 1) === 47 && s.charCodeAt(i + 2) === 47 && i > from && isLetter(s.charCodeAt(i - 1))) {
      // A bare URL, which the preview links: up to the next white space.
      i += 3;
      while (i < to && !isSpace(s.charCodeAt(i)) && s.charCodeAt(i) !== 10) i++;
      blocked = false;
      continue;
    }
    if (c !== 36) {
      i++;
      continue;
    }
    const prev = i > from ? s.charCodeAt(i - 1) : NaN;
    if (s.charCodeAt(i + 1) === 36) {
      // $$...$$ inline block.
      if (s.charCodeAt(i + 2) === 36 || prev === 36 || prev === 92) {
        i += 2;
        continue;
      }
      const close = unescapedIndex(s, '$$', i + 2, to);
      const ok = close > i + 2 && s.charCodeAt(close - 1) !== 36 && s.charCodeAt(close - 1) !== 92 && s.charCodeAt(close + 2) !== 36;
      if (!ok) {
        i += 2;
        continue;
      }
      if (close - i <= MAX_REGION_CHARS && !emit({ start: i, end: close + 2, display: true, tex: s.slice(i + 2, close) })) return false;
      blocked = false;
      i = close + 2;
      continue;
    }
    if (blocked) {
      i++;
      continue;
    }
    // $...$: may open after start, whitespace or a non-word character.
    const canOpen = prev !== 36 && prev !== 92 && (Number.isNaN(prev) || isSpace(prev) || prev === 10 || !isWordChar(prev));
    if (!canOpen) {
      i++;
      continue;
    }
    const close = unescapedIndex(s, '$', i + 1, to);
    if (close < 0) {
      i++;
      continue;
    }
    if (close === i + 1) {
      i += 2;
      continue;
    }
    const next = close + 1 < to ? s.charCodeAt(close + 1) : NaN;
    const canClose = next !== 36 && (Number.isNaN(next) || isSpace(next) || next === 10 || !isWordChar(next));
    if (!canClose) {
      i++;
      continue;
    }
    if (close - i <= MAX_REGION_CHARS && !emit({ start: i, end: close + 1, display: false, tex: s.slice(i + 1, close) })) return false;
    i = close + 1;
  }
  return true;
}

/** First `needle` at or after `from`, before `to`, preceded by an even number of backslashes. */
function unescapedIndex(s: string, needle: string, from: number, to: number): number {
  let k = from;
  while (k < to) {
    const at = findIn(s, needle, k, to);
    if (at < 0) return -1;
    let back = at - 1;
    while (back >= from && s.charCodeAt(back) === 92) back--;
    if ((at - back) % 2 === 1) return at;
    k = at + 1;
  }
  return -1;
}

// ---------------------------------------------------------------- public API

/** The table `markdown.math.macros` starts a Markdown document with. */
function settingsTable(macros: Readonly<Record<string, unknown>> | undefined): MacroTable {
  const table = new MacroTable();
  if (!macros || typeof macros !== 'object') return table;
  let count = 0;
  for (const name in macros) {
    if (!Object.prototype.hasOwnProperty.call(macros, name)) continue;
    // More than the table holds: render nothing rather than some of them.
    if (++count > MAX_MACROS) {
      table.breakTable();
      return table;
    }
    const body = macros[name];
    if (typeof body !== 'string' || !isControlSequence(name)) continue;
    if (body.length > MAX_BODY) {
      table.set(name, null);
      continue;
    }
    let nargs = 0;
    for (let k = 0; k + 1 < body.length; k++) {
      const c = body.charCodeAt(k);
      const d = body.charCodeAt(k + 1);
      if (c === 92 || (c === 35 && d === 35)) k++; // `\#` and `##` are not parameters
      else if (c === 35 && d >= 49 && d <= 57) nargs = Math.max(nargs, d - 48);
    }
    table.set(name, { nargs, body });
    // Run, globally, wherever the macro is used.
    poisonDefinitions(body, 0, { get: (n) => table.get(n), set: (n, m) => table.set(n, m) });
  }
  return table;
}

/**
 * Every math region that touches lines `fromLine..toLine`, in document order,
 * with its TeX expanded and ready to render. Regions that must not render are
 * left out.
 */
export function formulasIn(
  src: LineSource,
  kind: DocKind,
  fromLine: number,
  toLine: number,
  options: ScanOptions = {}
): DocFormula[] {
  // Regions can end below `toLine`, so read a little past it.
  const joined = joinLines(src, toLine + MAX_REGION_LINES);
  if (!joined) return [];
  const { text, lines } = joined;
  const fromAt = lines.lineStart(fromLine);
  const stopAt = toLine + 1 >= src.lineCount ? text.length : lines.lineStart(toLine + 1) - 1;
  const latex = kind === 'latex';

  // Markdown: VS Code runs KaTeX with globalGroup, so a definition persists.
  const scopes = new Scopes(latex ? new MacroTable() : settingsTable(options.settingsMacros), !latex);
  scopes.unseen = options.foreignDefinitions === true;
  const budget: Budget = { expansions: MAX_CALL_EXPANSIONS };
  const found: DocFormula[] = [];
  const emit = (r: RawRegion): boolean => {
    // LaTeX: math is a group, so a definition inside it is local to it.
    if (latex && !scopes.push(PLAIN)) return false;
    const body = takeDefinitions(r.tex, scopes, latex);
    // After a file this scan cannot read, any command may mean anything.
    if (body !== undefined && r.end > fromAt && !(scopes.unseen && body.includes('\\'))) {
      const tex = expand(body, scopes, budget);
      if (tex !== undefined) {
        const [startLine, startCol] = lines.locate(r.start);
        const [endLine, endCol] = lines.locate(r.end);
        found.push({ startLine, startCol, endLine, endCol, display: r.display, tex });
      }
    }
    if (latex) scopes.pop(PLAIN);
    return found.length < MAX_RESULTS;
  };

  if (latex) scanLatex(text, scopes, stopAt, emit);
  else scanMarkdown(text, kind === 'notebook-markdown', stopAt, emit);
  return found;
}

/** The math region under a position, if any. */
export function formulaAt(
  src: LineSource,
  kind: DocKind,
  line: number,
  character: number,
  options: ScanOptions = {}
): DocFormula | undefined {
  for (const f of formulasIn(src, kind, line, line, options)) {
    const afterStart = line > f.startLine || (line === f.startLine && character >= f.startCol);
    const beforeEnd = line < f.endLine || (line === f.endLine && character < f.endCol);
    if (afterStart && beforeEnd) return f;
  }
  return undefined;
}

/**
 * What the inline preview draws for lines `fromLine..toLine`: the display
 * formulas that end there, at most one per line (the first), at most `max`.
 * Inline math in prose would put a formula beside every paragraph; it still
 * has a hover.
 */
export function displayFormulas(
  src: LineSource,
  kind: DocKind,
  fromLine: number,
  toLine: number,
  max: number,
  options: ScanOptions = {}
): Array<{ line: number; latex: string }> {
  const found: Array<{ line: number; latex: string }> = [];
  for (const f of formulasIn(src, kind, fromLine, toLine, options)) {
    if (!f.display || f.endLine < fromLine || f.endLine > toLine) continue;
    if (found.length >= max) break;
    if (found.length && found[found.length - 1].line === f.endLine) continue;
    found.push({ line: f.endLine, latex: f.tex });
  }
  return found;
}
