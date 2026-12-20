import type { Env } from "../../types";
import { handleError, json } from "../../_shared/http";
import { clientKey, rateLimit } from "../../_shared/limits";
import { getShareLinkByToken } from "../../_shared/mapsDb";

/** Public peek for join screen — no auth required. */
export const onRequestGet: PagesFunction<Env> = async (context) => {
  try {
    const token = context.params.token;
    if (typeof token !== "string" || !token.trim()) {
      return json({ error: "Missing token" }, 400);
    }
    await rateLimit(
      context.env,
      `peek:${await clientKey(context.request)}`,
      30,
      60,
    );
    const link = await getShareLinkByToken(context.env, token.trim());
    if (!link) return json({ error: "Invite not found" }, 404);
    return json({
      mapId: link.mapId,
      mapName: link.mapName,
      role: link.role,
    });
  } catch (err) {
    return handleError(err);
  }
};
