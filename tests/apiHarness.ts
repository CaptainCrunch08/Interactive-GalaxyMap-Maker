import { createSession } from "../functions/_shared/auth";
import { onRequest as middleware } from "../functions/api/_middleware";
import * as mapsIndex from "../functions/api/maps/index";
import * as shareLink from "../functions/api/maps/[id]/share-link";
import * as join from "../functions/api/share/join";
import type { Env } from "../functions/types";
import { FakeD1, addUser, fakeEnv } from "./cloudflareFakes";
import { CLIENT_ID } from "./testGoogle";

export const ORIGIN = "https://gmm.test";
type Handler = PagesFunction<Env>;

export type CallOpts = {
  method?: string;
  params?: Record<string, string>;
  cookie?: string;
  body?: unknown;
  headers?: Record<string, string>;
  /** Country Cloudflare would report in `request.cf`. */
  country?: string;
};

/** Run a handler behind the real API middleware (session, origin check, headers). */
export async function call(env: Env, handler: Handler, path: string, opts: CallOpts = {}) {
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
  if (opts.country) Object.defineProperty(request, "cf", { value: { country: opts.country } });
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

export async function signedIn(db: FakeD1, env: Env, id: string): Promise<string> {
  addUser(db, id);
  return sessionOf(await createSession(env, id, new Date()));
}

export function setup() {
  return fakeEnv(undefined, undefined, { GOOGLE_CLIENT_ID: CLIENT_ID });
}

export const stubCampaign = (extra: Record<string, unknown> = {}) => ({
  version: 1,
  name: "Galaxy",
  factions: [],
  systems: [],
  planets: [],
  ...extra,
});

export async function createMap(
  env: Env,
  cookie: string,
  id: string,
  campaign: unknown = { version: 1, name: "Galaxy", factions: [], systems: [], planets: [] },
) {
  return call(env, mapsIndex.onRequestPost, "/api/maps", {
    method: "POST",
    cookie,
    body: { id, name: "Galaxy", campaign },
  });
}

/** Give an account direct membership (bypassing invites) and return its player id. */
export function grant(db: FakeD1, mapId: string, userId: string, role: "gm" | "player" | "viewer"): string {
  const playerId = `p-${userId}`;
  db.sqlite
    .prepare(
      `INSERT INTO map_access (map_id, user_id, player_id, role, display_name, created_at)
       VALUES (?, ?, ?, ?, NULL, '')`,
    )
    .run(mapId, userId, playerId, role);
  return playerId;
}

export function playerIdOf(db: FakeD1, mapId: string, userId: string): string {
  const owner = db.rows<{ owner_player_id: string }>(
    `SELECT owner_player_id FROM maps WHERE id = ? AND owner_user_id = ?`,
    mapId,
    userId,
  )[0];
  if (owner) return owner.owner_player_id;
  return db.rows<{ player_id: string }>(
    `SELECT player_id FROM map_access WHERE map_id = ? AND user_id = ?`,
    mapId,
    userId,
  )[0]!.player_id;
}

export async function inviteToken(
  env: Env,
  owner: string,
  mapId: string,
  body: Record<string, unknown> = {},
): Promise<string> {
  const res = await call(env, shareLink.onRequestPost, `/api/maps/${mapId}/share-link`, {
    method: "POST",
    cookie: owner,
    params: { id: mapId },
    body,
  });
  return ((await res.json()) as { link: { token: string } }).link.token;
}

export function joinWith(env: Env, cookie: string, token: string, displayName = "Friend") {
  return call(env, join.onRequestPost, "/api/share/join", {
    method: "POST",
    cookie,
    body: { token, displayName },
  });
}
