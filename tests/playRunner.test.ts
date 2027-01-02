import { beforeAll, describe, expect, it } from "vitest";
import type { Campaign, Fleet } from "../src/types/campaign";
import { normalizeCampaignPlay } from "../src/types/campaign";

// No window / document / localStorage stubs: the runner must work on the server.
type Runner = typeof import("../src/store/playRunner");
let runner: Runner;
let parsePlayAction: typeof import("../src/lib/playActions").parsePlayAction;
let base: Campaign;
let fleet: Fleet;
let root: string;
let destinations: string[];

beforeAll(async () => {
  runner = await import("../src/store/playRunner");
  ({ parsePlayAction } = await import("../src/lib/playActions"));
  const { createDemoCampaign } = await import("../src/lib/seed");
  const { federationTurnOrder, bannerFactionId } = await import("../src/lib/federation");
  const { isValidFleetMove } = await import("../src/lib/fleets");
  const { withPlay } = await import("../src/lib/play");
  const demo = createDemoCampaign();
  const turnOrder = federationTurnOrder(demo.factions);
  fleet = (demo.fleets ?? []).find((f) =>
    demo.systems.some(
      (s) => s.id !== f.location.systemId && isValidFleetMove(demo, f, { kind: "system", systemId: s.id }),
    ),
  )!;
  root = bannerFactionId(demo.factions, fleet.factionId) ?? fleet.factionId;
  destinations = demo.systems
    .filter((s) => s.id !== fleet.location.systemId && isValidFleetMove(demo, fleet, { kind: "system", systemId: s.id }))
    .map((s) => s.id);
  base = withPlay(demo, {
    active: true,
    round: 1,
    turnOrder,
    activeFactionId: root,
    playerEmailsByFactionId: { [root]: "p1" },
    playerOrder: ["p1", "p2"],
  });
});

const move = (systemId: string) =>
  ({ type: "moveFleet", args: [fleet.id, { kind: "system", systemId }] }) as const;

describe("server play runner", () => {
  it("moves the seated player's fleet and spends a move point", () => {
    const before = JSON.stringify(base);
    const out = runner.applyPlayAction(base, move(destinations[0]!), "p1");
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    const moved = out.campaign.fleets!.find((f) => f.id === fleet.id)!;
    expect(moved.location.systemId).toBe(destinations[0]);
    expect(normalizeCampaignPlay(out.campaign.play).fleetMovementUsed?.[fleet.id]).toBe(1);
    expect(JSON.stringify(base)).toBe(before);
  });

  it("rejects other players and anonymous callers on a seated turn", () => {
    for (const actor of ["p2", null]) {
      const out = runner.applyPlayAction(base, move(destinations[0]!), actor);
      expect(out).toMatchObject({ ok: false });
      if (!out.ok) expect(out.reason).toMatch(/seated player/);
    }
  });

  it("enforces move points across successive actions", () => {
    const hops = [destinations[0]!, fleet.location.systemId, destinations[0]!];
    let campaign = base;
    for (const systemId of hops) {
      const out = runner.applyPlayAction(campaign, move(systemId), "p1");
      expect(out.ok).toBe(true);
      if (out.ok) campaign = out.campaign;
    }
    expect(normalizeCampaignPlay(campaign.play).fleetMovementUsed?.[fleet.id]).toBe(3);
    const out = runner.applyPlayAction(campaign, move(fleet.location.systemId), "p1");
    expect(out).toMatchObject({ ok: false });
    if (!out.ok) expect(out.reason).toMatch(/move points/);
  });

  it("ends the turn once and hands it to the next faction", () => {
    const out = runner.applyPlayAction(base, { type: "endTurn", args: [] }, "p1");
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    const play = normalizeCampaignPlay(out.campaign.play);
    expect(play.activeFactionId).not.toBe(root);
  });

  it("blocks fleet transfers for units the caller does not command", () => {
    const enemy = base.fleets!.find((f) => f.factionId !== fleet.factionId)!;
    const out = runner.applyPlayAction(
      base,
      { type: "transferFleetPower", args: [enemy.id, enemy.id] },
      "p1",
    );
    expect(out).toMatchObject({ ok: false });
  });

  it("validates action shape and rejects unknown actions", () => {
    expect(parsePlayAction({ type: "deleteFaction", args: ["x"] })).toMatchObject({ ok: false, error: "Unknown action" });
    expect(parsePlayAction({ type: "moveFleet", args: ["f"] })).toMatchObject({ ok: false });
    expect(parsePlayAction({ type: "moveFleet", args: ["f", { kind: "system", systemId: "s", extra: 1 }] })).toMatchObject({ ok: false });
    expect(parsePlayAction({ type: "__proto__", args: [] })).toMatchObject({ ok: false });
    expect(parsePlayAction(move("s1"))).toMatchObject({ ok: true });
  });

  it("rejects fleet movement when the military module is turned off", async () => {
    const { presetProjectConfig } = await import("../src/lib/projectConfig");
    const campaign = { ...base, project: presetProjectConfig("universe") };
    const out = runner.applyPlayAction(campaign, move(destinations[0]!), "p1");
    expect(out).toMatchObject({ ok: false });
    if (!out.ok) expect(out.reason).toMatch(/Military/);
  });

  it("rejects fleet movement when the stored project is unreadable", () => {
    const campaign = { ...base, project: { configVersion: 99, preset: "strategic" } };
    const out = runner.applyPlayAction(campaign, move(destinations[0]!), "p1");
    expect(out).toMatchObject({ ok: false });
    if (!out.ok) expect(out.reason).toMatch(/Military/);
  });

  it("prepares an unopened planet surface of an older save once", () => {
    const planet = { ...base.planets.find((p) => p.type !== "asteroid_belt")!, surfaceReady: false };
    const legacy = { ...base, planets: base.planets.map((p) => (p.id === planet.id ? planet : p)) };
    const first = runner.preparePlanetSurface(legacy, planet.id);
    expect(first && "campaign" in first).toBe(true);
    if (!first || !("campaign" in first)) return;
    expect(first.campaign.planets.find((p) => p.id === planet.id)!.surfaceReady).toBe(true);
    expect(runner.preparePlanetSurface(first.campaign, planet.id)).toBeNull();
  });
});
