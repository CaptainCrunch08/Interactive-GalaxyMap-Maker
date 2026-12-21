import { ApiError } from "./http";

/**
 * Best-effort per-isolate read budget. Polls stay well below this; a burst of
 * reconnects is allowed. This avoids a D1 write on every campaign poll.
 * Durable edge limits, if needed, belong in Cloudflare for both production hosts.
 */
const WINDOW_MS = 60_000;
const LIMIT = 300;
const buckets = new Map<string, { count: number; resetAt: number }>();

export function limitCampaignReads(userId: string, now = Date.now()): void {
  const current = buckets.get(userId);
  if (!current || now >= current.resetAt) {
    buckets.set(userId, { count: 1, resetAt: now + WINDOW_MS });
    return;
  }
  current.count += 1;
  if (current.count > LIMIT) {
    const retryAfter = Math.max(1, Math.ceil((current.resetAt - now) / 1000));
    throw new ApiError("Too many campaign reads. Try again shortly.", 429, {
      code: "rate_limited",
      retryAfter,
    });
  }
}
