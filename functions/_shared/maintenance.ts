import type { Env } from "../types";

/**
 * True while the operator has closed the cloud service, for example during a
 * restore. Anything other than unset or an explicit "off" closes it, so a typo
 * keeps users out rather than letting them in.
 */
export function isClosed(env: Env): boolean {
  return !["", "off", "false", "0"].includes((env.MAINTENANCE ?? "").trim().toLowerCase());
}
