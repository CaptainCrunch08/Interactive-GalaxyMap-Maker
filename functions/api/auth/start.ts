import type { Env } from "../../types";
import { AuthError, LOGIN_COOKIE, LOGIN_NONCE_SECONDS, cookie, randomToken } from "../../_shared/auth";
import { handleError, json } from "../../_shared/http";
import { clientKey, rateLimit } from "../../_shared/limits";

/**
 * Begin Google sign-in. The nonce is bound to this browser by an HttpOnly
 * cookie and must come back inside the Google ID token (login CSRF defence).
 */
export const onRequestPost: PagesFunction<Env> = async (context) => {
  try {
    const clientId = context.env.GOOGLE_CLIENT_ID;
    if (!clientId) {
      throw new AuthError("Sign-in is not configured", 503, "auth_unavailable");
    }
    await rateLimit(context.env, `auth-start:${await clientKey(context.request)}`, 30, 60);
    const nonce = randomToken();
    return json({ clientId, nonce }, 200, {
      "Set-Cookie": cookie(LOGIN_COOKIE, nonce, LOGIN_NONCE_SECONDS),
    });
  } catch (err) {
    return handleError(err);
  }
};
