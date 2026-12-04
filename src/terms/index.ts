/**
 * The term chunk: formulas in a proof language (Lean 4), loaded the first
 * time a document in such a language needs one (`dist/terms.js`).
 *
 * A formula here is the statement of a `theorem`, `lemma` or `example`
 * (between its top-level `:` and `:=`), or a `def`'s body labelled with its
 * name and explicit arguments. A statement may span several lines: it is
 * found by its head line at most a few lines up and its `:=` at most a few
 * lines down. The hover draws it on any of its lines, the inline preview
 * once, on the line that ends it.
 *
 * Comments are Lean's own: `--` to the end of the line and `/- -/` blocks,
 * which nest. A statement that touches a string or a character literal is
 * not drawn.
 */

import type { Dialect, Limits, NumClass } from '../types';
import { Checker, NONE, wrapsType, type Ctx, type FnType, type VarInfo } from './check';
import { Drawer, type TermDeps } from './draw';
import { type Grammar, TermError, compileGrammar, isIdentChar, parseTerm, typeOf } from './parse';

export type { TermDeps };

/** Lines a statement's head may sit above the line asked about, and lines a statement may span. */
const SPAN = 12;
/** Lines of comment state replayed above the first line read. */
const LOOKBACK = 200;
/** Results remembered, by statement text. */
const CACHE_ENTRIES = 512;
/** Characters of keys and results remembered, at most. */
const CACHE_CHARS = 1 << 20;

// ------------------------------------------------------------ comments

/**
 * The code of one line, comments blanked, and the state at its end: the
 * depth of open block comments, or -1 inside a string.
 *
 * Not the shared `splitLineComment`: that one joins the code around a
 * comment with a space, where this one blanks the comment in place, so a
 * line keeps its columns and the declaration reader can go by indentation;
 * and this one keeps a character literal whole for the term lexer to refuse.
 */
export function codeOfLine(line: string, state: number): { code: string; state: number } {
  let depth = state > 0 ? state : 0;
  let inString = state === -1;
  // A line that starts inside a string keeps a quote, so it is not drawn.
  let out = inString ? '"' : '';
  let i = 0;
  while (i < line.length) {
    const c = line[i];
    if (inString) {
      out += c;
      if (c === '\\') {
        out += line[i + 1] ?? '';
        i += 2;
        continue;
      }
      if (c === '"') inString = false;
      i++;
      continue;
    }
    if (depth > 0) {
      if (c === '/' && line[i + 1] === '-') {
        depth++;
        i += 2;
        out += '  ';
      } else if (c === '-' && line[i + 1] === '/') {
        depth--;
        i += 2;
        out += '  ';
      } else {
        i++;
        out += ' ';
      }
      continue;
    }
    if (c === '-' && line[i + 1] === '-') break;
    if (c === '/' && line[i + 1] === '-') {
      depth = 1;
      i += 2;
      out += '  ';
      continue;
    }
    if (c === '"') inString = true;
    // A character literal `'a'`: kept as is, so the lexer refuses it.
    if (c === "'" && (i === 0 || !isIdentChar(line.charCodeAt(i - 1)))) {
      const end = line.indexOf("'", i + 1);
      const stop = end < 0 ? line.length : Math.min(end + 1, i + 8);
      out += line.slice(i, stop);
      i = stop;
      continue;
    }
    out += c;
    i++;
  }
  return { code: out, state: inString ? -1 : depth };
}

// ------------------------------------------------------------ declarations

/** One declaration's formula source and where it sits. */
interface Block {
  /** First and last line of the statement (for a def, of its body). */
  head: number;
  anchor: number;
  kind: 'stmt' | 'def';
  /** Binder groups, before the top-level colon. */
  binders: string;
  /** The statement, or the def's body. */
  text: string;
  /** For a def: its name and its result type, if written. */
  name?: string;
  result?: string;
}

const indentOf = (s: string): number => {
  let i = 0;
  while (i < s.length && (s[i] === ' ' || s[i] === '\t')) i++;
  return i;
};

/** Brackets whose contents are not at the top level. */
const OPENERS = '([{⦃⟨';
const CLOSERS = ')]}⦄⟩';

/** The declaration word a line opens with (after attributes and modifiers), and the text after it. */
function headOf(code: string, g: Grammar): { word: string; rest: string } | undefined {
  let s = code.trim();
  for (let guard = 0; guard < 8; guard++) {
    if (s.startsWith('@[')) {
      let depth = 0;
      let i = 0;
      for (; i < s.length; i++) {
        if (s[i] === '[') depth++;
        else if (s[i] === ']' && --depth === 0) break;
      }
      if (i >= s.length) return undefined;
      s = s.slice(i + 1).trim();
      continue;
    }
    let w = 0;
    while (w < s.length && s[w] !== ' ' && s[w] !== '\t') w++;
    const word = s.slice(0, w);
    if (g.modifiers.has(word)) {
      s = s.slice(w).trim();
      continue;
    }
    if (g.declarations.has(word)) return { word, rest: s.slice(w) };
    return undefined;
  }
  return undefined;
}

/** Index of the first top-level occurrence of `what` in `s` from `from`, or -1. */
function topLevel(s: string, what: string, from = 0): number {
  let depth = 0;
  for (let i = from; i < s.length; i++) {
    const c = s[i];
    if (OPENERS.includes(c)) depth++;
    else if (CLOSERS.includes(c)) depth--;
    else if (depth === 0 && s.startsWith(what, i)) {
      // `:` is not the start of `:=`.
      if (what === ':' && s[i + 1] === '=') continue;
      return i;
    }
  }
  return -1;
}

/**
 * The declaration whose statement holds line `line`, read from code lines
 * (`code(n)`, comments blanked), or undefined.
 */
function blockAt(code: (n: number) => string | undefined, line: number, g: Grammar): Block | undefined {
  // The head: this line or one at most SPAN above, with no blank line or
  // unindented non-head line between.
  let head = -1;
  let parts: { word: string; rest: string } | undefined;
  for (let h = line; h >= 0 && h >= line - SPAN; h--) {
    const text = code(h);
    if (text === undefined) return undefined;
    parts = headOf(text, g);
    if (parts) {
      head = h;
      break;
    }
    if (text.trim() === '' || indentOf(text) === 0) return undefined;
  }
  if (head < 0 || !parts) return undefined;
  const headIndent = indentOf(code(head)!);

  // Forward to the top-level `:=`.
  let joined = parts.rest;
  let at = head;
  let assign = topLevel(joined, ':=');
  while (assign < 0) {
    at++;
    const next = code(at);
    if (at > head + SPAN || next === undefined || next.trim() === '' || indentOf(next) <= headIndent || headOf(next, g)) return undefined;
    joined += ` ${next.trim()}`;
    assign = topLevel(joined, ':=');
  }
  const signature = joined.slice(0, assign);
  let after = joined.slice(assign + 2).trim();
  const colon = topLevel(signature, ':');

  if (parts.word === 'def' || parts.word === 'abbrev') {
    // The body: the rest of the line, then the lines indented under the head.
    let anchor = at;
    for (let n = at + 1; n <= head + SPAN; n++) {
      const next = code(n);
      if (next === undefined || next.trim() === '' || indentOf(next) <= headIndent) break;
      after += ` ${next.trim()}`;
      anchor = n;
    }
    if (!after) return undefined;
    const sig = colon < 0 ? signature : signature.slice(0, colon);
    const nameEnd = indexOfSpace(sig.trim());
    const trimmed = sig.trim();
    return {
      head,
      anchor,
      kind: 'def',
      name: trimmed.slice(0, nameEnd),
      binders: trimmed.slice(nameEnd),
      result: colon < 0 ? undefined : signature.slice(colon + 1).trim(),
      text: after
    };
  }
  if (colon < 0) return undefined;
  // The name, then the binders; `example` has no name.
  let binders = signature.slice(0, colon).trim();
  if (parts.word !== 'example') binders = binders.slice(indexOfSpace(binders));
  return { head, anchor: at, kind: 'stmt', binders, text: signature.slice(colon + 1).trim() };
}

function indexOfSpace(s: string): number {
  let i = 0;
  while (i < s.length && s[i] !== ' ' && s[i] !== '(' && s[i] !== '{' && s[i] !== '[' && s[i] !== '⦃') i++;
  return i;
}

/** One binder group: its bracket, names and type text. */
interface Group {
  explicit: boolean;
  names: string[];
  type: string;
}

/** Split `(a b : T) {c : U} [inst]` into groups. Throws on text that is not binder groups. */
function groupsOf(text: string): Group[] {
  const out: Group[] = [];
  let i = 0;
  while (i < text.length) {
    const c = text[i];
    if (c === ' ' || c === '\t') {
      i++;
      continue;
    }
    const k = OPENERS.indexOf(c);
    if (k < 0 || c === '⟨') throw new TermError('binders');
    let depth = 0;
    let j = i;
    for (; j < text.length; j++) {
      if (OPENERS.includes(text[j])) depth++;
      else if (CLOSERS.includes(text[j]) && --depth === 0) break;
    }
    if (j >= text.length || text[j] !== CLOSERS[k]) throw new TermError('binders');
    const inner = text.slice(i + 1, j);
    i = j + 1;
    if (c === '[') continue;
    const colon = topLevel(inner, ':');
    if (colon < 0) {
      out.push({ explicit: c === '(', names: inner.trim().split(' ').filter(Boolean), type: '' });
      continue;
    }
    out.push({ explicit: c === '(', names: inner.slice(0, colon).trim().split(' ').filter(Boolean), type: inner.slice(colon + 1).trim() });
  }
  return out;
}

/** What a binder type says about its names: a number class, or a function between known classes. */
function infoOf(type: string, g: Grammar): VarInfo {
  if (wrapsType(g, type)) return { c: 'U', wraps: true };
  const direct = typeOf(g, type);
  if (direct) return { c: direct[0] };
  const pieces = type.split(' → ').map((s) => s.trim());
  if (pieces.length >= 2) {
    const classes = pieces.map((p) => typeOf(g, p)?.[0]);
    if (classes.every((c): c is NumClass => c !== undefined)) {
      const fn: FnType = { params: classes.slice(0, -1), result: classes[classes.length - 1] };
      return { c: 'U', fn };
    }
  }
  return { c: 'U' };
}

// ------------------------------------------------------------ the engine

export interface TermEngine {
  /** Every formula whose statement ends in `lines`, a fragment read from its top, in order. */
  formulasInLines(lines: string[], dialect: Dialect, limits: Limits): string[];
  /** The formula of the statement holding line `line`, for the hover. */
  formulaAt(getLine: (n: number) => string, lineCount: number, line: number, dialect: Dialect, limits: Limits): string | undefined;
  /** The formulas of statements ending on lines `from` to `to`, for the inline preview. */
  formulasIn(getLine: (n: number) => string, lineCount: number, from: number, to: number, dialect: Dialect, limits: Limits, max: number): Array<{ line: number; latex: string }>;
}

export function create(deps: TermDeps): TermEngine {
  const grammars = new WeakMap<Dialect, Grammar | null>();
  const cache = new Map<string, string>();
  let cacheChars = 0;

  /**
   * The compiled grammar, or null for one that was refused. A grammar is
   * compiled once: a refused one throws the first time, for the caller to
   * report, and draws nothing after that.
   */
  const grammarOf = (dialect: Dialect): Grammar | null => {
    const known = grammars.get(dialect);
    if (known !== undefined) return known;
    grammars.set(dialect, null);
    if (!dialect.terms) throw new TermError('no term grammar');
    const g = compileGrammar(dialect.terms);
    grammars.set(dialect, g);
    return g;
  };

  /**
   * Code lines from..to (inclusive), with comment state replayed from above
   * `from`. A line longer than the formula limit is not read: it and every
   * line after it in the window are undefined, since the comment state after
   * it is not known.
   */
  const codeLines = (getLine: (n: number) => string, lineCount: number, from: number, to: number, limits: Limits): (n: number) => string | undefined => {
    const start = Math.max(0, from - LOOKBACK);
    const end = Math.min(lineCount - 1, to);
    const lines: string[] = [];
    let state = 0;
    for (let n = start; n <= end; n++) {
      const line = getLine(n);
      if (line.length > limits.maxChars) break;
      const r = codeOfLine(line, state);
      state = r.state;
      lines.push(r.code);
    }
    return (n) => (n < start || n - start >= lines.length ? undefined : lines[n - start]);
  };

  /** The LaTeX of one block, '' when it is not drawn. Cached by its text. */
  const latexOf = (b: Block, g: Grammar, limits: Limits): string => {
    // Checked before the key is built: a block over the limit is never kept.
    if (b.text.length > limits.maxChars || b.binders.length > limits.maxChars || (b.result?.length ?? 0) > limits.maxChars || (b.name?.length ?? 0) > limits.maxChars) return '';
    const key = `${limits.maxChars}\0${limits.maxTokens}\0${b.kind}\0${b.name ?? ''}\0${b.binders}\0${b.result ?? ''}\0${b.text}`;
    const hit = cache.get(key);
    if (hit !== undefined) return hit;
    let latex = '';
    try {
      latex = draw(b, g, limits);
    } catch (e) {
      // A refusal is remembered; a fault goes to the caller, to be reported.
      if (!(e instanceof TermError) && !deps.isSourceError(e)) throw e;
      latex = '';
    }
    const weight = key.length + latex.length;
    if (cache.size >= CACHE_ENTRIES || cacheChars + weight > CACHE_CHARS) {
      cache.clear();
      cacheChars = 0;
    }
    cache.set(key, latex);
    cacheChars += weight;
    return latex;
  };

  const draw = (b: Block, g: Grammar, limits: Limits): string => {
    const env = new Map<string, VarInfo>();
    const params: string[] = [];
    for (const group of groupsOf(b.binders)) {
      const info = group.type ? infoOf(group.type, g) : { c: 'U' as NumClass };
      for (const name of group.names) {
        env.set(name, info);
        if (group.explicit) params.push(name);
      }
    }
    const term = parseTerm(b.text, g, limits);
    const checker = new Checker(g, env);
    let ctx: Ctx = NONE;
    if (b.kind === 'def' && b.result !== undefined) {
      const c = typeOf(g, b.result)?.[0];
      ctx = c && c !== 'U' ? { k: 'known', c } : { k: 'unknown' };
    }
    checker.check(term, ctx);
    const drawer = new Drawer(g, deps, checker);
    let label = '';
    if (b.kind === 'def') {
      const name = b.name ?? '';
      if (!name || name.includes('.') || name.includes("'") || !deps.isDrawableName(name)) throw new TermError('def name');
      const nameTex = deps.calleeTex(name);
      if (!nameTex) throw new TermError('def name');
      const args = params.map((p) => drawer.ident(p));
      label = args.length ? `${nameTex}\\left(${args.join(',\\;')}\\right) = ` : `${nameTex} = `;
    }
    const body = drawer.draw(term).tex;
    if (!drawer.evidence) throw new TermError('not mathematics');
    return label + body;
  };

  return {
    formulasInLines(lines, dialect, limits) {
      const g = grammarOf(dialect);
      if (!g) return [];
      const at = codeLines((n) => lines[n] ?? '', lines.length, 0, lines.length - 1, limits);
      const out: string[] = [];
      for (let n = 0; n < lines.length; n++) {
        const b = blockAt(at, n, g);
        if (b && b.anchor === n) {
          const latex = latexOf(b, g, limits);
          if (latex) out.push(latex);
        }
      }
      return out;
    },
    formulaAt(getLine, lineCount, line, dialect, limits) {
      const g = grammarOf(dialect);
      if (!g) return undefined;
      const at = codeLines(getLine, lineCount, line - SPAN, line + 2 * SPAN, limits);
      const b = blockAt(at, line, g);
      if (!b || line > b.anchor) return undefined;
      return latexOf(b, g, limits) || undefined;
    },
    formulasIn(getLine, lineCount, from, to, dialect, limits, max) {
      const g = grammarOf(dialect);
      if (!g) return [];
      const at = codeLines(getLine, lineCount, from - SPAN, to + SPAN, limits);
      const out: Array<{ line: number; latex: string }> = [];
      for (let n = from; n <= to && out.length < max; n++) {
        const b = blockAt(at, n, g);
        if (b && b.anchor === n) {
          const latex = latexOf(b, g, limits);
          if (latex) out.push({ line: n, latex });
        }
      }
      return out;
    }
  };
}
