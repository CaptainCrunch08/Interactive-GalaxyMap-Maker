import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ELIGIBILITY_COOKIE,
  ELIGIBILITY_HOLD_COOKIE,
  confirmationCovers,
  eligibilityPolicy,
} from "../functions/_shared/eligibility";
import { CURRENT_TERMS_VERSION } from "../functions/_shared/terms";
import * as accountDelete from "../functions/api/account/delete";
import * as accountEligibility from "../functions/api/account/eligibility";
import * as accountExport from "../functions/api/account/export";
import * as deletionPreview from "../functions/api/account/deletion-preview";
import * as eligibility from "../functions/api/auth/eligibility";
import * as google from "../functions/api/auth/google";
import * as start from "../functions/api/auth/start";
import * as me from "../functions/api/me";
import * as mapById from "../functions/api/maps/[id]";
import * as members from "../functions/api/maps/[id]/members";
import * as transfer from "../functions/api/maps/[id]/transfer";
import type { Env } from "../functions/types";
import { COUNTRY_CODES, countryOptions } from "../src/lib/countries";
import { call, createMap, grant, inviteToken, joinWith, setup, signedIn } from "./apiHarness";
import type { FakeD1 } from "./cloudflareFakes";
import { testSigner, type TestSigner } from "./testGoogle";

const env = (vars: Partial<Env>) => vars as Env;
const cookieIn = (res: Response, name: string) =>
  res.headers
    .getSetCookie()
    .find((c) => c.startsWith(`${name}=`) && !c.startsWith(`${name}=;`))
    ?.split(";")[0];

describe("eligibility policy", () => {
  it("defaults to 18 and US, and falls back to that on malformed values", () => {
    const fallback = { minAge: 18, countries: ["US"] };
    expect(eligibilityPolicy(env({}))).toEqual(fallback);
    for (const ELIGIBILITY_MIN_AGE of ["", "0", "5", "abc", "18.5", "-18", "999"]) {
      expect(eligibilityPolicy(env({ ELIGIBILITY_MIN_AGE }))).toEqual(fallback);
    }
    for (const ELIGIBLE_COUNTRIES of ["", "*", "USA", "US,", "US,ZZ"]) {
      expect(eligibilityPolicy(env({ ELIGIBLE_COUNTRIES }))).toEqual(fallback);
    }
  });

  it("reads a configured age and country list", () => {
    expect(eligibilityPolicy(env({ ELIGIBILITY_MIN_AGE: "21", ELIGIBLE_COUNTRIES: "us, ca,US" }))).toEqual({
      minAge: 21,
      countries: ["CA", "US"],
    });
  });

  it("keeps a confirmation when the policy widens and asks again when it narrows", () => {
    expect(confirmationCovers("18:US", { minAge: 18, countries: ["CA", "US"] })).toBe(true);
    expect(confirmationCovers("18:US", { minAge: 16, countries: ["US"] })).toBe(true);
    expect(confirmationCovers("18:US", { minAge: 21, countries: ["US"] })).toBe(false);
    expect(confirmationCovers("18:CA,US", { minAge: 18, countries: ["US"] })).toBe(false);
    for (const stored of [null, undefined, "", "yes", "18:"]) {
      expect(confirmationCovers(stored, { minAge: 18, countries: ["US"] })).toBe(false);
    }
  });

  it("lists each country once, alphabetically, with a readable name", () => {
    expect(new Set(COUNTRY_CODES).size).toBe(COUNTRY_CODES.length);
    const options = countryOptions();
    expect(options.every((o) => o.name !== o.code)).toBe(true);
    expect(options[0]!.name).toBe("Afghanistan");
    expect(options.find((o) => o.code === "US")!.name).toBe("United States");
  });
});

describe("registration", () => {
  let signer: TestSigner;
  let ctx: ReturnType<typeof setup>;
  beforeAll(async () => {
    signer = await testSigner();
  });
  beforeEach(() => {
    ctx = setup();
    ctx.db.sqlite.prepare(`INSERT INTO beta_testers VALUES ('player@example.test', '')`).run();
    vi.stubGlobal(
      "fetch",
      async () =>
        new Response(JSON.stringify(signer.jwks), { headers: { "Content-Type": "application/json" } }),
    );
  });
  afterEach(() => vi.unstubAllGlobals());

  const answer = (body: unknown, opts: { cookie?: string; country?: string } = {}) =>
    call(ctx.env, eligibility.onRequestPost, "/api/auth/eligibility", { method: "POST", body, ...opts });

  /** Complete Google sign-in the way a script would, with any extra cookies. */
  async function register(extra: (string | undefined)[] = [], country?: string) {
    const started = await call(ctx.env, start.onRequestPost, "/api/auth/start", { method: "POST" });
    const { nonce } = (await started.json()) as { nonce: string };
    const cookie = [started.headers.getSetCookie()[0]!.split(";")[0], ...extra].filter(Boolean).join("; ");
    return call(ctx.env, google.onRequestPost, "/api/auth/google", {
      method: "POST",
      cookie,
      country,
      body: { credential: await signer.sign({ nonce }) },
    });
  }
  const users = () => ctx.db.rows<Record<string, unknown>>(`SELECT * FROM users`);
  const proofs = () => ctx.db.rows<Record<string, unknown>>(`SELECT * FROM registration_eligibility`);

  it("lets an eligible US adult register and stores only the policy and time", async () => {
    const screened = await answer({ age: 43, country: "US" }, { country: "US" });
    expect(screened.status).toBe(200);
    const set = screened.headers.getSetCookie().find((c) => c.startsWith(ELIGIBILITY_COOKIE))!;
    expect(set).toMatch(/HttpOnly; Secure; SameSite=Strict/);
    const proof = cookieIn(screened, ELIGIBILITY_COOKIE)!;
    expect(JSON.stringify(proofs())).not.toContain(proof.split("=")[1]);

    expect((await register([proof], "US")).status).toBe(200);
    expect(users()).toHaveLength(1);
    expect(users()[0]).toMatchObject({ eligibility_policy: "18:US" });
    expect(users()[0]!.eligibility_confirmed_at).toMatch(/^\d{4}-/);
    expect(Object.keys(users()[0]!).filter((k) => /age|birth|country|address/i.test(k))).toEqual([]);
    expect(proofs()).toHaveLength(0);
  });

  it("accepts the minimum age exactly", async () => {
    expect((await answer({ age: 18, country: "US" })).status).toBe(200);
  });

  it.each([
    ["under the minimum age", { age: 17, country: "US" }],
    ["outside the eligible countries", { age: 43, country: "CA" }],
  ])("refuses someone %s, with the same reply and nothing stored", async (_label, body) => {
    const res = await answer(body);
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({
      error: "A cloud account isn't available based on the answers given.",
      code: "ineligible",
    });
    expect(proofs()).toHaveLength(0);

    const hold = cookieIn(res, ELIGIBILITY_HOLD_COOKIE);
    expect((await register([hold])).status).toBe(403);
    expect(users()).toHaveLength(0);
    expect(ctx.db.rows(`SELECT * FROM sessions`)).toHaveLength(0);
  });

  it.each(["PR", "GU", "VI", "AS", "MP", "UM"])(
    "does not count the US territory %s as the United States",
    async (territory) => {
      expect((await answer({ age: 43, country: territory })).status).toBe(403);
      const located = await answer({ age: 43, country: "US" }, { country: territory });
      expect(await located.json()).toMatchObject({ code: "location_unavailable" });
      expect(proofs()).toHaveLength(0);
    },
  );

  it("holds after an ineligible answer and revokes an earlier proof", async () => {
    const proof = cookieIn(await answer({ age: 43, country: "US" }), ELIGIBILITY_COOKIE);
    const refused = await answer({ age: 12, country: "US" }, { cookie: proof });
    const hold = cookieIn(refused, ELIGIBILITY_HOLD_COOKIE);
    expect(proofs()).toHaveLength(0);
    const retried = await answer({ age: 43, country: "US" }, { cookie: hold });
    expect(await retried.json()).toMatchObject({ code: "ineligible" });
    expect((await register([proof])).status).toBe(403);
    expect(users()).toHaveLength(0);
  });

  it("rejects missing or malformed answers without holding the visitor", async () => {
    for (const body of [
      {},
      { age: "43", country: "US" },
      { age: 17.9, country: "US" },
      { age: 0, country: "US" },
      { age: 500, country: "US" },
      { age: 43 },
      { age: 43, country: "ZZ" },
      { age: 43, country: ["US"] },
      { eligible: true },
    ]) {
      const res = await answer(body);
      expect(res.status).toBe(400);
      expect(res.headers.getSetCookie()).toEqual([]);
    }
  });

  it("refuses a direct Google sign-in that skips the screen, for testers and open registration", async () => {
    const skipped = await register();
    expect(skipped.status).toBe(403);
    expect(await skipped.json()).toMatchObject({ code: "eligibility_required" });
    ctx.env.PUBLIC_REGISTRATION = "true";
    expect((await register()).status).toBe(403);
    expect(users()).toHaveLength(0);
  });

  it("refuses forged, expired, reused, and outdated proofs", async () => {
    expect((await register([`${ELIGIBILITY_COOKIE}=forged`])).status).toBe(403);

    const expired = cookieIn(await answer({ age: 43, country: "US" }), ELIGIBILITY_COOKIE);
    ctx.db.sqlite.exec(`UPDATE registration_eligibility SET expires_at = '2020-01-01T00:00:00.000Z'`);
    expect((await register([expired])).status).toBe(403);

    const outdated = cookieIn(await answer({ age: 18, country: "US" }), ELIGIBILITY_COOKIE);
    ctx.env.ELIGIBILITY_MIN_AGE = "21";
    expect((await register([outdated])).status).toBe(403);
    delete ctx.env.ELIGIBILITY_MIN_AGE;
    expect(users()).toHaveLength(0);

    expect((await register([outdated])).status).toBe(200);
    ctx.db.sqlite.exec(`DELETE FROM users`);
    expect((await register([outdated])).status).toBe(403);
    expect(users()).toHaveLength(0);
  });

  it("still requires an invitation when the screen is passed", async () => {
    ctx.db.sqlite.exec(`DELETE FROM beta_testers`);
    const proof = cookieIn(await answer({ age: 43, country: "US" }), ELIGIBILITY_COOKIE);
    const res = await register([proof]);
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ code: "registration_closed" });
    expect(users()).toHaveLength(0);
  });

  it("uses the Cloudflare country as an extra check on new accounts only", async () => {
    for (const country of ["CA", "T1"]) {
      const res = await answer({ age: 43, country: "US" }, { country });
      expect(res.status).toBe(403);
      expect(await res.json()).toMatchObject({ code: "location_unavailable" });
    }
    const proof = cookieIn(await answer({ age: 43, country: "US" }, { country: "XX" }), ELIGIBILITY_COOKIE);
    expect((await register([proof], "CA")).status).toBe(403);
    expect(users()).toHaveLength(0);

    expect((await register([proof], "US")).status).toBe(200);
    expect((await register([], "CA")).status).toBe(200);
    expect(users()).toHaveLength(1);
  });

  it("does not trust a client-supplied country header", async () => {
    const res = await call(ctx.env, eligibility.onRequestPost, "/api/auth/eligibility", {
      method: "POST",
      body: { age: 43, country: "US" },
      headers: { "CF-IPCountry": "US" },
      country: "CA",
    });
    expect(res.status).toBe(403);
  });

  it("follows a widened policy without code changes", async () => {
    ctx.env.ELIGIBLE_COUNTRIES = "US,CA";
    const proof = cookieIn(await answer({ age: 43, country: "CA" }, { country: "CA" }), ELIGIBILITY_COOKIE);
    expect((await register([proof], "CA")).status).toBe(200);
    expect(users()[0]).toMatchObject({ eligibility_policy: "18:CA,US" });
  });

  it("limits repeated attempts from one address", async () => {
    for (let i = 0; i < 10; i++) await answer({ age: 43, country: "US" });
    expect((await answer({ age: 43, country: "US" })).status).toBe(429);
  });
});

describe("existing accounts", () => {
  const unconfirm = (db: FakeD1, id: string) =>
    db.sqlite
      .prepare(`UPDATE users SET eligibility_policy = NULL, eligibility_confirmed_at = NULL WHERE id = ?`)
      .run(id);

  it("pauses cloud writes until eligibility is confirmed", async () => {
    const { env, db } = setup();
    const cookie = await signedIn(db, env, "u1");
    unconfirm(db, "u1");
    expect(await (await call(env, me.onRequestGet, "/api/me", { cookie })).json()).toMatchObject({
      needsEligibility: true,
      currentTermsVersion: CURRENT_TERMS_VERSION,
    });
    const blocked = await createMap(env, cookie, "m1");
    expect(blocked.status).toBe(403);
    expect(await blocked.json()).toMatchObject({ code: "eligibility_required" });

    const confirmed = await call(env, accountEligibility.onRequestPost, "/api/account/eligibility", {
      method: "POST",
      cookie,
      country: "CA",
      body: { age: 30, country: "US" },
    });
    expect(confirmed.status).toBe(200);
    expect(await (await call(env, me.onRequestGet, "/api/me", { cookie })).json()).toMatchObject({
      needsEligibility: false,
    });
    expect((await createMap(env, cookie, "m1")).ok).toBe(true);
  });

  it("leaves reading, export, transfer, leaving, and deletion open to an ineligible account", async () => {
    const { env, db } = setup();
    const cookie = await signedIn(db, env, "owner");
    const friend = await signedIn(db, env, "friend");
    await createMap(env, cookie, "shared");
    await createMap(env, cookie, "solo");
    await createMap(env, friend, "theirs");
    const friendId = grant(db, "shared", "friend", "player");
    const ownId = grant(db, "theirs", "owner", "player");
    unconfirm(db, "owner");

    const refused = await call(env, accountEligibility.onRequestPost, "/api/account/eligibility", {
      method: "POST",
      cookie,
      body: { age: 15, country: "US" },
    });
    expect(await refused.json()).toMatchObject({ code: "ineligible" });

    const read = await call(env, mapById.onRequestGet, "/api/maps/solo", { cookie, params: { id: "solo" } });
    expect(read.status).toBe(200);
    const exported = await call(env, accountExport.onRequestGet, "/api/account/export", { cookie });
    expect(exported.status).toBe(200);
    expect(await exported.json()).toMatchObject({
      account: { eligibilityPolicy: null, eligibilityConfirmedAt: null },
    });
    const moved = await call(env, transfer.onRequestPost, "/api/maps/shared/transfer", {
      method: "POST",
      cookie,
      params: { id: "shared" },
      body: { playerId: friendId },
    });
    expect(moved.ok).toBe(true);
    const left = await call(env, members.onRequestDelete, `/api/maps/theirs/members?player=${ownId}`, {
      method: "DELETE",
      cookie,
      params: { id: "theirs" },
    });
    expect(left.status).toBe(204);

    const preview = await call(env, deletionPreview.onRequestGet, "/api/account/deletion-preview", { cookie });
    const { campaigns } = (await preview.json()) as { campaigns: { id: string; otherMembers: number }[] };
    const deleted = await call(env, accountDelete.onRequestPost, "/api/account/delete", {
      method: "POST",
      cookie,
      body: {
        confirm: true,
        reviewedCampaigns: campaigns.map(({ id, otherMembers }) => ({ id, otherMembers })),
      },
    });
    expect(deleted.status).toBe(200);
    expect(db.rows(`SELECT id FROM users WHERE id = 'owner'`)).toHaveLength(0);
    expect(db.rows(`SELECT id FROM maps ORDER BY id`)).toEqual([{ id: "shared" }, { id: "theirs" }]);
  });

  it("cannot join a galaxy before confirming, and confirmation needs a session", async () => {
    const { env, db } = setup();
    const owner = await signedIn(db, env, "owner");
    const player = await signedIn(db, env, "player");
    await createMap(env, owner, "m1");
    const token = await inviteToken(env, owner, "m1");
    unconfirm(db, "player");
    expect(await (await joinWith(env, player, token)).json()).toMatchObject({ code: "eligibility_required" });
    const anonymous = await call(env, accountEligibility.onRequestPost, "/api/account/eligibility", {
      method: "POST",
      body: { age: 30, country: "US" },
    });
    expect(anonymous.status).toBe(401);
  });
});
