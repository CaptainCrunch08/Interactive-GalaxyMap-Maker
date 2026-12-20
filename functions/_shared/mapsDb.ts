import type { Env, MapMember, MapMeta, MapRole, MapShareLink } from "../types";
import { ApiError } from "./http";

/**
 * `owner_user_id` is the authoritative owner. Maps with a NULL owner are
 * legacy campaigns awaiting operator-approved recovery and are inaccessible.
 */
export type MapRow = {
  id: string;
  owner_user_id: string | null;
  name: string;
  r2_key: string;
  updated_at: string;
  created_at: string;
  revision: number | null;
  size_limit_bytes?: number | null;
};

export const MAP_COLUMNS = `id, owner_user_id, name, r2_key, updated_at, created_at, revision,
  size_limit_bytes`;

export type AccessibleMap = {
  row: MapRow;
  role: MapRole;
};

function revisionOf(row: MapRow): number {
  return typeof row.revision === "number" && row.revision >= 1
    ? Math.floor(row.revision)
    : 1;
}

function rowToMeta(row: MapRow, role: MapRole): MapMeta {
  return {
    id: row.id,
    name: row.name,
    updatedAt: row.updated_at,
    createdAt: row.created_at,
    revision: revisionOf(row),
    role,
    ownerId: row.owner_user_id ?? "",
  };
}

function memberRole(role: string): Exclude<MapRole, "owner"> {
  return role === "viewer" ? "viewer" : "editor";
}

export async function listMapsForUser(env: Env, userId: string): Promise<MapMeta[]> {
  const res = await env.DB.prepare(
    `SELECT ${MAP_COLUMNS}, 'owner' AS access_role FROM maps WHERE owner_user_id = ?1
     UNION ALL
     SELECT m.id, m.owner_user_id, m.name, m.r2_key, m.updated_at, m.created_at, m.revision,
            m.size_limit_bytes, a.role AS access_role
     FROM maps m JOIN map_access a ON a.map_id = m.id
     WHERE a.user_id = ?1 AND m.owner_user_id IS NOT NULL AND m.owner_user_id <> ?1
     ORDER BY updated_at DESC`,
  )
    .bind(userId)
    .all<MapRow & { access_role: string }>();
  return (res.results ?? []).map((row) =>
    rowToMeta(row, row.access_role === "owner" ? "owner" : memberRole(row.access_role)),
  );
}

export async function getAccessibleMap(
  env: Env,
  userId: string,
  mapId: string,
): Promise<AccessibleMap | null> {
  const row = await env.DB.prepare(
    `SELECT ${MAP_COLUMNS}, (SELECT role FROM map_access WHERE map_id = maps.id AND user_id = ?2)
       AS access_role
     FROM maps WHERE id = ?1 AND owner_user_id IS NOT NULL`,
  )
    .bind(mapId, userId)
    .first<MapRow & { access_role: string | null }>();
  if (!row) return null;
  if (row.owner_user_id === userId) return { row, role: "owner" };
  if (!row.access_role) return null;
  return { row, role: memberRole(row.access_role) };
}

export async function listMapMembers(env: Env, mapId: string): Promise<MapMember[]> {
  const res = await env.DB.prepare(
    `SELECT user_id, role, created_at, display_name FROM map_access
     WHERE map_id = ? ORDER BY created_at ASC`,
  )
    .bind(mapId)
    .all<{ user_id: string; role: string; created_at: string; display_name: string | null }>();
  return (res.results ?? []).map((r) => ({
    userId: r.user_id,
    role: memberRole(r.role),
    createdAt: r.created_at,
    displayName: r.display_name,
  }));
}

export async function upsertMapAccess(
  env: Env,
  args: {
    mapId: string;
    userId: string;
    role: Exclude<MapRole, "owner">;
    createdAt: string;
    displayName?: string | null;
  },
): Promise<void> {
  const displayName = args.displayName?.trim().slice(0, 48) || null;
  await env.DB.prepare(
    `INSERT INTO map_access (map_id, user_id, role, created_at, display_name)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(map_id, user_id) DO UPDATE SET
       role = excluded.role,
       display_name = COALESCE(excluded.display_name, map_access.display_name)`,
  )
    .bind(args.mapId, args.userId, args.role, args.createdAt, displayName)
    .run();
}

export async function setMemberDisplayName(
  env: Env,
  mapId: string,
  userId: string,
  displayName: string,
): Promise<void> {
  await env.DB.prepare(
    `UPDATE map_access SET display_name = ? WHERE map_id = ? AND user_id = ?`,
  )
    .bind(displayName.trim().slice(0, 48), mapId, userId)
    .run();
}

export async function deleteMapAccess(
  env: Env,
  mapId: string,
  userId: string,
): Promise<boolean> {
  const result = await env.DB.prepare(
    `DELETE FROM map_access WHERE map_id = ? AND user_id = ?`,
  )
    .bind(mapId, userId)
    .run();
  return (result.meta.changes ?? 0) > 0;
}

export type MapBlock = { userId: string; displayName: string | null; createdAt: string };

/** Owner removal: revoke access and stop the player rejoining via invite links. */
export async function removeAndBlockMember(
  env: Env,
  mapId: string,
  userId: string,
  createdAt: string,
): Promise<void> {
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO map_blocks (map_id, user_id, display_name, created_at)
       SELECT ?1, id,
              (SELECT display_name FROM map_access WHERE map_id = ?1 AND user_id = ?2), ?3
       FROM users WHERE id = ?2
       ON CONFLICT(map_id, user_id) DO NOTHING`,
    ).bind(mapId, userId, createdAt),
    env.DB.prepare(`DELETE FROM map_access WHERE map_id = ? AND user_id = ?`).bind(mapId, userId),
  ]);
}

export async function listMapBlocks(env: Env, mapId: string): Promise<MapBlock[]> {
  const res = await env.DB.prepare(
    `SELECT user_id, display_name, created_at FROM map_blocks
     WHERE map_id = ? ORDER BY created_at ASC`,
  )
    .bind(mapId)
    .all<{ user_id: string; display_name: string | null; created_at: string }>();
  return (res.results ?? []).map((r) => ({
    userId: r.user_id,
    displayName: r.display_name,
    createdAt: r.created_at,
  }));
}

export async function isBlockedFromMap(env: Env, mapId: string, userId: string): Promise<boolean> {
  const row = await env.DB.prepare(
    `SELECT 1 AS blocked FROM map_blocks WHERE map_id = ? AND user_id = ?`,
  )
    .bind(mapId, userId)
    .first();
  return row != null;
}

export async function unblockMember(env: Env, mapId: string, userId: string): Promise<void> {
  await env.DB.prepare(`DELETE FROM map_blocks WHERE map_id = ? AND user_id = ?`)
    .bind(mapId, userId)
    .run();
}

function newShareToken(): string {
  const bytes = new Uint8Array(18);
  crypto.getRandomValues(bytes);
  let out = "";
  for (const b of bytes) out += b.toString(16).padStart(2, "0");
  return out;
}

type ShareRow = {
  token: string;
  map_id: string;
  role: string;
  created_at: string;
  created_by: string;
};

function shareRowToLink(row: ShareRow): MapShareLink {
  return {
    token: row.token,
    mapId: row.map_id,
    role: memberRole(row.role),
    createdAt: row.created_at,
    createdBy: row.created_by,
  };
}

export async function getShareLinkForMap(
  env: Env,
  mapId: string,
): Promise<MapShareLink | null> {
  const row = await env.DB.prepare(
    `SELECT token, map_id, role, created_at, created_by FROM map_share_links
     WHERE map_id = ? ORDER BY created_at DESC LIMIT 1`,
  )
    .bind(mapId)
    .first<ShareRow>();
  return row ? shareRowToLink(row) : null;
}

/** Replace the map's invite link (one active link per map). */
export async function rotateShareLink(
  env: Env,
  args: {
    mapId: string;
    role: Exclude<MapRole, "owner">;
    createdBy: string;
    createdAt: string;
  },
): Promise<MapShareLink> {
  const token = newShareToken();
  await env.DB.batch([
    env.DB.prepare(`DELETE FROM map_share_links WHERE map_id = ?`).bind(args.mapId),
    env.DB.prepare(
      `INSERT INTO map_share_links (token, map_id, role, created_at, created_by)
       VALUES (?, ?, ?, ?, ?)`,
    ).bind(token, args.mapId, args.role, args.createdAt, args.createdBy),
  ]);
  return { token, ...args };
}

/** Invite links only work for maps with an account owner. */
export async function getShareLinkByToken(
  env: Env,
  token: string,
): Promise<(MapShareLink & { mapName: string; ownerId: string }) | null> {
  const row = await env.DB.prepare(
    `SELECT s.token, s.map_id, s.role, s.created_at, s.created_by,
            m.name AS map_name, m.owner_user_id
     FROM map_share_links s
     INNER JOIN maps m ON m.id = s.map_id
     WHERE s.token = ? AND m.owner_user_id IS NOT NULL`,
  )
    .bind(token)
    .first<ShareRow & { map_name: string; owner_user_id: string }>();
  if (!row) return null;
  return { ...shareRowToLink(row), mapName: row.map_name, ownerId: row.owner_user_id };
}

/**
 * Server-side write gate for Play hotseat across devices. `current` is the
 * campaign as currently saved: whoever holds its active turn may save, which
 * includes the save that passes the turn on.
 */
export function assertCanWriteCampaign(
  actorId: string,
  role: MapRole,
  current: unknown,
): void {
  if (role === "viewer") {
    throw new ApiError("Viewers cannot edit this map", 403, {
      code: "viewer_readonly",
    });
  }
  // Owners may always write (host override for stuck turns).
  if (role === "owner") return;
  if (!current || typeof current !== "object") return;
  const play = (current as { play?: unknown }).play;
  if (!play || typeof play !== "object") return;
  const active = Boolean((play as { active?: unknown }).active);
  if (!active) return;
  if ((play as { roundBreak?: unknown }).roundBreak === true) {
    throw new ApiError("Waiting for the owner to start the next round", 403, {
      code: "not_your_turn",
    });
  }

  const activeFactionId = (play as { activeFactionId?: unknown })
    .activeFactionId;
  const seats = (play as { playerEmailsByFactionId?: unknown })
    .playerEmailsByFactionId;
  if (
    typeof activeFactionId !== "string" ||
    !activeFactionId ||
    !seats ||
    typeof seats !== "object"
  ) {
    return;
  }
  const assigned = (seats as Record<string, unknown>)[activeFactionId];
  if (typeof assigned !== "string" || !assigned.trim()) return;
  if (assigned.trim().toLowerCase() !== actorId) {
    throw new ApiError("Waiting for another player to finish their turn", 403, {
      code: "not_your_turn",
      activeFactionId,
      turnEmail: assigned.trim().toLowerCase(),
    });
  }
}
