import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { createSession, LOGIN_COOKIE, SESSION_COOKIE } from "../functions/_shared/auth";
import { issueRegistrationProof } from "../functions/_shared/eligibility";
import * as google from "../functions/api/auth/google";
import * as logout from "../functions/api/auth/logout";
import * as start from "../functions/api/auth/start";
import * as me from "../functions/api/me";
import * as mapsIndex from "../functions/api/maps/index";
import * as mapById from "../functions/api/maps/[id]";
import * as members from "../functions/api/maps/[id]/members";
import * as shareLink from "../functions/api/maps/[id]/share-link";
import * as join from "../functions/api/share/join";
import * as peek from "../functions/api/share/[token]";
import type { Env } from "../functions/types";
import { addUser, fakeEnv } from "./cloudflareFakes";
import { CLIENT_ID, testSigner, type TestSigner } from "./testGoogle";
import { call, createMap, grant, playerIdOf, setup, signedIn, stubCampaign } from "./apiHarness";

const sessionOf = (setCookie: string) => setCookie.split(";")[0]!;

describe("middleware", () => {
  it("adds API security headers and no-store to every response", async () => {
    const { env } = setup();
    const res = await call(env, me.onRequestGet, "/api/me");
    expect(res.status).toBe(401);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    expect(res.headers.get("Content-Security-Policy")).toContain("default-src 'none'");
    expect(res.headers.get("X-Content-Type-Options")).toBe("nosniff");
  });

  it("rejects cross-site state changes before running the handler", async () => {
    const { env, db } = setup();
    const cookie = await signedIn(db, env, "u1");
    const res = await call(env, logout.onRequestPost, "/api/auth/logout", {
      method: "POST",
      cookie,
      headers: { Origin: "https://evil.example" },
    });
    expect(res.status).toBe(403);
    expect(db.rows(`SELECT * FROM sessions`)).toHaveLength(1);
  });

  it("ignores client-supplied identity headers", async () => {
    const { env, db } = setup();
    addUser(db, "u1");
    for (const headers of [
      { "X-Guest-Id": "u1" },
      { "X-Dev-Email": "u1@example.test" },
      { "Cf-Access-Authenticated-User-Email": "u1@example.test" },
      { "X-Account-Id": "u1" },
    ]) {
      const res = await call(env, mapsIndex.onRequestGet, "/api/maps", { headers });
      expect(res.status).toBe(401);
    }
  });

  it("refuses a request whose expected account differs from the session", async () => {
    const { env, db } = setup();
    const cookie = await signedIn(db, env, "u1");
    const res = await call(env, mapsIndex.onRequestGet, "/api/maps", {
      cookie,
      headers: { "X-Account-Id": "u2" },
    });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ code: "account_changed" });
  });
});

describe("Google sign-in endpoints", () => {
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
    expect(res.status).toBe(200);
    const { nonce, clientId } = (await res.json()) as { nonce: string; clientId: string };
    expect(clientId).toBe(CLIENT_ID);
    const set = res.headers.getSetCookie().find((c) => c.startsWith(`${LOGIN_COOKIE}=`))!;
    expect(set).toContain("HttpOnly");
    return { nonce, loginCookie: sessionOf(set) };
  }

  it("reports sign-in as unavailable when no client id is configured", async () => {
    const { env } = fakeEnv();
    const res = await call(env, start.onRequestPost, "/api/auth/start", { method: "POST" });
    expect(res.status).toBe(503);
  });

  it("completes sign-in for an approved tester and creates a session", async () => {
    const { env, db } = setup();
    db.sqlite.prepare(`INSERT INTO beta_testers VALUES ('player@example.test', '')`).run();
    serveGoogleKeys();
    const { nonce, loginCookie } = await startLogin(env);
    const proof = sessionOf(await issueRegistrationProof(env, new Date()));
    const credential = await signer.sign({ nonce });
    const res = await call(env, google.onRequestPost, "/api/auth/google", {
      method: "POST",
      cookie: `${loginCookie}; ${proof}`,
      body: { credential },
    });
    expect(res.status).toBe(200);
    const cookies = res.headers.getSetCookie();
    const session = cookies.find((c) => c.startsWith(`${SESSION_COOKIE}=`))!;
    expect(session).toMatch(/HttpOnly; Secure; SameSite=Strict/);
    expect(cookies.some((c) => c.startsWith(`${LOGIN_COOKIE}=;`))).toBe(true);

    const whoami = await call(env, me.onRequestGet, "/api/me", { cookie: sessionOf(session) });
    expect(await whoami.json()).toMatchObject({ email: "player@example.test" });
  });

  it("rejects sign-in without the browser's login cookie (login CSRF)", async () => {
    const { env, db } = setup();
    db.sqlite.prepare(`INSERT INTO beta_testers VALUES ('player@example.test', '')`).run();
    serveGoogleKeys();
    const { nonce } = await startLogin(env);
    const credential = await signer.sign({ nonce });
    const res = await call(env, google.onRequestPost, "/api/auth/google", {
      method: "POST",
      body: { credential },
    });
    expect(res.status).toBe(401);
    expect(await res.json()).toMatchObject({ code: "nonce_missing" });
    expect(db.rows(`SELECT * FROM sessions`)).toHaveLength(0);
  });

  it("rejects a token minted for another browser's nonce", async () => {
    const { env, db } = setup();
    db.sqlite.prepare(`INSERT INTO beta_testers VALUES ('player@example.test', '')`).run();
    serveGoogleKeys();
    const victim = await startLogin(env);
    const attacker = await startLogin(env);
    const credential = await signer.sign({ nonce: attacker.nonce });
    const res = await call(env, google.onRequestPost, "/api/auth/google", {
      method: "POST",
      cookie: victim.loginCookie,
      body: { credential },
    });
    expect(res.status).toBe(401);
    expect(await res.json()).toMatchObject({ code: "nonce_mismatch" });
  });

  it("does not create an account when registration is closed", async () => {
    const { env, db } = setup();
    serveGoogleKeys();
    const { nonce, loginCookie } = await startLogin(env);
    const res = await call(env, google.onRequestPost, "/api/auth/google", {
      method: "POST",
      cookie: loginCookie,
      body: { credential: await signer.sign({ nonce }) },
    });
    expect(res.status).toBe(403);
    expect(db.rows(`SELECT * FROM users`)).toHaveLength(0);
  });

  it("signs out this device or everywhere", async () => {
    const { env, db } = setup();
    const a = await signedIn(db, env, "u1");
    const b = sessionOf(await createSession(env, "u1", new Date()));

    const out = await call(env, logout.onRequestPost, "/api/auth/logout", {
      method: "POST",
      cookie: a,
      body: {},
    });
    expect(out.status).toBe(204);
    expect(out.headers.getSetCookie().join()).toContain(`${SESSION_COOKIE}=;`);
    expect((await call(env, me.onRequestGet, "/api/me", { cookie: a })).status).toBe(401);
    expect((await call(env, me.onRequestGet, "/api/me", { cookie: b })).status).toBe(200);

    const c = sessionOf(await createSession(env, "u1", new Date()));
    await call(env, logout.onRequestPost, "/api/auth/logout", {
      method: "POST",
      cookie: c,
      body: { everywhere: true },
    });
    expect((await call(env, me.onRequestGet, "/api/me", { cookie: b })).status).toBe(401);
  });
});

describe("map access", () => {
  it("other accounts cannot read, save, delete or manage a map", async () => {
    const { env, db } = setup();
    const owner = await signedIn(db, env, "owner");
    const intruder = await signedIn(db, env, "intruder");
    expect((await createMap(env, owner, "m1")).status).toBe(201);
    const params = { id: "m1" };

    expect((await call(env, mapById.onRequestGet, "/api/maps/m1", { cookie: intruder, params })).status).toBe(404);
    const put = await call(env, mapById.onRequestPut, "/api/maps/m1", {
      method: "PUT",
      cookie: intruder,
      params,
      body: { campaign: stubCampaign({ marker: 2 }), expectedRevision: 1 },
    });
    expect(put.status).toBe(404);
    const del = await call(env, mapById.onRequestDelete, "/api/maps/m1", {
      method: "DELETE",
      cookie: intruder,
      params,
    });
    expect(del.status).toBe(404);
    const link = await call(env, shareLink.onRequestPost, "/api/maps/m1/share-link", {
      method: "POST",
      cookie: intruder,
      params,
      body: {},
    });
    expect(link.status).toBe(404);
    const list = await call(env, mapsIndex.onRequestGet, "/api/maps", { cookie: intruder });
    expect(await list.json()).toEqual({ maps: [] });
  });

  it("invite link grants access; removal revokes it; editors cannot delete", async () => {
    const { env, db, r2 } = setup();
    const owner = await signedIn(db, env, "owner");
    const friend = await signedIn(db, env, "friend");
    await createMap(env, owner, "m1");
    const params = { id: "m1" };

    const linkRes = await call(env, shareLink.onRequestPost, "/api/maps/m1/share-link", {
      method: "POST",
      cookie: owner,
      params,
      body: { role: "player" },
    });
    const { link } = (await linkRes.json()) as { link: { token: string } };

    const peeked = await call(env, peek.onRequestGet, `/api/share/${link.token}`, {
      params: { token: link.token },
    });
    const peekBody = (await peeked.json()) as Record<string, unknown>;
    expect(peekBody).toMatchObject({ mapId: "m1", mapName: "Galaxy", role: "player" });
    // Nothing about the campaign or its people is visible without joining.
    expect(Object.keys(peekBody).sort()).toEqual(["expiresAt", "mapId", "mapName", "role"]);

    // Joining requires a session.
    const anon = await call(env, join.onRequestPost, "/api/share/join", {
      method: "POST",
      body: { token: link.token },
    });
    expect(anon.status).toBe(401);

    const joined = await call(env, join.onRequestPost, "/api/share/join", {
      method: "POST",
      cookie: friend,
      body: { token: link.token, displayName: "Friend", mapId: "m1" },
    });
    const friendId = playerIdOf(db, "m1", "friend");
    expect(await joined.json()).toEqual({ mapId: "m1", role: "player", playerId: friendId });

    // Players only save on their turn; promoted to game master, they edit freely.
    const outsideTurn = await call(env, mapById.onRequestPut, "/api/maps/m1", {
      method: "PUT",
      cookie: friend,
      params,
      body: { campaign: stubCampaign({ marker: 2 }), expectedRevision: 1 },
    });
    expect(outsideTurn.status).toBe(403);
    await call(env, members.onRequestPatch, `/api/maps/m1/members?player=${friendId}`, {
      method: "PATCH",
      cookie: owner,
      params,
      body: { role: "gm" },
    });
    const save = await call(env, mapById.onRequestPut, "/api/maps/m1", {
      method: "PUT",
      cookie: friend,
      params,
      body: { campaign: stubCampaign({ marker: 2 }), expectedRevision: 1 },
    });
    expect(save.status).toBe(200);

    const del = await call(env, mapById.onRequestDelete, "/api/maps/m1", {
      method: "DELETE",
      cookie: friend,
      params,
    });
    expect(del.status).toBe(403);

    const removed = await call(env, members.onRequestDelete, `/api/maps/m1/members?player=${friendId}`, {
      method: "DELETE",
      cookie: owner,
      params,
    });
    expect(removed.status).toBeLessThan(300);
    const after = await call(env, mapById.onRequestPut, "/api/maps/m1", {
      method: "PUT",
      cookie: friend,
      params,
      body: { campaign: stubCampaign({ marker: 3 }), expectedRevision: 2 },
    });
    expect(after.status).toBe(404);

    const got = await call(env, mapById.onRequestGet, "/api/maps/m1", { cookie: owner, params });
    const gotBody = (await got.json()) as Record<string, unknown>;
    expect(gotBody).toMatchObject({ revision: 2, role: "owner", campaign: stubCampaign({ marker: 2 }) });
    expect(gotBody).not.toHaveProperty("ownerId");
    expect(r2.objects.size).toBeGreaterThan(0);
  });

  it("a removed player cannot rejoin with the invite link until the owner allows it", async () => {
    const { env, db } = setup();
    const owner = await signedIn(db, env, "owner");
    const friend = await signedIn(db, env, "friend");
    const quitter = await signedIn(db, env, "quitter");
    await createMap(env, owner, "m1");
    const params = { id: "m1" };
    const linkRes = await call(env, shareLink.onRequestPost, "/api/maps/m1/share-link", {
      method: "POST",
      cookie: owner,
      params,
      body: {},
    });
    const { link } = (await linkRes.json()) as { link: { token: string } };
    const joinAs = (cookie: string) =>
      call(env, join.onRequestPost, "/api/share/join", {
        method: "POST",
        cookie,
        body: { token: link.token, displayName: "Friend" },
      });
    expect((await joinAs(friend)).status).toBe(200);
    expect((await joinAs(quitter)).status).toBe(200);
    const friendId = playerIdOf(db, "m1", "friend");
    const quitterId = playerIdOf(db, "m1", "quitter");

    // Owner removes friend: access ends and the old link no longer works for them.
    await call(env, members.onRequestDelete, `/api/maps/m1/members?player=${friendId}`, {
      method: "DELETE",
      cookie: owner,
      params,
    });
    const rejoin = await joinAs(friend);
    expect(rejoin.status).toBe(403);
    expect(await rejoin.json()).toMatchObject({ code: "removed_by_owner" });
    expect(db.rows(`SELECT * FROM map_access WHERE user_id = 'friend'`)).toHaveLength(0);

    // Only the owner sees the removed list.
    const ownerView = await call(env, members.onRequestGet, "/api/maps/m1/members", { cookie: owner, params });
    expect(await ownerView.json()).toMatchObject({ blocked: [{ playerId: friendId, displayName: "Friend" }] });
    const memberView = await call(env, members.onRequestGet, "/api/maps/m1/members", { cookie: quitter, params });
    const memberBody = await memberView.json();
    expect(memberBody).not.toHaveProperty("blocked");
    // Account ids never reach other members.
    expect(JSON.stringify(memberBody)).not.toMatch(/:"(owner|friend|quitter)"/);

    // A member cannot unblock; leaving voluntarily does not block.
    const notOwner = await call(env, members.onRequestDelete, `/api/maps/m1/members?unblock=${friendId}`, {
      method: "DELETE",
      cookie: quitter,
      params,
    });
    expect(notOwner.status).toBe(403);
    await call(env, members.onRequestDelete, `/api/maps/m1/members?player=${quitterId}`, {
      method: "DELETE",
      cookie: quitter,
      params,
    });
    expect((await joinAs(quitter)).status).toBe(200);

    // Owner allows friend back.
    await call(env, members.onRequestDelete, `/api/maps/m1/members?unblock=${friendId}`, {
      method: "DELETE",
      cookie: owner,
      params,
    });
    expect((await joinAs(friend)).status).toBe(200);

    // Deleting a map with removal records still works.
    await call(env, members.onRequestDelete, `/api/maps/m1/members?player=${playerIdOf(db, "m1", "friend")}`, {
      method: "DELETE",
      cookie: owner,
      params,
    });
    const del = await call(env, mapById.onRequestDelete, "/api/maps/m1", { method: "DELETE", cookie: owner, params });
    expect(del.status).toBe(204);
    expect(db.rows(`SELECT * FROM map_blocks`)).toHaveLength(0);
  });

  it("invited players cannot save whole campaigns", async () => {
    const { env, db } = setup();
    const owner = await signedIn(db, env, "owner");
    const p2 = await signedIn(db, env, "p2");
    const p3 = await signedIn(db, env, "p3");
    await createMap(env, owner, "m1");
    const params = { id: "m1" };
    const linkRes = await call(env, shareLink.onRequestPost, "/api/maps/m1/share-link", {
      method: "POST",
      cookie: owner,
      params,
      body: { role: "player" },
    });
    const { link } = (await linkRes.json()) as { link: { token: string } };
    for (const cookie of [p2, p3]) {
      await call(env, join.onRequestPost, "/api/share/join", { method: "POST", cookie, body: { token: link.token } });
    }
    // Players joined by invite act through turn actions, never whole-campaign saves.
    for (const cookie of [p2, p3]) {
      const res = await call(env, mapById.onRequestPut, "/api/maps/m1", {
        method: "PUT",
        cookie,
        params,
        body: { campaign: stubCampaign({ marker: 2 }), expectedRevision: 1 },
      });
      expect(res.status).toBe(403);
      expect(await res.json()).toMatchObject({ code: "use_play_actions" });
    }
    expect(playerIdOf(db, "m1", "p2")).not.toBe(playerIdOf(db, "m1", "p3"));
  });

  it("viewers can read but not save", async () => {
    const { env, db } = setup();
    const owner = await signedIn(db, env, "owner");
    const viewer = await signedIn(db, env, "viewer");
    await createMap(env, owner, "m1");
    grant(db, "m1", "viewer", "viewer");
    const params = { id: "m1" };
    expect((await call(env, mapById.onRequestGet, "/api/maps/m1", { cookie: viewer, params })).status).toBe(200);
    const put = await call(env, mapById.onRequestPut, "/api/maps/m1", {
      method: "PUT",
      cookie: viewer,
      params,
      body: { campaign: stubCampaign({ marker: 2 }), expectedRevision: 1 },
    });
    expect(put.status).toBe(403);
  });

  it("legacy maps without an account owner stay hidden and cannot be claimed", async () => {
    const { env, db, r2 } = setup();
    const user = await signedIn(db, env, "u1");
    db.sqlite
      .prepare(
        `INSERT INTO maps (id, owner_email, name, r2_key, created_at, updated_at, revision)
         VALUES ('legacy', 'guest:abc', 'Old', 'maps/guest/legacy.json', '', '', 1)`,
      )
      .run();
    db.sqlite
      .prepare(
        `INSERT INTO map_share_links (token, map_id, role, created_by, created_at)
         VALUES ('legacy-token', 'legacy', 'editor', 'guest:abc', '')`,
      )
      .run();
    await r2.put("maps/guest/legacy.json", "{}");
    const params = { id: "legacy" };

    const list = await call(env, mapsIndex.onRequestGet, "/api/maps", { cookie: user });
    expect(await list.json()).toEqual({ maps: [] });
    expect((await call(env, mapById.onRequestGet, "/api/maps/legacy", { cookie: user, params })).status).toBe(404);
    const peeked = await call(env, peek.onRequestGet, "/api/share/legacy-token", {
      params: { token: "legacy-token" },
    });
    expect(peeked.status).toBe(404);
    const joined = await call(env, join.onRequestPost, "/api/share/join", {
      method: "POST",
      cookie: user,
      body: { token: "legacy-token" },
    });
    expect(joined.status).toBe(404);
    expect(db.rows(`SELECT * FROM map_access`)).toHaveLength(0);
    // Reusing the legacy id for a new map is refused, so the legacy data is kept.
    expect((await createMap(env, user, "legacy")).status).toBe(409);
    expect(r2.objects.get("maps/guest/legacy.json")).toBe("{}");
  });

  it("operator recovery assigns a permanent owner without trusting legacy seats", async () => {
    const { env, db, r2 } = setup();
    const user = await signedIn(db, env, "u-recovered");
    db.sqlite
      .prepare(
        `INSERT INTO maps (id, owner_email, name, r2_key, created_at, updated_at, revision)
         VALUES ('legacy-email', 'old@example.test', 'Old', 'maps/email/legacy.json', '', '', 1)`,
      )
      .run();
    await r2.put(
      "maps/email/legacy.json",
      JSON.stringify(stubCampaign({ play: { active: false, playerEmailsByFactionId: { f1: "old@example.test" } } })),
    );
    expect((await call(env, mapById.onRequestGet, "/api/maps/legacy-email", { cookie: user, params: { id: "legacy-email" } })).status).toBe(
      404,
    );

    db.sqlite
      .prepare(
        `UPDATE maps SET owner_user_id = 'u-recovered', owner_player_id = COALESCE(owner_player_id, 'pid-recovered')
         WHERE id = 'legacy-email' AND owner_user_id IS NULL`,
      )
      .run();

    const got = await call(env, mapById.onRequestGet, "/api/maps/legacy-email", {
      cookie: user,
      params: { id: "legacy-email" },
    });
    expect(got.status).toBe(200);
    expect(await got.json()).toMatchObject({
      role: "owner",
      playerId: "pid-recovered",
      campaign: { play: { playerEmailsByFactionId: { f1: "old@example.test" } } },
    });
    expect(db.rows(`SELECT owner_user_id, owner_player_id FROM maps WHERE id = 'legacy-email'`)).toEqual([
      { owner_user_id: "u-recovered", owner_player_id: "pid-recovered" },
    ]);
  });

  it("imported campaign JSON cannot grant ownership or membership", async () => {
    const { env, db } = setup();
    const owner = await signedIn(db, env, "owner");
    const stranger = await signedIn(db, env, "stranger");
    await createMap(env, owner, "m1");
    const put = await call(env, mapById.onRequestPut, "/api/maps/m1", {
      method: "PUT",
      cookie: owner,
      params: { id: "m1" },
      body: {
        campaign: stubCampaign({
          owner_user_id: "stranger",
          ownerUserId: "stranger",
          members: [{ userId: "stranger", role: "gm" }],
          role: "owner",
        }),
        expectedRevision: 1,
      },
    });
    expect(put.status).toBe(200);
    expect(db.rows(`SELECT owner_user_id FROM maps WHERE id = 'm1'`)).toEqual([{ owner_user_id: "owner" }]);
    expect(db.rows(`SELECT user_id, role FROM map_access WHERE map_id = 'm1'`)).toEqual([]);
    expect(
      (await call(env, mapById.onRequestGet, "/api/maps/m1", { cookie: stranger, params: { id: "m1" } })).status,
    ).toBe(404);
  });

  it("concurrent saves from the owner and a game master: one wins, the other gets a conflict", async () => {
    const { env, db } = setup();
    const owner = await signedIn(db, env, "owner");
    const friend = await signedIn(db, env, "friend");
    await createMap(env, owner, "m1");
    grant(db, "m1", "friend", "gm");
    const save = (cookie: string, v: number) =>
      call(env, mapById.onRequestPut, "/api/maps/m1", {
        method: "PUT",
        cookie,
        params: { id: "m1" },
        body: { campaign: stubCampaign({ marker: v }), expectedRevision: 1 },
      });
    const statuses = (await Promise.all([save(owner, 2), save(friend, 3)])).map((r) => r.status);
    expect(statuses.sort()).toEqual([200, 409]);
  });

  it("enforces per-account map count", async () => {
    const { env, db } = setup();
    const owner = await signedIn(db, env, "owner");
    for (let i = 0; i < 25; i++) {
      db.sqlite
        .prepare(
          `INSERT INTO maps (id, owner_email, owner_user_id, name, r2_key, created_at, updated_at, revision, size_bytes)
           VALUES (?, '', 'owner', 'x', ?, '', '', 1, 2)`,
        )
        .run(`pre-${i}`, `k-${i}`);
    }
    const res = await createMap(env, owner, "one-too-many");
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ code: "map_limit" });
  });

  it("refuses saves over the default limit unless the map has an operator allowance", async () => {
    const { env, db } = setup();
    const owner = await signedIn(db, env, "owner");
    await createMap(env, owner, "m1");
    const big = { campaign: stubCampaign({ pad: "x".repeat(9 * 1024 * 1024) }), expectedRevision: 1 };
    const put = () =>
      call(env, mapById.onRequestPut, "/api/maps/m1", {
        method: "PUT",
        cookie: owner,
        params: { id: "m1" },
        body: big,
      });
    expect((await put()).status).toBe(413);
    db.sqlite.prepare(`UPDATE maps SET size_limit_bytes = 16777216 WHERE id = 'm1'`).run();
    expect((await put()).status).toBe(200);
  });

  it("rejects campaign JSON that is not a version 1 campaign", async () => {
    const { env, db } = setup();
    const owner = await signedIn(db, env, "owner");
    await createMap(env, owner, "m1");
    const put = await call(env, mapById.onRequestPut, "/api/maps/m1", {
      method: "PUT",
      cookie: owner,
      params: { id: "m1" },
      body: { campaign: { v: 2 }, expectedRevision: 1 },
    });
    expect(put.status).toBe(400);
    expect(await put.json()).toMatchObject({ code: "invalid_campaign" });
  });
});

describe("project configuration writes", () => {
  it("creates a legacy campaign without a project block", async () => {
    const { env, db } = setup();
    const owner = await signedIn(db, env, "owner");
    expect((await createMap(env, owner, "m1")).status).toBe(201);
    const got = await call(env, mapById.onRequestGet, "/api/maps/m1", {
      cookie: owner,
      params: { id: "m1" },
    });
    const body = (await got.json()) as { campaign: { project?: unknown } };
    expect(body.campaign.project).toBeUndefined();
  });

  it("rejects create with a malformed or unsupported project block", async () => {
    const { env, db } = setup();
    const owner = await signedIn(db, env, "owner");
    const malformed = await createMap(env, owner, "bad1", {
      ...stubCampaign(),
      project: { configVersion: 1, preset: "nope" },
    });
    expect(malformed.status).toBe(400);
    expect(await malformed.json()).toMatchObject({ code: "invalid_project_config" });

    const unsupported = await createMap(env, owner, "bad2", {
      ...stubCampaign(),
      project: { configVersion: 99, preset: "custom", modules: {} },
    });
    expect(unsupported.status).toBe(400);
    expect(await unsupported.json()).toMatchObject({ code: "invalid_project_config" });
  });

  it("rejects a whole-campaign save that writes a malformed project", async () => {
    const { env, db } = setup();
    const owner = await signedIn(db, env, "owner");
    await createMap(env, owner, "m1");
    const put = await call(env, mapById.onRequestPut, "/api/maps/m1", {
      method: "PUT",
      cookie: owner,
      params: { id: "m1" },
      body: {
        campaign: stubCampaign({ project: { configVersion: 1, preset: "nope" } }),
        expectedRevision: 1,
      },
    });
    expect(put.status).toBe(422);
    expect(await put.json()).toMatchObject({ code: "invalid_project_config" });
  });

  it("keeps fleets when military is turned off and restores them after re-enable", async () => {
    const { env, db } = setup();
    const owner = await signedIn(db, env, "owner");
    const { createDemoCampaign } = await import("../src/lib/seed");
    const { presetProjectConfig, customProjectConfig } = await import("../src/lib/projectConfig");
    const demo = createDemoCampaign();
    const fleets = demo.fleets?.length ?? 0;
    await createMap(env, owner, "m1", demo);
    const disabled = await call(env, mapById.onRequestPut, "/api/maps/m1", {
      method: "PUT",
      cookie: owner,
      params: { id: "m1" },
      body: {
        campaign: {
          ...demo,
          project: customProjectConfig({ cartography: true, worldbuilding: true }),
        },
        expectedRevision: 1,
      },
    });
    expect(disabled.status).toBe(200);
    const afterDisable = await call(env, mapById.onRequestGet, "/api/maps/m1", {
      cookie: owner,
      params: { id: "m1" },
    });
    const disabledBody = (await afterDisable.json()) as {
      revision: number;
      campaign: { fleets?: unknown[] };
    };
    expect(disabledBody.campaign.fleets?.length).toBe(fleets);

    const moved = await call(env, mapById.onRequestPut, "/api/maps/m1", {
      method: "PUT",
      cookie: owner,
      params: { id: "m1" },
      body: {
        campaign: {
          ...disabledBody.campaign,
          fleets: (disabledBody.campaign.fleets ?? []).map((fleet, i) =>
            i === 0 ? { ...(fleet as object), name: "Hidden move" } : fleet,
          ),
        },
        expectedRevision: disabledBody.revision,
      },
    });
    expect(moved.status).toBe(422);
    expect(await moved.json()).toMatchObject({ code: "module_disabled" });

    const restored = await call(env, mapById.onRequestPut, "/api/maps/m1", {
      method: "PUT",
      cookie: owner,
      params: { id: "m1" },
      body: {
        campaign: {
          ...disabledBody.campaign,
          project: presetProjectConfig("strategic"),
        },
        expectedRevision: disabledBody.revision,
      },
    });
    expect(restored.status).toBe(200);
    const afterRestore = await call(env, mapById.onRequestGet, "/api/maps/m1", {
      cookie: owner,
      params: { id: "m1" },
    });
    const restoredBody = (await afterRestore.json()) as {
      campaign: { fleets?: unknown[] };
    };
    expect(restoredBody.campaign.fleets?.length).toBe(fleets);
  });

  it("restores only the last known valid configuration during active play", async () => {
    const { env, db, r2 } = setup();
    const owner = await signedIn(db, env, "owner");
    const { createDemoCampaign } = await import("../src/lib/seed");
    const { withPlay } = await import("../src/lib/play");
    const { presetProjectConfig } = await import("../src/lib/projectConfig");
    const demo = {
      ...createDemoCampaign(),
      project: presetProjectConfig("strategic"),
    };
    await createMap(env, owner, "m1", demo);
    const active = await call(env, mapById.onRequestPut, "/api/maps/m1", {
      method: "PUT",
      cookie: owner,
      params: { id: "m1" },
      body: {
        campaign: withPlay(demo, { active: true, round: 1 }),
        expectedRevision: 1,
      },
    });
    expect(active.status).toBe(200);

    const key = db.rows<{ r2_key: string }>(`SELECT r2_key FROM maps WHERE id = 'm1'`)[0]!.r2_key;
    const stored = JSON.parse(r2.objects.get(key)!);
    stored.project = { configVersion: 99, preset: "custom" };
    r2.objects.set(key, JSON.stringify(stored));

    const mismatch = await call(env, mapById.onRequestPut, "/api/maps/m1", {
      method: "PUT",
      cookie: owner,
      params: { id: "m1" },
      body: {
        campaign: { ...stored, project: presetProjectConfig("universe") },
        expectedRevision: 2,
      },
    });
    expect(mismatch.status).toBe(409);
    expect(await mismatch.json()).toMatchObject({ code: "project_config_locked" });

    const restored = await call(env, mapById.onRequestPut, "/api/maps/m1", {
      method: "PUT",
      cookie: owner,
      params: { id: "m1" },
      body: {
        campaign: { ...stored, project: presetProjectConfig("strategic") },
        expectedRevision: 2,
      },
    });
    expect(restored.status).toBe(200);
  });
});

