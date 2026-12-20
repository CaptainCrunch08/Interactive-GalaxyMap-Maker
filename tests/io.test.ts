import { describe, expect, it } from "vitest";
import { parseCampaignJson, serializeCampaign } from "../src/lib/io";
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
    const source = {
      ...demo,
      extensionNote: "unknown-top",
      characters: [character],
      factions: demo.factions.map((f, i) => (i === 0 ? { ...f, customHeraldry: "wolf" } : f)),
    };
    const parsed = parseCampaignJson(serializeCampaign(source as typeof demo));
    expect((parsed as { extensionNote?: string }).extensionNote).toBe("unknown-top");
    expect(parsed.characters[0]?.feats?.[0]?.title).toBe("Held the Gate");
    expect((parsed.characters[0] as { customBanner?: string }).customBanner).toBe("keep-me");
    expect((parsed.factions[0] as { customHeraldry?: string }).customHeraldry).toBe("wolf");
    expect(parsed.fleets?.length).toBe(demo.fleets?.length);
    expect(parsed.battleLog).toBeDefined();
    expect(parsed.timeline).toBeDefined();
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
  });
});
