/**
 * A size-bounded LRU cache.
 *
 * Rendering a formula to an SVG data URI is by far the most expensive step in
 * the pipeline, so results are memoized. Counting entries alone is not enough:
 * a single rendered SVG can be hundreds of kilobytes, so the cache is bounded
 * by total payload size as well as by entry count, and evicts until *both*
 * caps are satisfied.
 *
 * The size is a weight the caller states, not a measured byte count. The
 * extension weighs an entry by the length of its key and its text in UTF-16
 * code units (plus 16 per formula of a cached screen). A data URI is ASCII,
 * so there the weight is its size in bytes; elsewhere it is an estimate, and
 * the entry cap bounds the memory as well.
 *
 * Recency is tracked by insertion order in the underlying `Map`. A hit deletes
 * and re-inserts the entry so it moves to the back, which makes the front of
 * the map the least recently used entry.
 *
 * This module deliberately has no imports: it is pulled into both the
 * activation bundle and, potentially, the renderer chunk.
 */
export class LruCache<V = string> {
  /**
   * @param maxEntries Maximum number of live entries.
   * @param maxBytes   Maximum total weight of all live entries (see the class comment).
   */
  constructor(
    private readonly maxEntries = 256,
    private readonly maxBytes = 4 * 1024 * 1024
  ) {}

  /** Key to value plus its weight, in insertion (least-recent-first) order. */
  private map = new Map<string, { v: V; size: number }>();

  /** Running total of the `size` of every entry currently in `map`. */
  private bytes = 0;

  /** The number of live entries. */
  get size(): number {
    return this.map.size;
  }

  /**
   * Look up `key`. A hit refreshes recency by re-inserting the entry at the
   * back of the map. Returns `undefined` on a miss.
   */
  get(key: string): V | undefined {
    const hit = this.map.get(key);
    if (hit) {
      this.map.delete(key);
      this.map.set(key, hit);
      return hit.v;
    }
    return undefined;
  }

  /**
   * Insert or replace `key`. Replacing an existing entry subtracts the old
   * weight before adding the new one, so `bytes` stays exact. Afterwards the
   * cache evicts from the front until it is under both caps.
   *
   * @param size Weight of `value`, about its size in bytes.
   */
  set(key: string, value: V, size: number): void {
    const previous = this.map.get(key);
    if (previous) {
      this.bytes -= previous.size;
      this.map.delete(key);
    }
    this.map.set(key, { v: value, size });
    this.bytes += size;
    while (this.map.size > this.maxEntries || this.bytes > this.maxBytes) {
      const oldest = this.map.keys().next();
      if (oldest.done) {
        break;
      }
      this.bytes -= this.map.get(oldest.value)!.size;
      this.map.delete(oldest.value);
    }
  }

  /** Drop everything. Used when the colour theme changes, and on deactivate. */
  clear(): void {
    this.map.clear();
    this.bytes = 0;
  }

  /** Current occupancy, for diagnostics. */
  get stats(): { entries: number; bytes: number } {
    return { entries: this.map.size, bytes: this.bytes };
  }
}
