import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { createSession, LOGIN_COOKIE, SESSION_COOKIE } from "../functions/_shared/auth";
import { onRequest as middleware } from "../functions/api/_middleware";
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
import { FakeD1, addUser, fakeEnv } from "./cloudflareFakes";
import { CLIENT_ID, testSigner, type TestSigner } from "./testGoogle";

const ORIGIN = "https://gmm.test";
type Handler = PagesFunction<Env>;

type CallOpts = {
  method?: string;
  params?: Record<string, string>;
  cookie?: string;
  body?: unknown;
  headers?: Record<string, string>;
};

async function call(env: Env, handler: Handler, path: string, opts: CallOpts = {}) {
  const method = opts.method ?? "GET";
  const headers = new Headers(opts.headers);
  if (method !== "GET" && !headers.has("Origin")) headers.set("Origin", ORIGIN);
  if (opts.cookie) headers.set("Cookie", opts.cookie);
  if (opts.body !== undefined) headers.set("Content-Type", "application/json");
  const request = new Request(ORIGIN + path, {
    method,
    headers,
    body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
  });
  const pending: Promise<unknown>[] = [];
  const context = {
    request,
    env,
    params: opts.params ?? {},
    data: {} as Record<string, unknown>,
    waitUntil: (p: Promise<unknown>) => void pending.push(p),
    next: async () => handler(context as never),
  };
  const res = await middleware(context as never);
  await Promise.all(pending);
  return res;
}

const sessionOf = (setCookie: string) => setCookie.split(";")[0]!;

async function signedIn(db: FakeD1, env: Env, id: string): Promise<string> {
  addUser(db, id);
  return sessionOf(await createSession(env, id, new Date()));
}

function setup() {
  const ctx = fakeEnv(undefined, undefined, { GOOGLE_CLIENT_ID: CLIENT_ID });
  return ctx;
}

async function createMap(env: Env, cookie: string, id: string, campaign: unknown = { v: 1 }) {
  return call(env, mapsIndex.onRequestPost, "/api/maps", {
    method: "POST",
    cookie,
    body: { id, name: "Galaxy", campaign },
  });
}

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
    const credential = await signer.sign({ nonce });
    const res = await call(env, google.onRequestPost, "/api/auth/google", {
      method: "POST",
      cookie: loginCookie,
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
      body: { campaign: { v: 2 }, expectedRevision: 1 },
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
      body: { role: "editor" },
    });
    const { link } = (await linkRes.json()) as { link: { token: string } };

    const peeked = await call(env, peek.onRequestGet, `/api/share/${link.token}`, {
      params: { token: link.token },
    });
    expect(await peeked.json()).toMatchObject({ mapId: "m1", role: "editor" });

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
    expect(await joined.json()).toMatchObject({ mapId: "m1", role: "editor", identity: "friend" });

    const save = await call(env, mapById.onRequestPut, "/api/maps/m1", {
      method: "PUT",
      cookie: friend,
      params,
      body: { campaign: { v: 2 }, expectedRevision: 1 },
    });
    expect(save.status).toBe(200);

    const del = await call(env, mapById.onRequestDelete, "/api/maps/m1", {
      method: "DELETE",
      cookie: friend,
      params,
    });
    expect(del.status).toBe(403);

    const removed = await call(env, members.onRequestDelete, "/api/maps/m1/members?user=friend", {
      method: "DELETE",
      cookie: owner,
      params,
    });
    expect(removed.status).toBeLessThan(300);
    const after = await call(env, mapById.onRequestPut, "/api/maps/m1", {
      method: "PUT",
      cookie: friend,
      params,
      body: { campaign: { v: 3 }, expectedRevision: 2 },
    });
    expect(after.status).toBe(404);

    const got = await call(env, mapById.onRequestGet, "/api/maps/m1", { cookie: owner, params });
    expect(await got.json()).toMatchObject({ revision: 2, ownerId: "owner", campaign: { v: 2 } });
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

    // Owner removes friend: access ends and the old link no longer works for them.
    await call(env, members.onRequestDelete, "/api/maps/m1/members?user=friend", {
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
    expect(await ownerView.json()).toMatchObject({ blocked: [{ userId: "friend", displayName: "Friend" }] });
    const memberView = await call(env, members.onRequestGet, "/api/maps/m1/members", { cookie: quitter, params });
    expect(await memberView.json()).not.toHaveProperty("blocked");

    // A member cannot unblock; leaving voluntarily does not block.
    const notOwner = await call(env, members.onRequestDelete, "/api/maps/m1/members?unblock=friend", {
      method: "DELETE",
      cookie: quitter,
      params,
    });
    expect(notOwner.status).toBe(403);
    await call(env, members.onRequestDelete, "/api/maps/m1/members?user=quitter", {
      method: "DELETE",
      cookie: quitter,
      params,
    });
    expect((await joinAs(quitter)).status).toBe(200);

    // Owner allows friend back.
    await call(env, members.onRequestDelete, "/api/maps/m1/members?unblock=friend", {
      method: "DELETE",
      cookie: owner,
      params,
    });
    expect((await joinAs(friend)).status).toBe(200);

    // Deleting a map with removal records still works.
    await call(env, members.onRequestDelete, "/api/maps/m1/members?user=friend", {
      method: "DELETE",
      cookie: owner,
      params,
    });
    const del = await call(env, mapById.onRequestDelete, "/api/maps/m1", { method: "DELETE", cookie: owner, params });
    expect(del.status).toBe(204);
    expect(db.rows(`SELECT * FROM map_blocks`)).toHaveLength(0);
  });

  it("only the seated player saves during a turn, and passing the turn is allowed", async () => {
    const { env, db } = setup();
    const owner = await signedIn(db, env, "owner");
    const p2 = await signedIn(db, env, "p2");
    const p3 = await signedIn(db, env, "p3");
    const seats = { fa: "owner", fb: "p2", fc: "p3" };
    const play = (extra: Record<string, unknown>) => ({
      play: { active: true, round: 1, turnOrder: ["fa", "fb", "fc"], playerEmailsByFactionId: seats, ...extra },
    });
    await createMap(env, owner, "m1", play({ activeFactionId: "fb" }));
    const params = { id: "m1" };
    const linkRes = await call(env, shareLink.onRequestPost, "/api/maps/m1/share-link", {
      method: "POST",
      cookie: owner,
      params,
      body: { role: "editor" },
    });
    const { link } = (await linkRes.json()) as { link: { token: string } };
    for (const cookie of [p2, p3]) {
      await call(env, join.onRequestPost, "/api/share/join", { method: "POST", cookie, body: { token: link.token } });
    }
    let revision = 1;
    const save = async (cookie: string, campaign: unknown) => {
      const res = await call(env, mapById.onRequestPut, "/api/maps/m1", {
        method: "PUT",
        cookie,
        params,
        body: { campaign, expectedRevision: revision },
      });
      if (res.status === 200) revision++;
      return { status: res.status, body: (await res.json()) as { code?: string } };
    };

    expect(await save(p3, play({ activeFactionId: "fb" }))).toMatchObject({ status: 403, body: { code: "not_your_turn" } });
    expect((await save(p2, play({ activeFactionId: "fc" }))).status).toBe(200);
    expect((await save(p2, play({ activeFactionId: "fc" }))).status).toBe(403);
    // The last turn of the round ends in a break that only the owner can end.
    expect((await save(p3, play({ activeFactionId: null, round: 2, roundBreak: true }))).status).toBe(200);
    expect((await save(p3, play({ activeFactionId: "fa", round: 2 }))).status).toBe(403);
    expect((await save(p2, play({ activeFactionId: "fa", round: 2 }))).status).toBe(403);
    expect((await save(owner, play({ activeFactionId: "fa", round: 2 }))).status).toBe(200);
  });

  it("viewers can read but not save", async () => {
    const { env, db } = setup();
    const owner = await signedIn(db, env, "owner");
    const viewer = await signedIn(db, env, "viewer");
    await createMap(env, owner, "m1");
    db.sqlite.prepare(`INSERT INTO map_access VALUES ('m1', 'viewer', 'viewer', NULL, '')`).run();
    const params = { id: "m1" };
    expect((await call(env, mapById.onRequestGet, "/api/maps/m1", { cookie: viewer, params })).status).toBe(200);
    const put = await call(env, mapById.onRequestPut, "/api/maps/m1", {
      method: "PUT",
      cookie: viewer,
      params,
      body: { campaign: { v: 2 }, expectedRevision: 1 },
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

  it("concurrent saves from two editors: one wins, the other gets a conflict", async () => {
    const { env, db } = setup();
    const owner = await signedIn(db, env, "owner");
    const friend = await signedIn(db, env, "friend");
    await createMap(env, owner, "m1");
    db.sqlite.prepare(`INSERT INTO map_access VALUES ('m1', 'friend', 'editor', NULL, '')`).run();
    const save = (cookie: string, v: number) =>
      call(env, mapById.onRequestPut, "/api/maps/m1", {
        method: "PUT",
        cookie,
        params: { id: "m1" },
        body: { campaign: { v }, expectedRevision: 1 },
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
    const big = { campaign: { pad: "x".repeat(9 * 1024 * 1024) }, expectedRevision: 1 };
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
});
