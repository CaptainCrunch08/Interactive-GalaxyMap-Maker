import { COUNTRY_CODES } from "../../src/lib/countries";
import type { Env } from "../types";
import { AuthError, clearCookie, cookie, randomToken, readCookie, sha256Hex } from "./auth";
import { ApiError, json, readJson } from "./http";

/**
 * Self-reported eligibility for cloud accounts. Answers are evaluated here and
 * discarded; they are never stored or logged. This is a declaration by the
 * user, not verification of age or residence.
 */
export type EligibilityPolicy = { minAge: number; countries: string[] };

const DEFAULT_POLICY: EligibilityPolicy = { minAge: 18, countries: ["US"] };

export const ELIGIBILITY_COOKIE = "__Host-gmm_eligibility";
/** Set after an ineligible answer so the form cannot simply be resubmitted. */
export const ELIGIBILITY_HOLD_COOKIE = "__Host-gmm_eligibility_hold";
export const ELIGIBILITY_PROOF_SECONDS = 30 * 60;
export const ELIGIBILITY_HOLD_SECONDS = 24 * 60 * 60;

const INELIGIBLE_MESSAGE = "A cloud account isn't available based on the answers given.";

/**
 * Policy from `ELIGIBILITY_MIN_AGE` and `ELIGIBLE_COUNTRIES`. A missing or
 * malformed value falls back to the default, so a typo cannot open registration.
 */
export function eligibilityPolicy(env: Env): EligibilityPolicy {
  const age = /^\d{2,3}$/.test(env.ELIGIBILITY_MIN_AGE ?? "") ? Number(env.ELIGIBILITY_MIN_AGE) : NaN;
  const minAge = age >= 13 && age <= 120 ? age : DEFAULT_POLICY.minAge;
  const listed = (env.ELIGIBLE_COUNTRIES ?? "").split(",").map((c) => c.trim().toUpperCase());
  const countries = listed.every((c) => COUNTRY_CODES.includes(c))
    ? [...new Set(listed)].sort()
    : DEFAULT_POLICY.countries;
  return { minAge, countries };
}

export function policyKey(policy: EligibilityPolicy): string {
  return `${policy.minAge}:${policy.countries.join(",")}`;
}

/**
 * Whether an earlier confirmation still satisfies the current policy. Lowering
 * the age or adding countries keeps it valid; tightening either asks again.
 */
export function confirmationCovers(stored: string | null | undefined, policy: EligibilityPolicy): boolean {
  const match = /^(\d+):([A-Z,]+)$/.exec(stored ?? "");
  if (!match) return false;
  return (
    Number(match[1]) >= policy.minAge &&
    match[2]!.split(",").every((country) => policy.countries.includes(country))
  );
}

/** Evaluate the submitted answers. Returns false when they do not meet the policy. */
export async function answersAreEligible(request: Request, env: Env): Promise<boolean> {
  const body = await readJson<{ age?: unknown; country?: unknown }>(request);
  const { age, country } = body;
  if (typeof age !== "number" || !Number.isInteger(age) || age < 1 || age > 120) {
    throw new ApiError("Enter your age in whole years", 400, { code: "eligibility_invalid" });
  }
  if (typeof country !== "string" || !COUNTRY_CODES.includes(country)) {
    throw new ApiError("Select your country of residence", 400, { code: "eligibility_invalid" });
  }
  if (readCookie(request, ELIGIBILITY_HOLD_COOKIE)) return false;
  const policy = eligibilityPolicy(env);
  return age >= policy.minAge && policy.countries.includes(country);
}

/** Same reply for every reason, so it does not reveal which answer to change. */
export function ineligibleResponse(): Response {
  const headers = new Headers();
  headers.append("Set-Cookie", cookie(ELIGIBILITY_HOLD_COOKIE, "1", ELIGIBILITY_HOLD_SECONDS));
  headers.append("Set-Cookie", clearCookie(ELIGIBILITY_COOKIE));
  return json({ error: INELIGIBLE_MESSAGE, code: "ineligible" }, 403, headers);
}

/**
 * Additional check for new accounts only, using the country Cloudflare already
 * attaches to each request. It is an estimate from the IP address, so an
 * unknown country is allowed through to the self-reported answer. The value
 * is not stored.
 */
export function assertRegistrationLocation(request: Request, env: Env): void {
  const country = (request as { cf?: { country?: unknown } }).cf?.country;
  if (typeof country !== "string" || !country || country === "XX") return;
  if (eligibilityPolicy(env).countries.includes(country)) return;
  throw new AuthError(
    "New cloud accounts can't be created from your current location. A VPN or travel can cause this.",
    403,
    "location_unavailable",
  );
}

/** Record a passed screen; returns the Set-Cookie value holding the single-use proof. */
export async function issueRegistrationProof(env: Env, now: Date): Promise<string> {
  const token = randomToken();
  await env.DB.prepare(
    `INSERT INTO registration_eligibility (token_hash, policy, confirmed_at, expires_at)
     VALUES (?, ?, ?, ?)`,
  )
    .bind(
      await sha256Hex(token),
      policyKey(eligibilityPolicy(env)),
      now.toISOString(),
      new Date(now.getTime() + ELIGIBILITY_PROOF_SECONDS * 1000).toISOString(),
    )
    .run();
  return cookie(ELIGIBILITY_COOKIE, token, ELIGIBILITY_PROOF_SECONDS);
}

export async function revokeRegistrationProof(request: Request, env: Env): Promise<void> {
  const token = readCookie(request, ELIGIBILITY_COOKIE);
  if (!token) return;
  await env.DB.prepare(`DELETE FROM registration_eligibility WHERE token_hash = ?`)
    .bind(await sha256Hex(token))
    .run();
}

/**
 * Gate for creating an account: a current proof from this browser and an
 * eligible request location. Returns the proof hash for `findOrCreateUser`,
 * which consumes it in the same transaction as the new account.
 */
export async function authorizeRegistration(request: Request, env: Env, now: Date): Promise<string> {
  if (readCookie(request, ELIGIBILITY_HOLD_COOKIE)) {
    throw new AuthError(INELIGIBLE_MESSAGE, 403, "ineligible");
  }
  assertRegistrationLocation(request, env);
  const token = readCookie(request, ELIGIBILITY_COOKIE);
  const hash = token ? await sha256Hex(token) : "";
  const proof = await env.DB.prepare(
    `SELECT policy FROM registration_eligibility WHERE token_hash = ? AND expires_at > ?`,
  )
    .bind(hash, now.toISOString())
    .first<{ policy: string }>();
  if (!confirmationCovers(proof?.policy, eligibilityPolicy(env))) {
    throw new AuthError("Answer the eligibility questions to create an account.", 403, "eligibility_required");
  }
  return hash;
}

export async function purgeExpiredProofs(env: Env, now: Date): Promise<void> {
  await env.DB.prepare(`DELETE FROM registration_eligibility WHERE expires_at <= ?`)
    .bind(now.toISOString())
    .run();
}
