import type { Env } from "../../types";
import { requireUser } from "../../_shared/auth";
import { ApiError, handleError, json, readJson } from "../../_shared/http";
import { limitRequests } from "../../_shared/limits";
import { CURRENT_TERMS_VERSION } from "../../_shared/terms";

type Body = { version?: unknown };

export const onRequestPost: PagesFunction<Env> = async (context) => {
  try {
    const user = requireUser(context);
    await limitRequests(context.env, "membership", user.id);
    const body = await readJson<Body>(context.request);
    if (body.version !== CURRENT_TERMS_VERSION) {
      throw new ApiError("Accept the current terms to continue", 400, { code: "terms_version" });
    }
    const now = new Date().toISOString();
    await context.env.DB.prepare(
      `UPDATE users SET terms_version = ?, terms_accepted_at = ? WHERE id = ?`,
    )
      .bind(CURRENT_TERMS_VERSION, now, user.id)
      .run();
    return json({ termsVersion: CURRENT_TERMS_VERSION, termsAcceptedAt: now });
  } catch (err) {
    return handleError(err);
  }
};
