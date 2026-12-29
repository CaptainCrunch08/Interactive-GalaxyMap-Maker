import type { Env } from "../../../types";
import { requireUser, sha256Hex } from "../../../_shared/auth";
import { handleError, json } from "../../../_shared/http";
import {
  can,
  getAccessibleMap,
  listMapBlocks,
  listRoster,
} from "../../../_shared/mapsDb";
import { readActiveRevision } from "../../../_shared/revisions";
import { limitCampaignReads } from "../../../_shared/readLimit";

function mapRevision(row: { revision: number | null }): number {
  return typeof row.revision === "number" && row.revision >= 1 ? Math.floor(row.revision) : 1;
}

/**
 * Multiplayer heartbeat. Unchanged polls stay on D1. Play state is read from
 * storage only when the campaign revision moved, so seats and turns can update
 * without waiting for the full galaxy download.
 */
export const onRequestGet: PagesFunction<Env> = async (context) => {
  try {
    const user = requireUser(context);
    limitCampaignReads(user.id);
    const mapId = context.params.id;
    if (typeof mapId !== "string" || !mapId) return json({ error: "Missing map id" }, 400);
    const access = await getAccessibleMap(context.env, user.id, mapId);
    if (!access) return json({ error: "Not found" }, 404);

    const roster = await listRoster(context.env, mapId);
    const blocked = can(access.role, "manageMembers") ? await listMapBlocks(context.env, mapId) : undefined;
    const stamp = (await sha256Hex(JSON.stringify({ roster, blocked: blocked ?? null }))).slice(0, 16);
    const revision = mapRevision(access.row);
    const etag = `"live-${revision}-${access.role}-${stamp}"`;
    if (context.request.headers.get("If-None-Match") === etag) {
      return new Response(null, {
        status: 304,
        headers: { ETag: etag, "Cache-Control": "no-store" },
      });
    }

    const knownRevision = /^"live-(\d+)-/.exec(context.request.headers.get("If-None-Match") ?? "");
    const revisionUnchanged = knownRevision != null && Number(knownRevision[1]) === revision;
    let play: unknown = undefined;
    if (!revisionUnchanged) {
      const active = await readActiveRevision(context.env, mapId);
      if (!active || active.row.owner_user_id == null || active.body == null) {
        return json({ error: "Not found" }, 404);
      }
      try {
        const campaign = JSON.parse(active.body) as { play?: unknown };
        play = campaign.play ?? null;
      } catch {
        play = null;
      }
    }

    return json(
      {
        revision,
        role: access.role,
        playerId: access.playerId,
        you: access.playerId,
        owner: roster.owner,
        members: roster.members,
        ...(blocked ? { blocked } : {}),
        stamp,
        ...(play !== undefined ? { play } : {}),
      },
      200,
      { ETag: etag },
    );
  } catch (err) {
    return handleError(err);
  }
};
