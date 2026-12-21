import type { Env } from "../types";
import { ApiError } from "./http";

/** Bump this when the published terms change in a way that needs a new acceptance. */
export const CURRENT_TERMS_VERSION = "2026-12-21";

export const RECENT_AUTH_MS = 15 * 60 * 1000;

export async function requireAcceptedTerms(env: Env, userId: string): Promise<void> {
  const row = await env.DB.prepare(`SELECT terms_version FROM users WHERE id = ?`)
    .bind(userId)
    .first<{ terms_version: string | null }>();
  if (row?.terms_version !== CURRENT_TERMS_VERSION) {
    throw new ApiError("Accept the current terms to use cloud saves", 403, { code: "terms_required" });
  }
}
