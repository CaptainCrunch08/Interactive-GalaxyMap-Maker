import type { Env } from "../types";
import { ApiError } from "./http";

const MiB = 1024 * 1024;

/**
 * Fixed limits from the 2026-12 size survey: p95 campaign 3.5 MB, largest
 * ordinary campaign 5 MB, at most 3 campaigns per owner. Larger legacy
 * campaigns get an operator-set `maps.size_limit_bytes` allowance.
 */
export const MAX_CAMPAIGN_BYTES = 8 * MiB;
export const MAX_CAMPAIGN_ALLOWANCE_BYTES = 32 * MiB;
export const MAX_MAPS_PER_USER = 25;
export const MAX_ACCOUNT_BYTES = 100 * MiB;

/** Invite links expire after one of these periods (days); default 7. */
export const INVITE_EXPIRY_DAYS = [1, 7, 30] as const;
export const DEFAULT_INVITE_EXPIRY_DAYS = 7;

/**
 * Per-account (or per hashed IP for `invitePeek`) request budgets. Each check
 * costs one D1 write, so reads that run on every poll are not limited here.
 */
export const RATE_LIMITS = {
  mapCreate: { limit: 30, windowSeconds: 3600 },
  mapSave: { limit: 120, windowSeconds: 60 },
  mapAction: { limit: 120, windowSeconds: 60 },
  inviteCreate: { limit: 30, windowSeconds: 3600 },
  invitePeek: { limit: 30, windowSeconds: 60 },
  join: { limit: 20, windowSeconds: 3600 },
  membership: { limit: 60, windowSeconds: 3600 },
} as const;

export type RateLimitName = keyof typeof RATE_LIMITS;

export function limitRequests(env: Env, name: RateLimitName, subject: string): Promise<void> {
  const { limit, windowSeconds } = RATE_LIMITS[name];
  return rateLimit(env, `${name}:${subject}`, limit, windowSeconds);
}

/** Room for the request envelope around the campaign JSON. */
const ENVELOPE_BYTES = 64 * 1024;

export function campaignLimitFor(row?: { size_limit_bytes?: number | null }): number {
  const allowance = row?.size_limit_bytes;
  if (typeof allowance === "number" && allowance > MAX_CAMPAIGN_BYTES) {
    return Math.min(allowance, MAX_CAMPAIGN_ALLOWANCE_BYTES);
  }
  return MAX_CAMPAIGN_BYTES;
}

export function requestLimitFor(campaignLimit: number): number {
  return campaignLimit + ENVELOPE_BYTES;
}

export function assertCampaignSize(bytes: number, limit: number): void {
  if (bytes > limit) {
    throw new ApiError("This galaxy is too large to save to the cloud", 413, {
      code: "campaign_too_large",
      maxBytes: limit,
    });
  }
}

/**
 * Enforce the owner's campaign count and total size. `replacingMapId` is the
 * campaign being overwritten (its current size is not counted twice).
 */
export async function assertOwnerQuota(
  env: Env,
  ownerId: string,
  args: { newBytes: number; replacingMapId?: string },
): Promise<void> {
  const usage = await env.DB.prepare(
    `SELECT COUNT(*) AS maps,
            COALESCE(SUM(CASE WHEN id = ?2 THEN 0 ELSE size_bytes END), 0) AS bytes
     FROM maps WHERE owner_user_id = ?1`,
  )
    .bind(ownerId, args.replacingMapId ?? "")
    .first<{ maps: number; bytes: number }>();
  if (!args.replacingMapId && (usage?.maps ?? 0) >= MAX_MAPS_PER_USER) {
    throw new ApiError(`Accounts can hold up to ${MAX_MAPS_PER_USER} galaxies`, 403, {
      code: "map_limit",
    });
  }
  if ((usage?.bytes ?? 0) + args.newBytes > MAX_ACCOUNT_BYTES) {
    throw new ApiError("The owner's cloud storage is full", 413, {
      code: "account_storage_full",
      maxBytes: MAX_ACCOUNT_BYTES,
    });
  }
}

/** Key material for unauthenticated callers; hashed so raw IPs are never stored. */
export async function clientKey(request: Request): Promise<string> {
  const ip = request.headers.get("CF-Connecting-IP") ?? "unknown";
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(ip));
  return [...new Uint8Array(digest).slice(0, 12)]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

/** Fixed-window limiter backed by D1. Throws 429 when `limit` is exceeded. */
export async function rateLimit(
  env: Env,
  key: string,
  limit: number,
  windowSeconds: number,
  now = Date.now(),
): Promise<void> {
  const windowStart = Math.floor(now / 1000 / windowSeconds) * windowSeconds;
  const row = await env.DB.prepare(
    `INSERT INTO rate_limits (key, window_start, count) VALUES (?1, ?2, 1)
     ON CONFLICT(key) DO UPDATE SET
       count = CASE WHEN rate_limits.window_start = excluded.window_start
                    THEN rate_limits.count + 1 ELSE 1 END,
       window_start = excluded.window_start
     RETURNING count`,
  )
    .bind(key, windowStart)
    .first<{ count: number }>();
  if ((row?.count ?? 0) > limit) {
    const retryAfter = Math.max(1, windowStart + windowSeconds - Math.floor(now / 1000));
    throw new ApiError("Too many requests. Try again shortly.", 429, {
      code: "rate_limited",
      retryAfter,
    });
  }
}

/** Drop counters from windows that ended more than a day ago. */
export async function purgeRateLimits(env: Env, now = Date.now()): Promise<void> {
  await env.DB.prepare(`DELETE FROM rate_limits WHERE window_start < ?`)
    .bind(Math.floor(now / 1000) - 86_400)
    .run();
}
