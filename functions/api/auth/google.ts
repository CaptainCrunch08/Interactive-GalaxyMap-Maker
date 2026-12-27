import type { Env } from "../../types";
import {
  AuthError,
  LOGIN_COOKIE,
  clearCookie,
  createSession,
  findOrCreateUser,
  purgeExpiredSessions,
  readCookie,
  verifyGoogleIdToken,
} from "../../_shared/auth";
import { purgeDeletionLog } from "../../_shared/deletionLog";
import {
  ELIGIBILITY_COOKIE,
  authorizeRegistration,
  purgeExpiredProofs,
} from "../../_shared/eligibility";
import { handleError, json, readJson } from "../../_shared/http";
import { clientKey, purgeRateLimits, rateLimit } from "../../_shared/limits";
import { purgeExpiredShareLinks } from "../../_shared/mapsDb";

type Body = { credential?: unknown };

/** Exchange a Google ID token for an application session. */
export const onRequestPost: PagesFunction<Env> = async (context) => {
  try {
    const { env, request } = context;
    if (!env.GOOGLE_CLIENT_ID) {
      throw new AuthError("Sign-in is not configured", 503, "auth_unavailable");
    }
    await rateLimit(env, `auth-google:${await clientKey(request)}`, 10, 60);
    const nonce = readCookie(request, LOGIN_COOKIE);
    if (!nonce) {
      throw new AuthError("Sign-in request expired. Please try again.", 401, "nonce_missing");
    }
    const body = await readJson<Body>(request, 8 * 1024);
    if (typeof body.credential !== "string" || !body.credential) {
      throw new AuthError("Missing Google credential", 400, "invalid_token");
    }
    const now = new Date();
    const identity = await verifyGoogleIdToken(body.credential, {
      clientId: env.GOOGLE_CLIENT_ID,
      nonce,
    });
    const userId = await findOrCreateUser(env, identity, now, () =>
      authorizeRegistration(request, env, now),
    );
    const sessionCookie = await createSession(env, userId, now);
    context.waitUntil(
      Promise.all([
        purgeExpiredSessions(env, now),
        purgeRateLimits(env),
        purgeExpiredShareLinks(env, now),
        purgeExpiredProofs(env, now),
        purgeDeletionLog(env, now),
      ]).catch((err) =>
        console.warn("[auth] cleanup failed", err),
      ),
    );
    const headers = new Headers();
    headers.append("Set-Cookie", sessionCookie);
    headers.append("Set-Cookie", clearCookie(LOGIN_COOKIE));
    headers.append("Set-Cookie", clearCookie(ELIGIBILITY_COOKIE));
    return json({ id: userId, email: identity.email, displayName: identity.name }, 200, headers);
  } catch (err) {
    const res = handleError(err);
    res.headers.append("Set-Cookie", clearCookie(LOGIN_COOKIE));
    return res;
  }
};
