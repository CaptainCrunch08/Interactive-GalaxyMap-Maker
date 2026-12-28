/**
 * Backup and restore drill on disposable Cloudflare D1 and R2 resources.
 *
 *   node scripts/restore-drill.mjs
 *
 * Creates two small databases and one bucket named gmm-drill-*, fills them with
 * made-up data, runs both restore procedures from DEPLOYMENT.md, and deletes
 * what it created. Never touches staging or production. Uses a few hundred
 * operations, far inside the included D1 and R2 allowances.
 */
import { spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const NAME = `gmm-drill-${Date.now().toString(36)}`;
const COPY = `${NAME}-restored`;
const work = mkdtempSync(join(tmpdir(), "gmm-drill-"));
const env = {
  ...process.env,
  GMM_DRILL_NAME: NAME,
  GMM_BACKUP_DIR: join(work, "backups"),
  GMM_BACKUP_PASSPHRASE: randomBytes(24).toString("hex"),
  WRANGLER_WRITE_LOGS: "false",
};
const made = { databases: [], bucket: false, keys: new Set() };
let failures = 0;
let usage = { read: 0, written: 0 };

function check(label, ok, detail = "") {
  if (!ok) failures++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}${ok ? "" : `  ${detail}`}`);
}
const run = (script, args) => spawnSync(process.execPath, [script, ...args], { cwd: ROOT, env, encoding: "utf8", maxBuffer: 1 << 28 });
function wrangler(args) {
  const res = run(join(ROOT, "node_modules", "wrangler", "bin", "wrangler.js"), args);
  if (res.status !== 0) throw new Error(`wrangler ${args.slice(0, 3).join(" ")}: ${res.stderr || res.stdout}`);
  return res.stdout;
}
function tool(...args) {
  const res = run(join(ROOT, "scripts", "backup.mjs"), args);
  return { ok: res.status === 0, text: `${res.stdout}${res.stderr}` };
}
function mustTool(...args) {
  const res = tool(...args);
  if (!res.ok) throw new Error(`backup.mjs ${args[0]}: ${res.text}`);
  return res.text;
}
function sql(db, command) {
  const results = JSON.parse(wrangler(["d1", "execute", db, "--remote", "--json", "--command", command]));
  for (const { meta } of results) usage = { read: usage.read + (meta?.rows_read ?? 0), written: usage.written + (meta?.rows_written ?? 0) };
  return results.at(-1).results;
}
const importFile = (db, file) => wrangler(["d1", "execute", db, "--remote", "--file", file, "--yes"]);
const sha = (data) => createHash("sha256").update(data).digest("hex");
const pause = (ms) => new Promise((done) => setTimeout(done, ms));

function put(key, body) {
  const file = join(work, "object.json");
  writeFileSync(file, body);
  made.keys.add(key);
  wrangler(["r2", "object", "put", `${NAME}/${key}`, "--remote", "--file", file]);
}
const campaign = (id, rev) => JSON.stringify({ version: 1, name: `${id} ${rev}`, factions: [], systems: [], planets: [] });

function createDatabase(name) {
  const out = wrangler(["d1", "create", name]);
  made.databases.push(name);
  const id = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/.exec(out)?.[0];
  if (!id) throw new Error(`No database id in: ${out}`);
  const config = join(work, `${name}.toml`);
  writeFileSync(
    config,
    `name = "${name}"\ncompatibility_date = "2025-11-01"\n[[d1_databases]]\nbinding = "DB"\ndatabase_name = "${name}"\ndatabase_id = "${id}"\nmigrations_dir = '${join(ROOT, "migrations")}'\n`,
  );
  return config;
}

const T = "2026-12-01T00:00:00.000Z";
const state = (db) =>
  sql(
    db,
    `SELECT (SELECT group_concat(id) FROM (SELECT id FROM users ORDER BY id)) AS users,
            (SELECT group_concat(id || ':' || COALESCE(owner_user_id, '-')) FROM (SELECT * FROM maps ORDER BY id)) AS maps,
            (SELECT group_concat(user_id || ':' || role) FROM (SELECT * FROM map_access ORDER BY user_id)) AS access,
            (SELECT group_concat(user_id) FROM map_blocks) AS blocks,
            (SELECT COUNT(*) FROM account_bans) AS bans,
            (SELECT COUNT(*) FROM sessions) AS sessions,
            (SELECT COUNT(*) FROM map_share_links) AS links,
            (SELECT COUNT(*) FROM deletion_log) AS deletions`.replace(/\s+/g, " "),
  )[0];
const RECONCILED = {
  users: "banned,demoted,owner",
  maps: "handed-over:demoted,kept:owner",
  access: "demoted:viewer",
  blocks: "banned",
  bans: 1,
  sessions: 0,
  links: 0,
  deletions: 2,
};
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

async function main() {
  const config = createDatabase(NAME);
  wrangler(["r2", "bucket", "create", NAME]);
  made.bucket = true;
  wrangler(["d1", "migrations", "apply", NAME, "--remote", "--config", config]);
  console.log(`Created ${NAME}`);

  // The service as it was when the backup was taken.
  const maps = [["kept", "owner"], ["doomed", "leaver"], ["handed-over", "leaver"]];
  for (const [id] of maps) put(`revisions/${id}/1.json`, campaign(id, 1));
  sql(
    NAME,
    [
      ...["owner", "leaver", "banned", "demoted"].map((u) => `INSERT INTO users (id, google_sub, email, status, created_at, last_login_at) VALUES ('${u}', 'sub-${u}', '${u}@example.test', 'active', '${T}', '${T}')`),
      ...maps.map(([id, owner]) => `INSERT INTO maps (id, owner_email, owner_user_id, owner_player_id, name, r2_key, created_at, updated_at, revision) VALUES ('${id}', '', '${owner}', 'p-${owner}', '${id}', 'revisions/${id}/1.json', '${T}', '${T}', 1)`),
      ...maps.map(([id]) => `INSERT INTO map_revisions (map_id, revision, r2_key, created_at) VALUES ('${id}', 1, 'revisions/${id}/1.json', '${T}')`),
      ...["banned", "demoted"].map((u) => `INSERT INTO map_access (map_id, user_id, player_id, role, created_at) VALUES ('kept', '${u}', 'p-${u}', 'gm', '${T}')`),
      `INSERT INTO sessions VALUES ('old-session', 'leaver', '${T}', '${T}', '2099-01-01T00:00:00.000Z')`,
      `INSERT INTO map_share_links (token, map_id, role, created_at, created_by, expires_at) VALUES ('old-link', 'kept', 'viewer', '${T}', 'owner', '2099-01-01T00:00:00.000Z')`,
    ].join("; "),
  );

  const created = mustTool("create", "drill", "routine");
  const backup = /gmm-drill-routine-\S+\.gmmbak/.exec(created)[0];
  check("remote backup is created, encrypted, and verified", /3 campaigns, 3 campaign files/.test(created) && /Verified/.test(created), created);
  check("no user content is readable in the backup", !readFileSync(join(env.GMM_BACKUP_DIR, backup)).includes("example.test"));
  await pause(3000);
  const restorePoint = new Date().toISOString();
  const { bookmark } = JSON.parse(wrangler(["d1", "time-travel", "info", NAME, "--json"]));
  await pause(3000);

  // What users and owners did afterwards.
  put("revisions/kept/2.json", campaign("kept", 2));
  sql(
    NAME,
    [
      `INSERT OR IGNORE INTO r2_gc (r2_key, not_before) VALUES ('revisions/doomed/1.json', '${T}')`,
      `UPDATE maps SET owner_user_id = 'demoted', owner_player_id = 'p-demoted' WHERE id = 'handed-over'`,
      `DELETE FROM map_revisions WHERE map_id = 'doomed'`,
      `INSERT INTO deletion_log VALUES ('campaign', 'doomed', '${new Date().toISOString()}'), ('account', 'leaver', '${new Date().toISOString()}')`,
      `DELETE FROM maps WHERE id = 'doomed'`,
      `DELETE FROM sessions`,
      `DELETE FROM users WHERE id = 'leaver'`,
      `DELETE FROM map_access WHERE user_id = 'banned'`,
      `UPDATE map_access SET role = 'viewer' WHERE user_id = 'demoted'`,
      `INSERT INTO map_blocks (map_id, user_id, player_id, created_at) VALUES ('kept', 'banned', 'p-banned', '${T}')`,
      `INSERT INTO account_bans VALUES ('${sha("sub-banned")}', 'kept', '${T}')`,
      `INSERT INTO map_revisions (map_id, revision, r2_key, created_at) VALUES ('kept', 2, 'revisions/kept/2.json', '${T}')`,
      `UPDATE maps SET revision = 2, r2_key = 'revisions/kept/2.json' WHERE id = 'kept'`,
    ].join("; "),
  );

  const recorded = mustTool("records", "drill");
  const records = /gmm-drill-records-\S+\.gmmrec/.exec(recorded)[0];
  check("deletions and permissions are saved outside the database, encrypted", /2 recorded deletions, 1 memberships, 1 bans/.test(recorded), recorded);
  check("the saved records verify on their own", /2 recorded deletions/.test(tool("verify", records).text));

  console.log("\nRestore from the encrypted backup into a new database");
  const prepared = join(work, "prepared");
  mustTool("prepare-restore", backup, records, prepared);
  check("status reports the unencrypted folder", tool("status").text.includes(`UNENCRYPTED FILES in ${prepared}`));
  createDatabase(COPY);
  check("an empty database does not pass the reopening check", !tool("check-restored", "drill", prepared, COPY).ok);
  importFile(COPY, join(prepared, "restore.sql"));
  wrangler(["r2", "object", "delete", `${NAME}/revisions/kept/1.json`, "--remote"]);
  const lost = tool("check-restored", "drill", prepared, COPY);
  check("a campaign file missing from storage does not pass", !lost.ok && /missing from storage: revisions\/kept\/1/.test(lost.text), lost.text);
  for (const { key, file } of JSON.parse(readFileSync(join(prepared, "objects.json"), "utf8"))) {
    if (key === "revisions/kept/1.json") wrangler(["r2", "object", "put", `${NAME}/${key}`, "--remote", "--file", join(prepared, file)]);
  }
  sql(COPY, `INSERT INTO sessions VALUES ('sneaky', 'owner', '${T}', '${T}', '2099-01-01T00:00:00.000Z')`);
  const open = tool("check-restored", "drill", prepared, COPY);
  check("an unexpected session does not pass", !open.ok && /sessions: 1 rows, expected 0/.test(open.text), open.text);
  sql(COPY, "DELETE FROM sessions");
  const passed = tool("check-restored", "drill", prepared, COPY);
  check("the restored database and files match the prepared copy", passed.ok, passed.text);
  const copy = state(COPY);
  check("deletions, roles, bans, sessions, and links are reconciled", same(copy, RECONCILED), JSON.stringify(copy));
  const [kept] = sql(COPY, "SELECT m.revision, m.r2_key FROM maps m WHERE id = 'kept'");
  check("the restored campaign has a revision above the newer one", kept.revision === 3 && kept.r2_key === "revisions/kept/1.json", JSON.stringify(kept));

  console.log("\nRestore in place with Time Travel");
  wrangler(["d1", "time-travel", "restore", NAME, "--bookmark", bookmark]);
  const raw = state(NAME);
  check("Time Travel alone erases the log and brings back deleted data", raw.deletions === 0 && raw.users.includes("leaver") && raw.maps.includes("doomed") && raw.sessions === 1, JSON.stringify(raw));
  const forgot = tool("records", "drill");
  check("saving records from that state is refused", !forgot.ok && /account leaver/.test(forgot.text) && /campaign doomed/.test(forgot.text), forgot.text);
  check("the earlier records are intact", /2 recorded deletions/.test(tool("verify", records).text));
  const reapply = join(work, "reapply");
  mustTool("reapply-deletions", "drill", records, reapply, restorePoint);
  check("the unreconciled database does not pass", !tool("check-restored", "drill", reapply).ok);
  importFile(NAME, join(reapply, "reapply.sql"));
  const again = tool("check-restored", "drill", reapply);
  check("the reconciled database passes", again.ok, again.text);
  const live = state(NAME);
  check("both procedures end in the same state", same(live, RECONCILED), JSON.stringify(live));

  for (const folder of [prepared, reapply]) mustTool("cleanup", folder);
  check("no unencrypted folder is left", !tool("status").text.includes("UNENCRYPTED"));
  console.log(`\nD1 usage reported by queries: ${usage.read} rows read, ${usage.written} rows written; ${made.keys.size + 1} R2 writes`);
}

try {
  mkdirSync(env.GMM_BACKUP_DIR);
  await main();
} catch (err) {
  check("drill completed", false, err.message);
} finally {
  // Only what this run created, by its unique name.
  const attempt = (args) => {
    try {
      wrangler(args);
    } catch (err) {
      check(`cleanup: ${args.join(" ")}`, false, err.message);
    }
  };
  for (const db of made.databases) attempt(["d1", "delete", db, "--skip-confirmation"]);
  if (made.bucket) {
    for (const key of made.keys) attempt(["r2", "object", "delete", `${NAME}/${key}`, "--remote"]);
    attempt(["r2", "bucket", "delete", NAME]);
  }
  rmSync(work, { recursive: true, force: true });
  const left = `${wrangler(["d1", "list"])}${wrangler(["r2", "bucket", "list"])}`;
  check("disposable databases and bucket are gone", !left.includes(NAME));
  check("local working files are gone", !readdirSync(tmpdir()).some((f) => f.startsWith("gmm-export-")));
}
console.log(failures ? `\n${failures} check(s) failed` : "\nAll checks passed");
process.exit(failures ? 1 : 0);
