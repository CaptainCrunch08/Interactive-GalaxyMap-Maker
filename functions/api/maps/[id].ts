import type { Env } from "../../types";
import { requireUserEmail } from "../../_shared/auth";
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
  campaignLimitFor,
  requestLimitFor,
} from "../../_shared/limits";
import { assertCanWriteCampaign, getAccessibleMap } from "../../_shared/mapsDb";
import {
  commitRevision,
  deleteMapWithRevisions,
  maintainRevisions,
  readActiveRevision,
  sweepGarbage,
} from "../../_shared/revisions";

function mapRevision(row: { revision: number | null }): number {
  return typeof row.revision === "number" && row.revision >= 1
    ? Math.floor(row.revision)
    : 1;
}

function logBackground(task: Promise<unknown>): Promise<void> {
  return task.then(
    () => undefined,
    (err) => console.warn("[maps] background cleanup failed", err),
  );
}

export const onRequestGet: PagesFunction<Env> = async (context) => {
  try {
    const email = await requireUserEmail(context.request, context.env);
    const mapId = context.params.id;
    if (typeof mapId !== "string" || !mapId) {
      return json({ error: "Missing map id" }, 400);
    }
    const access = await getAccessibleMap(context.env, email, mapId);
    if (!access) return json({ error: "Not found" }, 404);
    const active = await readActiveRevision(context.env, mapId);
    if (!active) return json({ error: "Not found" }, 404);
    if (active.body == null) return json({ error: "Map data missing" }, 404);
    let campaign: unknown;
    try {
      campaign = JSON.parse(active.body);
    } catch {
      return json({ error: "Corrupt map data" }, 500);
    }
    return json({
      id: active.row.id,
      name: active.row.name,
      updatedAt: active.row.updated_at,
      createdAt: active.row.created_at,
      revision: mapRevision(active.row),
      role: access.role,
      ownerEmail: active.row.owner_email,
      campaign,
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
    const email = await requireUserEmail(context.request, context.env);
    const mapId = context.params.id;
    if (typeof mapId !== "string" || !mapId) {
      return json({ error: "Missing map id" }, 400);
    }
    const access = await getAccessibleMap(context.env, email, mapId);
    if (!access) return json({ error: "Not found" }, 404);

    const limit = campaignLimitFor(access.row);
    const body = await readJson<PutBody>(context.request, requestLimitFor(limit));
    if (body.campaign === undefined) {
      return json({ error: "campaign is required" }, 400);
    }
    const serialized = JSON.stringify(body.campaign);
    const sizeBytes = utf8Bytes(serialized);
    assertCampaignSize(sizeBytes, limit);

    assertCanWriteCampaign(email, access.role, body.campaign);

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

    const now = new Date();
    const nameFromCampaign =
      body.campaign &&
      typeof body.campaign === "object" &&
      body.campaign !== null &&
      "name" in body.campaign &&
      typeof (body.campaign as { name: unknown }).name === "string"
        ? (body.campaign as { name: string }).name
        : undefined;
    const name =
      (typeof body.name === "string" && body.name.trim()) ||
      nameFromCampaign ||
      access.row.name;

    const newRevision = await commitRevision(context.env, {
      mapId,
      actor: email,
      expectedRevision: expected,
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
      ownerEmail: access.row.owner_email,
    });
  } catch (err) {
    return handleError(err);
  }
};

export const onRequestDelete: PagesFunction<Env> = async (context) => {
  try {
    const email = await requireUserEmail(context.request, context.env);
    const mapId = context.params.id;
    if (typeof mapId !== "string" || !mapId) {
      return json({ error: "Missing map id" }, 400);
    }
    const access = await getAccessibleMap(context.env, email, mapId);
    if (!access) return json({ error: "Not found" }, 404);
    if (access.role !== "owner") {
      throw new ApiError("Only the owner can delete this map", 403, {
        code: "owner_required",
      });
    }
    const now = new Date();
    await deleteMapWithRevisions(context.env, email, mapId, now);
    context.waitUntil(logBackground(sweepGarbage(context.env, now)));
    return noContent();
  } catch (err) {
    return handleError(err);
  }
};
