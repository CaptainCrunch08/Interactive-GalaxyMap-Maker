import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Campaign } from "../src/types/campaign";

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

type ServerMap = { rev: number; campaign: Campaign; role: "owner" | "editor" | "viewer" };
const server = vi.hoisted(() => ({
  maps: new Map<string, ServerMap>(),
  calls: [] as { op: string; id: string; name: string }[],
}));

vi.mock("../src/lib/cloudMapsApi", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/lib/cloudMapsApi")>();
  const meta = (id: string, m: ServerMap) => ({
    id,
    name: m.campaign.name,
    updatedAt: "",
    createdAt: "",
    revision: m.rev,
    role: m.role,
    ownerId: "",
  });
  return {
    ...actual,
    listCloudMaps: async () => [...server.maps].map(([id, m]) => meta(id, m)),
    getCloudMap: async (id: string) => {
      const m = server.maps.get(id);
      if (!m) throw new actual.CloudApiError("Not found", 404);
      return { ...meta(id, m), campaign: structuredClone(m.campaign) };
    },
    putCloudMap: async (id: string, args: { campaign: Campaign; expectedRevision: number }) => {
      const m = server.maps.get(id);
      if (!m) throw new actual.CloudApiError("Not found", 404);
      if (m.rev !== args.expectedRevision) {
        throw new actual.CloudApiError("conflict", 409, { code: "revision_conflict" });
      }
      server.calls.push({ op: "put", id, name: args.campaign.name });
      m.rev++;
      m.campaign = structuredClone(args.campaign);
      return meta(id, m);
    },
    createCloudMap: async (args: { id: string; campaign: Campaign }) => {
      server.calls.push({ op: "create", id: args.id, name: args.campaign.name });
      const m: ServerMap = { rev: 1, campaign: structuredClone(args.campaign), role: "owner" };
      server.maps.set(args.id, m);
      return meta(args.id, m);
    },
    deleteCloudMap: async (id: string) => {
      server.maps.delete(id);
    },
  };
});

type Sync = typeof import("../src/lib/cloudSync");
type Workspace = typeof import("../src/lib/accountWorkspace");
let sync: Sync;
let ws: Workspace;
let store: typeof import("../src/store/useCampaignStore").useCampaignStore;
let demo: () => Campaign;

beforeAll(async () => {
  store = (await import("../src/store/useCampaignStore")).useCampaignStore;
  sync = await import("../src/lib/cloudSync");
  ws = await import("../src/lib/accountWorkspace");
  demo = (await import("../src/lib/seed")).createDemoCampaign;
  await store.persist.rehydrate();
});

beforeEach(() => {
  server.maps.clear();
  server.calls = [];
});

/** What CloudBootstrap does on page load for a signed-in account. */
async function boot(userId: string) {
  sync.setCloudUserId(userId);
  const freshWorkspace = await ws.enterAccountWorkspace(userId);
  return sync.hydrateMapsFromCloud({ freshWorkspace });
}

async function flush() {
  const stop = sync.enableCloudSync();
  try {
    await sync.flushCloudSavesNow();
  } finally {
    stop();
  }
}

function serverMap(name: string, role: ServerMap["role"] = "owner", rev = 1): ServerMap {
  return { rev, campaign: { ...demo(), name }, role };
}

const names = () => store.getState().mapOrder.map((id) => store.getState().maps[id]!.name);
const rename = (name: string) => store.getState().setCampaignName(name);

describe("cloud hydration", () => {
  it("a new account does not upload the starter galaxy until it is changed", async () => {
    await boot("u-new");
    await flush();
    expect(server.calls).toEqual([]);
    rename("My first galaxy");
    await flush();
    expect(server.calls).toMatchObject([{ op: "create", name: "My first galaxy" }]);
  });

  it("a new account that joined a galaxy only shows the shared galaxy", async () => {
    server.maps.set("shared", serverMap("Shared galaxy", "editor"));
    await boot("u-joiner");
    expect(names()).toEqual(["Shared galaxy"]);
    await flush();
    expect(server.calls).toEqual([]);
  });

  it("keeps the galaxy that was open across reloads", async () => {
    server.maps.set("a", serverMap("Alpha"));
    server.maps.set("b", serverMap("Beta", "editor"));
    await boot("u-active");
    store.getState().switchMap("b");
    ws.flushWorkspace();
    await boot("u-active");
    expect(store.getState().campaign.name).toBe("Beta");
  });

  it("uploads edits made while offline when the cloud has not changed", async () => {
    server.maps.set("m", serverMap("Galaxy"));
    await boot("u-offline");
    rename("Edited offline");
    ws.flushWorkspace();

    const result = await boot("u-offline");
    expect(result.conflicts).toEqual([]);
    expect(store.getState().campaign.name).toBe("Edited offline");
    await flush();
    expect(server.maps.get("m")).toMatchObject({ rev: 2, campaign: { name: "Edited offline" } });
  });

  it("keeps edits made after a page load that could not reach the cloud", async () => {
    server.maps.set("m", serverMap("Galaxy"));
    await boot("u-unreachable");
    ws.flushWorkspace();

    const api = await import("../src/lib/cloudMapsApi");
    const list = vi.spyOn(api, "listCloudMaps").mockRejectedValueOnce(new TypeError("offline"));
    await expect(boot("u-unreachable")).rejects.toThrow("offline");
    list.mockRestore();
    rename("Edited while unreachable");
    ws.flushWorkspace();

    await boot("u-unreachable");
    expect(store.getState().campaign.name).toBe("Edited while unreachable");
    await flush();
    expect(server.maps.get("m")!.campaign.name).toBe("Edited while unreachable");
  });

  it("keeps offline edits as a copy when another device saved a newer version", async () => {
    server.maps.set("m", serverMap("Galaxy"));
    await boot("u-conflict");
    rename("My offline edit");
    ws.flushWorkspace();
    server.maps.get("m")!.rev = 2;
    server.maps.get("m")!.campaign.name = "Their edit";

    const result = await boot("u-conflict");
    expect(result.conflicts).toEqual(["My offline edit"]);
    expect(names()).toEqual(["Their edit", "My offline edit (unsynced copy)"]);
    await flush();
    expect(server.calls).toMatchObject([{ op: "create", name: "My offline edit (unsynced copy)" }]);
    expect(server.maps.get("m")!.campaign.name).toBe("Their edit");
  });

  it("a stale cache without local edits simply takes the newer cloud version", async () => {
    server.maps.set("m", serverMap("Galaxy"));
    await boot("u-stale");
    server.maps.get("m")!.rev = 5;
    server.maps.get("m")!.campaign.name = "Newer";
    const result = await boot("u-stale");
    expect(result.conflicts).toEqual([]);
    expect(names()).toEqual(["Newer"]);
  });

  it("drops a shared galaxy from this browser once access is removed, without uploading it", async () => {
    server.maps.set("own", serverMap("Mine"));
    server.maps.set("shared", serverMap("Theirs", "editor"));
    await boot("u-revoked");
    store.getState().switchMap("shared");
    rename("Theirs, edited");
    ws.flushWorkspace();
    server.maps.delete("shared");

    await boot("u-revoked");
    expect(names()).toEqual(["Mine"]);
    await flush();
    expect(server.calls).toEqual([]);
    ws.flushWorkspace();
    expect(localStorage.getItem(ws.accountStorageKey("u-revoked"))).not.toContain("Theirs");
  });
});

describe("saving", () => {
  it("a save rejected as a conflict keeps local changes as a copy", async () => {
    server.maps.set("m", serverMap("Galaxy"));
    await boot("u-409");
    server.maps.get("m")!.rev = 2;
    server.maps.get("m")!.campaign.name = "Other device";
    rename("Mine");
    await flush();
    expect(store.getState().maps["m"]!.name).toBe("Other device");
    expect(names()).toContain("Mine (unsynced copy)");
    await flush();
    expect(server.calls).toMatchObject([{ op: "create", name: "Mine (unsynced copy)" }]);
  });

  it("losing access while editing removes the shared galaxy and uploads nothing", async () => {
    server.maps.set("own", serverMap("Mine"));
    server.maps.set("shared", serverMap("Theirs", "editor"));
    await boot("u-404");
    store.getState().switchMap("shared");
    server.maps.delete("shared");
    rename("Theirs, edited");
    await flush();
    expect(names()).toEqual(["Mine"]);
    await flush();
    expect(server.calls).toEqual([]);
  });
});

describe("account isolation", () => {
  it("another account's unsynced cache is never uploaded by the next account", async () => {
    server.maps.set("a-map", serverMap("A's galaxy"));
    await boot("u-a");
    rename("A's private edit");
    ws.flushWorkspace();

    server.maps.clear();
    server.maps.set("b-map", serverMap("B's galaxy"));
    await boot("u-b");
    expect(names()).toEqual(["B's galaxy"]);
    rename("B's edit");
    await flush();
    expect(server.calls.map((c) => c.name)).toEqual(["B's edit"]);
    expect(server.calls.some((c) => c.name.startsWith("A's"))).toBe(false);
  });
});
