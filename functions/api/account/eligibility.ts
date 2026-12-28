import type { Env } from "../../types";
import { requireUser } from "../../_shared/auth";
import {
  answersAreEligible,
  eligibilityPolicy,
  ineligibleResponse,
  policyKey,
} from "../../_shared/eligibility";
import { handleError, json } from "../../_shared/http";
import { limitRequests } from "../../_shared/limits";

/**
 * Eligibility confirmation for an account that already exists. The request
 * location is not checked, so a resident who is travelling keeps their account.
 */
export const onRequestPost: PagesFunction<Env> = async (context) => {
  try {
    const { env, request } = context;
    const user = requireUser(context);
    await limitRequests(env, "membership", user.id);
    if (!(await answersAreEligible(request, env))) return ineligibleResponse();
    await env.DB.prepare(
      `UPDATE users SET eligibility_policy = ?, eligibility_confirmed_at = ? WHERE id = ?`,
    )
      .bind(policyKey(eligibilityPolicy(env)), new Date().toISOString(), user.id)
      .run();
    return json({ ok: true });
  } catch (err) {
    return handleError(err);
  }
};
