import { beforeAll, describe, expect, it, vi } from "vitest";

class MemoryStorage {
  private items = new Map<string, string>();
  getItem(key: string) {
    return this.items.get(key) ?? null;
  }
  setItem(key: string, value: string) {
    this.items.set(key, String(value));
  }
  removeItem(key: string) {
    this.items.delete(key);
  }
  keys() {
    return [...this.items.keys()];
  }
}

const storage = new MemoryStorage();
vi.stubGlobal("localStorage", storage);
vi.stubGlobal("window", new EventTarget());
vi.stubGlobal("document", Object.assign(new EventTarget(), { visibilityState: "visible" }));

type Workspace = typeof import("../src/lib/accountWorkspace");
type Store = typeof import("../src/store/useCampaignStore");
let ws: Workspace;
let useCampaignStore: Store["useCampaignStore"];

const LOCAL = "galaxy-campaign-map";
const mapNames = () =>
  Object.values(useCampaignStore.getState().maps).map((c) => c.name);
const stored = (key: string) =>
  JSON.parse(storage.getItem(key) ?? "null") as {
    version: number;
    state: { maps: Record<string, { name: string }> };
  } | null;

async function rename(name: string) {
  useCampaignStore.getState().setCampaignName(name);
  ws.flushWorkspace();
}

beforeAll(async () => {
  ({ useCampaignStore } = await import("../src/store/useCampaignStore"));
  ws = await import("../src/lib/accountWorkspace");
  await useCampaignStore.persist.rehydrate();
});

describe("account workspaces", () => {
  it("keeps the signed-out workspace and each account's cache separate", async () => {
    await rename("Local galaxy");
    expect(stored(LOCAL)?.version).toBe(3);
    expect(ws.readLocalWorkspaceCampaigns().map((c) => c.campaign.name)).toContain("Local galaxy");

    await ws.enterAccountWorkspace("u1");
    expect(mapNames()).not.toContain("Local galaxy");
    await rename("U1 galaxy");

    await ws.enterAccountWorkspace("u2");
    expect(mapNames()).not.toContain("U1 galaxy");
    expect(mapNames()).not.toContain("Local galaxy");
    await rename("U2 galaxy");

    await ws.enterAccountWorkspace("u1");
    expect(mapNames()).toContain("U1 galaxy");
    expect(mapNames()).not.toContain("U2 galaxy");

    // The signed-out workspace was never overwritten by account data.
    const local = Object.values(stored(LOCAL)!.state.maps).map((c) => c.name);
    expect(local).toContain("Local galaxy");
    expect(local).not.toContain("U1 galaxy");
    expect(local).not.toContain("U2 galaxy");
  });

  it("removing an account's cache leaves other workspaces and survives late writes", async () => {
    await ws.enterAccountWorkspace("u2");
    ws.removeAccountCache("u2");
    await rename("Written after removal");
    expect(storage.getItem(ws.accountStorageKey("u2"))).toBeNull();
    expect(storage.getItem(ws.accountStorageKey("u1"))).not.toBeNull();
    expect(storage.getItem(LOCAL)).not.toBeNull();
  });
});
