import { describe, expect, it } from "vitest";
import * as mapById from "../functions/api/maps/[id]";
import * as actions from "../functions/api/maps/[id]/actions";
import type { Env } from "../functions/types";
import { areFederated, bannerFactionId, federationTurnOrder } from "../src/lib/federation";
import { isValidFleetMove } from "../src/lib/fleets";
import { withPlay } from "../src/lib/play";
import { createDemoCampaign } from "../src/lib/seed";
import { presetProjectConfig } from "../src/lib/projectConfig";
import type { Campaign, Fleet } from "../src/types/campaign";
import { normalizeCampaignPlay } from "../src/types/campaign";
import { call, createMap, grant, playerIdOf, setup, signedIn } from "./apiHarness";

const params = { id: "m1" };

type Reply = { status: number; body: Record<string, any> };

/**
 * Owner plus: alice (seated on the fleet's faction), carol (alice's co-player),
 * bob (seated on the next faction) and a spectator. Alice's faction is active.
 */
async function fixture(adjust?: (campaign: Campaign, fleet: Fleet) => Campaign) {
  const ctx = setup();
  const { env, db } = ctx;
  const owner = await signedIn(db, env, "owner");
  const alice = await signedIn(db, env, "alice");
  const carol = await signedIn(db, env, "carol");
  const bob = await signedIn(db, env, "bob");
  const spectator = await signedIn(db, env, "spectator");
  await createMap(env, owner, "m1");
  const ids = {
    owner: playerIdOf(db, "m1", "owner"),
    alice: grant(db, "m1", "alice", "player"),
    carol: grant(db, "m1", "carol", "player"),
    bob: grant(db, "m1", "bob", "player"),
  };
  grant(db, "m1", "spectator", "viewer");

  const demo = createDemoCampaign();
  const fleet = (demo.fleets ?? []).find((f) =>
    demo.systems.some((s) => s.id !== f.location.systemId && isValidFleetMove(demo, f, { kind: "system", systemId: s.id })),
  )!;
  const rootA = bannerFactionId(demo.factions, fleet.factionId) ?? fleet.factionId;
  const others = federationTurnOrder(demo.factions).filter((id) => id !== rootA);
  const rootB = others[0]!;
  const seats: Record<string, string> = { [rootA]: ids.alice, [rootB]: ids.bob };
  for (const id of others.slice(1)) seats[id] = ids.owner;
  let campaign = withPlay(demo, {
    active: true,
    round: 1,
    turnOrder: [rootA, ...others],
    activeFactionId: rootA,
    playerEmailsByFactionId: seats,
    coPlayersByFactionId: { [rootA]: [ids.carol] },
    playerOrder: [ids.alice, ids.bob, ids.owner],
  });
  if (adjust) campaign = adjust(campaign, fleet);
  const seeded = await call(env, mapById.onRequestPut, "/api/maps/m1", {
    method: "PUT",
    cookie: owner,
    params,
    body: { campaign, expectedRevision: 1 },
  });
  expect(seeded.status).toBe(200);

  const destinations = campaign.systems
    .filter((s) => s.id !== fleet.location.systemId && isValidFleetMove(campaign, fleet, { kind: "system", systemId: s.id }))
    .map((s) => s.id);
  return { ...ctx, owner, alice, carol, bob, spectator, ids, fleet, rootA, rootB, others, destinations };
}

function act(env: Env, cookie: string, action: unknown, baseRevision: unknown, actionId: unknown = crypto.randomUUID()) {
  return call(env, actions.onRequestPost, "/api/maps/m1/actions", {
    method: "POST",
    cookie,
    params,
    body: { actionId, baseRevision, action },
  }).then(async (res): Promise<Reply> => ({ status: res.status, body: await res.json() }));
}

const moveFleet = (fleetId: string, systemId: string) => ({
  type: "moveFleet",
  args: [fleetId, { kind: "system", systemId }],
});

async function stored(env: Env, cookie: string): Promise<{ revision: number; campaign: Campaign }> {
  const res = await call(env, mapById.onRequestGet, "/api/maps/m1", { cookie, params });
  return (await res.json()) as { revision: number; campaign: Campaign };
}

const fleetIn = (campaign: Campaign, id: string) => campaign.fleets!.find((f) => f.id === id)!;
const mpUsed = (campaign: Campaign, id: string) => normalizeCampaignPlay(campaign.play).fleetMovementUsed?.[id] ?? 0;

describe("server-authoritative gameplay actions", () => {
  it("the seated player moves their own fleet and the server computes the result", async () => {
    const { env, alice, fleet, destinations } = await fixture();
    const res = await act(env, alice, moveFleet(fleet.id, destinations[0]!), 2);
    expect(res.status).toBe(200);
    expect(res.body.revision).toBe(3);
    expect(fleetIn(res.body.campaign, fleet.id).location.systemId).toBe(destinations[0]);
    const saved = await stored(env, alice);
    expect(saved.revision).toBe(3);
    expect(fleetIn(saved.campaign, fleet.id).location.systemId).toBe(destinations[0]);
    expect(mpUsed(saved.campaign, fleet.id)).toBe(1);
  });

  it("a co-player shares the faction's turn", async () => {
    const { env, carol, fleet, destinations } = await fixture();
    expect((await act(env, carol, moveFleet(fleet.id, destinations[0]!), 2)).status).toBe(200);
  });

  it("other players, spectators and the owner cannot command a seated faction", async () => {
    const { env, db, owner, bob, spectator, fleet, destinations } = await fixture();
    const action = moveFleet(fleet.id, destinations[0]!);
    expect(await act(env, bob, action, 2)).toMatchObject({ status: 403, body: { code: "not_your_turn" } });
    expect(await act(env, spectator, action, 2)).toMatchObject({ status: 403, body: { code: "viewer_readonly" } });
    // The owner may run actions, but the store rules still reserve units for the seated player.
    expect(await act(env, owner, action, 2)).toMatchObject({ status: 422, body: { code: "action_rejected" } });
    expect(db.rows(`SELECT revision FROM maps`)).toEqual([{ revision: 2 }]);
  });

  it("rejects unknown, malformed and unidentified actions", async () => {
    const { env, alice, fleet } = await fixture();
    expect(await act(env, alice, { type: "deleteFaction", args: ["x"] }, 2)).toMatchObject({
      status: 400,
      body: { code: "invalid_action" },
    });
    expect((await act(env, alice, { type: "moveFleet", args: [fleet.id] }, 2)).status).toBe(400);
    expect((await act(env, alice, { type: "constructor", args: [] }, 2)).status).toBe(400);
    expect((await act(env, alice, moveFleet(fleet.id, "x"), 2, "short")).status).toBe(400);
    expect((await act(env, alice, moveFleet(fleet.id, "x"), "2")).status).toBe(428);
  });

  it("explains rule violations without committing", async () => {
    const { env, db, alice, fleet } = await fixture();
    const res = await act(env, alice, moveFleet(fleet.id, "no-such-system"), 2);
    expect(res).toMatchObject({ status: 422, body: { code: "action_rejected", action: "moveFleet" } });
    expect(typeof res.body.error).toBe("string");
    expect(db.rows(`SELECT revision FROM maps`)).toEqual([{ revision: 2 }]);
  });

  it("rejects actions based on a stale revision", async () => {
    const { env, alice, fleet, destinations } = await fixture();
    expect(await act(env, alice, moveFleet(fleet.id, destinations[0]!), 1)).toMatchObject({
      status: 409,
      body: { code: "revision_conflict", revision: 2 },
    });
  });

  it("a retried action is applied once, even after later actions", async () => {
    const { env, db, alice, fleet, destinations } = await fixture();
    const id = crypto.randomUUID();
    const first = await act(env, alice, moveFleet(fleet.id, destinations[0]!), 2, id);
    expect(first.status).toBe(200);
    expect(await act(env, alice, moveFleet(fleet.id, destinations[0]!), 2, id)).toMatchObject({
      status: 200,
      body: { revision: 3, duplicate: true },
    });
    expect((await act(env, alice, moveFleet(fleet.id, fleet.location.systemId), 3)).status).toBe(200);
    expect(await act(env, alice, moveFleet(fleet.id, destinations[0]!), 2, id)).toMatchObject({
      status: 200,
      body: { revision: 3, duplicate: true },
    });
    const saved = await stored(env, alice);
    expect(saved.revision).toBe(4);
    expect(mpUsed(saved.campaign, fleet.id)).toBe(2);
    expect(db.rows(`SELECT COUNT(*) AS n FROM map_actions`)).toEqual([{ n: 2 }]);
  });

  it("concurrent copies of one action apply once", async () => {
    const { env, alice, fleet, destinations } = await fixture();
    const id = crypto.randomUUID();
    const replies = await Promise.all([
      act(env, alice, moveFleet(fleet.id, destinations[0]!), 2, id),
      act(env, alice, moveFleet(fleet.id, destinations[0]!), 2, id),
    ]);
    expect(replies.map((r) => r.status)).toEqual([200, 200]);
    expect(replies.filter((r) => r.body.duplicate)).toHaveLength(1);
    const saved = await stored(env, alice);
    expect(saved.revision).toBe(3);
    expect(mpUsed(saved.campaign, fleet.id)).toBe(1);
  });

  it("co-players cannot both spend from the same revision", async () => {
    const { env, r2, alice, carol, fleet, destinations } = await fixture();
    // Carol's action commits while Alice's is between reading and committing.
    const put = r2.put.bind(r2);
    let interleaved = false;
    r2.put = async (key, body) => {
      if (!interleaved) {
        interleaved = true;
        r2.put = put;
        expect((await act(env, carol, moveFleet(fleet.id, destinations[0]!), 2)).status).toBe(200);
      }
      await put(key, body);
    };
    const res = await act(env, alice, moveFleet(fleet.id, destinations[0]!), 2);
    expect(res).toMatchObject({ status: 409, body: { code: "revision_conflict" } });
    const saved = await stored(env, alice);
    expect(saved.revision).toBe(3);
    expect(mpUsed(saved.campaign, fleet.id)).toBe(1);
  });

  it("a unit cannot exceed its movement allowance", async () => {
    const { env, alice, fleet, destinations } = await fixture();
    const hops = [destinations[0]!, fleet.location.systemId, destinations[0]!, fleet.location.systemId];
    const replies: Reply[] = [];
    let revision = 2;
    for (const systemId of hops) {
      const res = await act(env, alice, moveFleet(fleet.id, systemId), revision);
      replies.push(res);
      if (res.status === 200) revision = res.body.revision;
    }
    expect(replies.map((r) => r.status)).toEqual([200, 200, 200, 422]);
    expect(replies[3]!.body.error).toMatch(/move points/);
  });

  it("revoking membership while an action is in flight blocks its commit", async () => {
    const { env, db, r2, alice, fleet, destinations } = await fixture();
    const put = r2.put.bind(r2);
    r2.put = async (key, body) => {
      db.sqlite.prepare(`DELETE FROM map_access WHERE user_id = 'alice'`).run();
      await put(key, body);
    };
    expect(await act(env, alice, moveFleet(fleet.id, destinations[0]!), 2)).toMatchObject({
      status: 403,
      body: { code: "access_revoked" },
    });
    expect(db.rows(`SELECT revision FROM maps`)).toEqual([{ revision: 2 }]);
  });
});

describe("server-computed turns", () => {
  it("advances exactly once per turn, pauses between rounds, and only runners start the next", async () => {
    const { env, owner, alice, carol, bob, rootA, rootB, others } = await fixture();
    const endTurn = { type: "endTurn", args: [] };
    const first = await act(env, alice, endTurn, 2);
    expect(first.status).toBe(200);
    expect(normalizeCampaignPlay(first.body.campaign.play).activeFactionId).toBe(rootB);
    // A co-player pressing End Turn on the same revision cannot skip Bob's turn.
    expect((await act(env, carol, endTurn, 2)).status).toBe(409);
    expect(await act(env, alice, endTurn, 3)).toMatchObject({ status: 403, body: { code: "not_your_turn" } });

    let revision = 3;
    const bobEnds = await act(env, bob, endTurn, revision);
    expect(bobEnds.status).toBe(200);
    revision = bobEnds.body.revision;
    // The owner holds the remaining seats and may also end turns as an override.
    for (let i = 1; i < others.length; i++) {
      const res = await act(env, owner, endTurn, revision);
      expect(res.status).toBe(200);
      revision = res.body.revision;
    }
    const saved = await stored(env, owner);
    expect(normalizeCampaignPlay(saved.campaign.play)).toMatchObject({ round: 2, roundBreak: true, activeFactionId: null });

    expect(await act(env, alice, endTurn, revision)).toMatchObject({ status: 403, body: { code: "not_your_turn" } });
    expect(await act(env, alice, { type: "startNextRound", args: [] }, revision)).toMatchObject({
      status: 403,
      body: { code: "forbidden_role" },
    });
    const next = await act(env, owner, { type: "startNextRound", args: [] }, revision);
    expect(next.status).toBe(200);
    expect(normalizeCampaignPlay(next.body.campaign.play)).toMatchObject({ round: 2, activeFactionId: rootA });
  });
});

describe("tabletop battle reports", () => {
  const withEnemyInOrbit = (campaign: Campaign, fleet: Fleet) => {
    const enemy = campaign.fleets!.find(
      (f) => f.id !== fleet.id && !areFederated(campaign.factions, f.factionId, fleet.factionId),
    )!;
    return {
      ...campaign,
      fleets: campaign.fleets!.map((f) => (f.id === enemy.id ? { ...f, location: fleet.location } : f)),
    };
  };
  const result = {
    attackerVp: 10,
    defenderVp: 4,
    attackerFleetDestroyed: false,
    defenderFleetDestroyed: false,
    attackerFlagshipDestroyed: false,
    defenderFlagshipDestroyed: false,
  };

  it("records a reported space battle in the chronicle after validating participants", async () => {
    const { env, alice, bob, fleet } = await fixture(withEnemyInOrbit);
    const before = await stored(env, alice);
    const enemy = before.campaign.fleets!.find(
      (f) => f.id !== fleet.id && f.location.systemId === fleet.location.systemId && f.factionId !== fleet.factionId,
    )!;
    const report = { type: "resolveSpaceBattle", args: [fleet.id, enemy.id, result] };
    expect(await act(env, bob, report, 2)).toMatchObject({ status: 403 });
    // Alice cannot report a battle as the commander of someone else's fleet.
    expect(
      await act(env, alice, { type: "resolveSpaceBattle", args: [enemy.id, fleet.id, result] }, 2),
    ).toMatchObject({ status: 422 });
    expect(
      await act(env, alice, { type: "resolveSpaceBattle", args: [fleet.id, "missing", result] }, 2),
    ).toMatchObject({ status: 422 });
    expect(
      (await act(env, alice, { type: "resolveSpaceBattle", args: [fleet.id, enemy.id, { ...result, attackerVp: -1 }] }, 2))
        .status,
    ).toBe(400);
    const ok = await act(env, alice, report, 2);
    expect(ok.status).toBe(200);
    const log = (ok.body.campaign as Campaign).battleLog ?? [];
    expect(log.length).toBe((before.campaign.battleLog ?? []).length + 1);
    // The Owner corrects reports with a regular campaign edit.
    expect(normalizeCampaignPlay(ok.body.campaign.play).fleetBattledIds).toContain(fleet.id);
  });

  it("rejects ground battle reports whose detachments are not on the world", async () => {
    const { env, alice, fleet } = await fixture();
    const res = await act(
      env,
      alice,
      {
        type: "resolveBattle",
        args: [
          "no-planet",
          "a",
          "b",
          { attackerVp: 1, defenderVp: 0, attackerCasualties: 0, defenderCasualties: 0, attackerStrengthLostPct: 0, defenderStrengthLostPct: 0 },
        ],
      },
      2,
    );
    expect(res).toMatchObject({ status: 422, body: { code: "action_rejected" } });
    expect(fleet).toBeDefined();
  });
});

describe("unassigned factions, planet preparation and player customization", () => {
  it("only the owner or a game master plays an unassigned faction by default", async () => {
    const { env, owner, alice, bob, fleet, destinations } = await fixture((campaign, fleet) => {
      const play = normalizeCampaignPlay(campaign.play);
      const seats = { ...(play.playerEmailsByFactionId ?? {}) };
      const co = { ...(play.coPlayersByFactionId ?? {}) };
      delete seats[play.activeFactionId ?? ""];
      delete co[play.activeFactionId ?? ""];
      void fleet;
      return { ...campaign, play: { ...play, playerEmailsByFactionId: seats, coPlayersByFactionId: co } };
    });
    const action = moveFleet(fleet.id, destinations[0]!);
    expect(await act(env, alice, action, 2)).toMatchObject({ status: 403, body: { code: "not_your_turn" } });
    expect(await act(env, bob, action, 2)).toMatchObject({ status: 403, body: { code: "not_your_turn" } });
    expect((await act(env, owner, action, 2)).status).toBe(200);
  });

  it("players may play an unassigned faction when the campaign allows it", async () => {
    const { env, alice, fleet, destinations } = await fixture((campaign) => {
      const play = normalizeCampaignPlay(campaign.play);
      const seats = { ...(play.playerEmailsByFactionId ?? {}) };
      const co = { ...(play.coPlayersByFactionId ?? {}) };
      delete seats[play.activeFactionId ?? ""];
      delete co[play.activeFactionId ?? ""];
      return {
        ...campaign,
        play: {
          ...play,
          playerEmailsByFactionId: seats,
          coPlayersByFactionId: co,
          unassignedFactionControl: "anyPlayer",
        },
      };
    });
    expect((await act(env, alice, moveFleet(fleet.id, destinations[0]!), 2)).status).toBe(200);
  });

  it("spectators cannot prepare a planet, and off-turn players cannot either", async () => {
    const { env, spectator, bob, alice, owner } = await fixture((campaign) => ({
      ...campaign,
      planets: campaign.planets.map((p, i) => (i === 0 ? { ...p, surfaceReady: false } : p)),
    }));
    const planetId = (await stored(env, owner)).campaign.planets[0]!.id;
    const prep = { type: "preparePlanet", args: [planetId] };
    expect(await act(env, spectator, prep, 2)).toMatchObject({ status: 403, body: { code: "viewer_readonly" } });
    expect(await act(env, bob, prep, 2)).toMatchObject({ status: 403, body: { code: "not_your_turn" } });
    expect((await act(env, alice, prep, 2)).status).toBe(200);
  });

  it("rejects a fleet move when the stored project has military turned off", async () => {
    const ctx = setup();
    const owner = await signedIn(ctx.db, ctx.env, "owner");
    const demo = createDemoCampaign();
    await createMap(ctx.env, owner, "m1", demo);
    const fleet = (demo.fleets ?? [])[0]!;
    const dest = demo.systems.find((s) => s.id !== fleet.location.systemId)!.id;
    const seeded = await call(ctx.env, mapById.onRequestPut, "/api/maps/m1", {
      method: "PUT",
      cookie: owner,
      params,
      body: {
        campaign: { ...demo, project: presetProjectConfig("universe") },
        expectedRevision: 1,
      },
    });
    expect(seeded.status).toBe(200);
    const blocked = await act(ctx.env, owner, moveFleet(fleet.id, dest), 2);
    expect(blocked).toMatchObject({ status: 422, body: { code: "action_rejected" } });
    expect(String(blocked.body.error ?? blocked.body.reason ?? "")).toMatch(/Military/);
  });

  it("rejects a fleet move when the stored project is unreadable", async () => {
    const { env, db, r2, alice, fleet, destinations } = await fixture();
    const key = db.rows(`SELECT r2_key FROM maps WHERE id = 'm1'`)[0] as { r2_key: string };
    const body = JSON.parse(r2.objects.get(key.r2_key)!);
    body.project = { configVersion: 99, preset: "strategic" };
    r2.objects.set(key.r2_key, JSON.stringify(body));
    const blocked = await act(env, alice, moveFleet(fleet.id, destinations[0]!), 2);
    expect(blocked).toMatchObject({ status: 422, body: { code: "action_rejected" } });
    expect(String(blocked.body.error ?? blocked.body.reason ?? "")).toMatch(/Military/);
  });

  it("rejects a project reconfiguration during an active campaign", async () => {
    const { env, owner } = await fixture();
    const current = await stored(env, owner);
    const saved = await call(env, mapById.onRequestPut, "/api/maps/m1", {
      method: "PUT",
      cookie: owner,
      params,
      body: {
        campaign: { ...current.campaign, project: presetProjectConfig("universe") },
        expectedRevision: current.revision,
      },
    });
    expect(saved.status).toBe(409);
    expect(await saved.json()).toMatchObject({ code: "project_config_locked" });
  });

  it("does not let a player save a project configuration", async () => {
    const { env, alice } = await fixture();
    const current = await stored(env, alice);
    const saved = await call(env, mapById.onRequestPut, "/api/maps/m1", {
      method: "PUT",
      cookie: alice,
      params,
      body: {
        campaign: { ...current.campaign, project: presetProjectConfig("universe") },
        expectedRevision: current.revision,
      },
    });
    expect(saved.status).toBe(403);
    expect(await saved.json()).toMatchObject({ code: "use_play_actions" });
  });

  it("the seated player can rename a fleet they command", async () => {
    const { env, alice, bob, fleet } = await fixture();
    expect(
      await act(env, bob, { type: "renameFleet", args: [fleet.id, { name: "Nope" }] }, 2),
    ).toMatchObject({ status: 403 });
    const ok = await act(env, alice, { type: "renameFleet", args: [fleet.id, { name: "Lance" }] }, 2);
    expect(ok.status).toBe(200);
    expect(fleetIn(ok.body.campaign, fleet.id).name).toBe("Lance");
  });
});
