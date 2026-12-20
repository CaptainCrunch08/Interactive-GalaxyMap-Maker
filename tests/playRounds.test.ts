import { beforeAll, describe, expect, it, vi } from "vitest";

class MemoryStorage {
  items = new Map<string, string>();
  getItem(key: string) {
    return this.items.get(key) ?? null;
  }
  setItem(key: string, value: string) {
    this.items.set(key, String(value));
  }
  removeItem(key: string) {
    this.items.delete(key);
  }
}

vi.stubGlobal("localStorage", new MemoryStorage());
vi.stubGlobal("window", new EventTarget());
vi.stubGlobal("document", Object.assign(new EventTarget(), { visibilityState: "visible" }));

type Store = typeof import("../src/store/useCampaignStore").useCampaignStore;
let store: Store;
let roots: string[];

const play = () => store.getState().campaign.play!;

beforeAll(async () => {
  store = (await import("../src/store/useCampaignStore")).useCampaignStore;
  const { rootFactions } = await import("../src/lib/federation");
  while (rootFactions(store.getState().campaign.factions).length < 3) store.getState().addFaction();
  roots = rootFactions(store.getState().campaign.factions).map((f) => f.id);
});

describe("campaign rounds", () => {
  it("seats players by account id and rotates one faction per player", () => {
    expect(roots.length).toBeGreaterThanOrEqual(3);
    const s = store.getState();
    s.syncPlayerRoster({ playerOrder: ["owner-id", "p2-id"], displayNames: {} });
    s.setPlayerEmailForFaction(roots[0]!, "p2-id");
    s.setPlayerEmailForFaction(roots[1]!, "p2-id");
    s.setPlayerEmailForFaction(roots[2]!, "owner-id");
    expect(play().playerEmailsByFactionId).toMatchObject({
      [roots[0]!]: "p2-id",
      [roots[1]!]: "p2-id",
      [roots[2]!]: "owner-id",
    });

    expect(store.getState().startPlayCampaign()).toBe(true);
    // Owner's faction leads, then players alternate.
    expect(play().turnOrder.slice(0, 3)).toEqual([roots[2], roots[0], roots[1]]);
    expect(play().activeFactionId).toBe(roots[2]);
  });

  it("does not reseat factions in the middle of a round", () => {
    store.getState().setPlayerEmailForFaction(roots[2]!, "p2-id");
    expect(play().playerEmailsByFactionId?.[roots[2]!]).toBe("owner-id");
    expect(store.getState().playMoveHint).toMatch(/once the current round ends/);
  });

  it("pauses after the last faction until the next round is started", () => {
    const order = [...play().turnOrder];
    for (let i = 0; i < order.length; i++) store.getState().endTurn();
    expect(play()).toMatchObject({ round: 2, activeFactionId: null, roundBreak: true });

    store.getState().endTurn();
    expect(play()).toMatchObject({ round: 2, activeFactionId: null });

    store.getState().startNextRound();
    expect(play().roundBreak).toBeUndefined();
    expect(play().activeFactionId).toBe(order[0]);
    expect(play().turnOrder).toEqual(order);
  });

  it("lets the owner reseat factions between rounds, which rebuilds the circle", () => {
    const order = [...play().turnOrder];
    for (let i = 0; i < order.length; i++) store.getState().endTurn();
    expect(play().roundBreak).toBe(true);

    store.getState().setPlayerEmailForFaction(roots[0]!, "owner-id");
    expect(play().playerEmailsByFactionId?.[roots[0]!]).toBe("owner-id");
    // Owner now holds two factions: owner, p2, owner, keeping the previous seating order.
    expect(play().turnOrder.slice(0, 3)).toEqual([roots[2], roots[1], roots[0]]);

    store.getState().startNextRound();
    expect(play()).toMatchObject({ round: 3, activeFactionId: roots[2] });
  });
});
