import type { Env } from "../../../types";
import { requireUser } from "../../../_shared/auth";
import {
  ApiError,
  handleError,
  json,
  noContent,
  readJson,
} from "../../../_shared/http";
import {
  deleteMapAccess,
  getAccessibleMap,
  listMapMembers,
  setMemberDisplayName,
  type AccessibleMap,
} from "../../../_shared/mapsDb";

async function membersResponse(env: Env, mapId: string, access: AccessibleMap) {
  return json({
    ownerId: access.row.owner_user_id,
    members: await listMapMembers(env, mapId),
    role: access.role,
  });
}

export const onRequestGet: PagesFunction<Env> = async (context) => {
  try {
    const user = requireUser(context);
    const mapId = context.params.id;
    if (typeof mapId !== "string" || !mapId) {
      return json({ error: "Missing map id" }, 400);
    }
    const access = await getAccessibleMap(context.env, user.id, mapId);
    if (!access) return json({ error: "Not found" }, 404);
    return membersResponse(context.env, mapId, access);
  } catch (err) {
    return handleError(err);
  }
};

type Body = {
  /** The caller's own display name on this map. */
  displayName?: string;
};

export const onRequestPost: PagesFunction<Env> = async (context) => {
  try {
    const user = requireUser(context);
    const mapId = context.params.id;
    if (typeof mapId !== "string" || !mapId) {
      return json({ error: "Missing map id" }, 400);
    }
    const access = await getAccessibleMap(context.env, user.id, mapId);
    if (!access) return json({ error: "Not found" }, 404);

    const body = await readJson<Body>(context.request);
    const name = typeof body.displayName === "string" ? body.displayName.trim().slice(0, 48) : "";
    if (!name) return json({ error: "displayName required" }, 400);
    if (access.role !== "owner") {
      await setMemberDisplayName(context.env, mapId, user.id, name);
    }
    return membersResponse(context.env, mapId, access);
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

    const target = new URL(context.request.url).searchParams.get("user")?.trim() ?? "";
    if (!target) return json({ error: "user query param required" }, 400);

    // Owner can remove anyone; members can leave themselves.
    if (access.role !== "owner" && target !== user.id) {
      throw new ApiError("Only the owner can remove other players", 403, {
        code: "owner_required",
      });
    }
    if (target === access.row.owner_user_id) {
      return json({ error: "Cannot remove the owner" }, 400);
    }

    await deleteMapAccess(context.env, mapId, target);
    return noContent();
  } catch (err) {
    return handleError(err);
  }
};
