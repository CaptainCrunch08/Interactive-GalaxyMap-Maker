import type { Env } from "../../../types";
import { requireUser } from "../../../_shared/auth";
import { ApiError, handleError, json, readJson } from "../../../_shared/http";
import { rateLimit } from "../../../_shared/limits";
import {
  getAccessibleMap,
  getShareLinkForMap,
  rotateShareLink,
} from "../../../_shared/mapsDb";

async function ownerAccess(context: Parameters<PagesFunction<Env>>[0]) {
  const user = requireUser(context);
  const mapId = context.params.id;
  if (typeof mapId !== "string" || !mapId) {
    throw new ApiError("Missing map id", 400);
  }
  const access = await getAccessibleMap(context.env, user.id, mapId);
  if (!access) throw new ApiError("Not found", 404);
  if (access.role !== "owner") {
    throw new ApiError("Only the owner can manage invite links", 403, {
      code: "owner_required",
    });
  }
  return { user, mapId };
}

export const onRequestGet: PagesFunction<Env> = async (context) => {
  try {
    const { mapId } = await ownerAccess(context);
    const link = await getShareLinkForMap(context.env, mapId);
    return json({
      link: link
        ? { token: link.token, role: link.role, createdAt: link.createdAt }
        : null,
    });
  } catch (err) {
    return handleError(err);
  }
};

type Body = {
  role?: "editor" | "viewer";
};

export const onRequestPost: PagesFunction<Env> = async (context) => {
  try {
    const { user, mapId } = await ownerAccess(context);
    await rateLimit(context.env, `share-link:${user.id}`, 30, 3600);
    const body = await readJson<Body>(context.request).catch(() => ({}) as Body);
    const link = await rotateShareLink(context.env, {
      mapId,
      role: body.role === "viewer" ? "viewer" : "editor",
      createdBy: user.id,
      createdAt: new Date().toISOString(),
    });
    return json({
      link: { token: link.token, role: link.role, createdAt: link.createdAt },
    });
  } catch (err) {
    return handleError(err);
  }
};
