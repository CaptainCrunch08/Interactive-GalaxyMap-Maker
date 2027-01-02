import type { Env, MapMeta } from "../types";
import { ApiError } from "./http";
import { MAP_COLUMNS, WRITER_MEMBER_ROLES, newPlayerId, type MapRow } from "./mapsDb";
import {
  establishedPriorProject,
  type PriorProjectEstablishment,
} from "../../src/lib/campaignWriteGuard";

/** Newest revisions kept per map, including the active one. */
export const KEEP_REVISIONS = 5;

/** Additionally keep the last revision of each UTC day for this many days. */
export const RECOVERY_DAYS = 7;

/**
 * Uploads are queued for cleanup before they are written. They must outlive
 * any request that could still commit them, so cleanup waits this long.
 */
export const UPLOAD_GRACE_MS = 15 * 60 * 1000;

const SWEEP_BATCH = 25;

/** Unique, never reused object key for one write attempt. */
export function newRevisionKey(mapId: string): string {
  return `revisions/${encodeURIComponent(mapId)}/${crypto.randomUUID()}.json`;
}

const UNREFERENCED = `r2_key NOT IN (SELECT r2_key FROM maps)
  AND r2_key NOT IN (SELECT r2_key FROM map_revisions)`;

async function stageUpload(
  env: Env,
  key: string,
  body: string,
  now: Date,
): Promise<void> {
  const notBefore = new Date(now.getTime() + UPLOAD_GRACE_MS).toISOString();
  await env.DB.prepare(`INSERT INTO r2_gc (r2_key, not_before) VALUES (?, ?)`)
    .bind(key, notBefore)
    .run();
  await env.MAPS.put(key, body, {
    httpMetadata: { contentType: "application/json" },
  });
}

/** Only for uploads that D1 definitively did not commit. Cleanup retries on failure. */
async function discardUpload(env: Env, key: string): Promise<void> {
  try {
    await env.MAPS.delete(key);
    await env.DB.prepare(`DELETE FROM r2_gc WHERE r2_key = ?`).bind(key).run();
  } catch (err) {
    console.warn("[revisions] discard deferred to cleanup", err);
  }
}

async function forgetStaged(env: Env, key: string): Promise<void> {
  try {
    await env.DB.prepare(`DELETE FROM r2_gc WHERE r2_key = ?`).bind(key).run();
  } catch {
    // Cleanup drops queue entries whose key is referenced.
  }
}

/**
 * The commit request failed without a definitive answer. Keep the upload
 * staged (cleanup will only remove it if nothing references it) and report
 * success only if D1 shows the commit landed.
 */
async function resolveUncertainCommit(
  env: Env,
  mapId: string,
  key: string,
  cause: unknown,
): Promise<number> {
  console.error("[revisions] commit outcome unknown", cause);
  try {
    const row = await env.DB.prepare(
      `SELECT revision FROM maps WHERE id = ? AND r2_key = ?`,
    )
      .bind(mapId, key)
      .first<{ revision: number }>();
    if (row) {
      await forgetStaged(env, key);
      return row.revision;
    }
  } catch {
    // Still unknown.
  }
  throw new ApiError(
    "Save could not be confirmed. Reload to see the latest saved version.",
    503,
    { code: "save_uncertain" },
  );
}

async function rejectionFor(
  env: Env,
  mapId: string,
  expectedRevision: number,
  saveId: string | null,
): Promise<ApiError | number> {
  const current = await env.DB.prepare(`SELECT revision, last_save_id FROM maps WHERE id = ?`)
    .bind(mapId)
    .first<{ revision: number; last_save_id: string | null }>();
  if (!current) return new ApiError("Not found", 404);
  // A retry of a save that already committed (its response was lost).
  if (saveId && current.last_save_id === saveId) return current.revision;
  if (current.revision !== expectedRevision) {
    return new ApiError("Map was updated elsewhere — reload and try again", 409, {
      code: "revision_conflict",
      revision: current.revision,
    });
  }
  return new ApiError("You no longer have edit access to this map", 403, {
    code: "access_revoked",
  });
}

/**
 * Commit a new campaign revision. Write access and the expected revision are
 * checked inside the committing statement, so a concurrent save or membership
 * removal can never be overwritten.
 */
export async function commitRevision(
  env: Env,
  args: {
    mapId: string;
    actor: string;
    expectedRevision: number;
    /** Client id for this save attempt; retries reuse it. */
    saveId?: string | null;
    name: string;
    body: string;
    sizeBytes: number;
    now: Date;
    /** Gameplay action recorded with the commit (its id is `saveId`). */
    actionType?: string;
  },
): Promise<number> {
  const key = newRevisionKey(args.mapId);
  const at = args.now.toISOString();
  await stageUpload(env, key, args.body, args.now);
  const recordAction =
    args.actionType && args.saveId
      ? [
          env.DB.prepare(
            `INSERT OR IGNORE INTO map_actions (map_id, action_id, revision, user_id, type, created_at)
             SELECT id, ?, revision, ?, ?, ? FROM maps WHERE id = ? AND r2_key = ?`,
          ).bind(args.saveId, args.actor, args.actionType, at, args.mapId, key),
        ]
      : [];

  let changes: number;
  try {
    const [update] = await env.DB.batch([
      env.DB.prepare(
        `UPDATE maps SET name = ?, updated_at = ?, r2_key = ?, size_bytes = ?,
           last_save_id = ?, revision = revision + 1
         WHERE id = ? AND revision = ?
           AND (owner_user_id = ? OR EXISTS (
             SELECT 1 FROM map_access
             WHERE map_id = maps.id AND user_id = ? AND role IN ${WRITER_MEMBER_ROLES}))`,
      ).bind(
        args.name,
        at,
        key,
        args.sizeBytes,
        args.saveId ?? null,
        args.mapId,
        args.expectedRevision,
        args.actor,
        args.actor,
      ),
      env.DB.prepare(
        `INSERT INTO map_revisions (map_id, revision, r2_key, created_at)
         SELECT id, revision, r2_key, ? FROM maps WHERE id = ? AND r2_key = ?`,
      ).bind(at, args.mapId, key),
      ...recordAction,
    ]);
    changes = update?.meta.changes ?? 0;
  } catch (err) {
    return resolveUncertainCommit(env, args.mapId, key, err);
  }

  if (changes === 0) {
    await discardUpload(env, key);
    const outcome = await rejectionFor(env, args.mapId, args.expectedRevision, args.saveId ?? null);
    if (typeof outcome === "number") return outcome;
    throw outcome;
  }
  await forgetStaged(env, key);
  return args.expectedRevision + 1;
}

export async function createMapWithRevision(
  env: Env,
  args: {
    id: string;
    ownerId: string;
    name: string;
    body: string;
    sizeBytes: number;
    now: Date;
  },
): Promise<MapMeta> {
  const key = newRevisionKey(args.id);
  const at = args.now.toISOString();
  const meta: MapMeta = {
    id: args.id,
    name: args.name,
    updatedAt: at,
    createdAt: at,
    revision: 1,
    role: "owner",
    playerId: newPlayerId(),
  };
  await stageUpload(env, key, args.body, args.now);

  let changes: number;
  try {
    const [insert] = await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO maps
           (id, owner_email, owner_user_id, owner_player_id, name, r2_key, updated_at,
            created_at, revision, size_bytes)
         VALUES (?, '', ?, ?, ?, ?, ?, ?, 1, ?)
         ON CONFLICT(id) DO NOTHING`,
      ).bind(args.id, args.ownerId, meta.playerId, args.name, key, at, at, args.sizeBytes),
      env.DB.prepare(
        `INSERT INTO map_revisions (map_id, revision, r2_key, created_at)
         SELECT id, 1, r2_key, ? FROM maps WHERE id = ? AND r2_key = ?`,
      ).bind(at, args.id, key),
      // The id is in use again, so a restore must not treat it as deleted.
      env.DB.prepare(
        `DELETE FROM deletion_log WHERE kind = 'campaign' AND id = ? AND EXISTS (
           SELECT 1 FROM maps WHERE id = ? AND r2_key = ?)`,
      ).bind(args.id, args.id, key),
    ]);
    changes = insert?.meta.changes ?? 0;
  } catch (err) {
    await resolveUncertainCommit(env, args.id, key, err);
    return meta;
  }

  if (changes === 0) {
    await discardUpload(env, key);
    // A retried create whose first attempt committed: return the existing map.
    const existing = await env.DB.prepare(
      `SELECT ${MAP_COLUMNS} FROM maps WHERE id = ? AND owner_user_id = ?`,
    )
      .bind(args.id, args.ownerId)
      .first<MapRow>();
    if (existing) {
      return {
        id: existing.id,
        name: existing.name,
        updatedAt: existing.updated_at,
        createdAt: existing.created_at,
        revision: existing.revision ?? 1,
        role: "owner",
        playerId: existing.owner_player_id ?? "",
      };
    }
    throw new ApiError("A map with this id already exists", 409, {
      code: "id_taken",
    });
  }
  await forgetStaged(env, key);
  return meta;
}

/**
 * Read the active revision. Retention may remove a superseded object between
 * reading the row and fetching the blob, so re-read the row and retry.
 */
export async function readActiveRevision(
  env: Env,
  mapId: string,
): Promise<{ row: MapRow; body: string | null } | null> {
  let row: MapRow | null = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    row = await env.DB.prepare(
      `SELECT ${MAP_COLUMNS} FROM maps WHERE id = ?`,
    )
      .bind(mapId)
      .first<MapRow>();
    if (!row) return null;
    const obj = await env.MAPS.get(row.r2_key);
    if (obj) return { row, body: await obj.text() };
  }
  return row ? { row, body: null } : null;
}

/** Delete a map's rows, record the deletion, and queue every revision object for cleanup. */
export async function deleteMapWithRevisions(
  env: Env,
  ownerId: string,
  mapId: string,
  now: Date,
): Promise<boolean> {
  const at = now.toISOString();
  const owned = `EXISTS (SELECT 1 FROM maps WHERE id = ?1 AND owner_user_id = ?2)`;
  const results = await env.DB.batch([
    env.DB.prepare(
      `INSERT OR IGNORE INTO r2_gc (r2_key, not_before)
       SELECT r2_key, ?3 FROM map_revisions WHERE map_id = ?1 AND ${owned}`,
    ).bind(mapId, ownerId, at),
    env.DB.prepare(
      `INSERT OR IGNORE INTO r2_gc (r2_key, not_before)
       SELECT r2_key, ?3 FROM maps WHERE id = ?1 AND owner_user_id = ?2`,
    ).bind(mapId, ownerId, at),
    ...["map_share_links", "map_members", "map_access", "map_blocks", "account_bans", "map_actions", "map_revisions"].map((table) =>
      env.DB.prepare(`DELETE FROM ${table} WHERE map_id = ?1 AND ${owned}`).bind(
        mapId,
        ownerId,
      ),
    ),
    env.DB.prepare(
      `INSERT OR REPLACE INTO deletion_log (kind, id, deleted_at) SELECT 'campaign', ?1, ?3 WHERE ${owned}`,
    ).bind(mapId, ownerId, at),
    env.DB.prepare(`DELETE FROM maps WHERE id = ?1 AND owner_user_id = ?2`).bind(
      mapId,
      ownerId,
    ),
  ]);
  return (results.at(-1)?.meta.changes ?? 0) > 0;
}

/**
 * Keep the newest KEEP_REVISIONS revisions plus the last revision of each UTC
 * day within RECOVERY_DAYS. The active revision is excluded twice over: it is
 * always the newest, and its key is matched explicitly.
 */
export async function pruneRevisions(
  env: Env,
  mapId: string,
  now: Date,
): Promise<void> {
  const recoverySince = new Date(now.getTime() - RECOVERY_DAYS * 86_400_000).toISOString();
  const old = `map_id = ?1
    AND revision < (SELECT revision FROM map_revisions WHERE map_id = ?1
                    ORDER BY revision DESC LIMIT 1 OFFSET ?2)
    AND r2_key <> (SELECT r2_key FROM maps WHERE id = ?1)
    AND revision NOT IN (SELECT MAX(revision) FROM map_revisions
                         WHERE map_id = ?1 AND created_at >= ?3
                         GROUP BY substr(created_at, 1, 10))`;
  await env.DB.batch([
    env.DB.prepare(
      `INSERT OR IGNORE INTO r2_gc (r2_key, not_before)
       SELECT r2_key, ?4 FROM map_revisions WHERE ${old}`,
    ).bind(mapId, KEEP_REVISIONS - 1, recoverySince, now.toISOString()),
    env.DB.prepare(`DELETE FROM map_revisions WHERE ${old}`).bind(
      mapId,
      KEEP_REVISIONS - 1,
      recoverySince,
    ),
  ]);
}

/**
 * Delete queued objects that are due and referenced by nothing. A due entry
 * can no longer become referenced: pruned and deleted keys are never reused,
 * and uploads are only due after UPLOAD_GRACE_MS.
 */
export async function sweepGarbage(env: Env, now: Date): Promise<number> {
  const at = now.toISOString();
  const due = await env.DB.prepare(
    `SELECT r2_key FROM r2_gc WHERE not_before <= ? AND ${UNREFERENCED}
     ORDER BY not_before LIMIT ?`,
  )
    .bind(at, SWEEP_BATCH)
    .all<{ r2_key: string }>();
  const keys = (due.results ?? []).map((r) => r.r2_key);
  if (keys.length > 0) {
    await env.MAPS.delete(keys);
    await env.DB.prepare(
      `DELETE FROM r2_gc WHERE r2_key IN (${keys.map(() => "?").join(", ")})`,
    )
      .bind(...keys)
      .run();
  }
  // Committed uploads whose queue entry could not be removed at commit time.
  await env.DB.prepare(
    `DELETE FROM r2_gc WHERE not_before <= ? AND NOT (${UNREFERENCED})`,
  )
    .bind(at)
    .run();
  return keys.length;
}

/** Background housekeeping after a successful commit. */
export async function maintainRevisions(
  env: Env,
  mapId: string,
  now: Date,
): Promise<void> {
  await pruneRevisions(env, mapId, now);
  await env.DB.prepare(`DELETE FROM map_actions WHERE map_id = ? AND created_at < ?`)
    .bind(mapId, new Date(now.getTime() - ACTION_RETENTION_MS).toISOString())
    .run();
  await sweepGarbage(env, now);
}

/** List stored revisions for owner recovery. Newest first. */
export async function listMapRevisions(
  env: Env,
  mapId: string,
): Promise<{ revision: number; createdAt: string; current: boolean }[]> {
  const active = await env.DB.prepare(`SELECT revision FROM maps WHERE id = ?`)
    .bind(mapId)
    .first<{ revision: number }>();
  const rows = await env.DB.prepare(
    `SELECT revision, created_at FROM map_revisions WHERE map_id = ? ORDER BY revision DESC`,
  )
    .bind(mapId)
    .all<{ revision: number; created_at: string }>();
  return (rows.results ?? []).map((r) => ({
    revision: r.revision,
    createdAt: r.created_at,
    current: r.revision === (active?.revision ?? 0),
  }));
}

/** Most recent readable project from revisions older than `beforeRevision`. */
export async function readPriorProjectEstablishment(
  env: Env,
  mapId: string,
  beforeRevision: number,
): Promise<PriorProjectEstablishment> {
  const listed = await listMapRevisions(env, mapId);
  const older: unknown[] = [];
  for (const item of listed) {
    if (item.revision >= beforeRevision) continue;
    const stored = await readStoredRevision(env, mapId, item.revision);
    if (!stored) continue;
    try {
      older.push(JSON.parse(stored.body));
    } catch {
      // Skip an unreadable revision body; keep looking further back.
    }
  }
  return establishedPriorProject(older);
}

/** Load one stored revision body. Does not change the active revision. */
export async function readStoredRevision(
  env: Env,
  mapId: string,
  revision: number,
): Promise<{ body: string; createdAt: string } | null> {
  const row = await env.DB.prepare(
    `SELECT r2_key, created_at FROM map_revisions WHERE map_id = ? AND revision = ?`,
  )
    .bind(mapId, revision)
    .first<{ r2_key: string; created_at: string }>();
  if (!row) return null;
  const obj = await env.MAPS.get(row.r2_key);
  if (!obj) return null;
  return { body: await obj.text(), createdAt: row.created_at };
}

/** Action ids are remembered long enough to absorb any client retry. */
export const ACTION_RETENTION_MS = 7 * 86_400_000;

export async function findAppliedAction(
  env: Env,
  mapId: string,
  actionId: string,
): Promise<number | null> {
  const row = await env.DB.prepare(
    `SELECT revision FROM map_actions WHERE map_id = ? AND action_id = ?`,
  )
    .bind(mapId, actionId)
    .first<{ revision: number }>();
  return row?.revision ?? null;
}
