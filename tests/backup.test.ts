import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { sha256Hex } from "../functions/_shared/auth";
import { DELETION_LOG_DAYS, purgeDeletionLog } from "../functions/_shared/deletionLog";
import * as accountDelete from "../functions/api/account/delete";
import * as envApi from "../functions/api/env";
import * as mapById from "../functions/api/maps/[id]";
import * as members from "../functions/api/maps/[id]/members";
import * as transfer from "../functions/api/maps/[id]/transfer";
import * as backup from "../scripts/backupLib.mjs";
import { call, createMap, grant, inviteToken, setup, signedIn } from "./apiHarness";
import { FakeD1, type FakeR2 } from "./cloudflareFakes";

const PASS = "correct horse battery staple";
const T0 = "2026-12-27T00:00:00.000Z";

/** A SQL dump in the style of `wrangler d1 export`. */
function dump(db: FakeD1): string {
  const lit = (v: unknown) =>
    v === null ? "NULL" : typeof v === "number" ? String(v) : `'${String(v).replaceAll("'", "''")}'`;
  const schema = db.rows<{ type: string; name: string; sql: string }>(
    `SELECT type, name, sql FROM sqlite_master WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%'`,
  );
  const tables = schema.filter((s) => s.type === "table");
  return [
    "PRAGMA defer_foreign_keys=TRUE;",
    ...tables.map((t) => `${t.sql};`),
    ...tables.flatMap((t) =>
      db
        .rows<Record<string, unknown>>(`SELECT * FROM "${t.name}"`)
        .map((r) => `INSERT INTO "${t.name}" (${Object.keys(r).join(",")}) VALUES(${Object.values(r).map(lit).join(",")});`),
    ),
    ...schema.filter((s) => s.type === "index").map((s) => `${s.sql};`),
  ].join("\n");
}

const objectsOf = (r2: FakeR2) =>
  Object.fromEntries([...r2.objects].map(([k, v]) => [k, Buffer.from(typeof v === "string" ? v : JSON.stringify(v))]));

/** Live records as `backup.mjs records` saves them. */
function recordsOf(db: FakeD1, over: Record<string, unknown> = {}) {
  const at = new Date(Date.now() + 1000).toISOString();
  return { ...backup.recordsFrom(backup.loadDump(dump(db)), "staging", at), coverageFrom: T0.replace("2026", "2020"), ...over };
}

function headerFor(sql: string, objects: Record<string, unknown>) {
  const db = backup.loadDump(sql);
  const header = {
    environment: "staging",
    class: "routine",
    createdAt: T0,
    expiresAt: backup.expiryFor("routine", T0),
    counts: backup.tableCounts(db),
    missingObjects: backup.referencedKeys(db).filter((k: string) => !objects[k]).length,
  };
  db.close();
  return header;
}

const removeMap = (env: Parameters<typeof call>[0], cookie: string, id: string) =>
  call(env, mapById.onRequestDelete, `/api/maps/${id}`, { method: "DELETE", cookie, params: { id } });

const removeAccount = (env: Parameters<typeof call>[0], cookie: string, reviewedCampaigns: unknown[]) =>
  call(env, accountDelete.onRequestPost, "/api/account/delete", {
    method: "POST",
    cookie,
    body: { confirm: true, reviewedCampaigns },
  });

describe("retention schedule", () => {
  it("expires routine backups after 30 days and sends pre-launch ones to review after 90", () => {
    expect(backup.expiryFor("routine", T0)).toBe("2027-01-26T00:00:00.000Z");
    expect(backup.expiryFor("pre-launch", T0)).toBe("2027-03-27T00:00:00.000Z");
    expect(() => backup.expiryFor("forever", T0)).toThrow(/routine, pre-launch/);
    const routine = { class: "routine", expiresAt: backup.expiryFor("routine", T0) };
    expect(backup.backupState(routine, T0, true)).toBe("30 days left");
    expect(backup.backupState(routine, routine.expiresAt, true)).toMatch(/^EXPIRED/);
    const launch = { class: "pre-launch", expiresAt: backup.expiryFor("pre-launch", T0) };
    expect(backup.backupState(launch, launch.expiresAt, true)).toBe("OPERATOR REVIEW DUE");
    expect(backup.backupState(launch, T0, false)).toBe("file not found");
  });

  it("starts the legacy campaign review clock only at a recorded public launch", () => {
    expect(backup.legacyReviewState(null, "2030-01-01T00:00:00.000Z")).toMatch(/not started/);
    expect(backup.legacyReviewState(T0, T0)).toBe("due 2027-03-27");
    expect(backup.legacyReviewState(T0, "2027-03-27T00:00:00.000Z")).toMatch(/^OPERATOR REVIEW DUE/);
  });

  it("keeps deletion records longer than any scheduled backup", () => {
    expect(backup.DELETION_LOG_DAYS).toBe(DELETION_LOG_DAYS);
    expect(DELETION_LOG_DAYS).toBeGreaterThan(Math.max(...(Object.values(backup.BACKUP_DAYS) as number[])));
  });
});

describe("encrypted backup file", () => {
  async function sample() {
    const { env, db, r2 } = setup();
    const cookie = await signedIn(db, env, "u1");
    await createMap(env, cookie, "m1");
    const sql = dump(db);
    const objects = objectsOf(r2);
    return { sql, objects, header: headerFor(sql, objects) };
  }

  it("round-trips, verifies, and shows no content without the passphrase", async () => {
    const data = await sample();
    const file = backup.sealBackup(data, PASS);
    expect(file.includes("u1@example.test")).toBe(false);
    const opened = backup.openBackup(file, PASS);
    expect(opened.sql).toBe(data.sql);
    expect(opened.objects).toEqual(data.objects);
    expect(backup.checkBackup(opened)).toEqual([]);
  });

  it("rejects a weak or wrong passphrase, tampering, and truncation", async () => {
    const data = await sample();
    expect(() => backup.sealBackup(data, "short")).toThrow(/at least 16/);
    const file = backup.sealBackup(data, PASS);
    expect(() => backup.openBackup(file, `${PASS}!`)).toThrow(/wrong passphrase/);
    const altered = (at: number) => {
      const copy = Buffer.from(file);
      copy[at] = copy[at]! ^ 1;
      return copy;
    };
    expect(() => backup.openBackup(altered(file.length - 40), PASS)).toThrow(/changed or damaged/);
    // The readable header is authenticated too: move the expiry date.
    const edited = Buffer.from(file);
    edited.write("2099", edited.indexOf(data.header.expiresAt));
    expect(() => backup.openBackup(edited, PASS)).toThrow(/changed or damaged/);
    expect(() => backup.openBackup(file.subarray(0, 60), PASS)).toThrow();
    expect(() => backup.openBackup(Buffer.from("not a backup file"), PASS)).toThrow(/Not a Galaxy/);
  });

  it("reports missing rows and campaign files", async () => {
    const data = await sample();
    expect(backup.checkBackup({ ...data, objects: {} }).join()).toMatch(/campaign files missing/);
    const short = data.sql.split("\n").filter((l) => !l.startsWith('INSERT INTO "map_revisions"')).join("\n");
    expect(backup.checkBackup({ ...data, sql: short }).join()).toMatch(/map_revisions: 0 rows, expected 1/);
    expect(backup.checkBackup({ ...data, sql: "garbage" }).join()).toMatch(/does not load/);
  });
});

describe("backup location", () => {
  const dirs: string[] = [];
  afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

  it("refuses any folder inside a repository", () => {
    expect(() => backup.assertOutsideRepository(join(process.cwd(), "backups"))).toThrow(/inside the repository/);
    const dir = mkdtempSync(join(tmpdir(), "gmm-test-"));
    dirs.push(dir);
    expect(backup.assertOutsideRepository(join(dir, "new"))).toContain("new");
  });

  it("detects a changed file inside a registered folder", () => {
    const dir = mkdtempSync(join(tmpdir(), "gmm-test-"));
    dirs.push(dir);
    mkdirSync(join(dir, "r2"));
    writeFileSync(join(dir, "r2", "a.json"), "1");
    const before = backup.hashPath(dir);
    expect(backup.hashPath(dir)).toBe(before);
    writeFileSync(join(dir, "r2", "a.json"), "2");
    expect(backup.hashPath(dir)).not.toBe(before);
  });
});

describe("deletion log", () => {
  it("records deleted campaigns and accounts by internal id only", async () => {
    const { env, db } = setup();
    const cookie = await signedIn(db, env, "u1");
    await createMap(env, cookie, "m1");
    await createMap(env, cookie, "m2");
    expect((await removeMap(env, cookie, "m1")).status).toBe(204);
    expect(db.rows(`SELECT kind, id FROM deletion_log`)).toEqual([{ kind: "campaign", id: "m1" }]);
    expect((await removeAccount(env, cookie, [{ id: "m2", otherMembers: 0 }])).status).toBe(200);
    expect(db.rows(`SELECT kind, id FROM deletion_log ORDER BY kind, id`)).toEqual([
      { kind: "account", id: "u1" },
      { kind: "campaign", id: "m1" },
      { kind: "campaign", id: "m2" },
    ]);
    expect(JSON.stringify(db.rows(`SELECT * FROM deletion_log`))).not.toMatch(/example\.test|sub-/);
  });

  it("does not record a deletion that was refused", async () => {
    const { env, db } = setup();
    const owner = await signedIn(db, env, "owner");
    const other = await signedIn(db, env, "other");
    await createMap(env, owner, "m1");
    expect((await removeMap(env, other, "m1")).ok).toBe(false);
    expect(db.rows(`SELECT * FROM deletion_log`)).toEqual([]);
  });

  it("forgets a campaign id that is in use again", async () => {
    const { env, db } = setup();
    const cookie = await signedIn(db, env, "u1");
    await createMap(env, cookie, "m1");
    await removeMap(env, cookie, "m1");
    await createMap(env, cookie, "m1");
    expect(db.rows(`SELECT * FROM deletion_log`)).toEqual([]);
  });

  it("purges only records older than 120 days", async () => {
    const { env, db } = setup();
    const at = (days: number) => backup.addDays(T0, -days);
    db.sqlite.exec(`INSERT INTO deletion_log VALUES ('account', 'old', '${at(121)}'), ('account', 'kept', '${at(119)}')`);
    await purgeDeletionLog(env, new Date(T0));
    expect(db.rows(`SELECT id FROM deletion_log`)).toEqual([{ id: "kept" }]);
  });
});

/** Migrations as the operator script reads them. */
const migrations = readdirSync("migrations")
  .filter((f) => f.endsWith(".sql"))
  .sort()
  .map((name) => ({ name, sql: readFileSync(join("migrations", name), "utf8") }));

function restore(sql: string, records: ReturnType<typeof recordsOf>, taken: string) {
  const copy = backup.loadDump(sql);
  const plan = backup.planRestore(copy, records, taken);
  const result = backup.checkRestore(copy, plan);
  expect(result.problems).toEqual([]);
  // Import the way D1 does: into an empty database that enforces foreign keys.
  const restored = new DatabaseSync(":memory:");
  restored.exec("PRAGMA foreign_keys=ON");
  restored.exec(result.sql);
  const all = (q: string) => restored.prepare(q).all().map((r: object) => ({ ...r }));
  return { plan, result, restored, all };
}

describe("restoring an older backup", () => {
  it("leaves out what was deleted since, and keeps everything else", async () => {
    const { env, db } = setup();
    const leaver = await signedIn(db, env, "leaver");
    const stayer = await signedIn(db, env, "stayer");
    await createMap(env, leaver, "leaver-solo");
    await createMap(env, leaver, "handed-over");
    await createMap(env, stayer, "stayer-kept");
    await createMap(env, stayer, "stayer-deleted");
    const playerId = grant(db, "handed-over", "stayer", "player");
    grant(db, "stayer-kept", "leaver", "player");
    const sql = dump(db);
    const taken = new Date().toISOString();

    await call(env, transfer.onRequestPost, "/api/maps/handed-over/transfer", {
      method: "POST",
      cookie: leaver,
      params: { id: "handed-over" },
      body: { playerId },
    });
    await removeMap(env, stayer, "stayer-deleted");
    expect((await removeAccount(env, leaver, [{ id: "leaver-solo", otherMembers: 0 }])).status).toBe(200);

    const { plan, result, all } = restore(sql, recordsOf(db), taken);
    expect(plan).toMatchObject({
      deletedUsers: ["leaver"],
      deletedMaps: ["leaver-solo", "stayer-deleted"],
      unowned: [],
      unexplained: { users: [], maps: [] },
      gap: false,
    });
    // The file to import names them only in the log and the storage cleanup queue.
    const rest = result.sql.split("\n").filter((l: string) => !/INTO "(deletion_log|r2_gc)"/.test(l)).join("\n");
    expect(rest).not.toMatch(/leaver@example|sub-leaver|leaver-solo|stayer-deleted/);
    expect(all(`SELECT id FROM users`)).toEqual([{ id: "stayer" }]);
    expect(all(`SELECT id, owner_user_id FROM maps ORDER BY id`)).toEqual([
      { id: "handed-over", owner_user_id: "stayer" },
      { id: "stayer-kept", owner_user_id: "stayer" },
    ]);
    expect(all(`SELECT COUNT(*) AS n FROM sessions`)).toEqual([{ n: 0 }]);
    expect(all(`SELECT * FROM map_access`)).toEqual([]);
    expect(all(`SELECT COUNT(*) AS n FROM deletion_log`)).toEqual([{ n: 3 }]);
  });

  it("applies current roles, removals, bans, and disabled accounts instead of the old ones", async () => {
    const { env, db } = setup();
    const owner = await signedIn(db, env, "owner");
    for (const id of ["banned", "demoted", "lifted", "rogue"]) await signedIn(db, env, id);
    await createMap(env, owner, "m1");
    const bannedPlayer = grant(db, "m1", "banned", "gm");
    grant(db, "m1", "demoted", "gm");
    db.sqlite.exec(`INSERT INTO map_blocks (map_id, user_id, player_id, created_at) VALUES ('m1', 'lifted', 'p-l', '');
                    INSERT INTO account_bans VALUES ('${await sha256Hex("sub-lifted")}', 'm1', '');
                    INSERT INTO beta_testers VALUES ('removed@example.test', '')`);
    const sql = dump(db);

    const removed = await call(env, members.onRequestDelete, `/api/maps/m1/members?player=${bannedPlayer}`, {
      method: "DELETE", cookie: owner, params: { id: "m1" },
    });
    expect(removed.ok).toBe(true);
    await signedIn(db, env, "newcomer");
    grant(db, "m1", "newcomer", "player");
    db.sqlite.exec(`UPDATE map_access SET role = 'viewer' WHERE user_id = 'demoted';
                    DELETE FROM map_blocks WHERE user_id = 'lifted';
                    DELETE FROM account_bans WHERE google_sub = '${await sha256Hex("sub-lifted")}';
                    UPDATE users SET status = 'disabled' WHERE id = 'rogue';
                    DELETE FROM beta_testers`);

    const { plan, all } = restore(sql, recordsOf(db), T0);
    expect(all(`SELECT user_id, role FROM map_access`)).toEqual([{ user_id: "demoted", role: "viewer" }]);
    expect(all(`SELECT user_id FROM map_blocks`)).toEqual([{ user_id: "banned" }]);
    expect(all(`SELECT google_sub FROM account_bans`)).toEqual([{ google_sub: await sha256Hex("sub-banned") }]);
    expect(all(`SELECT status FROM users WHERE id = 'rogue'`)).toEqual([{ status: "disabled" }]);
    expect(all(`SELECT * FROM beta_testers`)).toEqual([]);
    expect(plan.membersLeftOut).toBe(1); // newcomer's account is not in the backup
  });

  it("hides a campaign whose current owner is not in the backup", async () => {
    const { env, db } = setup();
    const owner = await signedIn(db, env, "owner");
    await createMap(env, owner, "m1");
    const sql = dump(db);
    await signedIn(db, env, "later");
    db.sqlite.exec(`UPDATE maps SET owner_user_id = 'later'`);
    const { plan, all } = restore(sql, recordsOf(db), T0);
    expect(plan.unowned).toEqual(["m1"]);
    expect(all(`SELECT owner_user_id FROM maps`)).toEqual([{ owner_user_id: null }]);
  });

  it("raises the revision so a browser holding newer data cannot save over the restored campaign", async () => {
    const { env, db } = setup();
    const owner = await signedIn(db, env, "owner");
    await createMap(env, owner, "changed");
    await createMap(env, owner, "same");
    const sql = dump(db);
    const { r2_key: oldKey } = db.rows<{ r2_key: string }>(`SELECT r2_key FROM maps WHERE id = 'changed'`)[0]!;
    db.sqlite.exec(`UPDATE maps SET revision = 9, r2_key = 'newer' WHERE id = 'changed'`);
    const { all } = restore(sql, recordsOf(db), T0);
    expect(all(`SELECT m.id, m.revision, r.r2_key FROM maps m JOIN map_revisions r ON r.map_id = m.id AND r.revision = m.revision ORDER BY m.id`)).toEqual([
      { id: "changed", revision: 10, r2_key: oldKey },
      { id: "same", revision: 1, r2_key: expect.any(String) },
    ]);
    // Kept for a while, then removed by the normal storage cleanup.
    expect(all(`SELECT r2_key FROM r2_gc`)).toContainEqual({ r2_key: "newer" });
    expect(all(`SELECT r2_key FROM r2_gc`)).not.toContainEqual({ r2_key: oldKey });
  });

  it("drops old invite links and sign-ins", async () => {
    const { env, db } = setup();
    const cookie = await signedIn(db, env, "u1");
    await createMap(env, cookie, "m1");
    await inviteToken(env, cookie, "m1");
    expect(db.rows(`SELECT token FROM map_share_links`)).toHaveLength(1);
    const { result } = restore(dump(db), recordsOf(db), T0);
    expect(result.counts).toMatchObject({ maps: 1, users: 1, sessions: 0, map_share_links: 0 });
  });

  it("flags absences the records cannot explain when the backup is older than the log", async () => {
    const { env, db } = setup();
    const cookie = await signedIn(db, env, "u1");
    await createMap(env, cookie, "m1");
    grant(db, "m1", (await signedIn(db, env, "u2"), "u2"), "player");
    const sql = dump(db);
    db.sqlite.exec(`DELETE FROM map_access; DELETE FROM map_revisions; DELETE FROM maps`);
    const plan = (over: object) => backup.planRestore(backup.loadDump(sql), recordsOf(db, over), T0);
    expect(plan({})).toMatchObject({ gap: false, unexplained: { users: [], maps: ["m1"] } });
    expect(plan({ coverageFrom: "2027-02-01T00:00:00.000Z" }).gap).toBe(true);
    expect(plan({ coverageFrom: null, exportedAt: "2027-02-01T00:00:00.000Z" }).gap).toBe(true);
    // Records from the time of the backup have been purged by then.
    expect(plan({ exportedAt: backup.addDays(T0, 121) }).gap).toBe(true);
    // If accepted, it comes back to its owner only.
    expect(restore(sql, recordsOf(db), T0).all(`SELECT * FROM map_access`)).toEqual([]);
  });

  it("brings an export from before accounts existed to the current schema first", async () => {
    const old = migrations.slice(0, 3);
    const db = new FakeD1(old.map((m) => m.name));
    db.sqlite.exec(`CREATE TABLE d1_migrations (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT UNIQUE, applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL);
      INSERT INTO d1_migrations (name) VALUES ${old.map((m) => `('${m.name}')`).join(",")};
      INSERT INTO maps (id, owner_email, name, r2_key, updated_at, created_at) VALUES ('it''s', 'g', 'n', 'k', '', ''), ('kept', 'g', 'n', 'k2', '', '')`);
    const live = setup();
    await signedIn(live.db, live.env, "claimant");
    const records = recordsOf(live.db, {
      coverageFrom: "2026-12-28T00:00:00.000Z",
      entries: [{ kind: "campaign", id: "it's", deletedAt: T0 }],
      maps: [{ id: "kept", r2_key: "k2", revision: 1, owner_user_id: "claimant", owner_player_id: "p", owner_display_name: null }],
    });
    const copy = backup.loadDump(dump(db));
    const pending = backup.pendingMigrations(copy, migrations);
    expect(pending).toHaveLength(migrations.length - 3);
    backup.applyMigrations(copy, pending, records);
    expect(backup.pendingMigrations(copy, migrations)).toEqual([]);
    const plan = backup.planRestore(copy, records, T0);
    // The claimant's account is not in this backup, so the campaign stays hidden.
    expect(plan).toMatchObject({ deletedMaps: ["it's"], unowned: ["kept"] });
    expect(backup.checkRestore(copy, plan)).toMatchObject({ problems: [], counts: { maps: 1, deletion_log: 1, account_bans: 0 } });
    expect(backup.recordsFrom(copy, "production", T0).coverageFrom).toBe("2026-12-28T00:00:00.000Z");
    expect(() => backup.pendingMigrations(copy, old)).toThrow(/does not know/);
  });
});

describe("records kept outside the database", () => {
  it("notices deletions that a replaced database has forgotten", async () => {
    const { env, db } = setup();
    const cookie = await signedIn(db, env, "u1");
    await createMap(env, cookie, "back");
    const before = dump(db);
    await createMap(env, cookie, "gone");
    await removeMap(env, cookie, "back");
    await removeMap(env, cookie, "gone");
    const saved = recordsOf(db);
    expect(backup.missingDeletions(saved, saved)).toEqual({ gone: [], back: [] });
    expect(backup.missingDeletions(saved, undefined)).toEqual({ gone: [], back: [] });

    // An unprepared restore: the log is empty and one deleted campaign is live again.
    const replaced = backup.recordsFrom(backup.loadDump(before), "staging", saved.exportedAt);
    expect(replaced.entries).toEqual([]);
    const { gone, back } = backup.missingDeletions(replaced, saved);
    expect(gone.map((e: { id: string }) => e.id)).toEqual(["gone"]);
    expect(back.map((e: { id: string }) => e.id)).toEqual(["back"]);
  });
});

describe("reopening after a restore", () => {
  it("passes only when every table equals the prepared copy", async () => {
    const { env, db } = setup();
    const cookie = await signedIn(db, env, "u1");
    await createMap(env, cookie, "m1");
    const { result, restored } = restore(dump(db), recordsOf(db), T0);
    const differences = () => backup.restoreDifferences(result.expected, backup.fingerprint(restored));
    expect(differences()).toEqual([]);
    restored.exec(`INSERT INTO sessions VALUES ('t', 'u1', '', '', '2099')`);
    expect(differences()).toEqual(["sessions: 1 rows, expected 0"]);
    restored.exec(`DELETE FROM sessions; UPDATE users SET status = 'disabled'`);
    expect(differences()).toEqual(["users: 1 rows, expected 1 (contents differ)"]);
  });

  it("closes every API route before the database is touched, and stays closed on a typo", async () => {
    const { env, db } = setup();
    const cookie = await signedIn(db, env, "u1");
    await createMap(env, cookie, "m1");
    const closed = { ...env, get DB(): never { throw new Error("database used while closed"); } } as unknown as typeof env;
    for (const value of ["on", "true", "yes", "of"]) {
      Object.defineProperty(closed, "MAINTENANCE", { value, configurable: true });
      const read = await call(closed, mapById.onRequestGet, "/api/maps/m1", { cookie, params: { id: "m1" } });
      expect(read.status).toBe(503);
      expect(read.headers.get("Retry-After")).toBe("300");
      expect(await read.json()).toMatchObject({ code: "maintenance" });
      expect((await removeMap(closed, cookie, "m1")).status).toBe(503);
      expect(await (await call(closed, envApi.onRequestGet, "/api/env")).json()).toMatchObject({ maintenance: true });
    }
    for (const MAINTENANCE of [undefined, "", "off", " OFF "]) {
      const open = { ...env, MAINTENANCE };
      expect((await call(open, mapById.onRequestGet, "/api/maps/m1", { cookie, params: { id: "m1" } })).status).toBe(200);
      expect(await (await call(open, envApi.onRequestGet, "/api/env")).json()).toMatchObject({ maintenance: false });
    }
  });
});

describe("older unencrypted copies", () => {
  it("reads the database and campaign files, and lists what is not included", async () => {
    const { env, db, r2 } = setup();
    const cookie = await signedIn(db, env, "u1");
    for (const id of ["by-id", "by-hash", "empty"]) await createMap(env, cookie, id);
    const dir = mkdtempSync(join(tmpdir(), "gmm-test-"));
    try {
      const keyOf = (id: string) => db.rows<{ r2_key: string }>(`SELECT r2_key FROM maps WHERE id = ?`, id)[0]!.r2_key;
      const hashed = `${backup.sha256(keyOf("by-hash")).slice(0, 24)}.json`;
      const data = objectsOf(r2);
      writeFileSync(join(dir, "d1.sql"), dump(db));
      writeFileSync(join(dir, "notes.txt"), "notes");
      mkdirSync(join(dir, "r2"));
      writeFileSync(join(dir, "r2", "by-id.json"), data[keyOf("by-id")]!);
      writeFileSync(join(dir, "r2", hashed), data[keyOf("by-hash")]!);
      writeFileSync(join(dir, "r2", "empty.json"), "");
      const copy = backup.readLegacyBackup(dir);
      expect(Object.keys(copy.objects).sort()).toEqual([keyOf("by-id"), keyOf("by-hash")].sort());
      expect(copy.missingObjects).toBe(1);
      expect(copy.leftOut.sort()).toEqual(["notes.txt", "r2/empty.json"]);
      expect(backup.checkBackup({ header: { counts: copy.counts, missingObjects: 1 }, ...copy })).toEqual([]);
      expect(backup.readLegacyBackup(join(dir, "d1.sql"))).toMatchObject({ missingObjects: 3, leftOut: [] });
      mkdirSync(join(dir, "again"));
      writeFileSync(join(dir, "again", "by-id.json"), "{}");
      expect(() => backup.readLegacyBackup(dir)).toThrow(/differ/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("refuses to put unencrypted files in OneDrive", () => {
    const env = { OneDrive: join(tmpdir(), "OneDrive") };
    expect(() => backup.assertNotSynced(join(tmpdir(), "OneDrive", "restore"), env)).toThrow(/OneDrive/);
    expect(() => backup.assertNotSynced(join(tmpdir(), "OneDrive-other"), env)).not.toThrow();
    expect(() => backup.assertNotSynced(join(tmpdir(), "restore"), {})).not.toThrow();
  });
});
