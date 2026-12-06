import type { Env } from "../../../types";
import { requireUserEmail } from "../../../_shared/auth";
import {
  ApiError,
  handleError,
  json,
  noContent,
  readJson,
} from "../../../_shared/http";
import {
  deleteMapMember,
  getAccessibleMap,
  listMapMembers,
  upsertMapMember,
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

    const members = await listMapMembers(context.env, mapId);
    return json({
      ownerEmail: access.row.owner_email,
      members,
      role: access.role,
    });
  } catch (err) {
    return handleError(err);
  }
};

type InviteBody = {
  email?: string;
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
      throw new ApiError("Only the owner can invite players", 403, {
        code: "owner_required",
      });
    }

    const body = await readJson<InviteBody>(context.request);
    const inviteEmail = body.email?.trim().toLowerCase() ?? "";
    if (!inviteEmail.includes("@")) {
      return json({ error: "Valid email required" }, 400);
    }
    if (inviteEmail === access.row.owner_email) {
      return json({ error: "Owner is already on this map" }, 400);
    }
    const role = body.role === "viewer" ? "viewer" : "editor";
    const now = new Date().toISOString();
    await upsertMapMember(context.env, {
      mapId,
      email: inviteEmail,
      role,
      createdAt: now,
    });

    const members = await listMapMembers(context.env, mapId);
    return json({
      ownerEmail: access.row.owner_email,
      members,
      role: access.role,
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

    const url = new URL(context.request.url);
    const target = (url.searchParams.get("email") ?? "").trim().toLowerCase();
    if (!target.includes("@")) {
      return json({ error: "email query param required" }, 400);
    }

    // Owner can remove anyone; members can leave themselves.
    if (access.role !== "owner" && target !== email) {
      throw new ApiError("Only the owner can remove other players", 403, {
        code: "owner_required",
      });
    }
    if (target === access.row.owner_email) {
      return json({ error: "Cannot remove the owner" }, 400);
    }

    await deleteMapMember(context.env, mapId, target);
    return noContent();
  } catch (err) {
    return handleError(err);
  }
};
