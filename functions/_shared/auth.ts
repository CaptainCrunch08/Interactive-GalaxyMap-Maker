import { createRemoteJWKSet, jwtVerify } from "jose";
import type { Env } from "../types";

export class AuthError extends Error {
  status: number;
  constructor(message: string, status = 401) {
    super(message);
    this.status = status;
  }
}

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/** Normalize a raw guest UUID into the email-shaped identity used in DB/ACL. */
export function guestIdentityFromRaw(raw: string): string | null {
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed) return null;
  // Already normalized.
  const guestMatch = trimmed.match(/^g_([0-9a-f-]{36})@guest\.local$/);
  if (guestMatch?.[1] && UUID_RE.test(guestMatch[1])) {
    return `g_${guestMatch[1]}@guest.local`;
  }
  if (UUID_RE.test(trimmed)) {
    return `g_${trimmed}@guest.local`;
  }
  return null;
}

export function isGuestIdentity(id: string): boolean {
  return /^g_[0-9a-f-]{36}@guest\.local$/i.test(id);
}

function readAccessToken(request: Request): string | null {
  const header = request.headers.get("Cf-Access-Jwt-Assertion");
  if (header) return header;

  const cookie = request.headers.get("Cookie") ?? "";
  const match = cookie.match(/(?:^|;\s*)CF_Authorization=([^;]+)/);
  if (match?.[1]) return decodeURIComponent(match[1]);

  // Local Pages/Vite proxy: allow explicit bearer for testing.
  const auth = request.headers.get("Authorization");
  if (auth?.startsWith("Bearer ")) return auth.slice(7);

  return null;
}

function readGuestHeader(request: Request): string | null {
  const header = request.headers.get("X-Guest-Id");
  if (header) return guestIdentityFromRaw(header);
  const auth = request.headers.get("Authorization");
  if (auth?.toLowerCase().startsWith("guest ")) {
    return guestIdentityFromRaw(auth.slice(6));
  }
  return null;
}

/**
 * Resolve the caller's identity string (email or guest id).
 * Order: Access JWT (when configured) → X-Guest-Id → X-Dev-Email / DEV_AUTH_EMAIL.
 */
export async function requireUserEmail(
  request: Request,
  env: Env,
): Promise<string> {
  const team = env.CF_ACCESS_TEAM_DOMAIN?.trim();
  const aud = env.CF_ACCESS_AUD?.trim();

  if (team && aud) {
    const token = readAccessToken(request);
    if (token) {
      const JWKS = createRemoteJWKSet(
        new URL(`https://${team}/cdn-cgi/access/certs`),
      );
      try {
        const { payload } = await jwtVerify(token, JWKS, {
          issuer: `https://${team}`,
          audience: aud,
        });
        const email =
          typeof payload.email === "string" ? payload.email : null;
        if (!email) throw new AuthError("Access token missing email claim");
        return email.toLowerCase();
      } catch (err) {
        if (err instanceof AuthError) throw err;
        throw new AuthError("Invalid Access token");
      }
    }
    // Access configured but no JWT — allow guest share-link clients.
    const guest = readGuestHeader(request);
    if (guest) return guest;
    throw new AuthError("Missing Access token");
  }

  const guest = readGuestHeader(request);
  if (guest) return guest;

  const devHeader = request.headers.get("X-Dev-Email")?.trim();
  const email = (devHeader || env.DEV_AUTH_EMAIL || "").trim().toLowerCase();
  if (!email || !email.includes("@")) {
    throw new AuthError(
      "Auth not configured. Send X-Guest-Id, or set CF_ACCESS_TEAM_DOMAIN + CF_ACCESS_AUD, or DEV_AUTH_EMAIL for local use.",
      401,
    );
  }
  return email;
}
