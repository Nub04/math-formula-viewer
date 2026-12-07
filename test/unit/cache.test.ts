/**
 * LruCache tests: both caps, exact byte accounting and recency.
 *
 * Bundled by esbuild and run with `node --test` (see `npm run test:unit`).
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { LruCache } from '../../src/cache';

test('the byte cap evicts least recently used entries first', () => {
  const cache = new LruCache<string>(100, 10);
  cache.set('a', 'A', 4);
  cache.set('b', 'B', 4);
  cache.set('c', 'C', 4); // 12 bytes: 'a' must go
  assert.equal(cache.get('a'), undefined);
  assert.equal(cache.get('b'), 'B');
  assert.equal(cache.get('c'), 'C');
  assert.deepEqual(cache.stats, { entries: 2, bytes: 8 });
});

test('the entry cap evicts least recently used entries first', () => {
  const cache = new LruCache<string>(2, 1000);
  cache.set('a', 'A', 1);
  cache.set('b', 'B', 1);
  cache.set('c', 'C', 1);
  assert.equal(cache.get('a'), undefined);
  assert.deepEqual(cache.stats, { entries: 2, bytes: 2 });
});

test('a hit makes an entry the most recently used', () => {
  const cache = new LruCache<string>(2, 1000);
  cache.set('a', 'A', 1);
  cache.set('b', 'B', 1);
  assert.equal(cache.get('a'), 'A');
  cache.set('c', 'C', 1); // 'b' is now the oldest
  assert.equal(cache.get('b'), undefined);
  assert.equal(cache.get('a'), 'A');
  assert.equal(cache.get('c'), 'C');
});

test('replacing a key subtracts its old weight', () => {
  const cache = new LruCache<string>(100, 10);
  cache.set('a', 'A', 8);
  cache.set('a', 'A2', 3);
  assert.deepEqual(cache.stats, { entries: 1, bytes: 3 });
  // Were the old 8 bytes still counted, this would evict 'a'.
  cache.set('b', 'B', 7);
  assert.equal(cache.get('a'), 'A2');
  assert.deepEqual(cache.stats, { entries: 2, bytes: 10 });
});

test('replacing a key refreshes its recency', () => {
  const cache = new LruCache<string>(2, 1000);
  cache.set('a', 'A', 1);
  cache.set('b', 'B', 1);
  cache.set('a', 'A2', 1);
  cache.set('c', 'C', 1);
  assert.equal(cache.get('b'), undefined);
  assert.equal(cache.get('a'), 'A2');
});

test('one entry over the byte cap is not kept, and leaves the count exact', () => {
  const cache = new LruCache<string>(100, 10);
  cache.set('a', 'A', 4);
  cache.set('huge', 'H', 11);
  assert.equal(cache.get('huge'), undefined);
  assert.equal(cache.get('a'), undefined);
  assert.deepEqual(cache.stats, { entries: 0, bytes: 0 });
  // Still usable afterwards.
  cache.set('b', 'B', 10);
  assert.equal(cache.get('b'), 'B');
  assert.deepEqual(cache.stats, { entries: 1, bytes: 10 });
});

test('an empty string is a cached value, not a miss', () => {
  // The extension stores '' for "cannot be rendered" and "not a formula".
  const cache = new LruCache<string>(10, 100);
  cache.set('k', '', 1);
  assert.equal(cache.get('k'), '');
  assert.equal(cache.get('missing'), undefined);
});

test('clear drops every entry and every byte', () => {
  const cache = new LruCache<string>(10, 100);
  cache.set('a', 'A', 5);
  cache.set('b', 'B', 5);
  cache.clear();
  assert.deepEqual(cache.stats, { entries: 0, bytes: 0 });
  assert.equal(cache.get('a'), undefined);
});

test('byte accounting stays exact over a long mixed workload', () => {
  const cache = new LruCache<string>(50, 4000);
  const weight = new Map<string, number>(); // last size set for each key
  let seed = 12345;
  const next = (n: number) => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return seed % n;
  };
  for (let i = 0; i < 5000; i++) {
    const key = `k${next(120)}`;
    if (next(3) === 0) {
      cache.get(key);
    } else {
      const size = 1 + next(200);
      cache.set(key, key, size);
      weight.set(key, size);
    }
  }
  // Sum, from the outside, the weights of the keys that are still held.
  let held = 0;
  let entries = 0;
  for (const [key, size] of weight) {
    if (cache.get(key) !== undefined) {
      held += size;
      entries++;
    }
  }
  assert.deepEqual(cache.stats, { entries, bytes: held });
  assert.ok(entries <= 50 && held <= 4000, `${entries} entries, ${held} bytes`);
});

test('size counts the live entries', () => {
  const cache = new LruCache<true>(2, 100);
  assert.equal(cache.size, 0);
  cache.set('a', true, 1);
  cache.set('b', true, 1);
  cache.set('c', true, 1);
  assert.equal(cache.size, 2);
  cache.clear();
  assert.equal(cache.size, 0);
});
