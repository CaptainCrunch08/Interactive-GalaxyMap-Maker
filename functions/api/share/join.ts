import type { Env } from "../../types";
import { requireUser } from "../../_shared/auth";
import { handleError, json, readJson } from "../../_shared/http";
import { rateLimit } from "../../_shared/limits";
import { getShareLinkByToken, isBlockedFromMap, upsertMapAccess } from "../../_shared/mapsDb";

type Body = {
  token?: string;
  displayName?: string;
  /** Optional — when present, must match the token's map (invite URL safety). */
  mapId?: string;
};

export const onRequestPost: PagesFunction<Env> = async (context) => {
  try {
    const user = requireUser(context);
    await rateLimit(context.env, `join:${user.id}`, 20, 3600);
    const body = await readJson<Body>(context.request);
    const token = typeof body.token === "string" ? body.token.trim() : "";
    if (!token) return json({ error: "token required" }, 400);

    const link = await getShareLinkByToken(context.env, token);
    if (!link) return json({ error: "Invite not found" }, 404);

    const expectedMapId = typeof body.mapId === "string" ? body.mapId.trim() : "";
    if (expectedMapId && expectedMapId !== link.mapId) {
      return json(
        {
          error:
            "Invite does not match this galaxy. Ask the host for a fresh link from the map they want to share.",
          code: "map_mismatch",
        },
        400,
      );
    }

    const displayName =
      (typeof body.displayName === "string" && body.displayName.trim().slice(0, 48)) || null;

    // Owner already has access — joining is a no-op membership-wise.
    if (link.ownerId === user.id) {
      return json({ mapId: link.mapId, role: "owner" as const, identity: user.id, displayName });
    }

    if (await isBlockedFromMap(context.env, link.mapId, user.id)) {
      return json(
        {
          error: "The owner removed you from this galaxy. Ask them to allow you back.",
          code: "removed_by_owner",
        },
        403,
      );
    }

    await upsertMapAccess(context.env, {
      mapId: link.mapId,
      userId: user.id,
      role: link.role,
      createdAt: new Date().toISOString(),
      displayName,
    });

    return json({ mapId: link.mapId, role: link.role, identity: user.id, displayName });
  } catch (err) {
    return handleError(err);
  }
};
