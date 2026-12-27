import { createRemoteJWKSet, errors as joseErrors, jwtVerify, type JWTVerifyGetKey } from "jose";
import type { Env } from "../types";

export class AuthError extends Error {
  status: number;
  code?: string;
  constructor(message: string, status = 401, code?: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export type SessionUser = {
  id: string;
  email: string;
  displayName: string | null;
};

export const SESSION_COOKIE = "__Host-gmm_session";
export const LOGIN_COOKIE = "__Host-gmm_login";

const DAY_MS = 86_400_000;
export const SESSION_IDLE_MS = 14 * DAY_MS;
export const SESSION_MAX_MS = 30 * DAY_MS;
export const SESSION_ROTATE_MS = DAY_MS;
/** A rotated-out token keeps working briefly for requests already in flight. */
export const ROTATION_GRACE_MS = 60_000;
export const LOGIN_NONCE_SECONDS = 600;

// ---------------------------------------------------------------- helpers

function base64Url(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function randomToken(bytes = 32): string {
  return base64Url(crypto.getRandomValues(new Uint8Array(bytes)));
}

export async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export function readCookie(request: Request, name: string): string | null {
  const header = request.headers.get("Cookie");
  if (!header) return null;
  for (const part of header.split(";")) {
    const eq = part.indexOf("=");
    if (eq !== -1 && part.slice(0, eq).trim() === name) return part.slice(eq + 1).trim();
  }
  return null;
}

export function cookie(name: string, value: string, maxAgeSeconds: number): string {
  return `${name}=${value}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${maxAgeSeconds}`;
}

export function clearCookie(name: string): string {
  return cookie(name, "", 0);
}

// ------------------------------------------------------- Google ID tokens

const GOOGLE_ISSUERS = ["https://accounts.google.com", "accounts.google.com"];
let googleKeys: JWTVerifyGetKey | null = null;

export type GoogleIdentity = {
  sub: string;
  email: string;
  name: string | null;
};

/**
 * Verify a Google Identity Services ID token: RS256 signature against
 * Google's published keys, issuer, audience, expiry, nonce and verified email.
 */
export async function verifyGoogleIdToken(
  credential: string,
  opts: { clientId: string; nonce: string; keys?: JWTVerifyGetKey; now?: Date },
): Promise<GoogleIdentity> {
  const keys =
    opts.keys ??
    (googleKeys ??= createRemoteJWKSet(new URL("https://www.googleapis.com/oauth2/v3/certs")));
  let payload;
  try {
    ({ payload } = await jwtVerify(credential, keys, {
      issuer: GOOGLE_ISSUERS,
      audience: opts.clientId,
      algorithms: ["RS256"],
      requiredClaims: ["sub", "exp", "iat"],
      clockTolerance: 60,
      currentDate: opts.now,
    }));
  } catch (err) {
    if (err instanceof joseErrors.JOSEError) {
      throw new AuthError("Google sign-in could not be verified", 401, "invalid_token");
    }
    throw err;
  }
  if (typeof payload.nonce !== "string" || !constantTimeEqual(payload.nonce, opts.nonce)) {
    throw new AuthError("Sign-in request expired. Please try again.", 401, "nonce_mismatch");
  }
  if (typeof payload.sub !== "string" || !payload.sub) {
    throw new AuthError("Google sign-in could not be verified", 401, "invalid_token");
  }
  if (payload.email_verified !== true || typeof payload.email !== "string") {
    throw new AuthError("Your Google account email is not verified", 403, "email_unverified");
  }
  return {
    sub: payload.sub,
    email: payload.email.toLowerCase(),
    name: typeof payload.name === "string" ? payload.name.slice(0, 80) : null,
  };
}

// ---------------------------------------------------------------- accounts

/**
 * Find the account linked to this Google `sub`, or create one if registration
 * allows. Accounts are never linked by email. `authorize` runs only for a new
 * account and returns the hash of its eligibility proof, which is consumed in
 * the same transaction that inserts the row.
 */
export async function findOrCreateUser(
  env: Env,
  identity: GoogleIdentity,
  now: Date,
  authorize: () => Promise<string>,
): Promise<string> {
  const at = now.toISOString();
  const existing = await env.DB.prepare(`SELECT id, status FROM users WHERE google_sub = ?`)
    .bind(identity.sub)
    .first<{ id: string; status: string }>();
  if (existing) {
    if (existing.status !== "active") {
      throw new AuthError("This account is disabled", 403, "account_disabled");
    }
    await env.DB.prepare(
      `UPDATE users SET email = ?, display_name = ?, last_login_at = ? WHERE id = ?`,
    )
      .bind(identity.email, identity.name, at, existing.id)
      .run();
    return existing.id;
  }

  if (env.PUBLIC_REGISTRATION !== "true") {
    const tester = await env.DB.prepare(`SELECT 1 AS ok FROM beta_testers WHERE email = ?`)
      .bind(identity.email)
      .first();
    if (!tester) {
      throw new AuthError(
        "Sign-in is limited to approved testers during development.",
        403,
        "registration_closed",
      );
    }
  }

  const proofHash = await authorize();
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO users (id, google_sub, email, display_name, created_at, last_login_at,
                          eligibility_policy, eligibility_confirmed_at)
       SELECT ?1, ?2, ?3, ?4, ?5, ?5, policy, confirmed_at
       FROM registration_eligibility WHERE token_hash = ?6 AND expires_at > ?5
       ON CONFLICT(google_sub) DO NOTHING`,
    ).bind(crypto.randomUUID(), identity.sub, identity.email, identity.name, at, proofHash),
    env.DB.prepare(`DELETE FROM registration_eligibility WHERE token_hash = ?`).bind(proofHash),
  ]);
  const created = await env.DB.prepare(`SELECT id FROM users WHERE google_sub = ?`)
    .bind(identity.sub)
    .first<{ id: string }>();
  if (!created) {
    // Another sign-in used the proof first.
    throw new AuthError("Answer the eligibility questions to create an account.", 403, "eligibility_required");
  }
  return created.id;
}

// ---------------------------------------------------------------- sessions

function sessionExpiry(createdAtMs: number, nowMs: number): number {
  return Math.min(createdAtMs + SESSION_MAX_MS, nowMs + SESSION_IDLE_MS);
}

function sessionCookieFor(token: string, expiresMs: number, nowMs: number): string {
  return cookie(SESSION_COOKIE, token, Math.max(0, Math.floor((expiresMs - nowMs) / 1000)));
}

/** Start a new session; returns the Set-Cookie header value. */
export async function createSession(env: Env, userId: string, now: Date): Promise<string> {
  const token = randomToken();
  const nowMs = now.getTime();
  const expires = sessionExpiry(nowMs, nowMs);
  await env.DB.prepare(
    `INSERT INTO sessions (token_hash, user_id, created_at, refreshed_at, expires_at)
     VALUES (?, ?, ?, ?, ?)`,
  )
    .bind(await sha256Hex(token), userId, now.toISOString(), now.toISOString(), new Date(expires).toISOString())
    .run();
  return sessionCookieFor(token, expires, nowMs);
}

export type ResolvedSession = {
  user: SessionUser | null;
  /** Set-Cookie to attach to the response (rotation or clearing a dead cookie). */
  setCookie?: string;
};

/**
 * Resolve the session cookie. Rotates the token once per SESSION_ROTATE_MS,
 * keeping the old token valid for ROTATION_GRACE_MS.
 */
export async function resolveSession(
  request: Request,
  env: Env,
  now = new Date(),
): Promise<ResolvedSession> {
  const token = readCookie(request, SESSION_COOKIE);
  if (!token) return { user: null };
  const hash = await sha256Hex(token);
  const nowMs = now.getTime();
  const row = await env.DB.prepare(
    `SELECT s.user_id, s.created_at, s.refreshed_at, s.expires_at, u.email, u.display_name
     FROM sessions s JOIN users u ON u.id = s.user_id
     WHERE s.token_hash = ? AND s.expires_at > ? AND u.status = 'active'`,
  )
    .bind(hash, now.toISOString())
    .first<{
      user_id: string;
      created_at: string;
      refreshed_at: string;
      expires_at: string;
      email: string;
      display_name: string | null;
    }>();
  if (!row) return { user: null, setCookie: clearCookie(SESSION_COOKIE) };

  const user = { id: row.user_id, email: row.email, displayName: row.display_name };
  if (nowMs - Date.parse(row.refreshed_at) < SESSION_ROTATE_MS) return { user };

  const next = randomToken();
  const expires = sessionExpiry(Date.parse(row.created_at), nowMs);
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO sessions (token_hash, user_id, created_at, refreshed_at, expires_at)
       VALUES (?, ?, ?, ?, ?)`,
    ).bind(await sha256Hex(next), row.user_id, row.created_at, now.toISOString(), new Date(expires).toISOString()),
    env.DB.prepare(
      `UPDATE sessions SET expires_at = MIN(expires_at, ?), refreshed_at = ? WHERE token_hash = ?`,
    ).bind(new Date(nowMs + ROTATION_GRACE_MS).toISOString(), now.toISOString(), hash),
  ]);
  return { user, setCookie: sessionCookieFor(next, expires, nowMs) };
}

export async function endSession(
  env: Env,
  request: Request,
  scope: "this" | "all",
  userId: string,
): Promise<void> {
  if (scope === "all") {
    await env.DB.prepare(`DELETE FROM sessions WHERE user_id = ?`).bind(userId).run();
    return;
  }
  const token = readCookie(request, SESSION_COOKIE);
  if (!token) return;
  await env.DB.prepare(`DELETE FROM sessions WHERE token_hash = ? AND user_id = ?`)
    .bind(await sha256Hex(token), userId)
    .run();
}

export async function purgeExpiredSessions(env: Env, now = new Date()): Promise<void> {
  await env.DB.prepare(
    `DELETE FROM sessions WHERE rowid IN
       (SELECT rowid FROM sessions WHERE expires_at <= ? LIMIT 500)`,
  )
    .bind(now.toISOString())
    .run();
}

/**
 * The signed-in user for this request, resolved once by the API middleware.
 * When the client names the account it expects (X-Account-Id), a different
 * session means the browser switched accounts; refuse rather than mix data.
 */
export function requireUser(context: {
  request: Request;
  data: Record<string, unknown>;
}): SessionUser {
  const user = context.data.user as SessionUser | null | undefined;
  if (!user) throw new AuthError("Sign in to use cloud saves", 401, "signed_out");
  const expected = context.request.headers.get("X-Account-Id");
  if (expected && expected !== user.id) {
    throw new AuthError("You signed in with a different account in another tab", 409, "account_changed");
  }
  return user;
}
