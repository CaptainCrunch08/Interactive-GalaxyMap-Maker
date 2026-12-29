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

type ServerMap = {
  rev: number;
  campaign: Campaign;
  role: "owner" | "gm" | "player" | "viewer";
  playerId?: string;
  lastSaveId?: string;
  /** Applied action ids → revision they produced. */
  actions?: Map<string, number>;
};
/**
 * `fail`: the next write throws a network error, either before it reaches the
 * server ("offline") or after it committed ("lost-response").
 */
const server = vi.hoisted(() => ({
  maps: new Map<string, ServerMap>(),
  calls: [] as { op: string; id: string; name: string; saveId?: string }[],
  fullReads: 0,
  fail: null as null | "offline" | "lost-response",
  /** Resolves to let a held PUT continue (overlapping-save tests). */
  holdPut: null as null | Promise<void>,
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
    playerId: m.playerId ?? `pid-${id}`,
  });
  const takeFailure = () => {
    const f = server.fail;
    server.fail = null;
    return f;
  };
  return {
    ...actual,
    listCloudMaps: async () => [...server.maps].map(([id, m]) => meta(id, m)),
    getCloudMap: async (id: string) => {
      const m = server.maps.get(id);
      if (!m) throw new actual.CloudApiError("Not found", 404);
      server.fullReads++;
      return { ...meta(id, m), campaign: structuredClone(m.campaign) };
    },
    getCloudMapIfChanged: async (id: string, known: { revision: number; role: string }) => {
      const m = server.maps.get(id);
      if (!m) throw new actual.CloudApiError("Not found", 404);
      if (m.rev === known.revision && m.role === known.role) return null;
      server.fullReads++;
      return { ...meta(id, m), campaign: structuredClone(m.campaign) };
    },
    getCloudMapLive: async (id: string, etag?: string) => {
      const m = server.maps.get(id);
      if (!m) throw new actual.CloudApiError("Not found", 404);
      const role = m.role;
      const revision = m.rev;
      const stamp = "test";
      const next = `"live-${revision}-${role}-${stamp}"`;
      if (etag === next) return null;
      const knownRev = etag ? Number(/^"live-(\d+)-/.exec(etag)?.[1]) : null;
      return {
        ...meta(id, m),
        you: m.playerId ?? `pid-${id}`,
        owner: { playerId: m.playerId ?? `pid-${id}`, displayName: null },
        members: [],
        stamp,
        etag: next,
        ...(knownRev === revision ? {} : { play: structuredClone(m.campaign.play ?? null) }),
      };
    },
    putCloudMap: async (
      id: string,
      args: { campaign: Campaign; expectedRevision: number; saveId: string },
    ) => {
      if (server.holdPut) await server.holdPut;
      const failure = takeFailure();
      if (failure === "offline") throw new TypeError("Failed to fetch");
      const m = server.maps.get(id);
      if (!m) throw new actual.CloudApiError("Not found", 404);
      if (m.lastSaveId === args.saveId) return meta(id, m);
      if (m.rev !== args.expectedRevision) {
        throw new actual.CloudApiError("conflict", 409, { code: "revision_conflict" });
      }
      server.calls.push({ op: "put", id, name: args.campaign.name, saveId: args.saveId });
      m.rev++;
      m.lastSaveId = args.saveId;
      m.campaign = structuredClone(args.campaign);
      if (failure === "lost-response") throw new TypeError("Failed to fetch");
      return meta(id, m);
    },
    createCloudMap: async (args: { id: string; campaign: Campaign }) => {
      const failure = takeFailure();
      if (failure === "offline") throw new TypeError("Failed to fetch");
      const existing = server.maps.get(args.id);
      if (existing) return meta(args.id, existing);
      server.calls.push({ op: "create", id: args.id, name: args.campaign.name });
      const m: ServerMap = { rev: 1, campaign: structuredClone(args.campaign), role: "owner" };
      server.maps.set(args.id, m);
      if (failure === "lost-response") throw new TypeError("Failed to fetch");
      return meta(args.id, m);
    },
    deleteCloudMap: async (id: string) => {
      server.maps.delete(id);
    },
    // Mirrors POST /api/maps/:id/actions, using the real server runner.
    postPlayAction: async (
      id: string,
      args: { actionId: string; baseRevision: number; action: import("../src/lib/playActions").PlayAction },
    ) => {
      const failure = takeFailure();
      if (failure === "offline") throw new TypeError("Failed to fetch");
      const m = server.maps.get(id);
      if (!m) throw new actual.CloudApiError("Not found", 404);
      m.actions ??= new Map();
      const done = m.actions.get(args.actionId);
      if (done != null) return { revision: done, duplicate: true };
      if (m.rev !== args.baseRevision) {
        throw new actual.CloudApiError("The campaign changed", 409, { code: "revision_conflict" });
      }
      const { applyPlayAction } = await import("../src/store/playRunner");
      const out = applyPlayAction(m.campaign, args.action, m.playerId ?? `pid-${id}`, {
        runsCampaign: m.role === "owner" || m.role === "gm",
      });
      if (!out.ok) throw new actual.CloudApiError(out.reason, 422, { code: "action_rejected" });
      server.calls.push({ op: "action", id, name: args.action.type, saveId: args.actionId });
      m.rev++;
      m.campaign = structuredClone(out.campaign);
      m.actions.set(args.actionId, m.rev);
      if (failure === "lost-response") throw new TypeError("Failed to fetch");
      return { revision: m.rev, campaign: structuredClone(m.campaign) };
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
  server.fullReads = 0;
  server.fail = null;
  server.holdPut = null;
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
  it("keeps an unpublished local-only galaxy when cloud maps load", async () => {
    await boot("u-local-keep");
    store.getState().setCampaignName("Browser only");
    ws.flushWorkspace();
    server.maps.set("cloud", serverMap("Cloud galaxy"));
    await boot("u-local-keep");
    expect(names()).toEqual(expect.arrayContaining(["Browser only", "Cloud galaxy"]));
    await flush();
    expect(server.maps.get("cloud")!.campaign.name).toBe("Cloud galaxy");
  });

  it("a new account does not upload the starter galaxy until it is changed", async () => {
    await boot("u-new");
    await flush();
    expect(server.calls).toEqual([]);
    rename("My first galaxy");
    await flush();
    expect(server.calls).toMatchObject([{ op: "create", name: "My first galaxy" }]);
  });

  it("a new account that joined a galaxy only shows the shared galaxy", async () => {
    server.maps.set("shared", serverMap("Shared galaxy", "player"));
    await boot("u-joiner");
    expect(names()).toEqual(["Shared galaxy"]);
    await flush();
    expect(server.calls).toEqual([]);
  });

  it("keeps the galaxy that was open across reloads", async () => {
    server.maps.set("a", serverMap("Alpha"));
    server.maps.set("b", serverMap("Beta", "player"));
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
    server.maps.set("shared", serverMap("Theirs", "player"));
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
    server.maps.set("shared", serverMap("Theirs", "player"));
    await boot("u-404");
    store.getState().switchMap("shared");
    server.maps.delete("shared");
    rename("Theirs, edited");
    // Players never upload the campaign; the next poll notices the lost access.
    const stop = sync.enableCloudSync();
    try {
      await sync.pollActiveMapFromCloud();
    } finally {
      stop();
    }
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

describe("phase 3 sync reliability", () => {
  it("a conflict on another owner's galaxy keeps the copy in this browser only", async () => {
    server.maps.set("shared", serverMap("Theirs", "gm"));
    await boot("u-gm-conflict");
    server.maps.get("shared")!.rev = 2;
    server.maps.get("shared")!.campaign.name = "Owner's edit";
    rename("My edit");
    await flush();
    expect(names()).toEqual(["Owner's edit", "My edit (unsynced copy)"]);
    await flush();
    expect(server.calls).toEqual([]);
    // Still local-only after a reload.
    ws.flushWorkspace();
    await boot("u-gm-conflict");
    expect(names()).toContain("My edit (unsynced copy)");
    await flush();
    expect(server.calls).toEqual([]);
  });

  it("overlapping saves run one at a time and never conflict with themselves", async () => {
    server.maps.set("m", serverMap("Galaxy"));
    await boot("u-overlap");
    const stop = sync.enableCloudSync();
    try {
      let release!: () => void;
      server.holdPut = new Promise<void>((r) => (release = r));
      rename("First");
      const first = sync.flushCloudSavesNow();
      rename("Second");
      const second = sync.flushCloudSavesNow();
      server.holdPut = null;
      release();
      await Promise.all([first, second]);
    } finally {
      stop();
    }
    expect(server.calls.map((c) => c.name)).toEqual(["First", "Second"]);
    expect(server.maps.get("m")).toMatchObject({ rev: 3, campaign: { name: "Second" } });
    expect(names()).toEqual(["Second"]);
  });

  it("a save whose response was lost is retried without a false conflict", async () => {
    server.maps.set("m", serverMap("Galaxy"));
    await boot("u-lost");
    rename("Saved once");
    server.fail = "lost-response";
    await expect(flush()).rejects.toThrow("Failed to fetch");
    await flush();
    expect(server.calls).toHaveLength(1);
    expect(server.maps.get("m")!.rev).toBe(2);
    expect(names()).toEqual(["Saved once"]);
  });

  it("publishing a new galaxy after a lost response creates it once", async () => {
    await boot("u-lost-create");
    rename("Brand new");
    server.fail = "lost-response";
    await expect(flush()).rejects.toThrow("Failed to fetch");
    await flush();
    expect(server.calls.filter((c) => c.op === "create")).toHaveLength(1);
    expect(server.maps.size).toBe(1);
    expect(names()).toEqual(["Brand new"]);
  });

  it("offline saves keep the edit, report reconnecting, and upload on retry", async () => {
    server.maps.set("m", serverMap("Galaxy"));
    await boot("u-net");
    const stop = sync.enableCloudSync();
    try {
      server.fail = "offline";
      rename("Kept while offline");
      sync.scheduleCloudSave(0);
      await vi.waitFor(() => expect(sync.getSyncStatus()).toBe("reconnecting"));
      expect(store.getState().campaign.name).toBe("Kept while offline");
      expect(store.getState().cloudSyncHint).toMatch(/kept in this browser/);
      await sync.flushCloudSavesNow();
      expect(sync.getSyncStatus()).toBe("saved");
    } finally {
      stop();
    }
    expect(server.maps.get("m")!.campaign.name).toBe("Kept while offline");
  });

  it("polling an unchanged galaxy does not download it", async () => {
    server.maps.set("m", serverMap("Galaxy"));
    await boot("u-poll");
    const stop = sync.enableCloudSync();
    try {
      server.fullReads = 0;
      await sync.pollActiveMapFromCloud();
      await sync.pollActiveMapFromCloud();
      expect(server.fullReads).toBe(0);
      server.maps.get("m")!.rev = 2;
      server.maps.get("m")!.campaign.name = "Other device";
      await sync.pollActiveMapFromCloud();
      expect(server.fullReads).toBe(1);
      expect(store.getState().campaign.name).toBe("Other device");
    } finally {
      stop();
    }
  });

  it("polls quickly while the tab is open and backs off on failures", () => {
    const now = 10_000_000;
    expect(sync.nextPollDelay(now, now - 1_000, 0)).toBe(2_000);
    expect(sync.nextPollDelay(now, now - 3 * 60_000, 0)).toBe(2_000);
    expect(sync.nextPollDelay(now, now - 30 * 60_000, 0)).toBe(2_000);
    expect(sync.nextPollDelay(now, now, 1)).toBe(2_000);
    expect(sync.nextPollDelay(now, now, 3)).toBe(8_000);
    expect(sync.nextPollDelay(now, now, 20)).toBe(60_000);
  });

  it("the play identity is the campaign player id of the active galaxy (actions below)", async () => {
    server.maps.set("a", { ...serverMap("Alpha"), playerId: "pid-in-a" });
    server.maps.set("b", { ...serverMap("Beta", "player"), playerId: "pid-in-b" });
    await boot("u-identity");
    store.getState().switchMap("a");
    expect(store.getState().cloudUserEmail).toBe("pid-in-a");
    store.getState().switchMap("b");
    expect(store.getState().cloudUserEmail).toBe("pid-in-b");
    sync.setCloudUserId(null);
    expect(store.getState().cloudUserEmail).toBeNull();
  });
});

describe("player gameplay actions", () => {
  /** A running campaign where `pid` holds the active faction and owns `fleet`. */
  async function seatedMap(pid: string, role: ServerMap["role"] = "player") {
    const { federationTurnOrder, bannerFactionId } = await import("../src/lib/federation");
    const { isValidFleetMove } = await import("../src/lib/fleets");
    const { withPlay } = await import("../src/lib/play");
    const base = demo();
    const fleet = base.fleets!.find((f) =>
      base.systems.some((s) => s.id !== f.location.systemId && isValidFleetMove(base, f, { kind: "system", systemId: s.id })),
    )!;
    const root = bannerFactionId(base.factions, fleet.factionId) ?? fleet.factionId;
    const campaign = withPlay(
      { ...base, name: "Campaign" },
      {
        active: true,
        round: 1,
        turnOrder: federationTurnOrder(base.factions),
        activeFactionId: root,
        playerEmailsByFactionId: { [root]: pid },
      },
    );
    const to = campaign.systems.find(
      (s) => s.id !== fleet.location.systemId && isValidFleetMove(campaign, fleet, { kind: "system", systemId: s.id }),
    )!.id;
    const map: ServerMap = { rev: 1, campaign, role, playerId: pid };
    return { map, fleet, to, from: fleet.location.systemId };
  }

  const fleetAt = (id: string) => store.getState().campaign.fleets!.find((f) => f.id === id)!.location.systemId;
  const move = (fleetId: string, systemId: string) =>
    store.getState().moveFleet(fleetId, { kind: "system", systemId });

  it("sends a player's move as an action instead of uploading the campaign", async () => {
    const { map, fleet, to } = await seatedMap("pid-p1");
    server.maps.set("g", map);
    await boot("u-act");
    expect(move(fleet.id, to)).toBe(true);
    expect(fleetAt(fleet.id)).toBe(to);
    expect(sync.pendingPlayActionCount("g")).toBe(1);
    await flush();
    expect(server.calls).toMatchObject([{ op: "action", name: "moveFleet" }]);
    expect(server.maps.get("g")!.rev).toBe(2);
    expect(fleetAt(fleet.id)).toBe(to);
    expect(sync.pendingPlayActionCount("g")).toBe(0);
    expect(store.getState().campaign).toEqual(server.maps.get("g")!.campaign);
  });

  it("sends several queued moves in order against successive revisions", async () => {
    const { map, fleet, to, from } = await seatedMap("pid-p2");
    server.maps.set("g", map);
    await boot("u-act2");
    move(fleet.id, to);
    move(fleet.id, from);
    await flush();
    expect(server.calls.map((c) => c.name)).toEqual(["moveFleet", "moveFleet"]);
    expect(server.maps.get("g")!.rev).toBe(3);
    expect(fleetAt(fleet.id)).toBe(from);
  });

  it("players cannot edit the campaign outside gameplay", async () => {
    const { map, fleet } = await seatedMap("pid-p3");
    server.maps.set("g", map);
    await boot("u-act3");
    rename("Hijacked");
    store.getState().updateFleet(fleet.id, { factionId: fleet.factionId, status: fleet.status });
    store.getState().openGalaxyEditor("factions");
    expect(store.getState().campaign.name).toBe("Campaign");
    expect(store.getState().galaxyEditorOpen).toBe(false);
    expect(store.getState().playMoveHint).toMatch(/Owner or a Game Master/);
    await flush();
    expect(server.calls).toEqual([]);
  });

  it("a move overtaken by another player's action is held for retry", async () => {
    const { map, fleet, to, from } = await seatedMap("pid-p4");
    server.maps.set("g", map);
    await boot("u-act4");
    move(fleet.id, to);
    server.maps.get("g")!.rev = 2;
    await flush();
    expect(server.calls).toEqual([]);
    expect(fleetAt(fleet.id)).toBe(from);
    expect(store.getState().cloudSyncHint).toMatch(/Retry or discard/);
    expect(sync.pendingPlayActionCount("g")).toBe(1);
    expect(sync.heldPlayActions("g")?.count).toBe(1);
    const stop = sync.enableCloudSync();
    try {
      await sync.retryHeldPlayActions("g");
    } finally {
      stop();
    }
    expect(server.calls).toMatchObject([{ op: "action", name: "moveFleet" }]);
    expect(fleetAt(fleet.id)).toBe(to);
    expect(sync.pendingPlayActionCount("g")).toBe(0);
  });

  it("a move the server rejects is reverted with the server's reason", async () => {
    const { map, fleet, to, from } = await seatedMap("pid-p5");
    server.maps.set("g", map);
    await boot("u-act5");
    move(fleet.id, to);
    // The seat changed hands on the server before the move arrived (same revision).
    const play = server.maps.get("g")!.campaign.play!;
    play.playerEmailsByFactionId = Object.fromEntries(
      Object.keys(play.playerEmailsByFactionId ?? {}).map((k) => [k, "someone-else"]),
    );
    await flush();
    expect(fleetAt(fleet.id)).toBe(from);
    expect(store.getState().cloudSyncHint).toMatch(/fleet move was not applied: .*seated player/);
  });

  it("a move whose response was lost is retried with the same id and applied once", async () => {
    const { map, fleet, to } = await seatedMap("pid-p6");
    server.maps.set("g", map);
    await boot("u-act6");
    move(fleet.id, to);
    server.fail = "lost-response";
    await expect(flush()).rejects.toThrow("Failed to fetch");
    await flush();
    expect(server.calls).toHaveLength(1);
    expect(server.maps.get("g")!.rev).toBe(2);
    expect(fleetAt(fleet.id)).toBe(to);
  });

  it("a move made offline survives a reload and is sent afterwards", async () => {
    const { map, fleet, to } = await seatedMap("pid-p7");
    server.maps.set("g", map);
    await boot("u-act7");
    move(fleet.id, to);
    server.fail = "offline";
    await expect(flush()).rejects.toThrow("Failed to fetch");
    ws.flushWorkspace();
    await boot("u-act7");
    expect(sync.pendingPlayActionCount("g")).toBe(1);
    await flush();
    expect(server.calls).toMatchObject([{ op: "action", name: "moveFleet" }]);
    expect(fleetAt(fleet.id)).toBe(to);
  });

  it("spectators cannot act, and owners keep saving whole campaigns", async () => {
    const watcher = await seatedMap("pid-v", "viewer");
    server.maps.set("g", watcher.map);
    await boot("u-watch");
    expect(move(watcher.fleet.id, watcher.to)).toBeUndefined();
    expect(fleetAt(watcher.fleet.id)).toBe(watcher.from);
    expect(store.getState().playMoveHint).toMatch(/Spectators/);

    server.maps.clear();
    const owned = await seatedMap("pid-owner", "owner");
    server.maps.set("own", owned.map);
    await boot("u-owner-act");
    expect(move(owned.fleet.id, owned.to)).toBe(true);
    await flush();
    expect(server.calls).toMatchObject([{ op: "put" }]);
  });

  it("a player can rename a fleet they command", async () => {
    const { map, fleet } = await seatedMap("pid-p8");
    server.maps.set("g", map);
    await boot("u-act8");
    store.getState().updateFleet(fleet.id, { name: "Lance of Dawn" });
    expect(store.getState().campaign.fleets!.find((f) => f.id === fleet.id)!.name).toBe("Lance of Dawn");
    await flush();
    expect(server.calls).toMatchObject([{ op: "action", name: "renameFleet" }]);
    expect(server.maps.get("g")!.campaign.fleets!.find((f) => f.id === fleet.id)!.name).toBe("Lance of Dawn");
  });

  it("spectators cannot open an unprepared planet", async () => {
    const watcher = await seatedMap("pid-v2", "viewer");
    const planet = watcher.map.campaign.planets.find((p) => p.type !== "asteroid_belt")!;
    planet.surfaceReady = false;
    server.maps.set("g", watcher.map);
    await boot("u-watch2");
    store.getState().enterPlanet(planet.id);
    expect(store.getState().viewLevel).not.toBe("planet");
    expect(store.getState().playMoveHint).toMatch(/spectator cannot open/i);
    expect(sync.pendingPlayActionCount("g")).toBe(0);
  });
});
