import { describe, it, expect, vi, afterEach } from "vitest";
import { LRUCache } from "../cache.js";

describe("LRUCache", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("stores and retrieves values", () => {
    const cache = new LRUCache<string, number>(10, 60_000);
    cache.set("a", 1);
    expect(cache.get("a")).toBe(1);
  });

  it("returns undefined for missing keys", () => {
    const cache = new LRUCache<string, number>(10, 60_000);
    expect(cache.get("missing")).toBeUndefined();
  });

  it("evicts oldest entry when max size reached", () => {
    const cache = new LRUCache<string, number>(3, 60_000);
    cache.set("a", 1);
    cache.set("b", 2);
    cache.set("c", 3);
    cache.set("d", 4);

    expect(cache.get("a")).toBeUndefined();
    expect(cache.get("b")).toBe(2);
    expect(cache.get("d")).toBe(4);
    expect(cache.size).toBe(3);
  });

  it("promotes accessed entries (LRU order)", () => {
    const cache = new LRUCache<string, number>(3, 60_000);
    cache.set("a", 1);
    cache.set("b", 2);
    cache.set("c", 3);

    cache.get("a"); // promote "a"
    cache.set("d", 4); // should evict "b" (oldest unused)

    expect(cache.get("a")).toBe(1);
    expect(cache.get("b")).toBeUndefined();
  });

  it("expires entries past TTL", () => {
    const cache = new LRUCache<string, number>(10, 1000);
    cache.set("a", 1);

    vi.spyOn(Date, "now").mockReturnValue(Date.now() + 2000);

    expect(cache.get("a")).toBeUndefined();
  });

  it("clears all entries", () => {
    const cache = new LRUCache<string, number>(10, 60_000);
    cache.set("a", 1);
    cache.set("b", 2);
    cache.clear();
    expect(cache.size).toBe(0);
    expect(cache.get("a")).toBeUndefined();
  });
});
