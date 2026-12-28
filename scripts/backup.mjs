/**
 * Operator backups of D1 and R2. See "Data retention and backups" in DEPLOYMENT.md.
 *
 *   node scripts/backup.mjs create <env> <routine|pre-launch>
 *   node scripts/backup.mjs verify <backup or records name>
 *   node scripts/backup.mjs status
 *   node scripts/backup.mjs adopt <file or folder> <env> <routine|pre-launch> <taken YYYY-MM-DD>
 *   node scripts/backup.mjs encrypt <registered name>       # encrypted copy of an older backup
 *   node scripts/backup.mjs launch <YYYY-MM-DD>
 *   node scripts/backup.mjs records <env> [--accept-recreated]
 *   node scripts/backup.mjs prepare-restore <backup> <records> <new folder> [--accept-gap] [--accept-old-records]
 *   node scripts/backup.mjs reapply-deletions <env> <records> <new folder> <restored-to ISO time> [same flags]
 *   node scripts/backup.mjs check-restored <env> <prepared folder> [new database name] [--accept-missing-files]
 *   node scripts/backup.mjs cleanup <prepared folder>
 *
 * <env> is staging, production, local, or drill (a disposable database and
 * bucket named by GMM_DRILL_NAME; see restore-drill.mjs).
 *
 * Reads Cloudflare but never writes to it: restores are prepared here and run
 * by the operator. Never deletes a backup; `cleanup` removes only the
 * unencrypted working folders this script made. Backups go to GMM_BACKUP_DIR
 * (default: ~/galaxy-backups), which must be outside any repository.
 * The passphrase is prompted for, or read from GMM_BACKUP_PASSPHRASE.
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import {
  applyMigrations,
  assertNotSynced,
  assertOutsideRepository,
  backupState,
  checkBackup,
  checkRestore,
  expiryFor,
  fingerprint,
  hashPath,
  legacyReviewState,
  loadDump,
  missingDeletions,
  openBackup,
  pendingMigrations,
  planRestore,
  readLegacyBackup,
  recordsFrom,
  referencedKeys,
  restoreDifferences,
  sealBackup,
  sha256,
  tableCounts,
} from "./backupLib.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const TARGETS = {
  staging: { db: "galaxy-map-saves-staging", env: [], where: "--remote" },
  production: { db: "galaxy-map-saves", env: ["--env", "production"], where: "--remote" },
  local: { db: "galaxy-map-saves-staging", env: [], where: "--local" },
};
/** Records older than this may miss deletions made since. */
const RECORDS_MAX_AGE_MS = 60 * 60 * 1000;
const flags = process.argv.slice(2).filter((a) => a.startsWith("--"));
const [command, ...args] = process.argv.slice(2).filter((a) => !a.startsWith("--"));

const backupDir = () => {
  const dir = assertOutsideRepository(process.env.GMM_BACKUP_DIR || join(homedir(), "galaxy-backups"));
  mkdirSync(dir, { recursive: true });
  return dir;
};
const registerPath = () => join(backupDir(), "register.json");
const readRegister = () => ({
  publicLaunch: null,
  backups: [],
  records: [],
  workFolders: [],
  ...(existsSync(registerPath()) ? JSON.parse(readFileSync(registerPath(), "utf8")) : {}),
});
const writeRegister = (register) => writeFileSync(registerPath(), `${JSON.stringify(register, null, 2)}\n`);
const stamp = (iso) => `${iso.replace(/[:.]/g, "").slice(0, 17)}Z`;

function target(name) {
  if (name === "drill") {
    const db = process.env.GMM_DRILL_NAME ?? "";
    if (!/^gmm-drill-[a-z0-9-]+$/.test(db)) throw new Error("GMM_DRILL_NAME must start with gmm-drill-");
    return { db, env: [], where: "--remote" };
  }
  if (!Object.hasOwn(TARGETS, name ?? "")) throw new Error("Choose staging, production, or local");
  return TARGETS[name];
}

function wrangler(argv) {
  // Run without a shell so object keys are never interpreted. Wrangler's debug
  // logs would otherwise keep unencrypted copies of queries and results.
  const bin = join(ROOT, "node_modules", "wrangler", "bin", "wrangler.js");
  return spawnSync(process.execPath, [bin, ...argv], {
    cwd: ROOT,
    maxBuffer: 1 << 29,
    env: { ...process.env, WRANGLER_WRITE_LOGS: "false" },
  });
}

function exportDatabase({ db, env, where }) {
  const work = mkdtempSync(join(tmpdir(), "gmm-export-"));
  try {
    const file = join(work, "d1.sql");
    const res = wrangler(["d1", "export", db, where, ...env, "--output", file]);
    if (res.status !== 0) throw new Error(`Database export failed: ${res.stderr}`);
    return readFileSync(file, "utf8");
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

/** A stored campaign file, or null if it does not exist. */
function readObject(source, key) {
  const res = wrangler(["r2", "object", "get", `${source.db}/${key.replaceAll("%", "%25")}`, source.where, "--pipe"]);
  if (res.status === 0) return res.stdout;
  if (/does not exist/i.test(`${res.stderr}${res.stdout}`)) return null;
  throw new Error(`Could not read a campaign file: ${res.stderr}`);
}

const migrationFiles = () =>
  readdirSync(join(ROOT, "migrations"))
    .filter((f) => f.endsWith(".sql"))
    .sort()
    .map((name) => ({ name, sql: readFileSync(join(ROOT, "migrations", name), "utf8") }));

async function hiddenPrompt(label) {
  if (!process.stdin.isTTY) throw new Error("Set GMM_BACKUP_PASSPHRASE or run this in a terminal");
  const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: true });
  process.stdout.write(label);
  rl._writeToOutput = () => undefined;
  const answer = await new Promise((done) => rl.question("", done));
  rl.close();
  process.stdout.write("\n");
  return answer;
}

let secret;
async function passphrase(confirm = false) {
  if (process.env.GMM_BACKUP_PASSPHRASE) return process.env.GMM_BACKUP_PASSPHRASE;
  if (secret) return secret;
  const first = await hiddenPrompt("Backup passphrase: ");
  if (confirm && (await hiddenPrompt("Repeat passphrase: ")) !== first) throw new Error("Passphrases do not match");
  return (secret = first);
}

/** A backup or records file: a path, or a name in the backup folder. */
function locate(name) {
  const path = name && existsSync(name) ? resolve(name) : join(backupDir(), name ?? "");
  if (!name || !existsSync(path)) throw new Error(`${name ?? "Backup"} not found`);
  return path;
}

/** A new folder for unencrypted files, listed by `status` until it is cleaned up. */
function workFolder(path) {
  if (!path) throw new Error("Choose a new folder for the prepared files");
  const dir = assertOutsideRepository(path);
  assertNotSynced(dir);
  if (existsSync(dir)) throw new Error(`${dir} already exists; choose a new folder`);
  const register = readRegister();
  register.workFolders.push({ path: dir, createdAt: new Date().toISOString() });
  writeRegister(register);
  mkdirSync(dir, { recursive: true });
  return dir;
}

/** Write an encrypted backup, read it back, and register it. Returns its path. */
function saveBackup({ header, sql, objects }, key, extra = {}) {
  const file = extra.encryptedFrom
    ? `${extra.encryptedFrom.replace(/\.sql$/, "")}.gmmbak`
    : `gmm-${header.environment}-${header.class}-${stamp(header.createdAt)}.gmmbak`;
  const path = join(backupDir(), file);
  writeFileSync(path, sealBackup({ header, sql, objects }, key), { flag: "wx" });
  const written = readFileSync(path);
  const opened = openBackup(written, key);
  const problems = checkBackup(opened);
  if (opened.sql !== sql) problems.push("the database export differs from the original");
  for (const [name, data] of Object.entries(objects)) {
    if (!opened.objects[name]?.equals(data)) problems.push("a campaign file differs from the original");
  }
  const register = readRegister();
  register.backups.push({
    name: file,
    environment: header.environment,
    class: header.class,
    createdAt: header.createdAt,
    expiresAt: header.expiresAt,
    encrypted: true,
    sha256: sha256(written),
    verifiedAt: problems.length ? null : new Date().toISOString(),
    ...extra,
  });
  writeRegister(register);
  console.log(`Saved ${path}`);
  console.log(`  ${header.counts.maps ?? 0} campaigns, ${header.objects} campaign files, scheduled expiry ${header.expiresAt.slice(0, 10)}`);
  if (header.missingObjects) console.log(`  WARNING: ${header.missingObjects} referenced campaign files are not in it`);
  if (problems.length) throw new Error(`Verification failed:\n  ${problems.join("\n  ")}`);
  console.log("  Verified: decrypts, database loads, counts and campaign files match");
  return path;
}

async function create(name, kind) {
  const source = target(name);
  const createdAt = new Date().toISOString();
  const expiresAt = expiryFor(kind, createdAt);
  backupDir();
  const key = await passphrase(true);

  const sql = exportDatabase(source);
  const db = loadDump(sql);
  const keys = referencedKeys(db);
  const objects = {};
  for (const [i, k] of keys.entries()) {
    const data = readObject(source, k);
    if (data) objects[k] = data;
    if ((i + 1) % 10 === 0) console.log(`  ${i + 1} of ${keys.length} campaign files`);
  }
  const count = Object.keys(objects).length;
  const header = {
    format: 1, environment: name, class: kind, createdAt, expiresAt,
    counts: tableCounts(db), objects: count, missingObjects: keys.length - count,
  };
  db.close();
  saveBackup({ header, sql, objects }, key);
}

async function encrypt(name) {
  const entry = readRegister().backups.find((b) => b.name === basename(name ?? ""));
  if (!entry) throw new Error("Register it first with adopt");
  if (entry.encrypted) throw new Error("It is already encrypted");
  const path = locate(entry.name);
  if (hashPath(path) !== entry.sha256) throw new Error("FAILED: contents differ from the registered SHA-256");
  const { sql, objects, counts, missingObjects, leftOut } = readLegacyBackup(path);
  const header = {
    format: 1, environment: entry.environment, class: entry.class, createdAt: entry.createdAt, expiresAt: entry.expiresAt,
    counts, objects: Object.keys(objects).length, missingObjects,
  };
  saveBackup({ header, sql, objects }, await passphrase(true), { encryptedFrom: entry.name });
  if (hashPath(path) !== entry.sha256) throw new Error("FAILED: the original changed while it was being read");
  console.log("  Compared with the original: database and campaign files are identical");
  if (leftOut.length) console.log(`  Not included, because a restore does not use them:\n    ${leftOut.join("\n    ")}`);
  console.log(`The original ${entry.name} was not changed. Keep it until you have run verify on the encrypted copy.`);
}

async function verify(name) {
  const path = locate(name);
  const register = readRegister();
  const entry = [...register.backups, ...register.records].find((b) => b.name === basename(path));
  if (!entry) console.log("Not in the register: comparing its contents only");
  else if (hashPath(path) !== entry.sha256) throw new Error("FAILED: contents differ from the registered SHA-256");
  if (path.endsWith(".gmmrec")) {
    const records = await readRecords(path);
    console.log(`Verified: decrypts, ${records.entries.length} recorded deletions as of ${records.exportedAt}`);
  } else if (path.endsWith(".gmmbak")) {
    const problems = checkBackup(openBackup(readFileSync(path), await passphrase()));
    if (problems.length) throw new Error(`FAILED:\n  ${problems.join("\n  ")}`);
    console.log("Verified: decrypts, database loads, counts and campaign files match");
  } else {
    console.log("Unencrypted copy: SHA-256 matches the register. Contents were not test-loaded.");
  }
  if (entry) {
    entry.verifiedAt = new Date().toISOString();
    writeRegister(register);
  }
}

const leftoverExports = () =>
  readdirSync(tmpdir(), { withFileTypes: true }).filter((e) => e.isDirectory() && e.name.startsWith("gmm-export-")).map((e) => join(tmpdir(), e.name));

function status() {
  const now = new Date().toISOString();
  const register = readRegister();
  console.log(`Backups in ${backupDir()}`);
  for (const b of [...register.backups].sort((x, y) => x.expiresAt.localeCompare(y.expiresAt))) {
    console.log(`- ${b.name}`);
    console.log(`    ${b.environment}, ${b.class}, taken ${b.createdAt.slice(0, 10)}, scheduled ${b.expiresAt.slice(0, 10)}: ${backupState(b, now, existsSync(join(backupDir(), b.name)))}`);
    const copy = register.backups.find((c) => c.encryptedFrom === b.name && c.verifiedAt && existsSync(join(backupDir(), c.name)));
    console.log(`    ${b.encrypted ? "encrypted" : copy ? `NOT ENCRYPTED; encrypted copy: ${copy.name}` : "NOT ENCRYPTED"}, ${b.verifiedAt ? `last verified ${b.verifiedAt.slice(0, 10)}` : "never verified"}`);
  }
  if (register.backups.length === 0) console.log("  none registered");
  const records = register.records.filter((r) => existsSync(join(backupDir(), r.name)));
  for (const environment of new Set(records.map((r) => r.environment))) {
    const all = records.filter((r) => r.environment === environment).sort((x, y) => y.exportedAt.localeCompare(x.exportedAt));
    console.log(`Deletion and permission records, ${environment}: ${all[0].name}`);
    for (const r of all) if (now >= expiryFor("routine", r.exportedAt)) console.log(`    EXPIRED after 30 days: ${r.name}`);
  }
  for (const path of [...register.workFolders.map((w) => w.path).filter(existsSync), ...leftoverExports()]) {
    console.log(`UNENCRYPTED FILES in ${path}: run cleanup on it when the restore is finished`);
  }
  console.log(`Legacy campaign review: ${legacyReviewState(register.publicLaunch, now)}`);
  console.log("Nothing is deleted automatically.");
}

function adopt(path, environment, kind, taken) {
  target(environment);
  if (!path || !existsSync(path)) throw new Error("Backup not found");
  if (dirname(resolve(path)) !== backupDir()) throw new Error(`Move it into ${backupDir()} first`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(taken ?? "")) throw new Error("Give the date it was taken as YYYY-MM-DD");
  const register = readRegister();
  const name = basename(path);
  if (register.backups.some((b) => b.name === name)) throw new Error("Already registered");
  const createdAt = new Date(`${taken}T00:00:00Z`).toISOString();
  const entry = {
    name, environment, class: kind, createdAt,
    expiresAt: expiryFor(kind, createdAt),
    encrypted: name.endsWith(".gmmbak"),
    sha256: hashPath(path),
    verifiedAt: null,
  };
  register.backups.push(entry);
  writeRegister(register);
  console.log(`Registered ${name}; scheduled ${entry.expiresAt.slice(0, 10)}. The backup itself was not changed.`);
}

function launch(date) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date ?? "") || Number.isNaN(Date.parse(date))) throw new Error("Give the launch date as YYYY-MM-DD");
  const register = readRegister();
  register.publicLaunch = new Date(`${date}T00:00:00Z`).toISOString();
  writeRegister(register);
  console.log(`Legacy campaign review: ${legacyReviewState(register.publicLaunch, new Date().toISOString())}`);
}

async function readRecords(name, environment) {
  const path = locate(name);
  const entry = readRegister().records.find((r) => r.name === basename(path));
  if (entry && hashPath(path) !== entry.sha256) throw new Error("The records file differs from its registered SHA-256");
  const { header, objects } = openBackup(readFileSync(path), await passphrase());
  if (header.class !== "records") throw new Error("That is a backup, not a records file");
  if (environment && header.environment !== environment) throw new Error(`The records are from ${header.environment}, not ${environment}`);
  return JSON.parse(objects["records.json"].toString("utf8"));
}

async function records(name) {
  const source = target(name);
  const dir = backupDir();
  const key = await passphrase(true);
  const exportedAt = new Date().toISOString();
  const db = loadDump(exportDatabase(source));
  const out = recordsFrom(db, name, exportedAt);
  db.close();

  const register = readRegister();
  const last = register.records
    .filter((r) => r.environment === name && existsSync(join(dir, r.name)))
    .sort((x, y) => x.exportedAt.localeCompare(y.exportedAt))
    .at(-1);
  const { gone, back } = missingDeletions(out, last && (await readRecords(last.name, name)));
  if (back.length && !flags.includes("--accept-recreated")) {
    throw new Error(
      `STOPPED: recorded as deleted in ${last.name}, but present now without a record:\n  ${back.map((e) => `${e.kind} ${e.id}`).join("\n  ")}\n` +
        `A restore may have brought them back. Keep the service closed and use ${last.name}. Only if their owners created them again, rerun with --accept-recreated.`,
    );
  }
  if (gone.length) {
    console.log(`WARNING: the live log has lost ${gone.length} deletions recorded in ${last.name}. They were carried over, but later ones may be missing.`);
    out.entries.push(...gone);
    out.coverageFrom = null;
  }

  const body = Buffer.from(JSON.stringify(out));
  const file = `gmm-${name}-records-${stamp(exportedAt)}.gmmrec`;
  writeFileSync(join(dir, file), sealBackup({ header: { format: 1, environment: name, class: "records", createdAt: exportedAt }, sql: "", objects: { "records.json": body } }, key), { flag: "wx" });
  const written = readFileSync(join(dir, file));
  if (!openBackup(written, key).objects["records.json"].equals(body)) throw new Error("Verification failed");
  register.records.push({ name: file, environment: name, exportedAt, sha256: sha256(written), verifiedAt: new Date().toISOString() });
  writeRegister(register);
  console.log(`Saved ${join(dir, file)}`);
  console.log(`  ${out.entries.length} recorded deletions, ${out.access.length} memberships, ${out.bans.length} bans; encrypted and verified`);
  if (!out.coverageFrom) console.log("  Deletions before now are not fully recorded there");
}

/** Print the plan and stop where the records cannot rule out an unrecorded deletion. */
function reviewPlan(plan, saved) {
  if (Date.now() - Date.parse(saved.exportedAt) > RECORDS_MAX_AGE_MS && !flags.includes("--accept-old-records")) {
    throw new Error(
      `STOPPED: these records are from ${saved.exportedAt}. Close the service and save new ones. Only if the live database cannot be read, rerun with --accept-old-records; later deletions, removals, and bans will then be unknown.`,
    );
  }
  console.log(`Left out because they were deleted: ${plan.deletedUsers.length} accounts, ${plan.deletedMaps.length} campaigns`);
  if (plan.membersLeftOut) console.log(`Memberships left out because the account is newer than this copy: ${plan.membersLeftOut}`);
  if (plan.unowned.length) console.log(`Restored without an owner and hidden until reassigned:\n  ${plan.unowned.join("\n  ")}`);
  const { users, maps } = plan.unexplained;
  if (users.length + maps.length === 0) return;
  console.log("In this copy, not in the live database, and not recorded as deleted:");
  for (const id of users) console.log(`  account ${id}`);
  for (const id of maps) console.log(`  campaign ${id}`);
  if (plan.gap && !flags.includes("--accept-gap")) {
    throw new Error(
      `STOPPED: deletions were only recorded from ${plan.coveredFrom}, after this copy. The items above may have been deleted by their owners. Review them, then rerun with --accept-gap to restore them.`,
    );
  }
  console.log("They will be restored.");
}

function writePrepared(dir, expected, objects) {
  writeFileSync(join(dir, "expected.json"), JSON.stringify({ tables: expected, objects }, null, 2));
  console.log("These files are NOT encrypted. Run cleanup on the folder when the restore is finished.");
}

async function prepareRestore(name, recordsName, out) {
  if (!name || !recordsName) throw new Error("Give the backup and the records file");
  const opened = openBackup(readFileSync(locate(name)), await passphrase());
  const problems = checkBackup(opened);
  if (problems.length) throw new Error(`Backup failed verification:\n  ${problems.join("\n  ")}`);
  const { header, sql, objects } = opened;
  const saved = await readRecords(recordsName, header.environment);
  const db = loadDump(sql);
  const pending = pendingMigrations(db, migrationFiles());
  applyMigrations(db, pending, saved);
  const plan = planRestore(db, saved, header.createdAt);
  console.log(`${header.environment} backup from ${header.createdAt}; records from ${saved.exportedAt}`);
  if (pending.length) console.log(`Brought to the current schema with ${pending.length} migrations`);
  reviewPlan(plan, saved);
  const result = checkRestore(db, plan);
  db.close();
  if (result.problems.length) throw new Error(`Prepared restore is not consistent:\n  ${result.problems.join("\n  ")}`);

  const dir = workFolder(out);
  writeFileSync(join(dir, "restore.sql"), result.sql);
  mkdirSync(join(dir, "objects"));
  const index = [];
  for (const key of result.keys.filter((k) => objects[k])) {
    const file = `objects/${sha256(key).slice(0, 32)}.json`;
    writeFileSync(join(dir, file), objects[key]);
    index.push({ key, file, sha256: sha256(objects[key]) });
  }
  writeFileSync(join(dir, "objects.json"), JSON.stringify(index, null, 2));
  console.log(`Wrote restore.sql and ${index.length} campaign files to ${dir}`);
  writePrepared(dir, result.expected, result.keys.map((key) => ({ key, sha256: index.find((o) => o.key === key)?.sha256 })));
  console.log("Nothing was restored. Follow the restore steps in DEPLOYMENT.md.");
}

async function reapplyDeletions(name, recordsName, out, restoredTo) {
  const source = target(name);
  if (!recordsName || !restoredTo || Number.isNaN(Date.parse(restoredTo))) {
    throw new Error("Give the records file, a new folder, and the time restored to");
  }
  const saved = await readRecords(recordsName, name);
  const db = loadDump(exportDatabase(source));
  const pending = pendingMigrations(db, migrationFiles());
  if (pending.length) throw new Error(`Apply the pending migrations first: ${pending.map((m) => m.name).join(", ")}`);
  const plan = planRestore(db, saved, new Date(restoredTo).toISOString());
  reviewPlan(plan, saved);
  const result = checkRestore(db, plan);
  db.close();
  if (result.problems.length) throw new Error(result.problems.join("\n"));
  const dir = workFolder(out);
  writeFileSync(join(dir, "reapply.sql"), plan.sql);
  console.log(`Wrote ${join(dir, "reapply.sql")}. It has not been run.`);
  writePrepared(dir, result.expected, result.keys.map((key) => ({ key })));
}

/** The gate before reopening: the live database must equal the prepared one, table by table. */
function checkRestored(name, folder, database) {
  const source = target(name);
  if (!folder || !existsSync(join(folder, "expected.json"))) throw new Error("Give the folder with the prepared files");
  const expected = JSON.parse(readFileSync(join(folder, "expected.json"), "utf8"));
  const db = loadDump(exportDatabase(database ? { ...source, db: database, env: [] } : source));
  const problems = restoreDifferences(expected.tables, fingerprint(db));
  db.close();
  const missing = [];
  for (const { key, sha256: hash } of expected.objects) {
    const data = readObject(source, key);
    if (!data) missing.push(`campaign file missing from storage: ${key}`);
    else if (hash && sha256(data) !== hash) problems.push(`campaign file differs from the backup: ${key}`);
  }
  if (missing.length && flags.includes("--accept-missing-files")) console.log(missing.join("\n"));
  else problems.push(...missing);
  if (problems.length) throw new Error(`KEEP THE SERVICE CLOSED. The restored data does not match:\n  ${problems.join("\n  ")}`);
  console.log(`Matches the prepared restore: ${Object.keys(expected.tables).length} tables and ${expected.objects.length} campaign files.`);
  console.log("Deletions, permissions, bans, and sessions are reconciled. The service can be reopened after approval.");
}

function cleanup(folder) {
  const dir = resolve(folder ?? "");
  const register = readRegister();
  if (!folder || !(register.workFolders.some((w) => w.path === dir) || leftoverExports().includes(dir))) {
    throw new Error("Only an unencrypted working folder listed by status can be cleaned up");
  }
  rmSync(dir, { recursive: true, force: true });
  if (existsSync(dir)) throw new Error(`${dir} could not be removed completely`);
  register.workFolders = register.workFolders.filter((w) => w.path !== dir);
  writeRegister(register);
  console.log(`Removed ${dir}. Deleted files can be recoverable on a disk without full-disk encryption.`);
}

const commands = {
  create, verify, status, adopt, encrypt, launch, records, cleanup,
  "prepare-restore": prepareRestore,
  "reapply-deletions": reapplyDeletions,
  "check-restored": checkRestored,
};
try {
  if (!Object.hasOwn(commands, command ?? "")) {
    throw new Error(`Usage: node scripts/backup.mjs <${Object.keys(commands).join("|")}> … (see the top of this file)`);
  }
  await commands[command](...args);
} catch (err) {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
}
