import type { Env } from "../types";
import { confirmationCovers, eligibilityPolicy } from "./eligibility";
import { ApiError } from "./http";
import { CURRENT_TERMS_VERSION } from "./terms";

/**
 * Cloud writes need a current eligibility confirmation and the current terms.
 * Reading, exporting, transferring, leaving, and deleting do not call this, so
 * an account that cannot confirm can still take its data and go.
 */
export async function requireCloudWriteAccess(env: Env, userId: string): Promise<void> {
  const row = await env.DB.prepare(
    `SELECT terms_version, eligibility_policy FROM users WHERE id = ?`,
  )
    .bind(userId)
    .first<{ terms_version: string | null; eligibility_policy: string | null }>();
  if (!confirmationCovers(row?.eligibility_policy, eligibilityPolicy(env))) {
    throw new ApiError("Confirm your eligibility to use cloud saves", 403, {
      code: "eligibility_required",
    });
  }
  if (row?.terms_version !== CURRENT_TERMS_VERSION) {
    throw new ApiError("Accept the current terms to use cloud saves", 403, { code: "terms_required" });
  }
}
