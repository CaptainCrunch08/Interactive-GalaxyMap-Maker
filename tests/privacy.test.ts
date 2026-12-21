import { describe, expect, it } from "vitest";
import * as me from "../functions/api/me";
import * as terms from "../functions/api/account/terms";
import * as accountExport from "../functions/api/account/export";
import * as accountDelete from "../functions/api/account/delete";
import * as mapsIndex from "../functions/api/maps/index";
import * as mapItem from "../functions/api/maps/[id]";
import * as members from "../functions/api/maps/[id]/members";
import * as join from "../functions/api/share/join";
import * as shareLink from "../functions/api/maps/[id]/share-link";
import * as logout from "../functions/api/auth/logout";
import * as envMarker from "../functions/api/env";
import * as revision from "../functions/api/maps/[id]/revisions/[rev]";
import { call, createMap, setup, signedIn, stubCampaign } from "./apiHarness";
import { CURRENT_TERMS_VERSION } from "../functions/_shared/terms";

describe("privacy and account lifecycle", () => {
  it("requires the current terms before cloud writes and records acceptance", async () => {
    const { env, db } = setup();
    const cookie = await signedIn(db, env, "u-terms");
    db.sqlite.prepare(`UPDATE users SET terms_version = NULL, terms_accepted_at = NULL WHERE id = 'u-terms'`).run();

    const before = await call(env, me.onRequestGet, "/api/me", { cookie });
    expect(await before.json()).toMatchObject({ needsTerms: true, currentTermsVersion: CURRENT_TERMS_VERSION });
    expect((await createMap(env, cookie, "blocked")).status).toBe(403);

    const accepted = await call(env, terms.onRequestPost, "/api/account/terms", {
      method: "POST",
      cookie,
      body: { version: CURRENT_TERMS_VERSION },
    });
    expect(accepted.status).toBe(200);
    expect((await createMap(env, cookie, "allowed")).status).toBe(201);
    expect(db.rows(`SELECT terms_version FROM users WHERE id = 'u-terms'`)).toEqual([
      { terms_version: CURRENT_TERMS_VERSION },
    ]);
  });

  it("exports only the signed-in account and rejects signed-out export", async () => {
    const { env, db } = setup();
    const cookie = await signedIn(db, env, "u-export");
    await createMap(env, cookie, "mine");
    expect((await call(env, accountExport.onRequestGet, "/api/account/export")).status).toBe(401);
    const exported = await call(env, accountExport.onRequestGet, "/api/account/export", { cookie });
    expect(exported.status).toBe(200);
    const body = (await exported.json()) as { account: { id: string; email: string }; maps: { id: string }[] };
    expect(body.account).toMatchObject({ id: "u-export", email: "u-export@example.test" });
    expect(body.maps.map((m) => m.id)).toEqual(["mine"]);
    expect(JSON.stringify(body)).not.toMatch(/token_hash|google_sub/);
  });

  it("requires the confirmation checkbox before deleting an account", async () => {
    const { env, db } = setup();
    const cookie = await signedIn(db, env, "u-confirm");
    await createMap(env, cookie, "kept");
    const denied = await call(env, accountDelete.onRequestPost, "/api/account/delete", {
      method: "POST",
      cookie,
      body: { confirm: "DELETE" },
    });
    expect(denied.status).toBe(400);
    expect(await denied.json()).toMatchObject({ code: "confirm_required" });
    expect(db.rows(`SELECT id FROM users WHERE id = 'u-confirm'`)).toHaveLength(1);
    expect(db.rows(`SELECT id FROM maps WHERE id = 'kept'`)).toHaveLength(1);
  });

  it("deletes owned galaxies with the account, including shared ones", async () => {
    const { env, db } = setup();
    const owner = await signedIn(db, env, "owner");
    await signedIn(db, env, "player");
    await createMap(env, owner, "shared");
    await createMap(env, owner, "private");
    db.sqlite
      .prepare(
        `INSERT INTO map_access (map_id, user_id, player_id, role, display_name, created_at)
         VALUES ('shared', 'player', 'pid-player', 'player', 'P', '2026-12-20T00:00:00Z')`,
      )
      .run();
    const deleted = await call(env, accountDelete.onRequestPost, "/api/account/delete", {
      method: "POST",
      cookie: owner,
      body: { confirm: true },
    });
    expect(deleted.status).toBe(200);
    expect(db.rows(`SELECT id FROM users WHERE id = 'owner'`)).toHaveLength(0);
    expect(db.rows(`SELECT id FROM users WHERE id = 'player'`)).toHaveLength(1);
    expect(db.rows(`SELECT id FROM maps WHERE owner_user_id = 'owner'`)).toHaveLength(0);
    expect(db.rows(`SELECT map_id FROM map_access WHERE map_id = 'shared'`)).toHaveLength(0);
  });

  it("deletes an unshared account, ends sessions, and keeps campaign bans", async () => {
    const { env, db } = setup();
    const owner = await signedIn(db, env, "owner");
    const player = await signedIn(db, env, "player");
    await createMap(env, owner, "solo");
    await createMap(env, owner, "hosted");
    const link = await call(env, shareLink.onRequestPost, "/api/maps/hosted/share-link", {
      method: "POST",
      cookie: owner,
      params: { id: "hosted" },
      body: { role: "player", expiresInDays: 7 },
    });
    const token = ((await link.json()) as { link: { token: string } }).link.token;
    expect(
      (
        await call(env, join.onRequestPost, "/api/share/join", {
          method: "POST",
          cookie: player,
          body: { token, displayName: "Pat" },
        })
      ).status,
    ).toBe(200);
    const roster = await call(env, members.onRequestGet, "/api/maps/hosted/members", {
      cookie: owner,
      params: { id: "hosted" },
    });
    const playerId = ((await roster.json()) as { members: { playerId: string }[] }).members[0]!.playerId;
    expect(
      (
        await call(env, members.onRequestDelete, `/api/maps/hosted/members?player=${playerId}`, {
          method: "DELETE",
          cookie: owner,
          params: { id: "hosted" },
        })
      ).status,
    ).toBe(204);

    const deleted = await call(env, accountDelete.onRequestPost, "/api/account/delete", {
      method: "POST",
      cookie: player,
      body: { confirm: true },
    });
    expect(deleted.status).toBe(200);
    expect(db.rows(`SELECT id FROM users WHERE id = 'player'`)).toHaveLength(0);
    expect(db.rows(`SELECT * FROM sessions WHERE user_id = 'player'`)).toHaveLength(0);
    expect((await call(env, me.onRequestGet, "/api/me", { cookie: player })).status).toBe(401);

    db.sqlite
      .prepare(
        `INSERT INTO users (id, google_sub, email, created_at, last_login_at, terms_version, terms_accepted_at)
         VALUES ('player-2', 'sub-player', 'player@example.test', '2026-12-21T00:00:00Z', ?, ?, ?)`,
      )
      .run(new Date().toISOString(), CURRENT_TERMS_VERSION, new Date().toISOString());
    const { createSession } = await import("../functions/_shared/auth");
    const cookie2 = (await createSession(env, "player-2", new Date())).split(";")[0]!;
    const rejoined = await call(env, join.onRequestPost, "/api/share/join", {
      method: "POST",
      cookie: cookie2,
      body: { token, displayName: "Pat" },
    });
    expect(rejoined.status).toBe(403);
    expect(await rejoined.json()).toMatchObject({ code: "removed_by_owner" });
    const { sha256Hex } = await import("../functions/_shared/auth");
    const bans = db.rows<{ google_sub: string }>(`SELECT google_sub FROM account_bans`);
    expect(bans).toHaveLength(1);
    expect(bans[0]!.google_sub).toBe(await sha256Hex("sub-player"));
    expect(bans[0]!.google_sub).not.toBe("sub-player");
  });

  it("still enforces a legacy plaintext campaign ban", async () => {
    const { env, db } = setup();
    const owner = await signedIn(db, env, "owner");
    const player = await signedIn(db, env, "player");
    await createMap(env, owner, "hosted");
    const token = (
      (await (
        await call(env, shareLink.onRequestPost, "/api/maps/hosted/share-link", {
          method: "POST",
          cookie: owner,
          params: { id: "hosted" },
          body: { role: "player", expiresInDays: 7 },
        })
      ).json()) as { link: { token: string } }
    ).link.token;
    db.sqlite
      .prepare(
        `INSERT INTO account_bans (google_sub, map_id, created_at) VALUES ('sub-player', 'hosted', '2026-12-21T00:00:00Z')`,
      )
      .run();
    const blocked = await call(env, join.onRequestPost, "/api/share/join", {
      method: "POST",
      cookie: player,
      body: { token, displayName: "Pat" },
    });
    expect(blocked.status).toBe(403);
  });

  it("asks existing accounts to accept a newer terms version", async () => {
    const { env, db } = setup();
    const cookie = await signedIn(db, env, "u-old-terms");
    db.sqlite.prepare(`UPDATE users SET terms_version = '2026-01-01' WHERE id = 'u-old-terms'`).run();
    const meBody = await (await call(env, me.onRequestGet, "/api/me", { cookie })).json();
    expect(meBody).toMatchObject({ needsTerms: true, termsVersion: "2026-01-01" });
    expect((await createMap(env, cookie, "blocked-old")).status).toBe(403);
  });

  it("rejects campaign reads and account export for the wrong account", async () => {
    const { env, db } = setup();
    const owner = await signedIn(db, env, "owner-export");
    const other = await signedIn(db, env, "other-export");
    await createMap(env, owner, "secret-map");
    const stolen = await call(env, mapItem.onRequestGet, "/api/maps/secret-map", {
      cookie: other,
      params: { id: "secret-map" },
    });
    expect(stolen.status).toBe(404);
    const exported = await call(env, accountExport.onRequestGet, "/api/account/export", { cookie: other });
    const body = (await exported.json()) as { maps: { id: string }[] };
    expect(body.maps.map((m) => m.id)).not.toContain("secret-map");
  });

  it("requires a recent sign-in before account deletion", async () => {
    const { env, db } = setup();
    const cookie = await signedIn(db, env, "u-stale");
    db.sqlite
      .prepare(`UPDATE users SET last_login_at = '2026-01-01T00:00:00.000Z' WHERE id = 'u-stale'`)
      .run();
    const denied = await call(env, accountDelete.onRequestPost, "/api/account/delete", {
      method: "POST",
      cookie,
      body: { confirm: true },
    });
    expect(denied.status).toBe(403);
    expect(await denied.json()).toMatchObject({ code: "reauth_required" });
    expect(db.rows(`SELECT id FROM users WHERE id = 'u-stale'`)).toHaveLength(1);
  });

  it("does not put Google subject or session hashes in API errors", async () => {
    const { env, db } = setup();
    const cookie = await signedIn(db, env, "u-secret");
    const denied = await call(env, mapsIndex.onRequestPost, "/api/maps", {
      method: "POST",
      cookie,
      body: { id: "bad", campaign: { version: 2 } },
    });
    const text = JSON.stringify(await denied.json());
    expect(text).not.toMatch(/sub-u-secret|google_sub|token_hash/);
  });

  it("requires terms for join, restore, and membership writes, with privacy exceptions", async () => {
    const { env, db } = setup();
    const owner = await signedIn(db, env, "owner-terms");
    const player = await signedIn(db, env, "player-terms");
    await createMap(env, owner, "terms-map");
    const token = (
      (await (
        await call(env, shareLink.onRequestPost, "/api/maps/terms-map/share-link", {
          method: "POST",
          cookie: owner,
          params: { id: "terms-map" },
          body: { role: "player", expiresInDays: 7 },
        })
      ).json()) as { link: { token: string } }
    ).link.token;
    db.sqlite.prepare(`UPDATE users SET terms_version = NULL WHERE id IN ('owner-terms', 'player-terms')`).run();

    expect(
      (
        await call(env, join.onRequestPost, "/api/share/join", {
          method: "POST",
          cookie: player,
          body: { token, displayName: "Pat" },
        })
      ).status,
    ).toBe(403);
    expect((await call(env, mapsIndex.onRequestGet, "/api/maps", { cookie: owner })).status).toBe(200);
    expect((await call(env, accountExport.onRequestGet, "/api/account/export", { cookie: owner })).status).toBe(200);
    expect(
      (
        await call(env, revision.onRequestPost, "/api/maps/terms-map/revisions/1", {
          method: "POST",
          cookie: owner,
          params: { id: "terms-map", rev: "1" },
          body: { confirm: true, expectedRevision: 1 },
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await call(env, shareLink.onRequestPost, "/api/maps/terms-map/share-link", {
          method: "POST",
          cookie: owner,
          params: { id: "terms-map" },
          body: { role: "player" },
        })
      ).status,
    ).toBe(403);
    expect(
      (await call(env, logout.onRequestPost, "/api/auth/logout", { method: "POST", cookie: owner, body: {} })).status,
    ).toBe(204);
  });

  it("rejects unsafe cloud symbol URLs and accepts a PNG data URL", async () => {
    const { env, db } = setup();
    const cookie = await signedIn(db, env, "symbols");
    const bad = await createMap(
      env,
      cookie,
      "bad-symbol",
      stubCampaign({ symbols: [{ id: "s1", name: "X", imageDataUrl: "https://evil.example/x.png" }] }),
    );
    expect(bad.status).toBe(400);
    const good = await createMap(
      env,
      cookie,
      "good-symbol",
      stubCampaign({ symbols: [{ id: "s1", name: "X", imageDataUrl: "data:image/png;base64,QQ==" }] }),
    );
    expect(good.status).toBe(201);
  });

  it("lets the owner review and lift a ban after the banned account is deleted", async () => {
    const { env, db } = setup();
    const owner = await signedIn(db, env, "owner-ban");
    const player = await signedIn(db, env, "player-ban");
    await createMap(env, owner, "ban-map");
    const token = (
      (await (
        await call(env, shareLink.onRequestPost, "/api/maps/ban-map/share-link", {
          method: "POST",
          cookie: owner,
          params: { id: "ban-map" },
          body: { role: "player", expiresInDays: 7 },
        })
      ).json()) as { link: { token: string } }
    ).link.token;
    expect(
      (
        await call(env, join.onRequestPost, "/api/share/join", {
          method: "POST",
          cookie: player,
          body: { token, displayName: "Pat" },
        })
      ).status,
    ).toBe(200);
    const roster = await call(env, members.onRequestGet, "/api/maps/ban-map/members", {
      cookie: owner,
      params: { id: "ban-map" },
    });
    const playerId = ((await roster.json()) as { members: { playerId: string }[] }).members[0]!.playerId;
    expect(
      (
        await call(env, members.onRequestDelete, `/api/maps/ban-map/members?player=${playerId}`, {
          method: "DELETE",
          cookie: owner,
          params: { id: "ban-map" },
        })
      ).status,
    ).toBe(204);
    expect(
      (
        await call(env, accountDelete.onRequestPost, "/api/account/delete", {
          method: "POST",
          cookie: player,
          body: { confirm: true },
        })
      ).status,
    ).toBe(200);

    const afterDelete = await call(env, members.onRequestGet, "/api/maps/ban-map/members", {
      cookie: owner,
      params: { id: "ban-map" },
    });
    const blocked = ((await afterDelete.json()) as { blocked: { playerId: string }[] }).blocked;
    expect(blocked.map((row) => row.playerId)).toContain(playerId);
    expect(JSON.stringify(blocked)).not.toMatch(/google_sub|sub-player-ban/);

    expect(
      (
        await call(env, members.onRequestDelete, `/api/maps/ban-map/members?unblock=${playerId}`, {
          method: "DELETE",
          cookie: owner,
          params: { id: "ban-map" },
        })
      ).status,
    ).toBe(204);
    expect(db.rows(`SELECT * FROM account_bans WHERE map_id = 'ban-map'`)).toHaveLength(0);
    expect(db.rows(`SELECT * FROM map_blocks WHERE map_id = 'ban-map'`)).toHaveLength(0);
  });

  it("removes campaign bans when the map is deleted", async () => {
    const { env, db } = setup();
    const owner = await signedIn(db, env, "owner-del");
    const player = await signedIn(db, env, "player-del");
    await createMap(env, owner, "gone-map");
    const token = (
      (await (
        await call(env, shareLink.onRequestPost, "/api/maps/gone-map/share-link", {
          method: "POST",
          cookie: owner,
          params: { id: "gone-map" },
          body: { role: "player", expiresInDays: 7 },
        })
      ).json()) as { link: { token: string } }
    ).link.token;
    await call(env, join.onRequestPost, "/api/share/join", {
      method: "POST",
      cookie: player,
      body: { token, displayName: "Pat" },
    });
    const roster = await call(env, members.onRequestGet, "/api/maps/gone-map/members", {
      cookie: owner,
      params: { id: "gone-map" },
    });
    const playerId = ((await roster.json()) as { members: { playerId: string }[] }).members[0]!.playerId;
    await call(env, members.onRequestDelete, `/api/maps/gone-map/members?player=${playerId}`, {
      method: "DELETE",
      cookie: owner,
      params: { id: "gone-map" },
    });
    expect(db.rows(`SELECT * FROM account_bans WHERE map_id = 'gone-map'`).length).toBeGreaterThan(0);
    expect(
      (
        await call(env, mapItem.onRequestDelete, "/api/maps/gone-map", {
          method: "DELETE",
          cookie: owner,
          params: { id: "gone-map" },
        })
      ).status,
    ).toBe(204);
    expect(db.rows(`SELECT * FROM account_bans WHERE map_id = 'gone-map'`)).toHaveLength(0);
    expect(db.rows(`SELECT * FROM map_blocks WHERE map_id = 'gone-map'`)).toHaveLength(0);
  });

  it("reports a non-sensitive staging marker by default", async () => {
    const { env } = setup();
    const res = await call(env, envMarker.onRequestGet, "/api/env");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ environment: "staging" });
    const prod = await call({ ...env, GMM_DEPLOYMENT: "production" }, envMarker.onRequestGet, "/api/env");
    expect(await prod.json()).toEqual({ environment: "production" });
  });
});
