import type { Env } from "../../../types";
import { requireUser } from "../../../_shared/auth";
import { ApiError, handleError, json, noContent, readJson } from "../../../_shared/http";
import {
  DEFAULT_INVITE_EXPIRY_DAYS,
  INVITE_EXPIRY_DAYS,
  limitRequests,
} from "../../../_shared/limits";
import {
  getAccessibleMap,
  getShareLinkForMap,
  requirePermission,
  revokeShareLinks,
  rotateShareLink,
} from "../../../_shared/mapsDb";
import { requireCloudWriteAccess } from "../../../_shared/cloudAccess";
import type { MapShareLink } from "../../../types";

async function ownerAccess(context: Parameters<PagesFunction<Env>>[0]) {
  const user = requireUser(context);
  const mapId = context.params.id;
  if (typeof mapId !== "string" || !mapId) {
    throw new ApiError("Missing map id", 400);
  }
  const access = await getAccessibleMap(context.env, user.id, mapId);
  if (!access) throw new ApiError("Not found", 404);
  requirePermission(access, "manageMembers");
  return { user, mapId };
}

function linkJson(link: MapShareLink | null) {
  return link
    ? { token: link.token, role: link.role, createdAt: link.createdAt, expiresAt: link.expiresAt }
    : null;
}

export const onRequestGet: PagesFunction<Env> = async (context) => {
  try {
    const { mapId } = await ownerAccess(context);
    const link = await getShareLinkForMap(context.env, mapId, new Date().toISOString());
    return json({ link: linkJson(link) });
  } catch (err) {
    return handleError(err);
  }
};

type Body = {
  role?: unknown;
  expiresInDays?: unknown;
};

/** Create a new invite link, invalidating the previous one. */
export const onRequestPost: PagesFunction<Env> = async (context) => {
  try {
    const { user, mapId } = await ownerAccess(context);
    await requireCloudWriteAccess(context.env, user.id);
    await limitRequests(context.env, "inviteCreate", user.id);
    const body = await readJson<Body>(context.request).catch(() => ({}) as Body);
    const days = (INVITE_EXPIRY_DAYS as readonly unknown[]).includes(body.expiresInDays)
      ? (body.expiresInDays as number)
      : DEFAULT_INVITE_EXPIRY_DAYS;
    const now = new Date();
    const link = await rotateShareLink(context.env, {
      mapId,
      role: body.role === "viewer" ? "viewer" : "player",
      createdBy: user.id,
      createdAt: now.toISOString(),
      expiresAt: new Date(now.getTime() + days * 86_400_000).toISOString(),
    });
    return json({ link: linkJson(link) });
  } catch (err) {
    return handleError(err);
  }
};

/** Revoke the invite link without creating a new one. */
export const onRequestDelete: PagesFunction<Env> = async (context) => {
  try {
    const { user, mapId } = await ownerAccess(context);
    await requireCloudWriteAccess(context.env, user.id);
    await revokeShareLinks(context.env, mapId);
    return noContent();
  } catch (err) {
    return handleError(err);
  }
};
