/**
 * Backup format, retention dates, and restore planning for scripts/backup.mjs.
 * Uses only Node built-ins. Nothing here deletes files or contacts Cloudflare.
 */
import { createCipheriv, createDecipheriv, createHash, randomBytes, scryptSync } from "node:crypto";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { gunzipSync, gzipSync } from "node:zlib";

const DAY = 86_400_000;
/** Scheduled life of each backup class. "pre-launch" ends in a review, not a deletion. */
export const BACKUP_DAYS = { routine: 30, "pre-launch": 90 };
export const LEGACY_REVIEW_DAYS = 90;
/** Keep equal to DELETION_LOG_DAYS in functions/_shared/deletionLog.ts. */
export const DELETION_LOG_DAYS = 120;
export const MIN_PASSPHRASE = 16;

export const sha256 = (data) => createHash("sha256").update(data).digest("hex");
export const addDays = (iso, days) => new Date(new Date(iso).getTime() + days * DAY).toISOString();

export function expiryFor(kind, createdAt) {
  if (!Object.hasOwn(BACKUP_DAYS, kind)) {
    throw new Error(`Backup class must be one of: ${Object.keys(BACKUP_DAYS).join(", ")}`);
  }
  return addDays(createdAt, BACKUP_DAYS[kind]);
}

/** Backups contain user content, so they may not be written inside a repository. */
export function assertOutsideRepository(dir) {
  for (let at = resolve(dir); ; at = dirname(at)) {
    if (existsSync(join(at, ".git"))) throw new Error(`Refusing to use ${dir}: it is inside the repository ${at}`);
    if (dirname(at) === at) return resolve(dir);
  }
}

/** Unencrypted files must not be copied to a cloud drive. */
export function assertNotSynced(dir, env = process.env) {
  for (const root of [env.OneDrive, env.OneDriveConsumer, env.OneDriveCommercial].filter(Boolean)) {
    const inside = relative(resolve(root), resolve(dir));
    if (!inside.startsWith("..") && !isAbsolute(inside)) throw new Error(`Refusing to write unencrypted files to ${dir}: OneDrive would upload them`);
  }
}

// ------------------------------------------------------------ encrypted file
const MAGIC = Buffer.from("GMMBAK1\n");
const TAG_BYTES = 16;

function deriveKey(passphrase, salt) {
  return scryptSync(passphrase, salt, 32, { N: 2 ** 17, r: 8, p: 1, maxmem: 256 * 1024 * 1024 });
}

/**
 * AES-256-GCM with a key from scrypt. The header is readable without the
 * passphrase, contains no user content, and is authenticated with the data.
 */
export function sealBackup({ header, sql, objects }, passphrase) {
  if ((passphrase ?? "").length < MIN_PASSPHRASE) {
    throw new Error(`Use a passphrase of at least ${MIN_PASSPHRASE} characters`);
  }
  const salt = randomBytes(16);
  const iv = randomBytes(12);
  const head = Buffer.from(
    JSON.stringify({ ...header, cipher: "aes-256-gcm", kdf: "scrypt-131072-8-1", salt: salt.toString("hex"), iv: iv.toString("hex") }),
  );
  const length = Buffer.alloc(4);
  length.writeUInt32BE(head.length);
  const prefix = Buffer.concat([MAGIC, length, head]);
  const body = gzipSync(
    JSON.stringify({
      sql,
      objects: Object.fromEntries(Object.entries(objects).map(([key, data]) => [key, Buffer.from(data).toString("base64")])),
    }),
  );
  const cipher = createCipheriv("aes-256-gcm", deriveKey(passphrase, salt), iv);
  cipher.setAAD(prefix);
  return Buffer.concat([prefix, cipher.update(body), cipher.final(), cipher.getAuthTag()]);
}

function readPrefix(file) {
  if (file.length < 12 || !file.subarray(0, MAGIC.length).equals(MAGIC)) throw new Error("Not a Galaxy Map Maker backup file");
  const end = MAGIC.length + 4 + file.readUInt32BE(MAGIC.length);
  if (end + TAG_BYTES > file.length) throw new Error("Backup file is truncated");
  return { end, header: JSON.parse(file.subarray(MAGIC.length + 4, end).toString("utf8")) };
}

export function openBackup(file, passphrase) {
  const { end, header } = readPrefix(file);
  const decipher = createDecipheriv(
    "aes-256-gcm",
    deriveKey(passphrase, Buffer.from(header.salt, "hex")),
    Buffer.from(header.iv, "hex"),
    { authTagLength: TAG_BYTES },
  );
  decipher.setAAD(file.subarray(0, end));
  decipher.setAuthTag(file.subarray(-TAG_BYTES));
  let body;
  try {
    body = Buffer.concat([decipher.update(file.subarray(end, -TAG_BYTES)), decipher.final()]);
  } catch {
    throw new Error("Could not decrypt: wrong passphrase, or the file was changed or damaged");
  }
  const { sql, objects } = JSON.parse(gunzipSync(body).toString("utf8"));
  return {
    header,
    sql,
    objects: Object.fromEntries(Object.entries(objects).map(([key, data]) => [key, Buffer.from(data, "base64")])),
  };
}

// ------------------------------------------------------------------ database
/** Load a D1 export into memory. Exports may create a table before the one it references. */
export function loadDump(sql) {
  const db = new DatabaseSync(":memory:");
  db.exec("PRAGMA foreign_keys=OFF");
  db.exec(sql);
  return db;
}

const tablesOf = (db) =>
  new Set(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all().map((r) => r.name));

export function tableCounts(db) {
  return Object.fromEntries([...tablesOf(db)].sort().map((t) => [t, db.prepare(`SELECT COUNT(*) AS n FROM "${t}"`).get().n]));
}

export function referencedKeys(db) {
  const tables = tablesOf(db);
  const parts = ["maps", "map_revisions"].filter((t) => tables.has(t)).map((t) => `SELECT r2_key FROM ${t}`);
  return parts.length ? db.prepare(parts.join(" UNION ")).all().map((r) => r.r2_key) : [];
}

/** Problems found in an opened backup; an empty list means it is usable. */
export function checkBackup({ header, sql, objects }) {
  const problems = [];
  let db;
  try {
    db = loadDump(sql);
  } catch (err) {
    return [`database export does not load: ${err.message}`];
  }
  const integrity = db.prepare("PRAGMA integrity_check").get().integrity_check;
  if (integrity !== "ok") problems.push(`integrity_check: ${integrity}`);
  const orphans = db.prepare("PRAGMA foreign_key_check").all().length;
  if (orphans) problems.push(`${orphans} rows reference a missing row`);
  const counts = tableCounts(db);
  for (const table of new Set([...Object.keys(counts), ...Object.keys(header.counts)])) {
    if (counts[table] !== header.counts[table]) problems.push(`${table}: ${counts[table]} rows, expected ${header.counts[table]}`);
  }
  const absent = referencedKeys(db).filter((key) => !objects[key]).length;
  if (absent !== header.missingObjects) problems.push(`${absent} campaign files missing, expected ${header.missingObjects}`);
  for (const data of Object.values(objects)) {
    try {
      JSON.parse(data.toString("utf8"));
    } catch {
      problems.push("a campaign file is not valid JSON");
    }
  }
  db.close();
  return problems;
}

// ------------------------------------------------------------ live records
/**
 * What a restore needs to know about the live service, taken before restoring:
 * deletions, permissions, bans, and stored files. Campaign content is not included.
 */
export function recordsFrom(db, environment, exportedAt) {
  const tables = tablesOf(db);
  const rows = (table, sql) => (tables.has(table) ? db.prepare(sql).all().map((r) => ({ ...r })) : []);
  const applied = rows("d1_migrations", "SELECT applied_at FROM d1_migrations WHERE name = '0013_deletion_log.sql'")[0];
  return {
    environment,
    exportedAt,
    /** Deletions before this time were not recorded. */
    coverageFrom: applied && tables.has("deletion_log") ? new Date(`${applied.applied_at.replace(" ", "T").replace(/Z?$/, "Z")}`).toISOString() : null,
    entries: rows("deletion_log", "SELECT kind, id, deleted_at AS deletedAt FROM deletion_log ORDER BY deleted_at"),
    users: rows("users", "SELECT id, status FROM users"),
    maps: rows("maps", "SELECT * FROM maps").map((m) => ({
      id: m.id,
      r2_key: m.r2_key,
      revision: m.revision ?? 1,
      owner_user_id: m.owner_user_id ?? null,
      owner_player_id: m.owner_player_id ?? null,
      owner_display_name: m.owner_display_name ?? null,
    })),
    access: rows("map_access", "SELECT * FROM map_access"),
    blocks: rows("map_blocks", "SELECT * FROM map_blocks"),
    bans: rows("account_bans", "SELECT * FROM account_bans"),
    testers: rows("beta_testers", "SELECT * FROM beta_testers"),
    revisionKeys: rows("map_revisions", "SELECT r2_key FROM map_revisions").map((r) => r.r2_key),
    cleanup: rows("r2_gc", "SELECT r2_key, not_before FROM r2_gc"),
  };
}

/**
 * Compare with the previous saved records. Recent deletions the live log no
 * longer has mean that the database was replaced, so its log is incomplete.
 */
export function missingDeletions(records, previous) {
  const known = new Set(records.entries.map((e) => `${e.kind} ${e.id}`));
  const live = new Set([...records.users.map((u) => `account ${u.id}`), ...records.maps.map((m) => `campaign ${m.id}`)]);
  const lost = (previous?.entries ?? []).filter(
    (e) => !known.has(`${e.kind} ${e.id}`) && e.deletedAt > addDays(records.exportedAt, -DELETION_LOG_DAYS),
  );
  return {
    gone: lost.filter((e) => !live.has(`${e.kind} ${e.id}`)),
    /** Deleted before, present now: brought back by a restore, or created again under the same id. */
    back: lost.filter((e) => live.has(`${e.kind} ${e.id}`)),
  };
}

// ------------------------------------------------------------- restore plan
const q = (value) => (value === null || value === undefined ? "NULL" : `'${String(value).replaceAll("'", "''")}'`);
const insert = (table, row, mode = "REPLACE") =>
  `INSERT OR ${mode} INTO ${table} (${Object.keys(row).join(", ")}) VALUES (${Object.values(row).map(q).join(", ")});`;

/** Files saved after the backup stay this long before cleanup, in case they are needed. */
export const NEWER_FILE_DAYS = 30;

export function pendingMigrations(db, migrations) {
  const done = new Set(db.prepare("SELECT name FROM d1_migrations").all().map((r) => r.name));
  const unknown = [...done].filter((name) => !migrations.some((m) => m.name === name));
  if (unknown.length) throw new Error(`The database has migrations this code does not know: ${unknown.join(", ")}`);
  return migrations.filter((m) => !done.has(m.name));
}

/** Bring an older copy to the current schema, so that live permissions and bans can be applied to it. */
export function applyMigrations(db, pending, records) {
  for (const { name, sql } of pending) {
    db.exec(sql);
    const at = name === "0013_deletion_log.sql" && records.coverageFrom ? records.coverageFrom : records.exportedAt;
    db.prepare("INSERT INTO d1_migrations (name, applied_at) VALUES (?, ?)").run(name, at.slice(0, 19).replace("T", " "));
  }
}

/**
 * SQL that makes an older copy safe to open: it removes what was deleted since,
 * and takes permissions, bans, and account status from the live records. The
 * copy must have the current schema.
 *
 * Also returns what the records cannot settle, for the operator to review.
 */
export function planRestore(db, records, backupTime) {
  const logged = (kind) => new Set(records.entries.filter((e) => e.kind === kind).map((e) => e.id));
  const users = db.prepare("SELECT id, google_sub FROM users").all();
  const maps = db.prepare("SELECT id, owner_user_id, revision, r2_key FROM maps").all();
  const deletedUsers = users.filter((u) => logged("account").has(u.id));
  const deletedMaps = maps.filter((m) => logged("campaign").has(m.id));
  const keptUsers = new Set(users.filter((u) => !deletedUsers.includes(u)).map((u) => u.id));
  const keptMaps = maps.filter((m) => !deletedMaps.includes(m));
  const sql = [];

  for (const { id } of deletedMaps) {
    const map = q(id);
    for (const table of ["map_revisions", "maps"]) {
      sql.push(`INSERT OR IGNORE INTO r2_gc (r2_key, not_before) SELECT r2_key, ${q(records.exportedAt)} FROM ${table} WHERE ${table === "maps" ? "id" : "map_id"} = ${map};`);
    }
    for (const table of ["map_share_links", "map_members", "map_access", "map_blocks", "account_bans", "map_actions", "map_revisions"]) {
      sql.push(`DELETE FROM ${table} WHERE map_id = ${map};`);
    }
    sql.push(`DELETE FROM maps WHERE id = ${map};`);
  }
  for (const { id, google_sub: sub } of deletedUsers) {
    const user = q(id);
    const ban = q(sha256(sub));
    // Same steps as account deletion: bans survive under a hashed identifier.
    sql.push(
      `INSERT OR IGNORE INTO account_bans (google_sub, map_id, created_at) SELECT ${ban}, map_id, created_at FROM map_blocks WHERE user_id = ${user};`,
      `INSERT OR IGNORE INTO account_bans (google_sub, map_id, created_at) SELECT ${ban}, map_id, created_at FROM account_bans WHERE google_sub = ${q(sub)};`,
      `DELETE FROM account_bans WHERE google_sub = ${q(sub)};`,
      `UPDATE map_blocks SET user_id = ${ban} WHERE user_id = ${user};`,
      `DELETE FROM map_access WHERE user_id = ${user};`,
      `UPDATE maps SET owner_user_id = NULL WHERE owner_user_id = ${user};`,
    );
  }

  // Old sign-ins, invite links, and counters must not come back to life.
  for (const table of ["sessions", "map_share_links", "rate_limits", "registration_eligibility"]) sql.push(`DELETE FROM ${table};`);
  for (const { id } of deletedUsers) sql.push(`DELETE FROM users WHERE id = ${q(id)};`);

  // Permissions, bans, and account status are what they are now, not what they were.
  for (const { id, status } of records.users) if (keptUsers.has(id)) sql.push(`UPDATE users SET status = ${q(status)} WHERE id = ${q(id)};`);
  sql.push("DELETE FROM beta_testers;", "DELETE FROM map_access;", ...records.testers.map((r) => insert("beta_testers", r)));
  const liveMaps = new Map(records.maps.map((m) => [m.id, m]));
  const unowned = [];
  let membersLeftOut = 0;
  for (const map of keptMaps) {
    const id = q(map.id);
    const live = liveMaps.get(map.id);
    const owner = live ? live.owner_user_id : map.owner_user_id;
    if (!keptUsers.has(owner)) {
      sql.push(`UPDATE maps SET owner_user_id = NULL WHERE id = ${id};`);
      if (owner || map.owner_user_id) unowned.push(map.id);
    } else if (live) {
      sql.push(`UPDATE maps SET owner_user_id = ${q(owner)}, owner_player_id = ${q(live.owner_player_id)}, owner_display_name = ${q(live.owner_display_name)} WHERE id = ${id};`);
    }
    if (!live) continue; // Restored without members; bans stay as they were in the backup.
    sql.push(`DELETE FROM map_blocks WHERE map_id = ${id};`, `DELETE FROM account_bans WHERE map_id = ${id};`);
    for (const row of records.blocks) if (row.map_id === map.id) sql.push(insert("map_blocks", row));
    for (const row of records.bans) if (row.map_id === map.id) sql.push(insert("account_bans", row));
    for (const row of records.access) {
      if (row.map_id !== map.id) continue;
      if (keptUsers.has(row.user_id)) sql.push(insert("map_access", row));
      else membersLeftOut++;
    }
    if (live.r2_key !== map.r2_key) {
      // Browsers may hold newer revisions. A higher number makes them load the
      // restored campaign instead of saving over it.
      const next = Math.max(live.revision, map.revision) + 1;
      sql.push(
        `UPDATE map_revisions SET revision = ${next} WHERE map_id = ${id} AND revision = ${map.revision};`,
        `UPDATE maps SET revision = ${next} WHERE id = ${id};`,
      );
    }
  }

  // Keep queued file cleanup going, and queue files that only the newer data used.
  const later = addDays(records.exportedAt, NEWER_FILE_DAYS);
  const unreferenced = "r2_key NOT IN (SELECT r2_key FROM maps) AND r2_key NOT IN (SELECT r2_key FROM map_revisions)";
  const queue = (key, at) => sql.push(`INSERT OR IGNORE INTO r2_gc (r2_key, not_before) SELECT r2_key, ${q(at)} FROM (SELECT ${q(key)} AS r2_key) WHERE ${unreferenced};`);
  for (const row of records.cleanup) queue(row.r2_key, row.not_before);
  for (const key of new Set([...records.maps.map((m) => m.r2_key), ...records.revisionKeys])) queue(key, later);

  // Carry the log forward: the restore replaces the live copy.
  sql.push(...records.entries.map((e) => insert("deletion_log", { kind: e.kind, id: e.id, deleted_at: e.deletedAt })));

  const coveredFrom = [records.coverageFrom ?? records.exportedAt, addDays(records.exportedAt, -DELETION_LOG_DAYS)].sort().at(-1);
  const absent = (all, kind, live) => {
    const now = new Set(live.map((r) => r.id));
    return all.map((r) => r.id).filter((id) => !now.has(id) && !logged(kind).has(id));
  };
  return {
    sql: `${sql.join("\n")}\n`,
    deletedUsers: deletedUsers.map((u) => u.id),
    deletedMaps: deletedMaps.map((m) => m.id),
    unowned,
    membersLeftOut,
    /** In the copy, not live now, and never logged as deleted: lost, or deleted before logging began. */
    unexplained: { users: absent(users, "account", records.users), maps: absent(maps, "campaign", records.maps) },
    coveredFrom,
    gap: backupTime < coveredFrom,
  };
}

/**
 * Write a database as SQL that imports into an empty D1 with foreign keys on.
 * D1's own exports list `maps` before the `users` table it references, which
 * an empty database rejects, so parents are written first here.
 */
export function dumpDatabase(db) {
  const schema = db
    .prepare("SELECT type, name, sql FROM sqlite_master WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%'")
    .all();
  const tables = new Map(schema.filter((s) => s.type === "table").map((s) => [s.name, s.sql]));
  const ordered = [];
  const visit = (name) => {
    if (!tables.has(name) || ordered.includes(name)) return;
    for (const { table } of db.prepare(`PRAGMA foreign_key_list("${name}")`).all()) if (table !== name) visit(table);
    ordered.push(name);
  };
  for (const name of tables.keys()) visit(name);
  const rows = ordered.flatMap((name) => {
    const columns = db.prepare(`PRAGMA table_info("${name}")`).all().map((c) => `"${c.name}"`);
    return db
      .prepare(`SELECT ${columns.map((c) => `quote(${c})`).join(" || ',' || ")} AS v FROM "${name}"`)
      .all()
      .map(({ v }) => `INSERT INTO "${name}" (${columns.join(",")}) VALUES (${v});`);
  });
  const others = schema.filter((s) => s.type !== "table").map((s) => `${s.sql};`);
  return `${[...ordered.map((name) => `${tables.get(name)};`), ...rows, ...others].join("\n")}\n`;
}

/** Row count and hash of every table, to compare a restored database with the prepared one. */
export function fingerprint(db) {
  return Object.fromEntries(
    [...tablesOf(db)].filter((t) => !t.startsWith("_cf_")).sort().map((table) => {
      const columns = db.prepare(`PRAGMA table_info("${table}")`).all().map((c) => c.name).sort();
      const rows = db.prepare(`SELECT ${columns.map((c) => `quote("${c}")`).join(" || ',' || ")} AS v FROM "${table}"`).all().map((r) => r.v).sort();
      return [table, { rows: rows.length, sha256: sha256(JSON.stringify([columns, rows])) }];
    }),
  );
}

/** Tables that differ between the prepared and the restored database. */
export function restoreDifferences(expected, actual) {
  return [...new Set([...Object.keys(expected), ...Object.keys(actual)])]
    .filter((t) => expected[t]?.sha256 !== actual[t]?.sha256)
    .map((t) => `${t}: ${actual[t]?.rows ?? "no"} rows, expected ${expected[t]?.rows ?? "no table"}${expected[t]?.rows === actual[t]?.rows ? " (contents differ)" : ""}`);
}

/** Apply the plan to the in-memory copy, confirm nothing recorded as deleted is left, and return the SQL to import. */
export function checkRestore(db, plan) {
  db.exec(plan.sql);
  const problems = [];
  const orphans = db.prepare("PRAGMA foreign_key_check").all().length;
  if (orphans) problems.push(`${orphans} rows reference a missing row`);
  const has = (table, id) => db.prepare(`SELECT 1 FROM ${table} WHERE id = ?`).get(id);
  if (plan.deletedUsers.some((id) => has("users", id))) problems.push("a deleted account is still present");
  if (plan.deletedMaps.some((id) => has("maps", id))) problems.push("a deleted campaign is still present");
  return { problems, keys: referencedKeys(db), counts: tableCounts(db), expected: fingerprint(db), sql: dumpDatabase(db) };
}

// -------------------------------------------------------- unencrypted copies
/**
 * Read a backup made before this tool: a .sql file, or a folder with d1.sql and
 * campaign files named after the campaign id or the hash of the storage key.
 */
export function readLegacyBackup(path) {
  const folder = !statSync(path).isFile();
  const sql = readFileSync(folder ? join(path, "d1.sql") : path, "utf8");
  const files = folder
    ? readdirSync(path, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => join(e.parentPath, e.name))
    : [];
  const db = loadDump(sql);
  const names = new Map(db.prepare("SELECT id, r2_key FROM maps").all().map((m) => [m.r2_key, `${m.id}.json`]));
  const objects = {};
  const used = new Set([sha256(sql)]);
  for (const key of referencedKeys(db)) {
    const wanted = [names.get(key), `${sha256(key).slice(0, 24)}.json`];
    const found = files.filter((f) => wanted.includes(basename(f))).map((f) => readFileSync(f)).filter((data) => data.length);
    if (new Set(found.map(sha256)).size > 1) throw new Error(`Copies of the same campaign file differ in ${path}`);
    if (found[0]) {
      objects[key] = found[0];
      used.add(sha256(found[0]));
    }
  }
  const counts = tableCounts(db);
  const missingObjects = referencedKeys(db).length - Object.keys(objects).length;
  db.close();
  return {
    sql,
    objects,
    counts,
    missingObjects,
    leftOut: files.filter((f) => !used.has(sha256(readFileSync(f)))).map((f) => relative(path, f).replaceAll("\\", "/")),
  };
}

// ------------------------------------------------------------------ register
/** One hash for a file, or for every file in a folder with its relative path. */
export function hashPath(path) {
  if (statSync(path).isFile()) return sha256(readFileSync(path));
  const files = readdirSync(path, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name))
    .map((file) => `${relative(path, file).replaceAll("\\", "/")} ${sha256(readFileSync(file))}`)
    .sort();
  return sha256(files.join("\n"));
}

export function backupState(entry, now, present) {
  if (!present) return "file not found";
  if (now < entry.expiresAt) {
    return `${Math.ceil((new Date(entry.expiresAt) - new Date(now)) / DAY)} days left`;
  }
  return entry.class === "pre-launch" ? "OPERATOR REVIEW DUE" : "EXPIRED: delete after checking it is not needed";
}

export function legacyReviewState(publicLaunch, now) {
  if (!publicLaunch) return "not started (public launch date not recorded)";
  const due = addDays(publicLaunch, LEGACY_REVIEW_DAYS);
  return `${now < due ? "due" : "OPERATOR REVIEW DUE since"} ${due.slice(0, 10)}`;
}
