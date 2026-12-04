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

type Rule = (value: unknown, field: string) => void;

function fail(field: string, what: string): never {
  throw new Error(`field ${field}: ${what}`);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** A non-empty, bounded string. */
function word(value: unknown, field: string): void {
  if (typeof value !== 'string' || value.length === 0 || value.length > MAX_WORD) {
    fail(field, 'expected a non-empty string of at most 32 characters');
  }
}

const words: Rule = (value, field) => {
  if (!Array.isArray(value) || value.length > MAX_ITEMS) fail(field, 'expected a list of strings');
  for (const item of value) word(item, field);
};

const chars: Rule = (value, field) => {
  if (typeof value !== 'string' || value.length > MAX_CHARS) fail(field, 'expected a string');
};

const flag: Rule = (value, field) => {
  if (typeof value !== 'boolean') fail(field, 'expected true or false');
};

const pairs: Rule = (value, field) => {
  if (!Array.isArray(value) || value.length > MAX_ITEMS) fail(field, 'expected a list of pairs');
  for (const pair of value) {
    if (!Array.isArray(pair) || pair.length !== 2) fail(field, 'expected a pair of strings');
    word(pair[0], field);
    word(pair[1], field);
  }
};

/** The keys of a bounded table, none of them an inherited name. */
function keysOf(value: unknown, field: string): string[] {
  if (!isPlainObject(value)) fail(field, 'expected an object');
  const keys = Object.keys(value);
  if (keys.length > MAX_ITEMS) fail(field, 'too many entries');
  for (const key of keys) {
    word(key, field);
    if (key in Object.prototype) fail(field, `${key} is not an allowed key`);
  }
  return keys;
}

/** `{ spelling: [precedence, meaning] }` or `[precedence, meaning, 'R']`. */
const operators: Rule = (value, field) => {
  for (const key of keysOf(value, field)) {
    const entry = (value as Record<string, unknown>)[key];
    if (!Array.isArray(entry) || entry.length < 2 || entry.length > 3) fail(field, `${key}: expected [precedence, meaning]`);
    if (typeof entry[0] !== 'number' || !Number.isFinite(entry[0])) fail(field, `${key}: precedence is not a number`);
    word(entry[1], field);
    if (entry.length === 3 && entry[2] !== 'R') fail(field, `${key}: the third element can only be 'R'`);
  }
};

const conventions: Rule = (value, field) => {
  for (const key of keysOf(value, field)) word((value as Record<string, unknown>)[key], field);
};

const ternary: Rule = (value, field) => {
  if (value !== 'c' && value !== 'python') fail(field, "expected 'c' or 'python'");
};

/** One rule per field, and whether the field must be present. */
const FIELDS: Record<keyof SyntaxSpec, [Rule, boolean]> = {
  id: [word, true],
  languages: [words, true],
  lineComment: [words, true],
  blockComment: [pairs, true],
  stringDelims: [words, true],
  docMarkers: [words, true],
  infix: [operators, true],
  prefix: [operators, true],
  postfix: [operators, false],
  assign: [words, true],
  storeRight: [words, false],
  compound: [words, true],
  member: [words, true],
  numSuffix: [words, true],
  imagSuffix: [words, false],
  expLetters: [chars, false],
  radixLiterals: [flag, false],
  indexParens: [flag, false],
  identExtra: [chars, false],
  identLead: [chars, false],
  chainsComparisons: [flag, false],
  juxtapose: [flag, false],
  quotePostfix: [flag, false],
  dottedOps: [flag, false],
  infixWords: [flag, false],
  ternary: [ternary, false],
  floatTypes: [words, false],
  intTypes: [words, false],
  declWords: [words, false],
  typeAfterName: [flag, false],
  refuse: [words, false],
  conditionWords: [words, false],
  directiveLeads: [words, false],
  typeArgsFirst: [flag, false],
  imagNames: [words, false],
  genericCalls: [flag, false],
  dotIsValue: [flag, false],
  fixedForm: [flag, false],
  caseInsensitive: [flag, false],
  conventions: [conventions, false]
};

/**
 * Parse and check the text of the table for dialect `id`.
 *
 * @throws when the text is too long, is not JSON, or is not a `SyntaxSpec`
 *         for `id`. The message names the first field at fault.
 */
export function parseSyntax(text: string, id: string): SyntaxSpec {
  if (text.length > MAX_TABLE_CHARS) throw new Error(`table is over ${MAX_TABLE_CHARS} characters`);
  const value: unknown = JSON.parse(text);
  if (!isPlainObject(value)) throw new Error('table is not an object');
  for (const key of Object.keys(value)) {
    if (!Object.prototype.hasOwnProperty.call(FIELDS, key)) fail(key, 'unknown field');
  }
  for (const key of Object.keys(FIELDS) as Array<keyof SyntaxSpec>) {
    const [rule, required] = FIELDS[key];
    if (!Object.prototype.hasOwnProperty.call(value, key)) {
      if (required) fail(key, 'missing');
      continue;
    }
    rule(value[key], key);
  }
  if (value.id !== id) throw new Error(`table holds dialect ${String(value.id)}, not ${id}`);
  return value as unknown as SyntaxSpec;
}
