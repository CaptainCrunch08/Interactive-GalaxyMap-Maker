import { describe, expect, it } from "vitest";
import { generateGalaxyCampaign } from "../src/lib/generateGalaxy";
import { parseCampaignJson, serializeCampaign, validateCampaign, validateCampaignJson } from "../src/lib/io";
import { createDemoCampaign } from "../src/lib/seed";

describe("campaign JSON compatibility", () => {
  it("round-trips feats, unknown fields, fleets, battles and history", () => {
    const demo = createDemoCampaign();
    const character = {
      id: "c1",
      name: "Vela",
      title: "Captain",
      status: "alive" as const,
      location: "",
      feats: [{ id: "f1", title: "Held the Gate", detail: "Round 2" }],
      customBanner: "keep-me",
    };
    const planet = demo.planets.find((p) => (p.structures?.length ?? 0) > 0) ?? demo.planets[0]!;
    const source = {
      ...demo,
      extensionNote: "unknown-top",
      characters: [character],
      symbols: [{ id: "sym-1", name: "Wolf", imageDataUrl: "data:image/png;base64,QQ==", customTint: "gold" }],
      factions: demo.factions.map((f, i) => (i === 0 ? { ...f, customHeraldry: "wolf" } : f)),
      planets: demo.planets.map((p) =>
        p.id === planet.id
          ? {
              ...p,
              customClimate: "ash",
              structures: [
                ...(p.structures ?? []),
                {
                  id: "st-keep",
                  name: "Keep",
                  kind: "outpost" as const,
                  tileIndex: 0,
                  dir: { x: 0, y: 1, z: 0 },
                  notes: "",
                  customWard: "north",
                },
              ],
            }
          : p,
      ),
    };
    const parsed = parseCampaignJson(serializeCampaign(source as typeof demo));
    expect((parsed as { extensionNote?: string }).extensionNote).toBe("unknown-top");
    expect(parsed.characters[0]?.feats?.[0]?.title).toBe("Held the Gate");
    expect((parsed.characters[0] as { customBanner?: string }).customBanner).toBe("keep-me");
    expect((parsed.factions[0] as { customHeraldry?: string }).customHeraldry).toBe("wolf");
    expect(parsed.symbols[0]?.name).toBe("Wolf");
    expect((parsed.symbols[0] as { customTint?: string }).customTint).toBe("gold");
    const kept = parsed.planets.find((p) => p.id === planet.id);
    expect(kept?.structures.some((s) => s.id === "st-keep")).toBe(true);
    expect((kept as { customClimate?: string }).customClimate).toBe("ash");
    expect(parsed.fleets?.length).toBe(demo.fleets?.length);
    expect(parsed.planets[0]?.battles).toEqual(demo.planets[0]?.battles);
    expect(parsed.battleLog).toBeDefined();
    expect(parsed.timeline?.frames.length).toBe(demo.timeline?.frames.length);
    expect(parsed.timeline?.events).toEqual(demo.timeline?.events);
  });

  it("round-trips a generated medium galaxy used as a representative large campaign", () => {
    const generated = generateGalaxyCampaign("medium", "Fixture medium", 42);
    const parsed = parseCampaignJson(serializeCampaign(generated));
    expect(parsed.version).toBe(1);
    expect(parsed.systems).toHaveLength(generated.systems.length);
    expect(parsed.planets).toHaveLength(generated.planets.length);
    expect(parsed.fleets?.length).toBe(generated.fleets?.length);
    expect(parsed.factions.map((f) => f.id)).toEqual(generated.factions.map((f) => f.id));
  });

  it("drops malformed play seat values and keeps a version 1 campaign loadable", () => {
    const demo = createDemoCampaign();
    const parsed = parseCampaignJson(
      JSON.stringify({
        ...demo,
        play: {
          active: true,
          round: 1,
          turnOrder: demo.factions.slice(0, 1).map((f) => f.id),
          activeFactionId: demo.factions[0]?.id ?? null,
          playerEmailsByFactionId: { [demo.factions[0]!.id]: "  Seat-1  ", bad: 12 },
          extraSeat: "nope",
        },
      }),
    );
    expect(parsed.play?.playerEmailsByFactionId?.[demo.factions[0]!.id]).toBe("seat-1");
    expect(parsed.play).not.toHaveProperty("extraSeat");
  });

  it("rejects malformed files", () => {
    expect(() => parseCampaignJson("{")).toThrow();
    expect(() => parseCampaignJson(JSON.stringify({ version: 2, name: "x" }))).toThrow();
    expect(() => validateCampaignJson(JSON.stringify({ version: 2, name: "x" }))).toThrow();
    expect(() => validateCampaignJson(serializeCampaign(createDemoCampaign()))).not.toThrow();
    expect(() => validateCampaign(createDemoCampaign())).not.toThrow();
    expect(() => validateCampaign({ version: 2, name: "x" })).toThrow();
  });
});
