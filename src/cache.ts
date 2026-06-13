import { increment } from "./metrics.js";

export class LRUCache<K, V> {
  private map = new Map<K, { value: V; ts: number }>();
  private maxEntries: number;
  private ttlMs: number;

  constructor(maxEntries: number, ttlMs: number) {
    this.maxEntries = maxEntries;
    this.ttlMs = ttlMs;
  }

  get(key: K): V | undefined {
    const entry = this.map.get(key);
    if (!entry) {
      increment("mcp_cache_misses_total");
      return undefined;
    }
    if (Date.now() - entry.ts > this.ttlMs) {
      this.map.delete(key);
      increment("mcp_cache_misses_total");
      return undefined;
    }
    this.map.delete(key);
    this.map.set(key, entry);
    increment("mcp_cache_hits_total");
    return entry.value;
  }

  set(key: K, value: V): void {
    this.map.delete(key);
    if (this.map.size >= this.maxEntries) {
      const oldest = this.map.keys().next().value!;
      this.map.delete(oldest);
    }
    this.map.set(key, { value, ts: Date.now() });
  }

  get size(): number {
    return this.map.size;
  }

  clear(): void {
    this.map.clear();
  }
}
