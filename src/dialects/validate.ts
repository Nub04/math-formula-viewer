/**
 * The shape check for a syntax table read from `dist/dialects/<id>.json`.
 *
 * The table is an input like any other: a file damaged on disk or edited by
 * hand must be refused once, when it is loaded, so its language renders
 * nothing. A table that got past the loader with a field of the wrong type
 * would instead be cached and throw from the lexer on every hover.
 *
 * Every field of `SyntaxSpec` has a rule below (the `Record` type makes the
 * compiler insist on it), unknown fields are refused, and every list, string
 * and table is bounded. No regular expression is involved.
 *
 * The rules are one letter per field and one switch, which is less code
 * than a function per field; in the engine's heap, code costs several times
 * its size.
 */

import type { SyntaxSpec } from '../types';

/** Longest table text accepted, in characters. The largest shipped table is under 2 KB. */
export const MAX_TABLE_CHARS = 32 * 1024;
/** Most items in one list or entries in one table. */
const MAX_ITEMS = 128;
/** Longest spelling: a delimiter, operator, suffix or word. */
const MAX_WORD = 32;
/** Longest character set (`identExtra` and friends). */
const MAX_CHARS = 256;

/**
 * The rule for each field. Upper case: the field must be present.
 *
 *   w  a non-empty string of at most 32 characters
 *   l  a list of such strings
 *   p  a list of pairs of them
 *   o  an operator table, `{ spelling: [precedence, meaning, 'R'?] }`
 *   c  a table of strings (`conventions`)
 *   s  a string of at most 256 characters
 *   e  at most 8 ASCII letters (exponent letters, which the emitter puts in a
 *      character class, so no other character may appear)
 *   b  true or false
 *   t  'c' or 'python'
 *   a  '=>', '->' or '|'
 *   j  a term grammar: a table of tables whose leaves are words, numbers
 *      and lists of them, at most three levels deep (the term chunk checks
 *      each table's meaning when it reads it)
 */
const RULES: Record<keyof SyntaxSpec, string> = {
  id: 'W',
  languages: 'L',
  lineComment: 'L',
  blockComment: 'P',
  stringDelims: 'L',
  blockStrings: 'l',
  nestedComments: 'b',
  skipCalls: 'l',
  replayFromTop: 'b',
  docMarkers: 'L',
  terminated: 'b',
  narrowsImplicitly: 'b',
  implicitIntegers: 'b',
  unsignedTypes: 'l',
  unclearNames: 'l',
  negativeRemUndefined: 'b',
  integerPowers: 'b',
  roundedIntTypes: 'l',
  integerLiterals: 'b',
  bigIntSuffix: 's',
  bigIntTypes: 'l',
  infix: 'O',
  prefix: 'O',
  postfix: 'o',
  noPrefixLeft: 'l',
  assign: 'L',
  storeRight: 'l',
  compound: 'L',
  member: 'L',
  numSuffix: 'L',
  imagSuffix: 'l',
  expLetters: 'e',
  radixLiterals: 'b',
  indexParens: 'b',
  identExtra: 's',
  identLead: 's',
  chainsComparisons: 'b',
  chainsUnknown: 'b',
  juxtapose: 'b',
  quotePostfix: 'b',
  dottedOps: 'b',
  infixWords: 'b',
  ternary: 't',
  lambda: 'a',
  floatTypes: 'l',
  intTypes: 'l',
  boundedTypes: 'l',
  equations: 'b',
  callTargets: 'b',
  bracketCalls: 'b',
  implicitTimes: 'n',
  patternBlanks: 'b',
  starExponent: 'b',
  exactNames: 'b',
  statementCalls: 'l',
  descriptionStrings: 'b',
  namespaceRoots: 'l',
  declWords: 'l',
  typeAfterName: 'b',
  refuse: 'l',
  conditionWords: 'l',
  directiveLeads: 'l',
  newlineEnds: 'b',
  parenlessCalls: 'b',
  arrayTransposes: 'b',
  viewConstants: 'l',
  blockCommentLines: 'b',
  functionScope: 's',
  intBits: 'n',
  colonsAnnotate: 'b',
  macroCalls: 'b',
  typeArgsFirst: 'b',
  imagNames: 'l',
  braceLists: 'b',
  genericCalls: 'b',
  dotIsValue: 'b',
  fixedForm: 'b',
  caseInsensitive: 'b',
  caseSensitiveNames: 'b',
  intQuotient: 'b',
  contextQuotient: 'b',
  unstatedQuotient: 'b',
  strictArithmetic: 'b',
  conventions: 'c',
  terms: 'j'
};

const own = (o: object, key: string): boolean => Object.prototype.hasOwnProperty.call(o, key);

function isWord(v: unknown): boolean {
  return typeof v === 'string' && v.length > 0 && v.length <= MAX_WORD;
}

function isAsciiLetter(ch: string): boolean {
  return (ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z');
}

function isList(v: unknown): v is unknown[] {
  return Array.isArray(v) && v.length <= MAX_ITEMS;
}

/** True when `v` is a bounded object whose keys are words and none is inherited. */
function isTable(v: unknown): v is Record<string, unknown> {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return false;
  const keys = Object.keys(v);
  return keys.length <= MAX_ITEMS && keys.every((k) => isWord(k) && !(k in Object.prototype));
}

function isOpEntry(v: unknown): boolean {
  return (
    Array.isArray(v) &&
    (v.length === 2 || (v.length === 3 && (v[2] === 'R' || v[2] === 'N'))) &&
    typeof v[0] === 'number' &&
    Number.isFinite(v[0]) &&
    isWord(v[1])
  );
}

/** True for a word, a finite number, or a bounded list of them. */
function isLeaf(v: unknown): boolean {
  if (isWord(v) || (typeof v === 'number' && Number.isFinite(v))) return true;
  return isList(v) && v.every((x) => isWord(x) || (typeof x === 'number' && Number.isFinite(x)));
}

/** A term grammar: tables of leaves or lists of words, as `TermGrammar` lays out. */
function isTerms(v: unknown): boolean {
  if (!isTable(v)) return false;
  return Object.values(v).every((t) => (isList(t) ? t.every(isWord) : isTable(t) && Object.values(t).every(isLeaf)));
}

/** True when `v` follows rule letter `rule` (case ignored). */
function follows(rule: string, v: unknown): boolean {
  switch (rule.toLowerCase()) {
    case 'w': return isWord(v);
    case 'l': return isList(v) && v.every(isWord);
    case 'p': return isList(v) && v.every((p) => Array.isArray(p) && p.length === 2 && isWord(p[0]) && isWord(p[1]));
    case 'o': return isTable(v) && Object.values(v).every(isOpEntry);
    case 'c': return isTable(v) && Object.values(v).every(isWord);
    case 's': return typeof v === 'string' && v.length <= MAX_CHARS;
    case 'e': return typeof v === 'string' && v.length <= 8 && [...v].every(isAsciiLetter);
    case 'b': return typeof v === 'boolean';
    case 'n': return typeof v === 'number' && Number.isFinite(v);
    case 't': return v === 'c' || v === 'python';
    case 'a': return v === '=>' || v === '->' || v === '|';
    case 'j': return isTerms(v);
    default: return false;
  }
}

/**
 * Parse and check the text of the table for dialect `id`.
 *
 * @throws when the text is too long, is not JSON, or is not a `SyntaxSpec`
 *         for `id`. The message names the first field at fault.
 */
export function parseSyntax(text: string, id: string): SyntaxSpec {
  if (text.length > MAX_TABLE_CHARS) throw new Error(`table is over ${MAX_TABLE_CHARS} characters`);
  const value: unknown = JSON.parse(text);
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Error('table is not an object');
  const spec = value as Record<string, unknown>;
  for (const key of Object.keys(spec)) {
    if (!own(RULES, key)) throw new Error(`field ${key}: unknown field`);
  }
  for (const key of Object.keys(RULES) as Array<keyof SyntaxSpec>) {
    const rule = RULES[key];
    if (!own(spec, key)) {
      if (rule !== rule.toLowerCase()) throw new Error(`field ${key}: missing`);
    } else if (!follows(rule, spec[key])) {
      throw new Error(`field ${key}: not the shape the engine reads`);
    }
  }
  if (spec.id !== id) throw new Error(`table holds dialect ${String(spec.id)}, not ${id}`);
  return spec as unknown as SyntaxSpec;
}
