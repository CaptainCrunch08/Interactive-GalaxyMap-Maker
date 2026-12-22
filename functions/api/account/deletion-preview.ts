import type { Env } from "../../types";
import { requireUser } from "../../_shared/auth";
import { handleError, json } from "../../_shared/http";
import { limitRequests } from "../../_shared/limits";
import { hasRecentAuth, listOwnedCampaignsForDeletion } from "../../_shared/accountDeletion";

/** Campaigns the signed-in account still owns, for the deletion review. */
export const onRequestGet: PagesFunction<Env> = async (context) => {
  try {
    const user = requireUser(context);
    await limitRequests(context.env, "membership", user.id);
    const row = await context.env.DB.prepare(`SELECT last_login_at FROM users WHERE id = ?`)
      .bind(user.id)
      .first<{ last_login_at: string | null }>();
    if (!row) return json({ error: "Not found" }, 404);
    return json({
      recentAuth: hasRecentAuth(row.last_login_at),
      campaigns: await listOwnedCampaignsForDeletion(context.env, user.id),
    });
  } catch (err) {
    return handleError(err);
  }
};
