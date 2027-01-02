import type { Env } from "../../../../types";
import { requireUser } from "../../../../_shared/auth";
import { ApiError, handleError, json, readJson, utf8Bytes } from "../../../../_shared/http";
import {
  assertCampaignSize,
  assertOwnerQuota,
  campaignLimitFor,
  limitRequests,
} from "../../../../_shared/limits";
import { getAccessibleMap, requirePermission } from "../../../../_shared/mapsDb";
import {
  commitRevision,
  maintainRevisions,
  readActiveRevision,
  readPriorProjectEstablishment,
  readStoredRevision,
} from "../../../../_shared/revisions";
import { validateCampaignJson } from "../../../../../src/lib/io";
import { campaignWriteBlockReason } from "../../../../../src/lib/campaignWriteGuard";
import { requireCloudWriteAccess } from "../../../../_shared/cloudAccess";

function revisionParam(value: string | string[] | undefined): number | null {
  if (typeof value !== "string" || !/^\d+$/.test(value)) return null;
  const n = Number(value);
  return n >= 1 ? n : null;
}

/** Owner-only read of one stored revision. */
export const onRequestGet: PagesFunction<Env> = async (context) => {
  try {
    const user = requireUser(context);
    const mapId = context.params.id;
    const revision = revisionParam(context.params.rev);
    if (typeof mapId !== "string" || !mapId || revision == null) {
      return json({ error: "Missing map id or revision" }, 400);
    }
    const access = await getAccessibleMap(context.env, user.id, mapId);
    if (!access) return json({ error: "Not found" }, 404);
    requirePermission(access, "ownCampaign");
    const stored = await readStoredRevision(context.env, mapId, revision);
    if (!stored) return json({ error: "Revision not found" }, 404);
    const meta = JSON.stringify({
      revision,
      createdAt: stored.createdAt,
      current: (access.row.revision ?? 1) === revision,
    });
    return new Response(`${meta.slice(0, -1)},"campaign":${stored.body}}`, {
      headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
    });
  } catch (err) {
    return handleError(err);
  }
};

type RestoreBody = { confirm?: unknown; expectedRevision?: unknown };

/**
 * Restore a stored revision as a new authoritative revision. Membership,
 * roles and access stay as they are now.
 */
export const onRequestPost: PagesFunction<Env> = async (context) => {
  try {
    const user = requireUser(context);
    const mapId = context.params.id;
    const revision = revisionParam(context.params.rev);
    if (typeof mapId !== "string" || !mapId || revision == null) {
      return json({ error: "Missing map id or revision" }, 400);
    }
    const access = await getAccessibleMap(context.env, user.id, mapId);
    if (!access) return json({ error: "Not found" }, 404);
    requirePermission(access, "ownCampaign");
    await requireCloudWriteAccess(context.env, user.id);
    await limitRequests(context.env, "mapSave", user.id);

    const body = await readJson<RestoreBody>(context.request, 4096);
    if (body.confirm !== true) {
      throw new ApiError("Confirm the restore to continue", 400, { code: "confirm_required" });
    }
    const expected =
      typeof body.expectedRevision === "number" && Number.isInteger(body.expectedRevision)
        ? body.expectedRevision
        : null;
    if (expected == null) {
      throw new ApiError("expectedRevision is required", 428, { code: "revision_required" });
    }

    const stored = await readStoredRevision(context.env, mapId, revision);
    if (!stored) return json({ error: "Revision not found" }, 404);
    try {
      validateCampaignJson(stored.body);
    } catch {
      throw new ApiError("That revision cannot be restored", 422, { code: "invalid_campaign" });
    }
    const current = await readActiveRevision(context.env, mapId);
    if (!current || current.body == null) return json({ error: "Map data missing" }, 404);
    const priorProject = await readPriorProjectEstablishment(
      context.env,
      mapId,
      current.row.revision ?? expected,
    );
    const blocked = campaignWriteBlockReason(
      JSON.parse(current.body),
      JSON.parse(stored.body),
      { freezeModules: false, priorProject },
    );
    if (blocked) {
      throw new ApiError(blocked.message, blocked.code === "project_config_locked" ? 409 : 422, {
        code: blocked.code,
      });
    }

    const sizeBytes = utf8Bytes(stored.body);
    assertCampaignSize(sizeBytes, campaignLimitFor(access.row));
    await assertOwnerQuota(context.env, access.row.owner_user_id!, {
      newBytes: sizeBytes,
      replacingMapId: mapId,
    });

    const now = new Date();
    const name =
      (() => {
        try {
          const parsed = JSON.parse(stored.body) as { name?: unknown };
          return typeof parsed.name === "string" ? parsed.name.slice(0, 120) : access.row.name;
        } catch {
          return access.row.name;
        }
      })();
    const newRevision = await commitRevision(context.env, {
      mapId,
      actor: user.id,
      expectedRevision: expected,
      name,
      body: stored.body,
      sizeBytes,
      now,
    });
    context.waitUntil(
      maintainRevisions(context.env, mapId, now).catch((err) =>
        console.warn("[revisions] background cleanup failed", err),
      ),
    );
    return json({
      revision: newRevision,
      restoredFrom: revision,
      updatedAt: now.toISOString(),
    });
  } catch (err) {
    return handleError(err);
  }
};
