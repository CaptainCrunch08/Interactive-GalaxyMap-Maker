import { readFileSync } from "node:fs";
import { join as joinPath } from "node:path";
import { describe, expect, it } from "vitest";
import * as mapsIndex from "../functions/api/maps/index";
import * as mapById from "../functions/api/maps/[id]";
import * as live from "../functions/api/maps/[id]/live";
import * as members from "../functions/api/maps/[id]/members";
import * as shareLink from "../functions/api/maps/[id]/share-link";
import * as transfer from "../functions/api/maps/[id]/transfer";
import * as peek from "../functions/api/share/[token]";
import type { Env } from "../functions/types";
import type { FakeD1 } from "./cloudflareFakes";
import {
  call,
  createMap,
  grant,
  inviteToken,
  joinWith,
  playerIdOf,
  setup,
  signedIn,
  stubCampaign,
} from "./apiHarness";

const params = { id: "m1" };

async function campaignOf(env: Env, cookie: string) {
  const res = await call(env, mapById.onRequestGet, "/api/maps/m1", { cookie, params });
  return (await res.json()) as { revision: number; role: string; playerId: string; campaign: unknown };
}

function saver(env: Env) {
  return async (cookie: string, campaign: unknown, expectedRevision: number) => {
    const res = await call(env, mapById.onRequestPut, "/api/maps/m1", {
      method: "PUT",
      cookie,
      params,
      body: { campaign, expectedRevision },
    });
    return { status: res.status, body: (await res.json()) as Record<string, unknown> };
  };
}

function patchRole(env: Env, cookie: string, playerId: string, role: string) {
  return call(env, members.onRequestPatch, `/api/maps/m1/members?player=${playerId}`, {
    method: "PATCH",
    cookie,
    params,
    body: { role },
  });
}

function removeMember(env: Env, cookie: string, playerId: string) {
  return call(env, members.onRequestDelete, `/api/maps/m1/members?player=${playerId}`, {
    method: "DELETE",
    cookie,
    params,
  });
}

function transferTo(env: Env, cookie: string, playerId: string) {
  return call(env, transfer.onRequestPost, "/api/maps/m1/transfer", {
    method: "POST",
    cookie,
    params,
    body: { playerId },
  });
}

/** Owner plus one account per member role, all on map m1. */
async function campaignWithEveryRole() {
  const ctx = setup();
  const { env, db } = ctx;
  const owner = await signedIn(db, env, "owner");
  const gm = await signedIn(db, env, "gm");
  const player = await signedIn(db, env, "player");
  const spectator = await signedIn(db, env, "spectator");
  await createMap(env, owner, "m1");
  const ids = {
    owner: playerIdOf(db, "m1", "owner"),
    gm: grant(db, "m1", "gm", "gm"),
    player: grant(db, "m1", "player", "player"),
    spectator: grant(db, "m1", "spectator", "viewer"),
  };
  return { ...ctx, owner, gm, player, spectator, ids };
}

function access(db: FakeD1, userId: string) {
  return db.rows<{ role: string; player_id: string }>(
    `SELECT role, player_id FROM map_access WHERE map_id = 'm1' AND user_id = ?`,
    userId,
  )[0];
}

describe("campaign roles", () => {
  it("each role reads the campaign and sees its own role and player id", async () => {
    const { env, owner, gm, player, spectator, ids } = await campaignWithEveryRole();
    for (const [cookie, role, id] of [
      [owner, "owner", ids.owner],
      [gm, "gm", ids.gm],
      [player, "player", ids.player],
      [spectator, "viewer", ids.spectator],
    ] as const) {
      expect(await campaignOf(env, cookie)).toMatchObject({ role, playerId: id });
    }
    const list = await call(env, mapsIndex.onRequestGet, "/api/maps", { cookie: player });
    expect(await list.json()).toMatchObject({ maps: [{ id: "m1", role: "player", playerId: ids.player }] });
  });

  it("only the owner and game masters save whole campaigns", async () => {
    const { env, owner, gm, player, spectator } = await campaignWithEveryRole();
    const save = saver(env);
    expect((await save(gm, stubCampaign({ marker: 2 }), 1)).status).toBe(200);
    expect((await save(owner, stubCampaign({ marker: 3 }), 2)).status).toBe(200);
    expect(await save(player, stubCampaign({ marker: 4 }), 3)).toMatchObject({ status: 403, body: { code: "use_play_actions" } });
    expect(await save(spectator, stubCampaign({ marker: 4 }), 3)).toMatchObject({ status: 403, body: { code: "viewer_readonly" } });
  });

  it("only the owner manages members, invites, ownership and deletion", async () => {
    const { env, db, gm, player, ids } = await campaignWithEveryRole();
    for (const cookie of [gm, player]) {
      expect((await patchRole(env, cookie, ids.player, "gm")).status).toBe(403);
      expect((await removeMember(env, cookie, ids.spectator)).status).toBe(403);
      expect((await transferTo(env, cookie, ids.gm)).status).toBe(403);
      const link = await call(env, shareLink.onRequestPost, "/api/maps/m1/share-link", {
        method: "POST",
        cookie,
        params,
        body: {},
      });
      expect(link.status).toBe(403);
      const del = await call(env, mapById.onRequestDelete, "/api/maps/m1", { method: "DELETE", cookie, params });
      expect(del.status).toBe(403);
      const unblock = await call(env, members.onRequestDelete, `/api/maps/m1/members?unblock=${ids.player}`, {
        method: "DELETE",
        cookie,
        params,
      });
      expect(unblock.status).toBe(403);
    }
    // A player cannot promote themselves.
    expect((await patchRole(env, player, ids.player, "gm")).status).toBe(403);
    expect(access(db, "player")?.role).toBe("player");
    expect(access(db, "gm")?.role).toBe("gm");
  });

  it("the owner changes roles; invalid roles and the owner's own role are refused", async () => {
    const { env, db, owner, ids } = await campaignWithEveryRole();
    expect((await patchRole(env, owner, ids.player, "viewer")).status).toBe(200);
    expect(access(db, "player")?.role).toBe("viewer");
    expect((await patchRole(env, owner, ids.player, "owner")).status).toBe(400);
    expect((await patchRole(env, owner, ids.owner, "gm")).status).toBe(404);
    expect((await patchRole(env, owner, "nobody", "gm")).status).toBe(404);
  });
});

describe("invitations", () => {
  it("links are unguessable, role-scoped, and never grant game master", async () => {
    const { env, db } = setup();
    const owner = await signedIn(db, env, "owner");
    const friend = await signedIn(db, env, "friend");
    await createMap(env, owner, "m1");
    const token = await inviteToken(env, owner, "m1", { role: "gm" });
    expect(token).toMatch(/^[0-9a-f]{36}$/);
    expect((await joinWith(env, friend, token)).status).toBe(200);
    expect(access(db, "friend")?.role).toBe("player");
  });

  it("expired and revoked links stop working for peeks and joins", async () => {
    const { env, db } = setup();
    const owner = await signedIn(db, env, "owner");
    const late = await signedIn(db, env, "late");
    await createMap(env, owner, "m1");
    const token = await inviteToken(env, owner, "m1", { expiresInDays: 1 });
    const expires = db.rows<{ expires_at: string }>(`SELECT expires_at FROM map_share_links`)[0]!.expires_at;
    expect(new Date(expires).getTime() - Date.now()).toBeGreaterThan(23 * 3600_000);
    expect(new Date(expires).getTime() - Date.now()).toBeLessThan(25 * 3600_000);

    db.sqlite.prepare(`UPDATE map_share_links SET expires_at = '2000-01-01T00:00:00.000Z'`).run();
    const peeked = await call(env, peek.onRequestGet, `/api/share/${token}`, { params: { token } });
    expect(peeked.status).toBe(404);
    expect((await joinWith(env, late, token)).status).toBe(404);
    const ownerView = await call(env, shareLink.onRequestGet, "/api/maps/m1/share-link", { cookie: owner, params });
    expect(await ownerView.json()).toEqual({ link: null });

    const fresh = await inviteToken(env, owner, "m1");
    const revoke = await call(env, shareLink.onRequestDelete, "/api/maps/m1/share-link", {
      method: "DELETE",
      cookie: owner,
      params,
    });
    expect(revoke.status).toBe(204);
    expect((await joinWith(env, late, fresh)).status).toBe(404);
    expect(access(db, "late")).toBeUndefined();
  });

  it("purges expired invite rows", async () => {
    const { env, db } = setup();
    const owner = await signedIn(db, env, "owner");
    await createMap(env, owner, "m1");
    await inviteToken(env, owner, "m1", { expiresInDays: 1 });
    db.sqlite.prepare(`UPDATE map_share_links SET expires_at = '2000-01-01T00:00:00.000Z'`).run();
    const { purgeExpiredShareLinks } = await import("../functions/_shared/mapsDb");
    await purgeExpiredShareLinks(env, new Date());
    expect(db.rows(`SELECT token FROM map_share_links`)).toHaveLength(0);
  });

  it("a new link invalidates the old one, even when created concurrently", async () => {
    const { env, db } = setup();
    const owner = await signedIn(db, env, "owner");
    const friend = await signedIn(db, env, "friend");
    await createMap(env, owner, "m1");
    const [a, b] = await Promise.all([inviteToken(env, owner, "m1"), inviteToken(env, owner, "m1")]);
    const live = db.rows<{ token: string }>(`SELECT token FROM map_share_links`);
    expect(live).toHaveLength(1);
    const stale = live[0]!.token === a ? b : a;
    expect((await joinWith(env, friend, stale)).status).toBe(404);
    expect((await joinWith(env, friend, live[0]!.token)).status).toBe(200);
  });

  it("joining again never changes an existing member's role", async () => {
    const { env, db, gm, spectator } = await campaignWithEveryRole();
    db.sqlite
      .prepare(
        `INSERT INTO map_share_links (token, map_id, role, created_at, created_by, expires_at)
         VALUES ('t-player', 'm1', 'editor', '', 'owner', '2999-01-01T00:00:00.000Z')`,
      )
      .run();
    expect((await joinWith(env, spectator, "t-player")).status).toBe(200);
    expect((await joinWith(env, gm, "t-player")).status).toBe(200);
    expect(access(db, "spectator")?.role).toBe("viewer");
    expect(access(db, "gm")?.role).toBe("gm");
  });

  it("a ban racing a rejoin always ends with the player out", async () => {
    for (let order = 0; order < 2; order++) {
      const { env, db } = setup();
      const owner = await signedIn(db, env, "owner");
      const friend = await signedIn(db, env, "friend");
      await createMap(env, owner, "m1");
      const token = await inviteToken(env, owner, "m1");
      await joinWith(env, friend, token);
      const friendId = playerIdOf(db, "m1", "friend");
      const ban = () => removeMember(env, owner, friendId);
      const rejoin = () => joinWith(env, friend, token);
      await Promise.all(order === 0 ? [ban(), rejoin()] : [rejoin(), ban()]);
      // Whatever the interleaving, a ban that landed is never undone by the join.
      expect(db.rows(`SELECT 1 FROM map_blocks WHERE user_id = 'friend'`)).toHaveLength(1);
      expect(access(db, "friend")).toBeUndefined();
      expect((await rejoin()).status).toBe(403);
    }
  });

  it("concurrent joins by the same account create one membership", async () => {
    const { env, db } = setup();
    const owner = await signedIn(db, env, "owner");
    const friend = await signedIn(db, env, "friend");
    await createMap(env, owner, "m1");
    const token = await inviteToken(env, owner, "m1");
    const results = await Promise.all([joinWith(env, friend, token), joinWith(env, friend, token)]);
    expect(results.map((r) => r.status)).toEqual([200, 200]);
    expect(db.rows(`SELECT * FROM map_access WHERE user_id = 'friend'`)).toHaveLength(1);
  });

  it("invite creation is rate limited", async () => {
    const { env, db } = setup();
    const owner = await signedIn(db, env, "owner");
    await createMap(env, owner, "m1");
    let last = 0;
    for (let i = 0; i < 31; i++) {
      const res = await call(env, shareLink.onRequestPost, "/api/maps/m1/share-link", {
        method: "POST",
        cookie: owner,
        params,
        body: {},
      });
      last = res.status;
    }
    expect(last).toBe(429);
  });
});

describe("membership changes", () => {
  it("ownership transfer keeps seats with people and moves every owner power", async () => {
    const { env, db, owner, player, ids } = await campaignWithEveryRole();
    expect((await transferTo(env, owner, "nobody")).status).toBe(404);
    expect((await transferTo(env, owner, ids.player)).status).toBe(200);

    expect(db.rows(`SELECT owner_user_id, owner_player_id FROM maps`)).toEqual([
      { owner_user_id: "player", owner_player_id: ids.player },
    ]);
    expect(access(db, "owner")).toEqual({ role: "gm", player_id: ids.owner });
    expect(access(db, "player")).toBeUndefined();
    expect(await campaignOf(env, player)).toMatchObject({ role: "owner", playerId: ids.player });
    expect(await campaignOf(env, owner)).toMatchObject({ role: "gm", playerId: ids.owner });

    // The old owner lost owner powers; a repeated request does nothing.
    expect((await transferTo(env, owner, ids.gm)).status).toBe(403);
    expect((await patchRole(env, owner, ids.gm, "viewer")).status).toBe(403);
    // The new owner has them.
    expect((await patchRole(env, player, ids.gm, "viewer")).status).toBe(200);
    expect(access(db, "gm")?.role).toBe("viewer");
  });

  it("the owner cannot leave or remove themselves", async () => {
    const { env, db, owner, ids } = await campaignWithEveryRole();
    const res = await removeMember(env, owner, ids.owner);
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ code: "owner_cannot_leave" });
    expect(db.rows(`SELECT owner_user_id FROM maps`)).toEqual([{ owner_user_id: "owner" }]);
  });

  it("members can leave; access ends at once and they are not banned", async () => {
    const { env, db, player, ids } = await campaignWithEveryRole();
    expect((await removeMember(env, player, ids.player)).status).toBe(204);
    expect((await call(env, mapById.onRequestGet, "/api/maps/m1", { cookie: player, params })).status).toBe(404);
    const list = await call(env, mapsIndex.onRequestGet, "/api/maps", { cookie: player });
    expect(await list.json()).toEqual({ maps: [] });
    expect(db.rows(`SELECT 1 FROM map_blocks`)).toHaveLength(0);
  });

  it("a member cannot remove someone else by passing their id", async () => {
    const { env, db, player, ids } = await campaignWithEveryRole();
    expect((await removeMember(env, player, ids.gm)).status).toBe(403);
    expect(access(db, "gm")?.role).toBe("gm");
  });

  it("demotion during an in-flight save is enforced at commit", async () => {
    const { env, db, r2, gm } = await campaignWithEveryRole();
    const put = r2.put.bind(r2);
    r2.put = async (key, body) => {
      db.sqlite.prepare(`UPDATE map_access SET role = 'viewer' WHERE user_id = 'gm'`).run();
      await put(key, body);
    };
    const res = await saver(env)(gm, stubCampaign({ marker: 2 }), 1);
    expect(res).toMatchObject({ status: 403, body: { code: "access_revoked" } });
    expect(db.rows(`SELECT revision FROM maps`)).toEqual([{ revision: 1 }]);
  });
});

describe("synchronization cost", () => {
  it("an up-to-date poll is answered from D1 without reading storage", async () => {
    const { env, r2, owner, player, ids } = await campaignWithEveryRole();
    let reads = 0;
    const get = r2.get.bind(r2);
    r2.get = async (key) => {
      reads++;
      return get(key);
    };
    const poll = (cookie: string, etag: string) =>
      call(env, mapById.onRequestGet, "/api/maps/m1", { cookie, params, headers: { "If-None-Match": etag } });

    const first = await call(env, mapById.onRequestGet, "/api/maps/m1", { cookie: player, params });
    const etag = first.headers.get("ETag")!;
    expect(etag).toBe('"r1-player"');
    reads = 0;
    const same = await poll(player, etag);
    expect(same.status).toBe(304);
    expect(reads).toBe(0);

    // A new revision or a role change sends the full campaign again.
    await saver(env)(owner, stubCampaign({ marker: 2 }), 1);
    expect((await poll(player, etag)).status).toBe(200);
    await patchRole(env, owner, ids.player, "viewer");
    const afterRole = await poll(player, '"r2-player"');
    expect(afterRole.status).toBe(200);
    expect(await afterRole.json()).toMatchObject({ role: "viewer" });
  });

  it("a live poll returns seats without the full campaign and skips storage when nothing changed", async () => {
    const { env, r2, owner, player } = await campaignWithEveryRole();
    let reads = 0;
    const get = r2.get.bind(r2);
    r2.get = async (key) => {
      reads++;
      return get(key);
    };
    const first = await call(env, live.onRequestGet, "/api/maps/m1/live", { cookie: player, params });
    expect(first.status).toBe(200);
    const body = (await first.json()) as { revision: number; role: string; play?: unknown; stamp: string };
    expect(body).toMatchObject({ revision: 1, role: "player" });
    expect(body.play).toBeDefined();
    expect(reads).toBe(1);

    reads = 0;
    const etag = first.headers.get("ETag")!;
    const same = await call(env, live.onRequestGet, "/api/maps/m1/live", {
      cookie: player,
      params,
      headers: { "If-None-Match": etag },
    });
    expect(same.status).toBe(304);
    expect(reads).toBe(0);

    await saver(env)(
      owner,
      stubCampaign({ play: { active: true, round: 1, turnOrder: [], activeFactionId: null, movedArmyIds: [], playerEmailsByFactionId: { f1: "seat-1" } } }),
      1,
    );
    reads = 0;
    const changed = await call(env, live.onRequestGet, "/api/maps/m1/live", {
      cookie: player,
      params,
      headers: { "If-None-Match": etag },
    });
    expect(changed.status).toBe(200);
    const next = (await changed.json()) as { revision: number; play?: { playerEmailsByFactionId?: Record<string, string> }; campaign?: unknown };
    expect(next.revision).toBe(2);
    expect(next.play?.playerEmailsByFactionId).toEqual({ f1: "seat-1" });
    expect(next.campaign).toBeUndefined();
    expect(reads).toBe(1);
  });
});

describe("environment isolation", () => {
  it("previews and production use different D1 databases and R2 buckets", () => {
    const toml = readFileSync(joinPath(import.meta.dirname, "..", "wrangler.toml"), "utf8");
    const [preview, production] = toml.split(/^\[env\.production\]/m);
    const ids = (section = "") => [...section.matchAll(/database_id\s*=\s*"([^"]+)"/g)].map((m) => m[1]);
    const buckets = (section = "") => [...section.matchAll(/bucket_name\s*=\s*"([^"]+)"/g)].map((m) => m[1]);
    expect(ids(preview)).toHaveLength(1);
    expect(ids(production)).toHaveLength(1);
    expect(ids(preview)[0]).not.toBe(ids(production)[0]);
    expect(buckets(preview)).toEqual(["galaxy-map-saves-staging"]);
    expect(buckets(production)).toEqual(["galaxy-map-saves"]);
  });
});
