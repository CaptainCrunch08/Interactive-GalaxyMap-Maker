import type { Env } from "../types";
import { isGuestIdentity, requireUserEmail } from "../_shared/auth";
import { handleError, json } from "../_shared/http";

export const onRequestGet: PagesFunction<Env> = async (context) => {
  try {
    const email = await requireUserEmail(context.request, context.env);
    const displayNameHeader = context.request.headers
      .get("X-Guest-Display-Name")
      ?.trim()
      .slice(0, 48);
    return json({
      email,
      id: email,
      kind: isGuestIdentity(email) ? "guest" : "access",
      displayName: displayNameHeader || null,
    });
  } catch (err) {
    return handleError(err);
  }
};
