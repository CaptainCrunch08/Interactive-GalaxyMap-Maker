import { describe, expect, it } from "vitest";
import { getSymbolCatalog } from "../src/lib/symbolCatalog";
import { assertSafeCampaignImages, isSafeSymbolUrl, safeSymbolSrc } from "../src/lib/symbolUrl";
import { parseCampaignJson } from "../src/lib/io";

describe("symbol image URLs", () => {
  it("accepts catalog SVGs and imported raster data URLs", () => {
    const catalog = getSymbolCatalog()[0]!;
    expect(isSafeSymbolUrl(catalog.imageDataUrl)).toBe(true);
    expect(isSafeSymbolUrl("data:image/png;base64,QQ==")).toBe(true);
    expect(isSafeSymbolUrl("data:image/jpeg;base64,/9j/")).toBe(true);
    expect(isSafeSymbolUrl("data:image/webp;base64,UklGRg==")).toBe(true);
  });

  it("rejects remote, script, and unexpected schemes", () => {
    for (const url of [
      "https://evil.example/x.png",
      "http://evil.example/x.png",
      "javascript:alert(1)",
      "data:text/html,<script>alert(1)</script>",
      "blob:https://galaxymapmaker.com/1",
      "//evil.example/x.png",
    ]) {
      expect(isSafeSymbolUrl(url)).toBe(false);
      expect(safeSymbolSrc(url)).toBeUndefined();
    }
  });

  it("still loads a legacy campaign that contains an unsupported symbol URL", () => {
    const parsed = parseCampaignJson(
      JSON.stringify({
        version: 1,
        name: "Legacy",
        factions: [],
        systems: [],
        planets: [],
        symbols: [{ id: "s1", name: "Old", imageDataUrl: "https://cdn.example/old.png" }],
      }),
    );
    expect(parsed.symbols?.[0]?.imageDataUrl).toBe("https://cdn.example/old.png");
    expect(safeSymbolSrc(parsed.symbols?.[0]?.imageDataUrl)).toBeUndefined();
  });

  it("rejects unsafe images on cloud writes", () => {
    expect(() =>
      assertSafeCampaignImages({
        symbols: [{ id: "s1", name: "X", imageDataUrl: "https://evil.example/x.png" }],
      }),
    ).toThrow(/data URLs/);
  });
});
