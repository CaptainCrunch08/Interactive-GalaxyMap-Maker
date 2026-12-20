import type { Env } from "../../types";
import { SESSION_COOKIE, clearCookie, endSession, type SessionUser } from "../../_shared/auth";
import { handleError, noContent, readJson } from "../../_shared/http";

type Body = { everywhere?: boolean };

/** Sign out this browser, or every device when `everywhere` is true. */
export const onRequestPost: PagesFunction<Env> = async (context) => {
  try {
    const user = context.data.user as SessionUser | null | undefined;
    if (user) {
      const body = await readJson<Body>(context.request).catch(() => ({}) as Body);
      await endSession(
        context.env,
        context.request,
        body.everywhere === true ? "all" : "this",
        user.id,
      );
    }
    return noContent({ "Set-Cookie": clearCookie(SESSION_COOKIE) });
  } catch (err) {
    return handleError(err);
  }
};
