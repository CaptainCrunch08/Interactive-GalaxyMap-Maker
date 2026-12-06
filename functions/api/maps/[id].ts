import type { Env } from "../../types";
import { requireUserEmail } from "../../_shared/auth";
import { ApiError, handleError, json, noContent, readJson } from "../../_shared/http";
import {
  assertCanWriteCampaign,
  deleteMapBlob,
  deleteMapRow,
  getAccessibleMap,
  getMapBlob,
  putMapBlob,
  updateMapMetaWithRevision,
} from "../../_shared/mapsDb";

function mapRevision(row: { revision: number | null }): number {
  return typeof row.revision === "number" && row.revision >= 1
    ? Math.floor(row.revision)
    : 1;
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
    const blob = await getMapBlob(context.env, access.row.r2_key);
    if (!blob) return json({ error: "Map data missing" }, 404);
    let campaign: unknown;
    try {
      campaign = JSON.parse(blob);
    } catch {
      return json({ error: "Corrupt map data" }, 500);
    }
    const revision = mapRevision(access.row);
    return json({
      id: access.row.id,
      name: access.row.name,
      updatedAt: access.row.updated_at,
      createdAt: access.row.created_at,
      revision,
      role: access.role,
      ownerEmail: access.row.owner_email,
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
    const body = await readJson<PutBody>(context.request);
    if (body.campaign === undefined) {
      return json({ error: "campaign is required" }, 400);
    }

    const access = await getAccessibleMap(context.env, email, mapId);
    if (!access) return json({ error: "Not found" }, 404);

    assertCanWriteCampaign(email, access.role, body.campaign);

    const ifMatch = context.request.headers.get("If-Match");
    const expected =
      typeof body.expectedRevision === "number" &&
      Number.isFinite(body.expectedRevision)
        ? Math.floor(body.expectedRevision)
        : ifMatch && /^\d+$/.test(ifMatch.trim())
          ? Number(ifMatch.trim())
          : mapRevision(access.row);

    const now = new Date().toISOString();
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

    const newRevision = await updateMapMetaWithRevision(context.env, {
      id: mapId,
      name,
      updatedAt: now,
      expectedRevision: expected,
    });

    await putMapBlob(
      context.env,
      access.row.r2_key,
      JSON.stringify(body.campaign),
    );

    return json({
      id: mapId,
      name,
      updatedAt: now,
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
    await deleteMapRow(context.env, email, mapId);
    await deleteMapBlob(context.env, access.row.r2_key);
    return noContent();
  } catch (err) {
    return handleError(err);
  }
};
