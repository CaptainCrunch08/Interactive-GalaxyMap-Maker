import type { Env } from "../types";
import { json } from "../_shared/http";
import { isClosed } from "../_shared/maintenance";

/** Non-sensitive deployment marker. Does not name databases or buckets. */
export const onRequestGet: PagesFunction<Env> = async (context) => {
  const environment = context.env.GMM_DEPLOYMENT === "production" ? "production" : "staging";
  return json({ environment, maintenance: isClosed(context.env) });
};
