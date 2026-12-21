import type { Env } from "../../../types";
import { requireUser } from "../../../_shared/auth";
import { handleError, json, readJson } from "../../../_shared/http";
import { limitRequests } from "../../../_shared/limits";
import {
  getAccessibleMap,
  requirePermission,
  transferOwnership,
} from "../../../_shared/mapsDb";
import { requireAcceptedTerms } from "../../../_shared/terms";

/** Owner hands the campaign to a member (body `{ playerId }`); they stay on as game master. */
export const onRequestPost: PagesFunction<Env> = async (context) => {
  try {
    const user = requireUser(context);
    const mapId = context.params.id;
    if (typeof mapId !== "string" || !mapId) return json({ error: "Missing map id" }, 400);
    const access = await getAccessibleMap(context.env, user.id, mapId);
    if (!access) return json({ error: "Not found" }, 404);
    requirePermission(access, "ownCampaign");
    await requireAcceptedTerms(context.env, user.id);
    await limitRequests(context.env, "membership", user.id);
    const body = await readJson<{ playerId?: unknown }>(context.request);
    const playerId = typeof body.playerId === "string" ? body.playerId.trim() : "";
    if (!playerId) return json({ error: "playerId required" }, 400);
    const moved = await transferOwnership(context.env, {
      mapId,
      fromUserId: user.id,
      toPlayerId: playerId,
      now: new Date().toISOString(),
    });
    if (!moved) return json({ error: "That player is not a member of this galaxy" }, 404);
    return json({ ok: true, role: "gm" as const });
  } catch (err) {
    return handleError(err);
  }
};
