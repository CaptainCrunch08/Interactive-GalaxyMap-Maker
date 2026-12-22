import type { Env } from "../../types";
import {
  AuthError,
  LOGIN_COOKIE,
  clearCookie,
  readCookie,
  requireUser,
  verifyGoogleIdToken,
} from "../../_shared/auth";
import { handleError, json, readJson } from "../../_shared/http";
import { clientKey, rateLimit } from "../../_shared/limits";

type Body = { credential?: unknown };

/**
 * Refresh recent authentication for the current session. The Google account
 * must be the same one already signed in; a different account is rejected
 * and the existing session is left unchanged.
 */
export const onRequestPost: PagesFunction<Env> = async (context) => {
  try {
    const user = requireUser(context);
    if (!context.env.GOOGLE_CLIENT_ID) {
      throw new AuthError("Sign-in is not configured", 503, "auth_unavailable");
    }
    await rateLimit(context.env, `auth-google:${await clientKey(context.request)}`, 10, 60);
    const nonce = readCookie(context.request, LOGIN_COOKIE);
    if (!nonce) {
      throw new AuthError("Sign-in request expired. Please try again.", 401, "nonce_missing");
    }
    const body = await readJson<Body>(context.request, 8 * 1024);
    if (typeof body.credential !== "string" || !body.credential) {
      throw new AuthError("Missing Google credential", 400, "invalid_token");
    }
    const identity = await verifyGoogleIdToken(body.credential, {
      clientId: context.env.GOOGLE_CLIENT_ID,
      nonce,
    });
    const account = await context.env.DB.prepare(`SELECT google_sub FROM users WHERE id = ?`)
      .bind(user.id)
      .first<{ google_sub: string }>();
    if (!account) return json({ error: "Not found" }, 404);
    if (identity.sub !== account.google_sub) {
      throw new AuthError(
        "Sign in with the same Google account to delete this account.",
        403,
        "account_mismatch",
      );
    }
    const now = new Date().toISOString();
    await context.env.DB.prepare(
      `UPDATE users SET email = ?, display_name = ?, last_login_at = ? WHERE id = ?`,
    )
      .bind(identity.email, identity.name, now, user.id)
      .run();
    const headers = new Headers();
    headers.append("Set-Cookie", clearCookie(LOGIN_COOKIE));
    return json({ ok: true, recentAuth: true }, 200, headers);
  } catch (err) {
    const res = handleError(err);
    res.headers.append("Set-Cookie", clearCookie(LOGIN_COOKIE));
    return res;
  }
};
