import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { LOGIN_COOKIE } from "../functions/_shared/auth";
import * as me from "../functions/api/me";
import * as terms from "../functions/api/account/terms";
import * as accountExport from "../functions/api/account/export";
import * as accountDelete from "../functions/api/account/delete";
import * as deletionPreview from "../functions/api/account/deletion-preview";
import * as accountReauth from "../functions/api/account/reauth";
import * as start from "../functions/api/auth/start";
import * as mapsIndex from "../functions/api/maps/index";
import * as mapItem from "../functions/api/maps/[id]";
import * as members from "../functions/api/maps/[id]/members";
import * as transfer from "../functions/api/maps/[id]/transfer";
import * as join from "../functions/api/share/join";
import * as shareLink from "../functions/api/maps/[id]/share-link";
import * as logout from "../functions/api/auth/logout";
import * as envMarker from "../functions/api/env";
import * as revision from "../functions/api/maps/[id]/revisions/[rev]";
import type { Env } from "../functions/types";
import { call, createMap, grant, setup, signedIn, stubCampaign } from "./apiHarness";
import { CURRENT_TERMS_VERSION } from "../functions/_shared/terms";
import { testSigner, type TestSigner } from "./testGoogle";

async function reviewedCampaigns(env: Env, cookie: string) {
  const preview = await call(env, deletionPreview.onRequestGet, "/api/account/deletion-preview", { cookie });
  const body = (await preview.json()) as {
    campaigns: { id: string; otherMembers: number }[];
  };
  return body.campaigns.map((campaign) => ({ id: campaign.id, otherMembers: campaign.otherMembers }));
}

async function deleteReviewed(env: Env, cookie: string, extra: Record<string, unknown> = {}) {
  return call(env, accountDelete.onRequestPost, "/api/account/delete", {
    method: "POST",
    cookie,
    body: { confirm: true, reviewedCampaigns: await reviewedCampaigns(env, cookie), ...extra },
  });
}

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
    const player = await signedIn(db, env, "player");
    await createMap(env, owner, "shared");
    await createMap(env, owner, "private");
    db.sqlite
      .prepare(
        `INSERT INTO map_access (map_id, user_id, player_id, role, display_name, created_at)
         VALUES ('shared', 'player', 'pid-player', 'player', 'P', '2026-12-20T00:00:00Z')`,
      )
      .run();
    const deleted = await deleteReviewed(env, owner);
    expect(deleted.status).toBe(200);
    expect(db.rows(`SELECT id FROM users WHERE id = 'owner'`)).toHaveLength(0);
    expect(db.rows(`SELECT id FROM users WHERE id = 'player'`)).toHaveLength(1);
    expect(db.rows(`SELECT id FROM maps WHERE owner_user_id = 'owner'`)).toHaveLength(0);
    expect(db.rows(`SELECT map_id FROM map_access WHERE map_id = 'shared'`)).toHaveLength(0);
    expect(
      (
        await call(env, mapItem.onRequestGet, "/api/maps/shared", {
          cookie: player,
          params: { id: "shared" },
        })
      ).status,
    ).toBe(404);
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

    const deleted = await deleteReviewed(env, player);
    expect(deleted.status).toBe(200);
    expect(db.rows(`SELECT id FROM users WHERE id = 'player'`)).toHaveLength(0);
    expect(db.rows(`SELECT * FROM sessions WHERE user_id = 'player'`)).toHaveLength(0);
    expect((await call(env, me.onRequestGet, "/api/me", { cookie: player })).status).toBe(401);

    db.sqlite
      .prepare(
        `INSERT INTO users (id, google_sub, email, created_at, last_login_at, terms_version, terms_accepted_at,
                            eligibility_policy)
         VALUES ('player-2', 'sub-player', 'player@example.test', '2026-12-21T00:00:00Z', ?, ?, ?, '18:US')`,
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

  it("rejects deletion when the last Google sign-in is older than 15 minutes", async () => {
    const { env, db } = setup();
    const cookie = await signedIn(db, env, "u-stale");
    await createMap(env, cookie, "kept-stale");
    db.sqlite
      .prepare(`UPDATE users SET last_login_at = '2026-01-01T00:00:00.000Z' WHERE id = 'u-stale'`)
      .run();
    const deleted = await deleteReviewed(env, cookie);
    expect(deleted.status).toBe(403);
    expect(await deleted.json()).toMatchObject({ code: "reauth_required" });
    expect(db.rows(`SELECT id FROM users WHERE id = 'u-stale'`)).toHaveLength(1);
    expect(db.rows(`SELECT id FROM maps WHERE id = 'kept-stale'`)).toHaveLength(1);
  });

  it("rejects a confirmed deletion that does not include the reviewed campaign list", async () => {
    const { env, db } = setup();
    const cookie = await signedIn(db, env, "u-review");
    await createMap(env, cookie, "review-map");
    const denied = await call(env, accountDelete.onRequestPost, "/api/account/delete", {
      method: "POST",
      cookie,
      body: { confirm: true },
    });
    expect(denied.status).toBe(400);
    expect(await denied.json()).toMatchObject({ code: "review_required" });
    expect(db.rows(`SELECT id FROM users WHERE id = 'u-review'`)).toHaveLength(1);
  });

  it("keeps a transferred campaign after the previous owner deletes the account", async () => {
    const { env, db } = setup();
    const owner = await signedIn(db, env, "owner-xfer");
    const member = await signedIn(db, env, "member-xfer");
    await createMap(env, owner, "kept-shared");
    const playerId = grant(db, "kept-shared", "member-xfer", "player");
    expect(
      (
        await call(env, transfer.onRequestPost, "/api/maps/kept-shared/transfer", {
          method: "POST",
          cookie: owner,
          params: { id: "kept-shared" },
          body: { playerId },
        })
      ).status,
    ).toBe(200);
    const deleted = await deleteReviewed(env, owner);
    expect(deleted.status).toBe(200);
    expect(db.rows(`SELECT owner_user_id FROM maps WHERE id = 'kept-shared'`)).toEqual([
      { owner_user_id: "member-xfer" },
    ]);
    expect(
      (
        await call(env, mapItem.onRequestGet, "/api/maps/kept-shared", {
          cookie: member,
          params: { id: "kept-shared" },
        })
      ).status,
    ).toBe(200);
  });

  it("leaves campaigns owned by other accounts when a member deletes their account", async () => {
    const { env, db } = setup();
    const owner = await signedIn(db, env, "owner-keep");
    const member = await signedIn(db, env, "member-leave");
    await createMap(env, owner, "other-owned");
    grant(db, "other-owned", "member-leave", "player");
    const deleted = await deleteReviewed(env, member);
    expect(deleted.status).toBe(200);
    expect(db.rows(`SELECT id FROM maps WHERE id = 'other-owned'`)).toHaveLength(1);
    expect(
      (
        await call(env, mapItem.onRequestGet, "/api/maps/other-owned", {
          cookie: owner,
          params: { id: "other-owned" },
        })
      ).status,
    ).toBe(200);
    expect(db.rows(`SELECT user_id FROM map_access WHERE map_id = 'other-owned'`)).toHaveLength(0);
  });

  it("requires another review when owned campaigns change during confirmation", async () => {
    const { env, db } = setup();
    const owner = await signedIn(db, env, "owner-race");
    await signedIn(db, env, "member-race");
    await createMap(env, owner, "race-map");
    const reviewed = await reviewedCampaigns(env, owner);
    grant(db, "race-map", "member-race", "player");
    const denied = await call(env, accountDelete.onRequestPost, "/api/account/delete", {
      method: "POST",
      cookie: owner,
      body: { confirm: true, reviewedCampaigns: reviewed },
    });
    expect(denied.status).toBe(409);
    expect(await denied.json()).toMatchObject({
      code: "ownership_changed",
      campaigns: [{ id: "race-map", otherMembers: 1 }],
    });
    expect(db.rows(`SELECT id FROM users WHERE id = 'owner-race'`)).toHaveLength(1);
    expect((await deleteReviewed(env, owner)).status).toBe(200);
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
        await deleteReviewed(env, player)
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
    expect(await res.json()).toEqual({ environment: "staging", maintenance: false });
    const prod = await call({ ...env, GMM_DEPLOYMENT: "production" }, envMarker.onRequestGet, "/api/env");
    expect(await prod.json()).toEqual({ environment: "production", maintenance: false });
  });
});

describe("account deletion reauthentication", () => {
  let signer: TestSigner;
  beforeAll(async () => {
    signer = await testSigner();
  });
  afterEach(() => vi.unstubAllGlobals());

  function serveGoogleKeys() {
    vi.stubGlobal("fetch", async (url: string | URL) => {
      if (String(url) !== "https://www.googleapis.com/oauth2/v3/certs") {
        throw new Error(`unexpected fetch ${url}`);
      }
      return new Response(JSON.stringify(signer.jwks), {
        headers: { "Content-Type": "application/json" },
      });
    });
  }

  async function startLogin(env: Env) {
    const res = await call(env, start.onRequestPost, "/api/auth/start", { method: "POST" });
    const { nonce } = (await res.json()) as { nonce: string };
    const set = res.headers.getSetCookie().find((cookie) => cookie.startsWith(`${LOGIN_COOKIE}=`))!;
    return { nonce, loginCookie: set.split(";")[0]! };
  }

  it("refreshes recent authentication only for the same Google account", async () => {
    const { env, db } = setup();
    const cookie = await signedIn(db, env, "u-reauth");
    db.sqlite
      .prepare(`UPDATE users SET last_login_at = '2026-01-01T00:00:00.000Z' WHERE id = 'u-reauth'`)
      .run();
    serveGoogleKeys();
    const same = await startLogin(env);
    const refreshed = await call(env, accountReauth.onRequestPost, "/api/account/reauth", {
      method: "POST",
      cookie: `${cookie}; ${same.loginCookie}`,
      body: {
        credential: await signer.sign({
          nonce: same.nonce,
          sub: "sub-u-reauth",
          email: "u-reauth@example.test",
        }),
      },
    });
    expect(refreshed.status).toBe(200);
    expect((await deleteReviewed(env, cookie)).status).toBe(200);
  });

  it("rejects reauthentication without a matching login nonce and rejects a replay after the nonce cookie is cleared", async () => {
    const { env, db } = setup();
    const cookie = await signedIn(db, env, "u-nonce");
    db.sqlite
      .prepare(`UPDATE users SET last_login_at = '2026-01-01T00:00:00.000Z' WHERE id = 'u-nonce'`)
      .run();
    serveGoogleKeys();
    const started = await startLogin(env);
    const credential = await signer.sign({
      nonce: started.nonce,
      sub: "sub-u-nonce",
      email: "u-nonce@example.test",
    });
    const missing = await call(env, accountReauth.onRequestPost, "/api/account/reauth", {
      method: "POST",
      cookie,
      body: { credential },
    });
    expect(missing.status).toBe(401);
    expect(await missing.json()).toMatchObject({ code: "nonce_missing" });

    const other = await startLogin(env);
    const mismatched = await call(env, accountReauth.onRequestPost, "/api/account/reauth", {
      method: "POST",
      cookie: `${cookie}; ${other.loginCookie}`,
      body: { credential },
    });
    expect(mismatched.status).toBe(401);
    expect(await mismatched.json()).toMatchObject({ code: "nonce_mismatch" });

    const accepted = await call(env, accountReauth.onRequestPost, "/api/account/reauth", {
      method: "POST",
      cookie: `${cookie}; ${started.loginCookie}`,
      body: { credential },
    });
    expect(accepted.status).toBe(200);
    expect(accepted.headers.getSetCookie().join()).toContain(`${LOGIN_COOKIE}=;`);

    const replay = await call(env, accountReauth.onRequestPost, "/api/account/reauth", {
      method: "POST",
      cookie,
      body: { credential },
    });
    expect(replay.status).toBe(401);
    expect(await replay.json()).toMatchObject({ code: "nonce_missing" });
    expect(db.rows(`SELECT last_login_at FROM users WHERE id = 'u-nonce'`)).not.toEqual([
      { last_login_at: "2026-01-01T00:00:00.000Z" },
    ]);
  });

  it("rejects Google reauthentication for a different account and keeps the session", async () => {
    const { env, db } = setup();
    const cookie = await signedIn(db, env, "u-keep");
    await signedIn(db, env, "u-other");
    db.sqlite
      .prepare(`UPDATE users SET last_login_at = '2026-01-01T00:00:00.000Z' WHERE id = 'u-keep'`)
      .run();
    serveGoogleKeys();
    const other = await startLogin(env);
    const denied = await call(env, accountReauth.onRequestPost, "/api/account/reauth", {
      method: "POST",
      cookie: `${cookie}; ${other.loginCookie}`,
      body: {
        credential: await signer.sign({
          nonce: other.nonce,
          sub: "sub-u-other",
          email: "u-other@example.test",
        }),
      },
    });
    expect(denied.status).toBe(403);
    expect(await denied.json()).toMatchObject({ code: "account_mismatch" });
    expect((await call(env, me.onRequestGet, "/api/me", { cookie })).status).toBe(200);
    expect(db.rows(`SELECT last_login_at FROM users WHERE id = 'u-keep'`)).toEqual([
      { last_login_at: "2026-01-01T00:00:00.000Z" },
    ]);
    expect(db.rows(`SELECT id FROM users WHERE id = 'u-other'`)).toHaveLength(1);
  });
});
