import { describe, expect, it } from "vite-plus/test";
import {
  HISTORY_KEY,
  HISTORY_LIMIT,
  addHistory,
  loadHistory,
  normalizeHistory,
  saveHistory,
  type HistoryEntry
} from "../history";
import type { StorageLike } from "../settings";

class MemoryStorage implements StorageLike {
  values = new Map<string, string>();
  getItem(key: string): string | null {
    return this.values.get(key) ?? null;
  }
  setItem(key: string, value: string): void {
    this.values.set(key, value);
  }
}

describe("reading history", () => {
  it("starts empty and round-trips entries through storage", () => {
    const storage = new MemoryStorage();
    expect(loadHistory(storage)).toEqual([]);
    const entries: HistoryEntry[] = [
      { text: "The morning train left on time.", at: 1000 },
      { text: "A small dog ran across the grass.", at: 900 }
    ];
    saveHistory(entries, storage);
    expect(storage.getItem(HISTORY_KEY)).toContain("morning train");
    expect(loadHistory(storage)).toEqual(entries);
  });

  it("adds a reading to the front, moves a repeat up, and ignores blank text", () => {
    let entries = addHistory([], "First text.", 100);
    entries = addHistory(entries, "Second text.", 200);
    expect(entries.map((entry) => entry.text)).toEqual(["Second text.", "First text."]);
    entries = addHistory(entries, "First text.", 300);
    expect(entries).toEqual([
      { text: "First text.", at: 300 },
      { text: "Second text.", at: 200 }
    ]);
    expect(addHistory(entries, "   ", 400)).toEqual(entries);
  });

  it("caps the list at HISTORY_LIMIT entries", () => {
    let entries: HistoryEntry[] = [];
    for (let index = 0; index < HISTORY_LIMIT + 5; index += 1) {
      entries = addHistory(entries, `Reading ${index}`, index);
    }
    expect(entries).toHaveLength(HISTORY_LIMIT);
    expect(entries[0].text).toBe(`Reading ${HISTORY_LIMIT + 4}`);
    expect(entries[entries.length - 1].text).toBe("Reading 5");
  });

  it("keeps only well-formed, unique entries from stored JSON", () => {
    expect(normalizeHistory(null)).toEqual([]);
    expect(normalizeHistory("nope")).toEqual([]);
    expect(
      normalizeHistory([
        { text: "one", at: 5 },
        "not an entry",
        { text: "", at: 6 },
        { text: "   ", at: 7 },
        { text: 42, at: 8 },
        { text: "one", at: 9 },
        { text: "two" }
      ])
    ).toEqual([
      { text: "one", at: 5 },
      { text: "two", at: 0 }
    ]);
  });

  it("recovers from corrupt or throwing storage", () => {
    const storage = new MemoryStorage();
    storage.setItem(HISTORY_KEY, "{not json");
    expect(loadHistory(storage)).toEqual([]);
    expect(loadHistory(null)).toEqual([]);
    const throwing: StorageLike = {
      getItem() {
        throw new Error("denied");
      },
      setItem() {
        throw new Error("quota");
      }
    };
    expect(loadHistory(throwing)).toEqual([]);
    expect(() => saveHistory([{ text: "x", at: 1 }], throwing)).not.toThrow();
  });
});
