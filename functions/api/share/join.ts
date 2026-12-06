import type { Env } from "../../types";
import { requireUserEmail } from "../../_shared/auth";
import { handleError, json, readJson } from "../../_shared/http";
import {
  getShareLinkByToken,
  upsertMapMember,
} from "../../_shared/mapsDb";

type Body = {
  token?: string;
  displayName?: string;
  /** Optional — when present, must match the token's map (invite URL safety). */
  mapId?: string;
};

export const onRequestPost: PagesFunction<Env> = async (context) => {
  try {
    const identity = await requireUserEmail(context.request, context.env);
    const body = await readJson<Body>(context.request);
    const token = body.token?.trim() ?? "";
    if (!token) return json({ error: "token required" }, 400);

    const link = await getShareLinkByToken(context.env, token);
    if (!link) return json({ error: "Invite not found" }, 404);

    const expectedMapId = body.mapId?.trim();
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

    // Owner already has access — joining is a no-op membership-wise.
    if (link.ownerEmail === identity) {
      return json({
        mapId: link.mapId,
        role: "owner" as const,
        identity,
        displayName: body.displayName?.trim().slice(0, 48) || null,
      });
    }

    const displayName =
      body.displayName?.trim().slice(0, 48) ||
      context.request.headers.get("X-Guest-Display-Name")?.trim().slice(0, 48) ||
      null;

    await upsertMapMember(context.env, {
      mapId: link.mapId,
      email: identity,
      role: link.role,
      createdAt: new Date().toISOString(),
      displayName,
    });

    return json({
      mapId: link.mapId,
      role: link.role,
      identity,
      displayName,
    });
  } catch (err) {
    return handleError(err);
  }
};
