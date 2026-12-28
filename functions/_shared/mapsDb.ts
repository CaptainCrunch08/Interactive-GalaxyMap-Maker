import type {
  Env,
  InviteRole,
  MapMember,
  MapMeta,
  MapRole,
  MapShareLink,
  MemberRole,
} from "../types";
import { sha256Hex } from "./auth";
import { ApiError } from "./http";

/** Hash a Google subject before storing a durable campaign ban. */
export async function banSubjectKey(googleSub: string): Promise<string> {
  return sha256Hex(googleSub);
}

/** Drop invite rows whose expiry has already passed. */
export async function purgeExpiredShareLinks(env: Env, now = new Date()): Promise<void> {
  await env.DB.prepare(`DELETE FROM map_share_links WHERE expires_at <= ?`)
    .bind(now.toISOString())
    .run();
}

/**
 * `owner_user_id` is the authoritative owner. Maps with a NULL owner are
 * legacy campaigns awaiting operator-approved recovery and are inaccessible.
 */
export type MapRow = {
  id: string;
  owner_user_id: string | null;
  owner_player_id?: string | null;
  name: string;
  r2_key: string;
  updated_at: string;
  created_at: string;
  revision: number | null;
  size_limit_bytes?: number | null;
};

export const MAP_COLUMNS = `id, owner_user_id, owner_player_id, name, r2_key, updated_at, created_at,
  revision, size_limit_bytes`;

export type AccessibleMap = {
  row: MapRow;
  role: MapRole;
  playerId: string;
};

/**
 * What each role may do. Phase 4 gameplay checks build on `playTurn`; the
 * remaining entries are enforced by the API today.
 */
const PERMISSIONS = {
  /** Save any change at any time (galaxy editing, seats, rounds, overrides). */
  editAnytime: ["owner", "gm"],
  /** Save during a turn held by one of the caller's factions. */
  playTurn: ["owner", "gm", "player"],
  /** Invite links, roles, removal, bans. */
  manageMembers: ["owner"],
  /** Transfer ownership, delete the campaign. */
  ownCampaign: ["owner"],
} as const satisfies Record<string, readonly MapRole[]>;

export type Permission = keyof typeof PERMISSIONS;

export function can(role: MapRole, permission: Permission): boolean {
  return (PERMISSIONS[permission] as readonly MapRole[]).includes(role);
}

export function requirePermission(access: AccessibleMap, permission: Permission): void {
  if (can(access.role, permission)) return;
  const message =
    permission === "manageMembers"
      ? "Only the owner can manage players and invites"
      : permission === "ownCampaign"
        ? "Only the owner can do that"
        : "You do not have permission to change this galaxy";
  throw new ApiError(message, 403, {
    code: access.role === "viewer" ? "viewer_readonly" : "forbidden",
  });
}

/** Roles that may commit campaign revisions at all (checked again inside the commit). */
export const WRITER_MEMBER_ROLES = `('gm', 'player')`;

export function newPlayerId(): string {
  const bytes = new Uint8Array(9);
  crypto.getRandomValues(bytes);
  return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function revisionOf(row: MapRow): number {
  return typeof row.revision === "number" && row.revision >= 1
    ? Math.floor(row.revision)
    : 1;
}

function rowToMeta(row: MapRow, role: MapRole, playerId: string): MapMeta {
  return {
    id: row.id,
    name: row.name,
    updatedAt: row.updated_at,
    createdAt: row.created_at,
    revision: revisionOf(row),
    role,
    playerId,
  };
}

function memberRole(role: string): MemberRole {
  return role === "gm" ? "gm" : role === "viewer" ? "viewer" : "player";
}

export function parseMemberRole(value: unknown): MemberRole | null {
  return value === "gm" || value === "player" || value === "viewer" ? value : null;
}

export async function listMapsForUser(env: Env, userId: string): Promise<MapMeta[]> {
  const res = await env.DB.prepare(
    `SELECT ${MAP_COLUMNS}, 'owner' AS access_role, owner_player_id AS player_id
     FROM maps WHERE owner_user_id = ?1
     UNION ALL
     SELECT m.id, m.owner_user_id, m.owner_player_id, m.name, m.r2_key, m.updated_at,
            m.created_at, m.revision, m.size_limit_bytes, a.role, a.player_id
     FROM maps m JOIN map_access a ON a.map_id = m.id
     WHERE a.user_id = ?1 AND m.owner_user_id IS NOT NULL AND m.owner_user_id <> ?1
     ORDER BY updated_at DESC`,
  )
    .bind(userId)
    .all<MapRow & { access_role: string; player_id: string | null }>();
  return (res.results ?? []).map((row) =>
    rowToMeta(
      row,
      row.access_role === "owner" ? "owner" : memberRole(row.access_role),
      row.player_id ?? "",
    ),
  );
}

export async function getAccessibleMap(
  env: Env,
  userId: string,
  mapId: string,
): Promise<AccessibleMap | null> {
  const row = await env.DB.prepare(
    `SELECT ${MAP_COLUMNS},
       (SELECT role FROM map_access WHERE map_id = maps.id AND user_id = ?2) AS access_role,
       (SELECT player_id FROM map_access WHERE map_id = maps.id AND user_id = ?2)
         AS access_player_id
     FROM maps WHERE id = ?1 AND owner_user_id IS NOT NULL`,
  )
    .bind(mapId, userId)
    .first<MapRow & { access_role: string | null; access_player_id: string | null }>();
  if (!row) return null;
  if (row.owner_user_id === userId) {
    return { row, role: "owner", playerId: row.owner_player_id ?? "" };
  }
  if (!row.access_role) return null;
  return { row, role: memberRole(row.access_role), playerId: row.access_player_id ?? "" };
}

export function accessMeta(access: AccessibleMap): MapMeta {
  return rowToMeta(access.row, access.role, access.playerId);
}

export type Roster = {
  owner: { playerId: string; displayName: string | null };
  members: MapMember[];
};

export async function listRoster(env: Env, mapId: string): Promise<Roster> {
  const [owner, members] = await env.DB.batch([
    env.DB.prepare(
      `SELECT owner_player_id, owner_display_name FROM maps WHERE id = ?`,
    ).bind(mapId),
    env.DB.prepare(
      `SELECT player_id, role, created_at, display_name FROM map_access
       WHERE map_id = ? ORDER BY created_at ASC`,
    ).bind(mapId),
  ]);
  const o = (owner?.results?.[0] ?? {}) as {
    owner_player_id?: string | null;
    owner_display_name?: string | null;
  };
  const rows = (members?.results ?? []) as {
    player_id: string;
    role: string;
    created_at: string;
    display_name: string | null;
  }[];
  return {
    owner: { playerId: o.owner_player_id ?? "", displayName: o.owner_display_name ?? null },
    members: rows.map((r) => ({
      playerId: r.player_id,
      role: memberRole(r.role),
      createdAt: r.created_at,
      displayName: r.display_name,
    })),
  };
}

export async function setMyDisplayName(
  env: Env,
  access: AccessibleMap,
  userId: string,
  displayName: string,
): Promise<void> {
  const name = displayName.trim().slice(0, 48);
  if (access.role === "owner") {
    await env.DB.prepare(`UPDATE maps SET owner_display_name = ? WHERE id = ? AND owner_user_id = ?`)
      .bind(name, access.row.id, userId)
      .run();
    return;
  }
  await env.DB.prepare(
    `UPDATE map_access SET display_name = ? WHERE map_id = ? AND user_id = ?`,
  )
    .bind(name, access.row.id, userId)
    .run();
}

/** Account behind a campaign player id (members only; never the owner). */
async function memberUserId(env: Env, mapId: string, playerId: string): Promise<string | null> {
  const row = await env.DB.prepare(
    `SELECT user_id FROM map_access WHERE map_id = ? AND player_id = ?`,
  )
    .bind(mapId, playerId)
    .first<{ user_id: string }>();
  return row?.user_id ?? null;
}

export async function leaveMap(env: Env, mapId: string, userId: string): Promise<void> {
  await env.DB.prepare(`DELETE FROM map_access WHERE map_id = ? AND user_id = ?`)
    .bind(mapId, userId)
    .run();
}

export async function setMemberRole(
  env: Env,
  mapId: string,
  playerId: string,
  role: MemberRole,
): Promise<boolean> {
  const result = await env.DB.prepare(
    `UPDATE map_access SET role = ? WHERE map_id = ? AND player_id = ?`,
  )
    .bind(role, mapId, playerId)
    .run();
  return (result.meta.changes ?? 0) > 0;
}

export type MapBlock = { playerId: string; displayName: string | null; createdAt: string };

/** Owner removal: revoke access and stop the player rejoining via invite links. */
export async function removeAndBlockMember(
  env: Env,
  mapId: string,
  playerId: string,
  createdAt: string,
): Promise<boolean> {
  const userId = await memberUserId(env, mapId, playerId);
  if (!userId) return false;
  const account = await env.DB.prepare(`SELECT google_sub FROM users WHERE id = ?`)
    .bind(userId)
    .first<{ google_sub: string }>();
  const statements = [
    env.DB.prepare(
      `INSERT INTO map_blocks (map_id, user_id, player_id, display_name, created_at)
       SELECT map_id, user_id, player_id, display_name, ?3 FROM map_access
       WHERE map_id = ?1 AND user_id = ?2
       ON CONFLICT(map_id, user_id) DO NOTHING`,
    ).bind(mapId, userId, createdAt),
    env.DB.prepare(`DELETE FROM map_access WHERE map_id = ? AND user_id = ?`).bind(mapId, userId),
  ];
  if (account) {
    statements.push(
      env.DB.prepare(
        `INSERT OR IGNORE INTO account_bans (google_sub, map_id, created_at) VALUES (?, ?, ?)`,
      ).bind(await banSubjectKey(account.google_sub), mapId, createdAt),
    );
  }
  await env.DB.batch(statements);
  return true;
}

export async function listMapBlocks(env: Env, mapId: string): Promise<MapBlock[]> {
  const res = await env.DB.prepare(
    `SELECT player_id, display_name, created_at FROM map_blocks
     WHERE map_id = ? ORDER BY created_at ASC`,
  )
    .bind(mapId)
    .all<{ player_id: string | null; display_name: string | null; created_at: string }>();
  return (res.results ?? []).map((r) => ({
    playerId: r.player_id ?? "",
    displayName: r.display_name,
    createdAt: r.created_at,
  }));
}

export async function unblockMember(env: Env, mapId: string, playerId: string): Promise<void> {
  const blocked = await env.DB.prepare(
    `SELECT user_id FROM map_blocks WHERE map_id = ? AND player_id = ?`,
  )
    .bind(mapId, playerId)
    .first<{ user_id: string }>();
  await env.DB.prepare(`DELETE FROM map_blocks WHERE map_id = ? AND player_id = ?`)
    .bind(mapId, playerId)
    .run();
  if (blocked) {
    const account = await env.DB.prepare(`SELECT google_sub FROM users WHERE id = ?`)
      .bind(blocked.user_id)
      .first<{ google_sub: string }>();
    const keys = account
      ? [account.google_sub, await banSubjectKey(account.google_sub), blocked.user_id]
      : [blocked.user_id];
    await env.DB.prepare(
      `DELETE FROM account_bans WHERE map_id = ? AND google_sub IN (${keys.map(() => "?").join(", ")})`,
    )
      .bind(mapId, ...keys)
      .run();
  }
}

/**
 * Hand the campaign to an existing member. The old owner stays on as a game
 * master and every player keeps their player id, so faction seats follow
 * the people rather than the role. Guarded so a repeated or concurrent
 * request cannot apply twice.
 */
export async function transferOwnership(
  env: Env,
  args: { mapId: string; fromUserId: string; toPlayerId: string; now: string },
): Promise<boolean> {
  const toUserId = await memberUserId(env, args.mapId, args.toPlayerId);
  if (!toUserId) return false;
  const stillOwner = `EXISTS (SELECT 1 FROM maps WHERE id = ?1 AND owner_user_id = ?2)`;
  const results = await env.DB.batch([
    // Old owner becomes a game master with their existing player id.
    env.DB.prepare(
      `INSERT INTO map_access (map_id, user_id, player_id, role, display_name, created_at)
       SELECT id, owner_user_id, owner_player_id, 'gm', owner_display_name, ?3
       FROM maps WHERE id = ?1 AND owner_user_id = ?2
         AND EXISTS (SELECT 1 FROM map_access WHERE map_id = ?1 AND user_id = ?4)`,
    ).bind(args.mapId, args.fromUserId, args.now, toUserId),
    env.DB.prepare(
      `UPDATE maps SET owner_user_id = ?4,
         owner_player_id = (SELECT player_id FROM map_access WHERE map_id = ?1 AND user_id = ?4),
         owner_display_name = (SELECT display_name FROM map_access WHERE map_id = ?1 AND user_id = ?4)
       WHERE id = ?1 AND owner_user_id = ?2
         AND EXISTS (SELECT 1 FROM map_access WHERE map_id = ?1 AND user_id = ?4)`,
    ).bind(args.mapId, args.fromUserId, args.now, toUserId),
    env.DB.prepare(
      `DELETE FROM map_access WHERE map_id = ?1 AND user_id = ?4
         AND EXISTS (SELECT 1 FROM maps WHERE id = ?1 AND owner_user_id = ?4)
         AND NOT ${stillOwner}`,
    ).bind(args.mapId, args.fromUserId, args.now, toUserId),
  ]);
  return (results[1]?.meta.changes ?? 0) > 0;
}

function newShareToken(): string {
  const bytes = new Uint8Array(18);
  crypto.getRandomValues(bytes);
  let out = "";
  for (const b of bytes) out += b.toString(16).padStart(2, "0");
  return out;
}

/** Player invites are stored as 'editor' (the column predates campaign roles). */
function inviteRoleFromRow(role: string): InviteRole {
  return role === "viewer" ? "viewer" : "player";
}

type ShareRow = {
  token: string;
  map_id: string;
  role: string;
  created_at: string;
  created_by: string;
  expires_at: string;
};

function shareRowToLink(row: ShareRow): MapShareLink {
  return {
    token: row.token,
    mapId: row.map_id,
    role: inviteRoleFromRow(row.role),
    createdAt: row.created_at,
    createdBy: row.created_by,
    expiresAt: row.expires_at,
  };
}

const SHARE_COLUMNS = `s.token, s.map_id, s.role, s.created_at, s.created_by, s.expires_at`;

/** The map's current invite link, if it has not expired. */
export async function getShareLinkForMap(
  env: Env,
  mapId: string,
  now: string,
): Promise<MapShareLink | null> {
  const row = await env.DB.prepare(
    `SELECT ${SHARE_COLUMNS} FROM map_share_links s
     WHERE s.map_id = ? AND s.expires_at > ? ORDER BY s.created_at DESC LIMIT 1`,
  )
    .bind(mapId, now)
    .first<ShareRow>();
  return row ? shareRowToLink(row) : null;
}

/** Replace the map's invite link (one active link per map). */
export async function rotateShareLink(
  env: Env,
  args: {
    mapId: string;
    role: InviteRole;
    createdBy: string;
    createdAt: string;
    expiresAt: string;
  },
): Promise<MapShareLink> {
  const token = newShareToken();
  await env.DB.batch([
    env.DB.prepare(`DELETE FROM map_share_links WHERE map_id = ?`).bind(args.mapId),
    env.DB.prepare(
      `INSERT INTO map_share_links (token, map_id, role, created_at, created_by, expires_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    ).bind(
      token,
      args.mapId,
      args.role === "viewer" ? "viewer" : "editor",
      args.createdAt,
      args.createdBy,
      args.expiresAt,
    ),
  ]);
  return { token, ...args };
}

export async function revokeShareLinks(env: Env, mapId: string): Promise<void> {
  await env.DB.prepare(`DELETE FROM map_share_links WHERE map_id = ?`).bind(mapId).run();
}

/** A live invite: unexpired and for a map with an account owner. */
export async function getShareLinkByToken(
  env: Env,
  token: string,
  now: string,
): Promise<(MapShareLink & { mapName: string; ownerId: string }) | null> {
  const row = await env.DB.prepare(
    `SELECT ${SHARE_COLUMNS}, m.name AS map_name, m.owner_user_id
     FROM map_share_links s
     INNER JOIN maps m ON m.id = s.map_id
     WHERE s.token = ? AND s.expires_at > ? AND m.owner_user_id IS NOT NULL`,
  )
    .bind(token, now)
    .first<ShareRow & { map_name: string; owner_user_id: string }>();
  if (!row) return null;
  return { ...shareRowToLink(row), mapName: row.map_name, ownerId: row.owner_user_id };
}

export type JoinOutcome = "joined" | "already_member" | "blocked" | "invalid";

/**
 * Join through an invite in one statement: the link must still be live and
 * the user must not be blocked at the moment of insertion, so a concurrent
 * removal or revocation cannot be undone by an in-flight join. Existing
 * members keep their current role.
 */
export async function joinWithInvite(
  env: Env,
  args: { token: string; userId: string; displayName: string | null; now: string },
): Promise<JoinOutcome> {
  const account = await env.DB.prepare(`SELECT google_sub FROM users WHERE id = ?`)
    .bind(args.userId)
    .first<{ google_sub: string }>();
  const banKey = account ? await banSubjectKey(account.google_sub) : "";
  const inserted = await env.DB.prepare(
    `INSERT INTO map_access (map_id, user_id, player_id, role, display_name, created_at)
     SELECT s.map_id, ?2, ?3, CASE s.role WHEN 'viewer' THEN 'viewer' ELSE 'player' END, ?4, ?5
     FROM map_share_links s JOIN maps m ON m.id = s.map_id
     WHERE s.token = ?1 AND s.expires_at > ?5
       AND m.owner_user_id IS NOT NULL AND m.owner_user_id <> ?2
       AND NOT EXISTS (SELECT 1 FROM map_blocks b WHERE b.map_id = s.map_id AND b.user_id IN (?2, ?6))
       AND NOT EXISTS (
         SELECT 1 FROM account_bans ban
         JOIN users u ON u.id = ?2
         WHERE ban.map_id = s.map_id AND ban.google_sub IN (u.google_sub, ?6)
       )
     ON CONFLICT(map_id, user_id) DO NOTHING`,
  )
    .bind(args.token, args.userId, newPlayerId(), args.displayName, args.now, banKey)
    .run();
  if ((inserted.meta.changes ?? 0) > 0) return "joined";

  const link = await getShareLinkByToken(env, args.token, args.now);
  if (!link) return "invalid";
  if (link.ownerId === args.userId) return "already_member";
  const state = await env.DB.prepare(
    `SELECT (SELECT 1 FROM map_blocks WHERE map_id = ?1 AND user_id IN (?2, ?3)) AS blocked,
            (SELECT 1 FROM account_bans ban JOIN users u ON u.id = ?2
              WHERE ban.map_id = ?1 AND ban.google_sub IN (u.google_sub, ?3)) AS banned,
            (SELECT 1 FROM map_access WHERE map_id = ?1 AND user_id = ?2) AS member`,
  )
    .bind(link.mapId, args.userId, banKey)
    .first<{ blocked: number | null; banned: number | null; member: number | null }>();
  if (state?.blocked || state?.banned) return "blocked";
  return state?.member ? "already_member" : "invalid";
}

function seatHolders(play: Record<string, unknown>, factionId: string): string[] {
  const out: string[] = [];
  const seats = play.playerEmailsByFactionId;
  if (seats && typeof seats === "object") {
    const primary = (seats as Record<string, unknown>)[factionId];
    if (typeof primary === "string" && primary.trim()) out.push(primary.trim().toLowerCase());
  }
  const shared = play.coPlayersByFactionId;
  if (shared && typeof shared === "object") {
    const list = (shared as Record<string, unknown>)[factionId];
    if (Array.isArray(list)) {
      for (const id of list) if (typeof id === "string" && id.trim()) out.push(id.trim().toLowerCase());
    }
  }
  return out;
}

/**
 * Server-side write gate. `current` is the campaign as currently saved:
 * owners and game masters may always save; players only while one of their
 * factions holds the active turn (which includes the save that passes it on).
 */
export function assertCanWriteCampaign(access: AccessibleMap, current: unknown): void {
  if (can(access.role, "editAnytime")) return;
  if (!can(access.role, "playTurn")) {
    throw new ApiError("Spectators cannot edit this galaxy", 403, { code: "viewer_readonly" });
  }
  const play =
    current && typeof current === "object"
      ? ((current as { play?: unknown }).play as Record<string, unknown> | undefined)
      : undefined;
  if (!play || typeof play !== "object" || !play.active) {
    throw new ApiError(
      "Only the owner or a game master can edit this galaxy outside campaign turns",
      403,
      { code: "not_your_turn" },
    );
  }
  if (play.roundBreak === true) {
    throw new ApiError("Waiting for the next round to start", 403, { code: "not_your_turn" });
  }
  const activeFactionId = typeof play.activeFactionId === "string" ? play.activeFactionId : "";
  const holders = activeFactionId ? seatHolders(play, activeFactionId) : [];
  if (holders.includes(access.playerId)) return;
  // Unseated factions default to Owner / Game Master only.
  if (holders.length === 0 && play.unassignedFactionControl === "anyPlayer") return;
  throw new ApiError("Waiting for another player to finish their turn", 403, {
    code: "not_your_turn",
    activeFactionId,
  });
}
