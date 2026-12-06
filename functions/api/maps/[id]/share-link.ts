import type { Env } from "../../../types";
import { requireUserEmail } from "../../../_shared/auth";
import { ApiError, handleError, json, readJson } from "../../../_shared/http";
import {
  getAccessibleMap,
  getShareLinkForMap,
  rotateShareLink,
} from "../../../_shared/mapsDb";

export const onRequestGet: PagesFunction<Env> = async (context) => {
  try {
    const email = await requireUserEmail(context.request, context.env);
    const mapId = context.params.id;
    if (typeof mapId !== "string" || !mapId) {
      return json({ error: "Missing map id" }, 400);
    }
    const access = await getAccessibleMap(context.env, email, mapId);
    if (!access) return json({ error: "Not found" }, 404);
    if (access.role !== "owner") {
      throw new ApiError("Only the owner can manage invite links", 403, {
        code: "owner_required",
      });
    }
    const link = await getShareLinkForMap(context.env, mapId);
    return json({
      link: link
        ? {
            token: link.token,
            role: link.role,
            createdAt: link.createdAt,
          }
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
    const email = await requireUserEmail(context.request, context.env);
    const mapId = context.params.id;
    if (typeof mapId !== "string" || !mapId) {
      return json({ error: "Missing map id" }, 400);
    }
    const access = await getAccessibleMap(context.env, email, mapId);
    if (!access) return json({ error: "Not found" }, 404);
    if (access.role !== "owner") {
      throw new ApiError("Only the owner can manage invite links", 403, {
        code: "owner_required",
      });
    }

    let role: "editor" | "viewer" = "editor";
    try {
      const body = await readJson<Body>(context.request);
      if (body.role === "viewer") role = "viewer";
    } catch {
      // empty body ok
    }

    const link = await rotateShareLink(context.env, {
      mapId,
      role,
      createdBy: email,
      createdAt: new Date().toISOString(),
    });
    return json({
      link: {
        token: link.token,
        role: link.role,
        createdAt: link.createdAt,
      },
    });
  } catch (err) {
    return handleError(err);
  }
};
