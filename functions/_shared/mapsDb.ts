import type { Env, MapMember, MapMeta, MapRole, MapShareLink } from "../types";
import { ApiError } from "./http";

export type MapRow = {
  id: string;
  owner_email: string;
  name: string;
  r2_key: string;
  updated_at: string;
  created_at: string;
  revision: number | null;
  size_limit_bytes?: number | null;
};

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
    ownerEmail: row.owner_email,
  };
}

export async function listMapsForUser(
  env: Env,
  email: string,
): Promise<MapMeta[]> {
  const owned = await env.DB.prepare(
    `SELECT id, owner_email, name, r2_key, updated_at, created_at, revision
     FROM maps WHERE owner_email = ?`,
  )
    .bind(email)
    .all<MapRow>();

  const shared = await env.DB.prepare(
    `SELECT m.id, m.owner_email, m.name, m.r2_key, m.updated_at, m.created_at,
            m.revision, mm.role AS member_role
     FROM maps m
     INNER JOIN map_members mm ON mm.map_id = m.id
     WHERE mm.email = ?`,
  )
    .bind(email)
    .all<MapRow & { member_role: string }>();

  const byId = new Map<string, MapMeta>();
  for (const row of owned.results ?? []) {
    byId.set(row.id, rowToMeta(row, "owner"));
  }
  for (const row of shared.results ?? []) {
    if (byId.has(row.id)) continue;
    const role =
      row.member_role === "viewer" ? ("viewer" as const) : ("editor" as const);
    byId.set(row.id, rowToMeta(row, role));
  }

  return [...byId.values()].sort((a, b) =>
    b.updatedAt.localeCompare(a.updatedAt),
  );
}

export async function getAccessibleMap(
  env: Env,
  email: string,
  mapId: string,
): Promise<AccessibleMap | null> {
  const row =
    (await env.DB.prepare(
      `SELECT id, owner_email, name, r2_key, updated_at, created_at, revision,
              size_limit_bytes
       FROM maps WHERE id = ?`,
    )
      .bind(mapId)
      .first<MapRow>()) ?? null;
  if (!row) return null;
  if (row.owner_email === email) return { row, role: "owner" };

  const member = await env.DB.prepare(
    `SELECT role FROM map_members WHERE map_id = ? AND email = ?`,
  )
    .bind(mapId, email)
    .first<{ role: string }>();
  if (!member) return null;
  const role =
    member.role === "viewer" ? ("viewer" as const) : ("editor" as const);
  return { row, role };
}

export async function listMapMembers(
  env: Env,
  mapId: string,
): Promise<MapMember[]> {
  try {
    const res = await env.DB.prepare(
      `SELECT email, role, created_at, display_name FROM map_members
       WHERE map_id = ? ORDER BY created_at ASC`,
    )
      .bind(mapId)
      .all<{
        email: string;
        role: string;
        created_at: string;
        display_name: string | null;
      }>();
    return (res.results ?? []).map((r) => ({
      email: r.email,
      role: r.role === "viewer" ? "viewer" : "editor",
      createdAt: r.created_at,
      displayName: r.display_name,
    }));
  } catch {
    // Pre-0003 local DBs may lack display_name.
    const res = await env.DB.prepare(
      `SELECT email, role, created_at FROM map_members
       WHERE map_id = ? ORDER BY created_at ASC`,
    )
      .bind(mapId)
      .all<{ email: string; role: string; created_at: string }>();
    return (res.results ?? []).map((r) => ({
      email: r.email,
      role: r.role === "viewer" ? "viewer" : "editor",
      createdAt: r.created_at,
      displayName: null,
    }));
  }
}

export async function upsertMapMember(
  env: Env,
  args: {
    mapId: string;
    email: string;
    role: Exclude<MapRole, "owner">;
    createdAt: string;
    displayName?: string | null;
  },
): Promise<void> {
  const displayName = args.displayName?.trim().slice(0, 48) || null;
  await env.DB.prepare(
    `INSERT INTO map_members (map_id, email, role, created_at, display_name)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(map_id, email) DO UPDATE SET
       role = excluded.role,
       display_name = COALESCE(excluded.display_name, map_members.display_name)`,
  )
    .bind(args.mapId, args.email, args.role, args.createdAt, displayName)
    .run();
}

function newShareToken(): string {
  const bytes = new Uint8Array(18);
  crypto.getRandomValues(bytes);
  let out = "";
  for (const b of bytes) out += b.toString(16).padStart(2, "0");
  return out;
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
    .first<{
      token: string;
      map_id: string;
      role: string;
      created_at: string;
      created_by: string;
    }>();
  if (!row) return null;
  return {
    token: row.token,
    mapId: row.map_id,
    role: row.role === "viewer" ? "viewer" : "editor",
    createdAt: row.created_at,
    createdBy: row.created_by,
  };
}

export async function rotateShareLink(
  env: Env,
  args: {
    mapId: string;
    role: Exclude<MapRole, "owner">;
    createdBy: string;
    createdAt: string;
  },
): Promise<MapShareLink> {
  // One active link per map for simple copy/regenerate UX.
  await env.DB.prepare(`DELETE FROM map_share_links WHERE map_id = ?`)
    .bind(args.mapId)
    .run();
  const token = newShareToken();
  await env.DB.prepare(
    `INSERT INTO map_share_links (token, map_id, role, created_at, created_by)
     VALUES (?, ?, ?, ?, ?)`,
  )
    .bind(token, args.mapId, args.role, args.createdAt, args.createdBy)
    .run();
  return {
    token,
    mapId: args.mapId,
    role: args.role,
    createdAt: args.createdAt,
    createdBy: args.createdBy,
  };
}

export async function getShareLinkByToken(
  env: Env,
  token: string,
): Promise<(MapShareLink & { mapName: string; ownerEmail: string }) | null> {
  const row = await env.DB.prepare(
    `SELECT s.token, s.map_id, s.role, s.created_at, s.created_by,
            m.name AS map_name, m.owner_email
     FROM map_share_links s
     INNER JOIN maps m ON m.id = s.map_id
     WHERE s.token = ?`,
  )
    .bind(token)
    .first<{
      token: string;
      map_id: string;
      role: string;
      created_at: string;
      created_by: string;
      map_name: string;
      owner_email: string;
    }>();
  if (!row) return null;
  return {
    token: row.token,
    mapId: row.map_id,
    role: row.role === "viewer" ? "viewer" : "editor",
    createdAt: row.created_at,
    createdBy: row.created_by,
    mapName: row.map_name,
    ownerEmail: row.owner_email,
  };
}

export async function deleteMapMember(
  env: Env,
  mapId: string,
  email: string,
): Promise<boolean> {
  const result = await env.DB.prepare(
    `DELETE FROM map_members WHERE map_id = ? AND email = ?`,
  )
    .bind(mapId, email)
    .run();
  return (result.meta.changes ?? 0) > 0;
}

/** Server-side write gate for Play hotseat across devices. */
export function assertCanWriteCampaign(
  email: string,
  role: MapRole,
  campaign: unknown,
): void {
  if (role === "viewer") {
    throw new ApiError("Viewers cannot edit this map", 403, {
      code: "viewer_readonly",
    });
  }
  if (!campaign || typeof campaign !== "object") return;
  const play = (campaign as { play?: unknown }).play;
  if (!play || typeof play !== "object") return;
  const active = Boolean((play as { active?: unknown }).active);
  if (!active) return;
  // Owners may always write (host override for stuck turns).
  if (role === "owner") return;

  const activeFactionId = (play as { activeFactionId?: unknown })
    .activeFactionId;
  const emails = (play as { playerEmailsByFactionId?: unknown })
    .playerEmailsByFactionId;
  if (
    typeof activeFactionId !== "string" ||
    !activeFactionId ||
    !emails ||
    typeof emails !== "object"
  ) {
    return;
  }
  const assigned = (emails as Record<string, unknown>)[activeFactionId];
  if (typeof assigned !== "string" || !assigned.trim()) return;
  if (assigned.trim().toLowerCase() !== email) {
    throw new ApiError(
      `Waiting for ${assigned.trim()} to finish their turn`,
      403,
      {
        code: "not_your_turn",
        activeFactionId,
        turnEmail: assigned.trim().toLowerCase(),
      },
    );
  }
}
