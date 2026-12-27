import type { Env } from "../../types";
import {
  answersAreEligible,
  assertRegistrationLocation,
  ineligibleResponse,
  issueRegistrationProof,
  revokeRegistrationProof,
} from "../../_shared/eligibility";
import { handleError, json } from "../../_shared/http";
import { clientKey, rateLimit } from "../../_shared/limits";

/** Age and country screen for a new account, answered before Google sign-in. */
export const onRequestPost: PagesFunction<Env> = async (context) => {
  try {
    const { env, request } = context;
    await rateLimit(env, `eligibility:${await clientKey(request)}`, 10, 600);
    if (!(await answersAreEligible(request, env))) {
      await revokeRegistrationProof(request, env);
      return ineligibleResponse();
    }
    assertRegistrationLocation(request, env);
    return json({ ok: true }, 200, { "Set-Cookie": await issueRegistrationProof(env, new Date()) });
  } catch (err) {
    return handleError(err);
  }
};
