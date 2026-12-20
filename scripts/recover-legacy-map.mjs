/**
 * Operator-approved recovery of a legacy (pre-account) campaign.
 *
 *   node scripts/recover-legacy-map.mjs <local|staging|production> <mapId> <userId> [--apply]
 *
 * Assigns `owner_user_id` and a campaign-specific `owner_player_id` only if the
 * map has no account owner yet and the user exists. Without --apply it prints
 * what would change. Ownership evidence must be reviewed by the operator first:
 * guest ids and emails are not proof, because legacy identities were never
 * authenticated. Faction seats that still hold legacy emails or guest ids are
 * left unchanged; the owner reseats them after recovery.
 */
import { spawnSync } from "node:child_process";

const [target, mapId, userId, flag] = process.argv.slice(2);
const db = {
  local: ["galaxy-map-saves-staging", "--local"],
  staging: ["galaxy-map-saves-staging", "--remote"],
  production: ["galaxy-map-saves", "--remote", "--env", "production"],
}[target];
const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
if (!db || !ID_RE.test(mapId ?? "") || !ID_RE.test(userId ?? "")) {
  console.error(
    "Usage: node scripts/recover-legacy-map.mjs <local|staging|production> <mapId> <userId> [--apply]",
  );
  process.exit(1);
}

function d1(sql) {
  const res = spawnSync(
    "npx",
    ["wrangler", "d1", "execute", ...db, "--json", "--command", `"${sql.replace(/\s+/g, " ")}"`],
    { encoding: "utf8", shell: true },
  );
  if (res.status !== 0) {
    console.error(res.stderr || res.stdout);
    process.exit(1);
  }
  return JSON.parse(res.stdout)[0];
}

const preview = d1(
  `SELECT m.id, m.name, m.owner_user_id, m.owner_player_id, m.updated_at,
          (SELECT COUNT(*) FROM users WHERE id = '${userId}') AS user_exists
   FROM maps m WHERE m.id = '${mapId}'`,
).results[0];
if (!preview) {
  console.error("Map not found.");
  process.exit(1);
}
console.log(preview);
if (preview.owner_user_id) {
  console.error("Map already has an account owner; nothing to do.");
  process.exit(1);
}
if (!preview.user_exists) {
  console.error("User not found.");
  process.exit(1);
}
if (flag !== "--apply") {
  console.log("Dry run. Re-run with --apply to assign ownership.");
  process.exit(0);
}
const result = d1(
  `UPDATE maps SET owner_user_id = '${userId}',
                  owner_player_id = COALESCE(owner_player_id, lower(hex(randomblob(9))))
   WHERE id = '${mapId}' AND owner_user_id IS NULL
     AND EXISTS (SELECT 1 FROM users WHERE id = '${userId}')`,
);
console.log(`Rows changed: ${result.meta.changes}`);
