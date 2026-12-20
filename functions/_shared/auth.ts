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

/**
 * Resolve the caller's verified identity.
 *
 * Fails closed: no verified sign-in method is deployed yet, so every
 * authenticated endpoint refuses. Never trust client-supplied identity headers.
 */
export async function requireUserEmail(
  _request: Request,
  _env: Env,
): Promise<string> {
  throw new AuthError(
    "Cloud saves are temporarily unavailable",
    503,
    "api_unavailable",
  );
}
