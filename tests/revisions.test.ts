import { describe, expect, it } from "vitest";
import {
  KEEP_REVISIONS,
  RECOVERY_DAYS,
  UPLOAD_GRACE_MS,
  commitRevision,
  createMapWithRevision,
  deleteMapWithRevisions,
  maintainRevisions,
  pruneRevisions,
  readActiveRevision,
  sweepGarbage,
} from "../functions/_shared/revisions";
import { FakeD1, fakeEnv } from "./cloudflareFakes";

const OWNER = "owner@example.test";
const T0 = new Date("2026-12-20T00:00:00Z");
const later = (ms: number) => new Date(T0.getTime() + ms);
const AFTER_GRACE = later(UPLOAD_GRACE_MS + 1);

type Ctx = ReturnType<typeof fakeEnv>;

function activeKey({ db }: Ctx, mapId = "m1"): string {
  return db.rows<{ r2_key: string }>(`SELECT r2_key FROM maps WHERE id = ?`, mapId)[0]!
    .r2_key;
}

function revisionKeys({ db }: Ctx, mapId = "m1"): string[] {
  return db
    .rows<{ r2_key: string }>(
      `SELECT r2_key FROM map_revisions WHERE map_id = ? ORDER BY revision`,
      mapId,
    )
    .map((r) => r.r2_key);
}

function gcKeys({ db }: Ctx): string[] {
  return db.rows<{ r2_key: string }>(`SELECT r2_key FROM r2_gc`).map((r) => r.r2_key);
}

/** Every object referenced by D1 must exist in R2. */
function expectNoDanglingReferences(ctx: Ctx): void {
  const referenced = ctx.db.rows<{ r2_key: string }>(
    `SELECT r2_key FROM maps UNION SELECT r2_key FROM map_revisions`,
  );
  for (const { r2_key } of referenced) {
    expect(ctx.r2.objects.has(r2_key), `missing ${r2_key}`).toBe(true);
  }
}

async function createMap(ctx: Ctx, id = "m1") {
  return createMapWithRevision(ctx.env, {
    id,
    ownerEmail: OWNER,
    name: "Galaxy",
    body: JSON.stringify({ v: 1 }),
    sizeBytes: 2,
    now: T0,
  });
}

async function save(ctx: Ctx, expectedRevision: number, v: number, now = T0) {
  return commitRevision(ctx.env, {
    mapId: "m1",
    actor: OWNER,
    expectedRevision,
    name: "Galaxy",
    body: JSON.stringify({ v }),
    sizeBytes: 2,
    now,
  });
}

describe("commitRevision", () => {
  it("writes a new object per revision and records it", async () => {
    const ctx = fakeEnv();
    await createMap(ctx);
    const first = activeKey(ctx);
    expect(await save(ctx, 1, 2)).toBe(2);
    expect(activeKey(ctx)).not.toBe(first);
    expect(ctx.r2.objects.get(activeKey(ctx))).toBe(JSON.stringify({ v: 2 }));
    expect(revisionKeys(ctx)).toEqual([first, activeKey(ctx)]);
    expect(gcKeys(ctx)).toEqual([]);
  });

  it("lets exactly one of two concurrent saves win and keeps the winner's object", async () => {
    const ctx = fakeEnv();
    await createMap(ctx);
    const results = await Promise.allSettled([save(ctx, 1, 2), save(ctx, 1, 3)]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const loser = results.find((r) => r.status === "rejected") as PromiseRejectedResult;
    expect(loser.reason).toMatchObject({ status: 409, body: { code: "revision_conflict" } });
    expect(ctx.r2.objects.size).toBe(2);
    expectNoDanglingReferences(ctx);
    await sweepGarbage(ctx.env, AFTER_GRACE);
    expectNoDanglingReferences(ctx);
  });

  it("rejects a save after edit access is revoked, without touching the map", async () => {
    const ctx = fakeEnv();
    await createMap(ctx);
    const before = activeKey(ctx);
    await expect(
      commitRevision(ctx.env, {
        mapId: "m1",
        actor: "former-editor@example.test",
        expectedRevision: 1,
        name: "x",
        body: "{}",
        sizeBytes: 2,
        now: T0,
      }),
    ).rejects.toMatchObject({ status: 403 });
    expect(activeKey(ctx)).toBe(before);
    expect(ctx.r2.objects.size).toBe(1);
  });

  it("uncertain commit that landed: verified as success, object never deleted", async () => {
    const ctx = fakeEnv();
    await createMap(ctx);
    ctx.db.failNext("batch-after-commit");
    expect(await save(ctx, 1, 2)).toBe(2);
    const key = activeKey(ctx);
    await sweepGarbage(ctx.env, AFTER_GRACE);
    expect(ctx.r2.objects.get(key)).toBe(JSON.stringify({ v: 2 }));
  });

  it("uncertain commit that landed, verification also failing: object survives cleanup", async () => {
    const ctx = fakeEnv();
    await createMap(ctx);
    ctx.db.failNext("batch-after-commit");
    ctx.db.failNext("first");
    await expect(save(ctx, 1, 2)).rejects.toMatchObject({
      status: 503,
      body: { code: "save_uncertain" },
    });
    const committed = activeKey(ctx);
    expect(gcKeys(ctx)).toContain(committed);

    await sweepGarbage(ctx.env, AFTER_GRACE);

    expect(ctx.r2.objects.get(committed)).toBe(JSON.stringify({ v: 2 }));
    expect(gcKeys(ctx)).not.toContain(committed);
    expectNoDanglingReferences(ctx);
  });

  it("uncertain commit that did not land: upload kept through the grace period, then removed", async () => {
    const ctx = fakeEnv();
    await createMap(ctx);
    const active = activeKey(ctx);
    ctx.db.failNext("batch-before-commit");
    await expect(save(ctx, 1, 2)).rejects.toMatchObject({ status: 503 });
    expect(ctx.r2.objects.size).toBe(2);

    expect(await sweepGarbage(ctx.env, later(UPLOAD_GRACE_MS - 1))).toBe(0);
    expect(ctx.r2.objects.size).toBe(2);

    expect(await sweepGarbage(ctx.env, AFTER_GRACE)).toBe(1);
    expect([...ctx.r2.objects.keys()]).toEqual([active]);
    expect(gcKeys(ctx)).toEqual([]);
  });
});

describe("retention", () => {
  it(`keeps the newest ${KEEP_REVISIONS} revisions and deletes the rest`, async () => {
    const ctx = fakeEnv();
    await createMap(ctx);
    for (let rev = 1; rev <= 11; rev++) {
      await save(ctx, rev, rev + 1);
      await maintainRevisions(ctx.env, "m1", T0);
      expectNoDanglingReferences(ctx);
    }
    expect(revisionKeys(ctx)).toHaveLength(KEEP_REVISIONS);
    expect(revisionKeys(ctx).at(-1)).toBe(activeKey(ctx));
    expect(ctx.r2.objects.size).toBe(KEEP_REVISIONS);
    expect(gcKeys(ctx)).toEqual([]);
  });

  it(`also keeps the last revision of each day for ${RECOVERY_DAYS} days`, async () => {
    const ctx = fakeEnv();
    await createMap(ctx);
    const day = (n: number, hour: number) =>
      new Date(T0.getTime() + n * 86_400_000 + hour * 3_600_000);
    let rev = 1;
    // Three saves per day across 10 days.
    for (let d = 0; d < 10; d++) {
      for (const hour of [9, 12, 18]) {
        rev = await save(ctx, rev, rev + 1, day(d, hour));
        await maintainRevisions(ctx.env, "m1", day(d, hour));
      }
    }
    const kept = ctx.db.rows<{ created_at: string }>(
      `SELECT created_at FROM map_revisions WHERE map_id = 'm1' ORDER BY revision`,
    );
    const newest = kept.slice(-KEEP_REVISIONS);
    const daily = kept.slice(0, -KEEP_REVISIONS).map((r) => r.created_at);
    // Days 2..7 (inside the 7-day window, before the newest five) keep their 18:00 save.
    expect(daily).toEqual(
      [2, 3, 4, 5, 6, 7].map((d) => day(d, 18).toISOString()),
    );
    expect(newest.at(-1)!.created_at).toBe(day(9, 18).toISOString());
    expect(ctx.r2.objects.size).toBe(kept.length);
    expectNoDanglingReferences(ctx);
  });

  it("never prunes the active revision, even if newer revision rows exist", async () => {
    const ctx = fakeEnv();
    await createMap(ctx);
    const active = activeKey(ctx);
    for (let rev = 2; rev <= 10; rev++) {
      const key = `revisions/m1/stray-${rev}.json`;
      ctx.db.sqlite
        .prepare(`INSERT INTO map_revisions VALUES ('m1', ?, ?, ?)`)
        .run(rev, key, T0.toISOString());
      await ctx.r2.put(key, "{}");
    }
    await maintainRevisions(ctx.env, "m1", T0);
    expect(revisionKeys(ctx)).toContain(active);
    expect(ctx.r2.objects.has(active)).toBe(true);
  });

  it("a read racing with prune and sweep retries and returns the new active revision", async () => {
    const ctx = fakeEnv();
    await createMap(ctx);
    for (let rev = 1; rev < KEEP_REVISIONS; rev++) await save(ctx, rev, rev + 1);
    let readKey = "";
    ctx.r2.beforeGet = async (key) => {
      readKey = key;
      for (let rev = KEEP_REVISIONS; rev < 2 * KEEP_REVISIONS; rev++) {
        await save(ctx, rev, rev === 2 * KEEP_REVISIONS - 1 ? 99 : rev + 1);
      }
      await maintainRevisions(ctx.env, "m1", T0);
    };
    const result = await readActiveRevision(ctx.env, "m1");
    expect(ctx.r2.objects.has(readKey)).toBe(false);
    expect(result?.body).toBe(JSON.stringify({ v: 99 }));
  });
});

describe("legacy maps", () => {
  it("backfills the in-place key and prunes it once superseded", async () => {
    const db = new FakeD1(["0001_maps.sql", "0002_map_sharing.sql", "0003_share_links.sql"]);
    const legacyKey = `maps/${encodeURIComponent("guest:abc")}/m1.json`;
    db.sqlite
      .prepare(`INSERT INTO maps VALUES ('m1', 'guest:abc', 'Old', ?, ?, ?, 7)`)
      .run(legacyKey, T0.toISOString(), T0.toISOString());
    db.migrate("0004_map_revisions.sql");
    db.migrate("0005_limits.sql");
    const ctx = fakeEnv(db);
    await ctx.r2.put(legacyKey, JSON.stringify({ v: "legacy" }));
    expect(revisionKeys(ctx)).toEqual([legacyKey]);

    for (let rev = 7; rev < 7 + KEEP_REVISIONS - 1; rev++) {
      await commitRevision(ctx.env, {
        mapId: "m1",
        actor: "guest:abc",
        expectedRevision: rev,
        name: "Old",
        body: "{}",
        sizeBytes: 2,
        now: T0,
      });
      await maintainRevisions(ctx.env, "m1", T0);
    }
    expect(ctx.r2.objects.has(legacyKey)).toBe(true);

    await commitRevision(ctx.env, {
      mapId: "m1",
      actor: "guest:abc",
      expectedRevision: 7 + KEEP_REVISIONS - 1,
      name: "Old",
      body: "{}",
      sizeBytes: 2,
      now: T0,
    });
    await maintainRevisions(ctx.env, "m1", T0);
    expect(ctx.r2.objects.has(legacyKey)).toBe(false);
    expectNoDanglingReferences(ctx);
  });
});

describe("create and delete", () => {
  it("concurrent creates with the same id: one wins, the loser's upload is removed", async () => {
    const ctx = fakeEnv();
    const results = await Promise.allSettled([createMap(ctx), createMap(ctx)]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const loser = results.find((r) => r.status === "rejected") as PromiseRejectedResult;
    expect(loser.reason).toMatchObject({ status: 409, body: { code: "id_taken" } });
    expect([...ctx.r2.objects.keys()]).toEqual([activeKey(ctx)]);
  });

  it("uncertain create that landed is reported as created", async () => {
    const ctx = fakeEnv();
    ctx.db.failNext("batch-after-commit");
    await expect(createMap(ctx)).resolves.toMatchObject({ id: "m1", revision: 1 });
    await sweepGarbage(ctx.env, AFTER_GRACE);
    expectNoDanglingReferences(ctx);
  });

  it("deleting a map removes every revision object, and only that map's", async () => {
    const ctx = fakeEnv();
    await createMap(ctx);
    await createMap(ctx, "m2");
    for (let rev = 1; rev <= 3; rev++) await save(ctx, rev, rev + 1);
    const otherKey = activeKey(ctx, "m2");

    expect(await deleteMapWithRevisions(ctx.env, "intruder@example.test", "m1", T0)).toBe(false);
    expect(ctx.r2.objects.size).toBe(5);

    expect(await deleteMapWithRevisions(ctx.env, OWNER, "m1", T0)).toBe(true);
    await sweepGarbage(ctx.env, T0);
    expect([...ctx.r2.objects.keys()]).toEqual([otherKey]);
    expect(gcKeys(ctx)).toEqual([]);
  });
});

describe("sweepGarbage", () => {
  it("never deletes a queued key that is still referenced", async () => {
    const ctx = fakeEnv();
    await createMap(ctx);
    await save(ctx, 1, 2);
    const keys = revisionKeys(ctx);
    for (const k of keys) {
      ctx.db.sqlite.prepare(`INSERT INTO r2_gc VALUES (?, ?)`).run(k, T0.toISOString());
    }
    await pruneRevisions(ctx.env, "m1", T0);
    expect(await sweepGarbage(ctx.env, AFTER_GRACE)).toBe(0);
    for (const k of keys) expect(ctx.r2.objects.has(k)).toBe(true);
    expect(gcKeys(ctx)).toEqual([]);
  });
});
