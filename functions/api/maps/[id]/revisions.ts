import type { Env } from "../../../types";
import { requireUser } from "../../../_shared/auth";
import { ApiError, handleError, json } from "../../../_shared/http";
import { getAccessibleMap, requirePermission } from "../../../_shared/mapsDb";
import { listMapRevisions } from "../../../_shared/revisions";
import { limitCampaignReads } from "../../../_shared/readLimit";

/** Owner-only list of stored campaign revisions. */
export const onRequestGet: PagesFunction<Env> = async (context) => {
  try {
    const user = requireUser(context);
    limitCampaignReads(user.id);
    const mapId = context.params.id;
    if (typeof mapId !== "string" || !mapId) return json({ error: "Missing map id" }, 400);
    const access = await getAccessibleMap(context.env, user.id, mapId);
    if (!access) return json({ error: "Not found" }, 404);
    requirePermission(access, "ownCampaign");
    return json({ revisions: await listMapRevisions(context.env, mapId) });
  } catch (err) {
    return handleError(err);
  }
};

export const onRequestPost: PagesFunction<Env> = async () =>
  handleError(new ApiError("Not found", 404));
