import { createLocalJWKSet, generateKeyPair } from "jose";
import { describe, expect, it } from "vitest";
import {
  ROTATION_GRACE_MS,
  SESSION_COOKIE,
  SESSION_IDLE_MS,
  SESSION_MAX_MS,
  SESSION_ROTATE_MS,
  createSession,
  endSession,
  findOrCreateUser,
  purgeExpiredSessions,
  requireUser,
  resolveSession,
  verifyGoogleIdToken,
} from "../functions/_shared/auth";
import { authorizeRegistration, issueRegistrationProof } from "../functions/_shared/eligibility";
import type { Env } from "../functions/types";
import { addUser, fakeEnv } from "./cloudflareFakes";
import { CLIENT_ID, signWith, testSigner } from "./testGoogle";

const NONCE = "nonce-123";
const T0 = new Date("2026-12-20T00:00:00Z");
const at = (ms: number) => new Date(T0.getTime() + ms);

describe("verifyGoogleIdToken", async () => {
  const signer = await testSigner();
  const keys = createLocalJWKSet(signer.jwks);
  const verify = (token: string, nonce = NONCE) =>
    verifyGoogleIdToken(token, { clientId: CLIENT_ID, nonce, keys });

  it("accepts a valid token and returns sub, lowercased email and name", async () => {
    const token = await signer.sign({ nonce: NONCE, email: "Player@Example.TEST" });
    await expect(verify(token)).resolves.toEqual({
      sub: "google-sub-1",
      email: "player@example.test",
      name: "Player One",
    });
  });

  it("accepts the issuer without the https scheme", async () => {
    const token = await signer.sign({ nonce: NONCE, iss: "accounts.google.com" });
    await expect(verify(token)).resolves.toMatchObject({ sub: "google-sub-1" });
  });

  it.each([
    ["wrong audience", { aud: "someone-else.apps.googleusercontent.com" }],
    ["wrong issuer", { iss: "https://evil.example" }],
    ["missing sub", { sub: undefined }],
  ])("rejects a token with %s", async (_label, claims) => {
    const token = await signer.sign({ nonce: NONCE, ...claims });
    await expect(verify(token)).rejects.toMatchObject({ status: 401, code: "invalid_token" });
  });

  it("rejects an expired token", async () => {
    const past = Math.floor(Date.now() / 1000) - 7200;
    const token = await signer.sign({ nonce: NONCE }, { iat: past, expiresIn: past + 3600 });
    await expect(verify(token)).rejects.toMatchObject({ status: 401, code: "invalid_token" });
  });

  it("rejects a token signed by a different key with the same key id", async () => {
    const { privateKey } = await generateKeyPair("RS256");
    const forged = await signWith(privateKey, "test-key", { nonce: NONCE });
    await expect(verify(forged)).rejects.toMatchObject({ status: 401, code: "invalid_token" });
  });

  it("rejects an unsigned token", async () => {
    const [, payload] = (await signer.sign({ nonce: NONCE })).split(".");
    const header = Buffer.from(JSON.stringify({ alg: "none", kid: "test-key" })).toString("base64url");
    await expect(verify(`${header}.${payload}.`)).rejects.toMatchObject({ status: 401 });
  });

  it("rejects a missing or mismatched nonce", async () => {
    await expect(verify(await signer.sign({}))).rejects.toMatchObject({ code: "nonce_mismatch" });
    await expect(verify(await signer.sign({ nonce: "other" }))).rejects.toMatchObject({
      code: "nonce_mismatch",
    });
  });

  it("rejects an unverified email", async () => {
    const token = await signer.sign({ nonce: NONCE, email_verified: false });
    await expect(verify(token)).rejects.toMatchObject({ status: 403, code: "email_unverified" });
  });
});

describe("findOrCreateUser", () => {
  const identity = { sub: "sub-a", email: "a@example.test", name: "A" };
  /** Authorize as a browser that has just passed the eligibility screen. */
  const passed = (env: Env) => async () => {
    const Cookie = (await issueRegistrationProof(env, T0)).split(";")[0]!;
    return authorizeRegistration(new Request("https://gmm.test", { headers: { Cookie } }), env, T0);
  };

  it("refuses new accounts unless the email is an approved tester", async () => {
    const { env, db } = fakeEnv();
    await expect(findOrCreateUser(env, identity, T0, passed(env))).rejects.toMatchObject({
      status: 403,
      code: "registration_closed",
    });
    expect(db.rows(`SELECT * FROM users`)).toHaveLength(0);
  });

  it("creates one account per Google sub and reuses it on later sign-ins", async () => {
    const { env, db } = fakeEnv();
    db.sqlite.prepare(`INSERT INTO beta_testers VALUES ('a@example.test', ?)`).run(T0.toISOString());
    const [first, second] = await Promise.all([
      findOrCreateUser(env, identity, T0, passed(env)),
      findOrCreateUser(env, identity, T0, passed(env)),
    ]);
    expect(first).toBe(second);
    const renamed = await findOrCreateUser(env, { ...identity, email: "new@example.test" }, at(1), passed(env));
    expect(renamed).toBe(first);
    expect(db.rows(`SELECT email FROM users`)).toEqual([{ email: "new@example.test" }]);
  });

  it("never links accounts by email: a different sub with the same email is a different account", async () => {
    const { env } = fakeEnv(undefined, undefined, { PUBLIC_REGISTRATION: "true" });
    const a = await findOrCreateUser(env, identity, T0, passed(env));
    const b = await findOrCreateUser(env, { ...identity, sub: "sub-b" }, T0, passed(env));
    expect(a).not.toBe(b);
  });

  it("an existing account keeps working after its tester entry is removed", async () => {
    const { env, db } = fakeEnv();
    db.sqlite.prepare(`INSERT INTO beta_testers VALUES ('a@example.test', ?)`).run(T0.toISOString());
    const id = await findOrCreateUser(env, identity, T0, passed(env));
    db.sqlite.prepare(`DELETE FROM beta_testers`).run();
    await expect(findOrCreateUser(env, identity, T0, passed(env))).resolves.toBe(id);
  });

  it("refuses a disabled account", async () => {
    const { env, db } = fakeEnv();
    addUser(db, "u1");
    db.sqlite.prepare(`UPDATE users SET status = 'disabled'`).run();
    await expect(
      findOrCreateUser(env, { sub: "sub-u1", email: "u1@example.test", name: null }, T0, passed(env)),
    ).rejects.toMatchObject({ status: 403, code: "account_disabled" });
  });
});

function cookieHeader(setCookie: string): string {
  return setCookie.split(";")[0]!;
}

function requestWith(setCookie: string | null): Request {
  return new Request("https://gmm.test/api/me", {
    headers: setCookie ? { Cookie: cookieHeader(setCookie) } : {},
  });
}

describe("sessions", () => {
  it("stores only a hash of the token and sets a secure host-only cookie", async () => {
    const { env, db } = fakeEnv();
    addUser(db, "u1");
    const set = await createSession(env, "u1", T0);
    expect(set).toMatch(new RegExp(`^${SESSION_COOKIE}=[A-Za-z0-9_-]{43}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=\\d+$`));
    const token = cookieHeader(set).split("=")[1]!;
    const stored = db.rows<{ token_hash: string }>(`SELECT token_hash FROM sessions`);
    expect(stored).toHaveLength(1);
    expect(stored[0]!.token_hash).not.toContain(token);
  });

  it("resolves a valid session and rejects unknown or missing cookies", async () => {
    const { env, db } = fakeEnv();
    addUser(db, "u1");
    const set = await createSession(env, "u1", T0);
    await expect(resolveSession(requestWith(set), env, at(1000))).resolves.toEqual({
      user: { id: "u1", email: "u1@example.test", displayName: null },
    });
    const bogus = await resolveSession(
      requestWith(`${SESSION_COOKIE}=not-a-real-token`),
      env,
      at(1000),
    );
    expect(bogus.user).toBeNull();
    expect(bogus.setCookie).toContain("Max-Age=0");
    await expect(resolveSession(requestWith(null), env, T0)).resolves.toEqual({ user: null });
  });

  it("expires after the idle timeout", async () => {
    const { env, db } = fakeEnv();
    addUser(db, "u1");
    const set = await createSession(env, "u1", T0);
    expect((await resolveSession(requestWith(set), env, at(SESSION_IDLE_MS + 1))).user).toBeNull();
  });

  it("rotates daily, honours the grace period, and stops at the absolute limit", async () => {
    const { env, db } = fakeEnv();
    addUser(db, "u1");
    let set = await createSession(env, "u1", T0);
    const first = set;

    const rotated = await resolveSession(requestWith(set), env, at(SESSION_ROTATE_MS + 1));
    expect(rotated.user?.id).toBe("u1");
    expect(rotated.setCookie).toBeDefined();
    set = rotated.setCookie!;

    // The old token works briefly without rotating again, then stops.
    const inFlight = await resolveSession(requestWith(first), env, at(SESSION_ROTATE_MS + 1000));
    expect(inFlight).toEqual({ user: expect.objectContaining({ id: "u1" }) });
    const late = SESSION_ROTATE_MS + ROTATION_GRACE_MS + 2;
    expect((await resolveSession(requestWith(first), env, at(late))).user).toBeNull();
    expect((await resolveSession(requestWith(set), env, at(late))).user?.id).toBe("u1");

    // Keep using it daily: rotation never extends past the absolute lifetime.
    for (let day = 2; day * SESSION_ROTATE_MS < SESSION_MAX_MS; day++) {
      const r = await resolveSession(requestWith(set), env, at(day * SESSION_ROTATE_MS + 1));
      expect(r.user?.id).toBe("u1");
      if (r.setCookie) set = r.setCookie;
    }
    expect((await resolveSession(requestWith(set), env, at(SESSION_MAX_MS + 1))).user).toBeNull();
  });

  it("stops working when the account is disabled", async () => {
    const { env, db } = fakeEnv();
    addUser(db, "u1");
    const set = await createSession(env, "u1", T0);
    db.sqlite.prepare(`UPDATE users SET status = 'disabled'`).run();
    expect((await resolveSession(requestWith(set), env, at(1))).user).toBeNull();
  });

  it("signs out this session or every session", async () => {
    const { env, db } = fakeEnv();
    addUser(db, "u1");
    addUser(db, "u2");
    const a = await createSession(env, "u1", T0);
    const b = await createSession(env, "u1", T0);
    const other = await createSession(env, "u2", T0);

    await endSession(env, requestWith(a), "this", "u1");
    expect((await resolveSession(requestWith(a), env, at(1))).user).toBeNull();
    expect((await resolveSession(requestWith(b), env, at(1))).user?.id).toBe("u1");

    await endSession(env, requestWith(b), "all", "u1");
    expect((await resolveSession(requestWith(b), env, at(1))).user).toBeNull();
    expect((await resolveSession(requestWith(other), env, at(1))).user?.id).toBe("u2");
  });

  it("purges expired sessions", async () => {
    const { env, db } = fakeEnv();
    addUser(db, "u1");
    await createSession(env, "u1", T0);
    await createSession(env, "u1", at(SESSION_IDLE_MS));
    await purgeExpiredSessions(env, at(SESSION_IDLE_MS + 1));
    expect(db.rows(`SELECT * FROM sessions`)).toHaveLength(1);
  });
});

describe("requireUser", () => {
  const user = { id: "u1", email: "u1@example.test", displayName: null };
  const ctx = (headers: Record<string, string>, u: unknown) => ({
    request: new Request("https://gmm.test/api/maps", { headers }),
    data: { user: u },
  });

  it("requires a session", () => {
    expect(() => requireUser(ctx({}, null))).toThrow(expect.objectContaining({ status: 401 }));
  });

  it("refuses when the page expects a different account", () => {
    expect(() => requireUser(ctx({ "X-Account-Id": "u2" }, user))).toThrow(
      expect.objectContaining({ status: 409, code: "account_changed" }),
    );
    expect(requireUser(ctx({ "X-Account-Id": "u1" }, user))).toBe(user);
  });
});
