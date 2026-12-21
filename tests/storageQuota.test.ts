import { afterEach, describe, expect, it, vi } from "vitest";
import { createDebouncedPersistStorage } from "../src/lib/debouncedStorage";

describe("browser storage quota", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("surfaces a quota failure and keeps the pending write in memory", async () => {
    const items = new Map<string, string>();
    const storage = {
      getItem: (key: string) => items.get(key) ?? null,
      setItem: () => {
        throw new DOMException("quota", "QuotaExceededError");
      },
      removeItem: (key: string) => {
        items.delete(key);
      },
    };
    const events: EventTarget = new EventTarget();
    vi.stubGlobal("localStorage", storage);
    vi.stubGlobal("window", events);
    vi.stubGlobal("document", Object.assign(new EventTarget(), { visibilityState: "visible" }));

    const seen: string[] = [];
    events.addEventListener("gmm-storage-quota", (event) => {
      seen.push(String((event as CustomEvent<string>).detail));
    });

    const persist = createDebouncedPersistStorage<{ name: string }>(10);
    persist.setItem("galaxy", { state: { name: "Unsaved galaxy" }, version: 3 });
    persist.flush();

    expect(seen[0]).toMatch(/storage is full/i);
    expect(persist.getItem("galaxy")).toEqual({ state: { name: "Unsaved galaxy" }, version: 3 });
  });
});
