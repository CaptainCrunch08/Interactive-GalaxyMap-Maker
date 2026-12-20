import type { Env } from "../types";
import { requireUser } from "../_shared/auth";
import { handleError, json } from "../_shared/http";

export const onRequestGet: PagesFunction<Env> = async (context) => {
  try {
    const user = requireUser(context);
    return json({ id: user.id, email: user.email, displayName: user.displayName });
  } catch (err) {
    return handleError(err);
  }
};
