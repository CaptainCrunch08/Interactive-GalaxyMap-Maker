import type { Env } from "../../types";
import { SESSION_COOKIE, clearCookie, requireUser } from "../../_shared/auth";
import { ApiError, handleError, json, readJson } from "../../_shared/http";
import { limitRequests } from "../../_shared/limits";
import { banSubjectKey, leaveMap } from "../../_shared/mapsDb";
import { deleteMapWithRevisions, sweepGarbage } from "../../_shared/revisions";
import { RECENT_AUTH_MS } from "../../_shared/terms";

type Body = { confirm?: unknown };

export const onRequestPost: PagesFunction<Env> = async (context) => {
  try {
    const user = requireUser(context);
    await limitRequests(context.env, "membership", user.id);
    const body = await readJson<Body>(context.request);
    if (body.confirm !== "DELETE") {
      throw new ApiError("Type DELETE to confirm account deletion", 400, { code: "confirm_required" });
    }

    const account = await context.env.DB.prepare(
      `SELECT google_sub, last_login_at FROM users WHERE id = ?`,
    )
      .bind(user.id)
      .first<{ google_sub: string; last_login_at: string }>();
    if (!account) return json({ error: "Not found" }, 404);
    if (Date.now() - Date.parse(account.last_login_at) > RECENT_AUTH_MS) {
      throw new ApiError("Sign in again before deleting this account", 403, { code: "reauth_required" });
    }

    const shared = await context.env.DB.prepare(
      `SELECT m.id, m.name FROM maps m
       WHERE m.owner_user_id = ?
         AND EXISTS (SELECT 1 FROM map_access a WHERE a.map_id = m.id)`,
    )
      .bind(user.id)
      .all<{ id: string; name: string }>();
    if ((shared.results ?? []).length > 0) {
      throw new ApiError(
        "Transfer or delete shared galaxies before deleting this account",
        409,
        { code: "transfer_required", maps: shared.results },
      );
    }

    const owned = await context.env.DB.prepare(`SELECT id FROM maps WHERE owner_user_id = ?`)
      .bind(user.id)
      .all<{ id: string }>();
    const now = new Date();
    for (const map of owned.results ?? []) {
      await deleteMapWithRevisions(context.env, user.id, map.id, now);
    }

    const memberships = await context.env.DB.prepare(`SELECT map_id FROM map_access WHERE user_id = ?`)
      .bind(user.id)
      .all<{ map_id: string }>();
    for (const row of memberships.results ?? []) {
      await leaveMap(context.env, row.map_id, user.id);
    }

    const banKey = await banSubjectKey(account.google_sub);
    await context.env.DB.batch([
      context.env.DB.prepare(
        `INSERT OR IGNORE INTO account_bans (google_sub, map_id, created_at)
         SELECT ?, map_id, created_at FROM map_blocks WHERE user_id = ?`,
      ).bind(banKey, user.id),
      context.env.DB.prepare(
        `INSERT OR IGNORE INTO account_bans (google_sub, map_id, created_at)
         SELECT ?, map_id, created_at FROM account_bans WHERE google_sub = ?`,
      ).bind(banKey, account.google_sub),
      context.env.DB.prepare(`DELETE FROM account_bans WHERE google_sub = ?`).bind(account.google_sub),
      context.env.DB.prepare(`UPDATE map_blocks SET user_id = ? WHERE user_id = ?`).bind(banKey, user.id),
      context.env.DB.prepare(`DELETE FROM sessions WHERE user_id = ?`).bind(user.id),
      context.env.DB.prepare(`DELETE FROM users WHERE id = ?`).bind(user.id),
    ]);
    context.waitUntil(sweepGarbage(context.env, now).catch(() => undefined));
    return json({ ok: true }, 200, { "Set-Cookie": clearCookie(SESSION_COOKIE) });
  } catch (err) {
    return handleError(err);
  }
};
