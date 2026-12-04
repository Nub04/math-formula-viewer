/**
 * Compact syntax -> the runtime form the parser and emitter use.
 *
 * Joins each operator's meaning to its shared notation (`ops.ts`) and lists
 * every operator spelling the lexer must recognise, longest first. Runs once
 * per language, the first time a document in it is seen.
 */

import { INFIX_NOTATION, PATTERN, POSTFIX_NOTATION, PREFIX_NOTATION, REFUSE, type OpNotation } from '../ops';
import type { Dialect, OpEntry, OpSpec, SyntaxSpec } from '../types';

/** Punctuation and operators the lexer needs in every language. */
const ALWAYS = ['=', '.', '?', ':', '::', '->', '=>', '@', '!', '<', '>', '...'];

function hydrateTable(
  table: Record<string, OpEntry> | undefined,
  notation: Readonly<Record<string, OpNotation>>,
  infix: boolean
): Record<string, OpSpec> {
  const out: Record<string, OpSpec> = {};
  if (!table) return out;
  for (const key of Object.keys(table)) {
    const [prec, sem, assoc] = table[key];
    const n = sem === REFUSE || (infix && sem === PATTERN) ? { latex: '', rprec: 0 } : Object.prototype.hasOwnProperty.call(notation, sem) ? notation[sem] : undefined;
    if (!n) throw new Error(`unknown operator meaning ${sem} for ${key}`);
    const spec: OpSpec = { prec, sem, latex: n.latex, rprec: n.rprec };
    if (infix) spec.assoc = assoc === 'R' ? 'right' : assoc === 'N' ? 'none' : 'left';
    if (n.delimited) spec.delimited = true;
    out[key] = spec;
  }
  return out;
}

function isAsciiLetter(code: number): boolean {
  return (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
}

/** True for a spelling made only of letters and `_`, one letter at least (a word operator such as `and`). */
function isWord(s: string): boolean {
  let letters = 0;
  for (let i = 0; i < s.length; i++) {
    const code = s.charCodeAt(i);
    if (isAsciiLetter(code)) letters++;
    else if (code !== 95) return false;
  }
  return letters > 0;
}

/** True for a Fortran dotted operator: `.and.`, letters between two dots. */
function isDotted(s: string): boolean {
  if (s.length < 3 || s[0] !== '.' || s[s.length - 1] !== '.') return false;
  for (let i = 1; i < s.length - 1; i++) if (!isAsciiLetter(s.charCodeAt(i))) return false;
  return true;
}

export function hydrate(spec: SyntaxSpec): Dialect {
  const prefix = hydrateTable(spec.prefix, PREFIX_NOTATION, false);
  const infix = hydrateTable(spec.infix, INFIX_NOTATION, true);
  const postfix = hydrateTable(spec.postfix, POSTFIX_NOTATION, false);
  const spellings = new Set<string>(ALWAYS);
  for (const table of [spec.infix, spec.prefix, spec.postfix ?? {}]) {
    // Word operators lex as identifiers, Fortran's `.and.` by its own rule.
    for (const key of Object.keys(table)) if (!isWord(key) && !isDotted(key)) spellings.add(key);
  }
  for (const list of [spec.assign, spec.compound, spec.storeRight ?? [], spec.refuse ?? [], spec.member]) {
    for (const s of list) if (!isWord(s)) spellings.add(s);
  }
  // Brackets and separators are punctuation, never operators.
  for (const p of ['(', ')', '[', ']', '{', '}', ',', ';', '[[']) spellings.delete(p);
  const operators = [...spellings].sort((a, b) => b.length - a.length || (a < b ? -1 : 1));
  const { infix: _i, prefix: _p, postfix: _q, ...rest } = spec;
  return { ...rest, prefix, infix, postfix, operators };
}
