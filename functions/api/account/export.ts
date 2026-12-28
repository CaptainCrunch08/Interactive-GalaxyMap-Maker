import type { Env } from "../../types";
import { requireUser } from "../../_shared/auth";
import { handleError, json } from "../../_shared/http";
import { limitRequests } from "../../_shared/limits";
import { listMapsForUser } from "../../_shared/mapsDb";

/** Personal account export. Campaign JSON is downloaded separately by map id. */
export const onRequestGet: PagesFunction<Env> = async (context) => {
  try {
    const user = requireUser(context);
    await limitRequests(context.env, "membership", user.id);
    const row = await context.env.DB.prepare(
      `SELECT id, email, display_name, created_at, last_login_at, terms_version, terms_accepted_at,
              eligibility_policy, eligibility_confirmed_at
       FROM users WHERE id = ?`,
    )
      .bind(user.id)
      .first<{
        id: string;
        email: string;
        display_name: string | null;
        created_at: string;
        last_login_at: string;
        terms_version: string | null;
        terms_accepted_at: string | null;
        eligibility_policy: string | null;
        eligibility_confirmed_at: string | null;
      }>();
    if (!row) return json({ error: "Not found" }, 404);
    const maps = await listMapsForUser(context.env, user.id);
    const sessions = await context.env.DB.prepare(
      `SELECT created_at, refreshed_at, expires_at FROM sessions WHERE user_id = ? ORDER BY created_at`,
    )
      .bind(user.id)
      .all<{ created_at: string; refreshed_at: string; expires_at: string }>();
    return json({
      exportedAt: new Date().toISOString(),
      account: {
        id: row.id,
        email: row.email,
        displayName: row.display_name,
        createdAt: row.created_at,
        lastLoginAt: row.last_login_at,
        termsVersion: row.terms_version,
        termsAcceptedAt: row.terms_accepted_at,
        eligibilityPolicy: row.eligibility_policy,
        eligibilityConfirmedAt: row.eligibility_confirmed_at,
      },
      maps,
      sessions: sessions.results ?? [],
    });
  } catch (err) {
    return handleError(err);
  }
};
