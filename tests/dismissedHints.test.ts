import { afterEach, describe, expect, it, vi } from "vitest";
import {
  STRATEGIC_HINT_ID,
  dismissHint,
  isHintDismissed,
  strategicHintPlayerKey,
} from "../src/lib/dismissedHints";

describe("dismissed strategic hints", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("keeps a closed hint hidden for that player only", () => {
    const items = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => items.get(key) ?? null,
      setItem: (key: string, value: string) => {
        items.set(key, value);
      },
      removeItem: (key: string) => {
        items.delete(key);
      },
    });

    const scott = strategicHintPlayerKey({
      cloudPlayerId: "player-scott",
      mapId: "map-a",
      factionId: "faction-a",
    });
    const other = strategicHintPlayerKey({
      cloudPlayerId: "player-other",
      mapId: "map-a",
      factionId: "faction-a",
    });

    expect(isHintDismissed(scott, STRATEGIC_HINT_ID)).toBe(false);
    dismissHint(scott, STRATEGIC_HINT_ID);
    expect(isHintDismissed(scott, STRATEGIC_HINT_ID)).toBe(true);
    expect(isHintDismissed(other, STRATEGIC_HINT_ID)).toBe(false);
  });

  it("separates hotseat factions when nobody is signed in", () => {
    const imperium = strategicHintPlayerKey({
      cloudPlayerId: null,
      mapId: "map-a",
      factionId: "imperium",
    });
    const tau = strategicHintPlayerKey({
      cloudPlayerId: null,
      mapId: "map-a",
      factionId: "tau",
    });
    expect(imperium).not.toBe(tau);
  });
});
