import type { Env } from "../types";
import { resolveSession } from "../_shared/auth";
import { handleError, json } from "../_shared/http";
import { isClosed } from "../_shared/maintenance";

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

const API_HEADERS: Record<string, string> = {
  "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'",
  "Cross-Origin-Resource-Policy": "same-origin",
  "Referrer-Policy": "strict-origin-when-cross-origin",
  "Strict-Transport-Security": "max-age=31536000",
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
};

/**
 * Cookie-authenticated state changes must come from this site's own pages.
 * Browsers always send Origin on cross-origin and non-GET fetches.
 */
export function isSameOriginRequest(request: Request): boolean {
  if (SAFE_METHODS.has(request.method)) return true;
  const origin = request.headers.get("Origin");
  if (origin) return origin === new URL(request.url).origin;
  return request.headers.get("Sec-Fetch-Site") === "same-origin";
}

/** Resolves the session once for every API route (see requireUser). */
export const onRequest: PagesFunction<Env> = async (context) => {
  let res: Response;
  let setCookie: string | undefined;
  if (!isSameOriginRequest(context.request)) {
    res = json({ error: "Cross-site request rejected", code: "cross_site" }, 403);
  } else if (isClosed(context.env) && new URL(context.request.url).pathname !== "/api/env") {
    // Before any database access: a restored database may not be reconciled yet.
    res = json(
      { error: "Cloud saving is closed for maintenance. Your changes stay in this browser.", code: "maintenance" },
      503,
      { "Retry-After": "300" },
    );
  } else {
    try {
      const session = await resolveSession(context.request, context.env);
      context.data.user = session.user;
      setCookie = session.setCookie;
      res = await context.next();
    } catch (err) {
      res = handleError(err);
    }
  }
  const out = new Response(res.body, res);
  for (const [k, v] of Object.entries(API_HEADERS)) out.headers.set(k, v);
  out.headers.set("Cache-Control", "no-store");
  if (setCookie && !out.headers.getSetCookie().some((c) => c.startsWith("__Host-gmm_session="))) {
    out.headers.append("Set-Cookie", setCookie);
  }
  return out;
};
