import type { Env } from "../types";
import { requireUser } from "../_shared/auth";
import { confirmationCovers, eligibilityPolicy } from "../_shared/eligibility";
import { handleError, json } from "../_shared/http";
import { CURRENT_TERMS_VERSION } from "../_shared/terms";

export const onRequestGet: PagesFunction<Env> = async (context) => {
  try {
    const user = requireUser(context);
    const row = await context.env.DB.prepare(
      `SELECT terms_version, terms_accepted_at, eligibility_policy FROM users WHERE id = ?`,
    )
      .bind(user.id)
      .first<{
        terms_version: string | null;
        terms_accepted_at: string | null;
        eligibility_policy: string | null;
      }>();
    return json({
      id: user.id,
      email: user.email,
      displayName: user.displayName,
      termsVersion: row?.terms_version ?? null,
      termsAcceptedAt: row?.terms_accepted_at ?? null,
      needsEligibility: !confirmationCovers(row?.eligibility_policy, eligibilityPolicy(context.env)),
      needsTerms: row?.terms_version !== CURRENT_TERMS_VERSION,
      currentTermsVersion: CURRENT_TERMS_VERSION,
    });
  } catch (err) {
    return handleError(err);
  }
};
