import type { Env } from "../../types";
import { handleError, json } from "../../_shared/http";
import { clientKey, limitRequests } from "../../_shared/limits";
import { getShareLinkByToken } from "../../_shared/mapsDb";

/**
 * Public peek for the join screen. Returns only what the invitee needs to
 * decide: the galaxy's name and the role offered. No campaign contents or
 * personal information.
 */
export const onRequestGet: PagesFunction<Env> = async (context) => {
  try {
    const token = context.params.token;
    if (typeof token !== "string" || !token.trim()) {
      return json({ error: "Missing token" }, 400);
    }
    await limitRequests(context.env, "invitePeek", await clientKey(context.request));
    const link = await getShareLinkByToken(context.env, token.trim(), new Date().toISOString());
    if (!link) {
      return json({ error: "This invite has expired or was revoked", code: "invite_invalid" }, 404);
    }
    return json({
      mapId: link.mapId,
      mapName: link.mapName,
      role: link.role,
      expiresAt: link.expiresAt,
    });
  } catch (err) {
    return handleError(err);
  }
};
