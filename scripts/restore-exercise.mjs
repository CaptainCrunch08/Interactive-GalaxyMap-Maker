/**
 * Disposable D1/R2 backup restoration exercise.
 *
 *   node scripts/restore-exercise.mjs
 *
 * Uses isolated databases and buckets created for this run. Does not touch
 * staging or production. Deletes the disposable resources afterwards.
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";

const SRC_DB = "gmm-restore-src";
const DST_DB = "gmm-restore-dst";
const SRC_R2 = "gmm-restore-src";
const DST_R2 = "gmm-restore-dst";
const work = join(tmpdir(), `gmm-restore-${Date.now()}`);
mkdirSync(work, { recursive: true });

function wrangler(args, opts = {}) {
  const res = spawnSync(["npx", "wrangler", ...args].join(" "), {
    encoding: "utf8",
    shell: true,
    ...opts,
  });
  if (res.status !== 0) {
    throw new Error(`${args.join(" ")}\n${res.stderr || res.stdout}`);
  }
  return res.stdout;
}

function d1(db, sql) {
  const out = wrangler([
    "d1",
    "execute",
    db,
    "--remote",
    "--json",
    "--command",
    `"${sql.replace(/\s+/g, " ")}"`,
  ]);
  return JSON.parse(out)[0].results;
}

function d1File(db, file) {
  wrangler(["d1", "execute", db, "--remote", "--file", file, "--yes"]);
}

async function loadParser() {
  const outfile = join(work, "parse.mjs");
  await build({
    stdin: {
      contents: `export { parseCampaignJson } from "./src/lib/io";`,
      resolveDir: process.cwd(),
      loader: "ts",
    },
    bundle: true,
    format: "esm",
    platform: "node",
    outfile,
    logLevel: "silent",
  });
  return import(pathToFileURL(outfile).href);
}

function campaign(name, marker) {
  return {
    version: 1,
    name,
    factions: [{ id: "f1", name: "Alpha", color: "#4aa", symbolIds: [] }],
    systems: [{ id: "s1", name: "Home", x: 0, y: 0, notes: "" }],
    planets: [],
    marker,
  };
}

try {
  for (const db of [SRC_DB, DST_DB]) {
    for (const file of [
      "0001_maps.sql",
      "0002_map_sharing.sql",
      "0003_share_links.sql",
      "0004_map_revisions.sql",
      "0005_limits.sql",
      "0006_accounts.sql",
      "0007_map_blocks.sql",
      "0008_campaign_roles.sql",
      "0009_map_actions.sql",
    ]) {
      d1File(db, join("migrations", file));
    }
  }

  const rev1 = JSON.stringify(campaign("Restore Galaxy", 1));
  const rev2 = JSON.stringify(campaign("Restore Galaxy", 2));
  const key1 = "revisions/restore-map/rev1.json";
  const key2 = "revisions/restore-map/rev2.json";
  writeFileSync(join(work, "rev1.json"), rev1);
  writeFileSync(join(work, "rev2.json"), rev2);
  wrangler(["r2", "object", "put", `${SRC_R2}/${key1}`, "--remote", "--file", join(work, "rev1.json")]);
  wrangler(["r2", "object", "put", `${SRC_R2}/${key2}`, "--remote", "--file", join(work, "rev2.json")]);

  d1(
    SRC_DB,
    `INSERT INTO users (id, google_sub, email, display_name, status, created_at, last_login_at)
     VALUES ('owner-1', 'sub-owner', 'owner@example.test', 'Owner', 'active', '2026-12-20T00:00:00Z', '2026-12-20T00:00:00Z'),
            ('player-1', 'sub-player', 'player@example.test', 'Player', 'active', '2026-12-20T00:00:00Z', '2026-12-20T00:00:00Z')`,
  );
  d1(
    SRC_DB,
    `INSERT INTO maps (id, owner_email, owner_user_id, owner_player_id, name, r2_key, created_at, updated_at, revision, size_bytes)
     VALUES ('restore-map', '', 'owner-1', 'pid-owner', 'Restore Galaxy', '${key2}', '2026-12-20T00:00:00Z', '2026-12-20T00:01:00Z', 2, ${rev2.length})`,
  );
  d1(
    SRC_DB,
    `INSERT INTO map_revisions (map_id, revision, r2_key, created_at)
     VALUES ('restore-map', 1, '${key1}', '2026-12-20T00:00:00Z'),
            ('restore-map', 2, '${key2}', '2026-12-20T00:01:00Z')`,
  );
  d1(
    SRC_DB,
    `INSERT INTO map_access (map_id, user_id, player_id, role, display_name, created_at)
     VALUES ('restore-map', 'player-1', 'pid-player', 'player', 'Player', '2026-12-20T00:00:00Z')`,
  );

  const dump = join(work, "src.sql");
  wrangler(["d1", "export", SRC_DB, "--remote", "--output", dump]);
  wrangler(["r2", "object", "get", `${SRC_R2}/${key1}`, "--remote", "--file", join(work, "bak-rev1.json")]);
  wrangler(["r2", "object", "get", `${SRC_R2}/${key2}`, "--remote", "--file", join(work, "bak-rev2.json")]);

  wrangler(["d1", "execute", DST_DB, "--remote", "--command", `"DROP TABLE IF EXISTS map_actions; DROP TABLE IF EXISTS map_blocks; DROP TABLE IF EXISTS account_bans; DROP TABLE IF EXISTS registration_eligibility; DROP TABLE IF EXISTS map_share_links; DROP TABLE IF EXISTS map_access; DROP TABLE IF EXISTS map_members; DROP TABLE IF EXISTS map_revisions; DROP TABLE IF EXISTS r2_gc; DROP TABLE IF EXISTS rate_limits; DROP TABLE IF EXISTS sessions; DROP TABLE IF EXISTS maps; DROP TABLE IF EXISTS beta_testers; DROP TABLE IF EXISTS users;"`]);
  // D1 dumps create maps (which references users) before the users table.
  const importSql = join(work, "dst-import.sql");
  writeFileSync(importSql, `PRAGMA foreign_keys=OFF;\n${readFileSync(dump, "utf8")}`);
  d1File(DST_DB, importSql);
  wrangler(["r2", "object", "put", `${DST_R2}/${key1}`, "--remote", "--file", join(work, "bak-rev1.json")]);
  wrangler(["r2", "object", "put", `${DST_R2}/${key2}`, "--remote", "--file", join(work, "bak-rev2.json")]);

  const maps = d1(DST_DB, `SELECT id, owner_user_id, owner_player_id, revision, r2_key FROM maps`);
  const access = d1(DST_DB, `SELECT user_id, player_id, role FROM map_access`);
  const revs = d1(DST_DB, `SELECT revision, r2_key FROM map_revisions ORDER BY revision`);
  wrangler(["r2", "object", "get", `${DST_R2}/${key2}`, "--remote", "--file", join(work, "dst-rev2.json")]);
  wrangler(["r2", "object", "get", `${DST_R2}/${key1}`, "--remote", "--file", join(work, "dst-rev1.json")]);

  const { parseCampaignJson } = await loadParser();
  const restored = parseCampaignJson(readFileSync(join(work, "dst-rev2.json"), "utf8"));
  const older = parseCampaignJson(readFileSync(join(work, "dst-rev1.json"), "utf8"));
  const hash = (file) => createHash("sha256").update(readFileSync(file)).digest("hex");

  const ok =
    maps.length === 1 &&
    maps[0].owner_user_id === "owner-1" &&
    maps[0].owner_player_id === "pid-owner" &&
    maps[0].revision === 2 &&
    access.length === 1 &&
    access[0].user_id === "player-1" &&
    access[0].player_id === "pid-player" &&
    revs.length === 2 &&
    restored.name === "Restore Galaxy" &&
    restored.marker === 2 &&
    older.marker === 1 &&
    hash(join(work, "bak-rev1.json")) === hash(join(work, "dst-rev1.json")) &&
    hash(join(work, "bak-rev2.json")) === hash(join(work, "dst-rev2.json"));

  console.log(
    JSON.stringify(
      {
        ok,
        maps,
        access,
        revisions: revs.map((r) => r.revision),
        activeName: restored.name,
        activeMarker: restored.marker,
        olderMarker: older.marker,
      },
      null,
      2,
    ),
  );
  if (!ok) process.exitCode = 1;
} finally {
  rmSync(work, { recursive: true, force: true });
}
