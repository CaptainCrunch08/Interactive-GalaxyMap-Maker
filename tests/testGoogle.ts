import { SignJWT, exportJWK, generateKeyPair, type CryptoKey, type JWK } from "jose";

export const CLIENT_ID = "test-client.apps.googleusercontent.com";

export type TestSigner = {
  jwks: { keys: JWK[] };
  sign(claims: Record<string, unknown>, opts?: { expiresIn?: string | number; iat?: number }): Promise<string>;
};

/** A stand-in for Google's signing keys: publishes a JWKS and signs ID tokens. */
export async function testSigner(kid = "test-key"): Promise<TestSigner> {
  const { privateKey, publicKey } = await generateKeyPair("RS256");
  const jwk = { ...(await exportJWK(publicKey)), kid, alg: "RS256", use: "sig" };
  return {
    jwks: { keys: [jwk] },
    sign: (claims, opts) => signWith(privateKey, kid, claims, opts),
  };
}

export function signWith(
  key: CryptoKey,
  kid: string,
  claims: Record<string, unknown>,
  opts: { expiresIn?: string | number; iat?: number } = {},
): Promise<string> {
  const jwt = new SignJWT({
    iss: "https://accounts.google.com",
    aud: CLIENT_ID,
    sub: "google-sub-1",
    email: "player@example.test",
    email_verified: true,
    name: "Player One",
    ...claims,
  })
    .setProtectedHeader({ alg: "RS256", kid, typ: "JWT" })
    .setExpirationTime(opts.expiresIn ?? "1h");
  return (opts.iat === undefined ? jwt.setIssuedAt() : jwt.setIssuedAt(opts.iat)).sign(key);
}
