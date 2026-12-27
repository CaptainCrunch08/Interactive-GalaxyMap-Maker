import type { Env } from "../../types";
import { requireUser } from "../../_shared/auth";
import { handleError, json, readJson } from "../../_shared/http";
import { limitRequests } from "../../_shared/limits";
import { getAccessibleMap, getShareLinkByToken, joinWithInvite } from "../../_shared/mapsDb";
import { requireCloudWriteAccess } from "../../_shared/cloudAccess";

type Body = {
  token?: string;
  displayName?: string;
  /** Optional — when present, must match the token's map (invite URL safety). */
  mapId?: string;
};

export const onRequestPost: PagesFunction<Env> = async (context) => {
  try {
    const user = requireUser(context);
    await requireCloudWriteAccess(context.env, user.id);
    await limitRequests(context.env, "join", user.id);
    const body = await readJson<Body>(context.request);
    const token = typeof body.token === "string" ? body.token.trim() : "";
    if (!token) return json({ error: "token required" }, 400);
    const now = new Date().toISOString();

    const link = await getShareLinkByToken(context.env, token, now);
    if (!link) {
      return json({ error: "This invite has expired or was revoked", code: "invite_invalid" }, 404);
    }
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
    const outcome = await joinWithInvite(context.env, { token, userId: user.id, displayName, now });
    if (outcome === "blocked") {
      return json(
        {
          error: "The owner removed you from this galaxy. Ask them to allow you back.",
          code: "removed_by_owner",
        },
        403,
      );
    }
    if (outcome === "invalid") {
      return json({ error: "This invite has expired or was revoked", code: "invite_invalid" }, 404);
    }
    const access = await getAccessibleMap(context.env, user.id, link.mapId);
    if (!access) {
      return json({ error: "This invite has expired or was revoked", code: "invite_invalid" }, 404);
    }
    return json({ mapId: link.mapId, role: access.role, playerId: access.playerId });
  } catch (err) {
    return handleError(err);
  }
};
