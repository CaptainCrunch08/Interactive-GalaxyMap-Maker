import type { Env } from "../../types";
import { requireUser } from "../../_shared/auth";
import {
  ApiError,
  handleError,
  json,
  noContent,
  readJson,
  utf8Bytes,
} from "../../_shared/http";
import {
  assertCampaignSize,
  assertOwnerQuota,
  campaignLimitFor,
  limitRequests,
  requestLimitFor,
} from "../../_shared/limits";
import {
  accessMeta,
  can,
  getAccessibleMap,
  requirePermission,
} from "../../_shared/mapsDb";
import {
  commitRevision,
  deleteMapWithRevisions,
  maintainRevisions,
  readActiveRevision,
  readPriorProjectEstablishment,
  sweepGarbage,
} from "../../_shared/revisions";
import { validateCampaign } from "../../../src/lib/io";
import { campaignWriteBlockReason } from "../../../src/lib/campaignWriteGuard";
import { assertSafeCampaignImages } from "../../../src/lib/symbolUrl";
import { requireCloudWriteAccess } from "../../_shared/cloudAccess";
import { limitCampaignReads } from "../../_shared/readLimit";

function assertCampaignJson(campaign: unknown): void {
  try {
    validateCampaign(campaign);
  } catch {
    throw new ApiError("Campaign JSON is not valid", 400, { code: "invalid_campaign" });
  }
}

function mapRevision(row: { revision: number | null }): number {
  return typeof row.revision === "number" && row.revision >= 1
    ? Math.floor(row.revision)
    : 1;
}

/** A role change must also invalidate the client's copy (it carries the role). */
function etagFor(revision: number, role: string): string {
  return `"r${revision}-${role}"`;
}

const SAVE_ID_RE = /^[A-Za-z0-9-]{8,64}$/;

function logBackground(task: Promise<unknown>): Promise<void> {
  return task.then(
    () => undefined,
    (err) => console.warn("[maps] background cleanup failed", err),
  );
}

export const onRequestGet: PagesFunction<Env> = async (context) => {
  try {
    const user = requireUser(context);
    limitCampaignReads(user.id);
    const mapId = context.params.id;
    if (typeof mapId !== "string" || !mapId) {
      return json({ error: "Missing map id" }, 400);
    }
    const access = await getAccessibleMap(context.env, user.id, mapId);
    if (!access) return json({ error: "Not found" }, 404);
    // Revision polls: answer from D1 alone when the client is current.
    const known = etagFor(mapRevision(access.row), access.role);
    if (context.request.headers.get("If-None-Match") === known) {
      return new Response(null, {
        status: 304,
        headers: { ETag: known, "Cache-Control": "no-store" },
      });
    }
    const active = await readActiveRevision(context.env, mapId);
    if (!active || active.row.owner_user_id == null) return json({ error: "Not found" }, 404);
    if (active.body == null) return json({ error: "Map data missing" }, 404);
    const meta = JSON.stringify({ ...accessMeta({ ...access, row: active.row }) });
    // Stored bodies are JSON.stringify output; splice without re-parsing large campaigns.
    return new Response(`${meta.slice(0, -1)},"campaign":${active.body}}`, {
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "no-store",
        ETag: etagFor(mapRevision(active.row), access.role),
      },
    });
  } catch (err) {
    return handleError(err);
  }
};

type PutBody = {
  name?: string;
  campaign?: unknown;
  expectedRevision?: number;
};

export const onRequestPut: PagesFunction<Env> = async (context) => {
  try {
    const user = requireUser(context);
    const mapId = context.params.id;
    if (typeof mapId !== "string" || !mapId) {
      return json({ error: "Missing map id" }, 400);
    }
    const access = await getAccessibleMap(context.env, user.id, mapId);
    if (!access) return json({ error: "Not found" }, 404);
    if (!can(access.role, "playTurn")) {
      throw new ApiError("Spectators cannot edit this galaxy", 403, { code: "viewer_readonly" });
    }
    // Intentional administrative path: Owner and Game Master may save any
    // campaign edit, including corrections. Players must use /actions.
    if (!can(access.role, "editAnytime")) {
      throw new ApiError(
        "Players act through turn actions; only the Owner or a Game Master can edit the whole campaign",
        403,
        { code: "use_play_actions" },
      );
    }
    await requireCloudWriteAccess(context.env, user.id);
    await limitRequests(context.env, "mapSave", user.id);

    const limit = campaignLimitFor(access.row);
    const body = await readJson<PutBody>(context.request, requestLimitFor(limit));
    if (body.campaign === undefined) {
      return json({ error: "campaign is required" }, 400);
    }
    const serialized = JSON.stringify(body.campaign);
    const sizeBytes = utf8Bytes(serialized);
    assertCampaignSize(sizeBytes, limit);
    assertCampaignJson(body.campaign);
    try {
      assertSafeCampaignImages(body.campaign);
    } catch {
      throw new ApiError("Campaign JSON is not valid", 400, { code: "invalid_campaign" });
    }
    const current = await readActiveRevision(context.env, mapId);
    if (!current || current.row.owner_user_id == null) return json({ error: "Not found" }, 404);
    if (current.body == null) return json({ error: "Map data missing" }, 404);
    const storedCampaign = JSON.parse(current.body);
    const priorProject = await readPriorProjectEstablishment(
      context.env,
      mapId,
      current.row.revision ?? 1,
    );
    const blocked = campaignWriteBlockReason(storedCampaign, body.campaign, {
      priorProject,
    });
    if (blocked) {
      throw new ApiError(blocked.message, blocked.code === "project_config_locked" ? 409 : 422, {
        code: blocked.code,
      });
    }

    const saveIdHeader = context.request.headers.get("X-Save-Id")?.trim() ?? "";
    const saveId = SAVE_ID_RE.test(saveIdHeader) ? saveIdHeader : null;

    const ifMatch = context.request.headers.get("If-Match");
    const expected =
      typeof body.expectedRevision === "number" &&
      Number.isFinite(body.expectedRevision)
        ? Math.floor(body.expectedRevision)
        : ifMatch && /^\d+$/.test(ifMatch.trim())
          ? Number(ifMatch.trim())
          : null;
    if (expected == null) {
      throw new ApiError("expectedRevision is required", 428, {
        code: "revision_required",
      });
    }
    const ownerId = access.row.owner_user_id!;
    await assertOwnerQuota(context.env, ownerId, { newBytes: sizeBytes, replacingMapId: mapId });

    const now = new Date();
    const nameFromCampaign =
      body.campaign &&
      typeof body.campaign === "object" &&
      body.campaign !== null &&
      "name" in body.campaign &&
      typeof (body.campaign as { name: unknown }).name === "string"
        ? (body.campaign as { name: string }).name
        : undefined;
    const name = (
      (typeof body.name === "string" && body.name.trim()) ||
      nameFromCampaign ||
      access.row.name
    ).slice(0, 120);

    const newRevision = await commitRevision(context.env, {
      mapId,
      actor: user.id,
      expectedRevision: expected,
      saveId,
      name,
      body: serialized,
      sizeBytes,
      now,
    });
    context.waitUntil(logBackground(maintainRevisions(context.env, mapId, now)));

    return json({
      id: mapId,
      name,
      updatedAt: now.toISOString(),
      createdAt: access.row.created_at,
      revision: newRevision,
      role: access.role,
      playerId: access.playerId,
    });
  } catch (err) {
    return handleError(err);
  }
};

export const onRequestDelete: PagesFunction<Env> = async (context) => {
  try {
    const user = requireUser(context);
    const mapId = context.params.id;
    if (typeof mapId !== "string" || !mapId) {
      return json({ error: "Missing map id" }, 400);
    }
    const access = await getAccessibleMap(context.env, user.id, mapId);
    if (!access) return json({ error: "Not found" }, 404);
    requirePermission(access, "ownCampaign");
    const now = new Date();
    await deleteMapWithRevisions(context.env, user.id, mapId, now);
    context.waitUntil(logBackground(sweepGarbage(context.env, now)));
    return noContent();
  } catch (err) {
    return handleError(err);
  }
};
