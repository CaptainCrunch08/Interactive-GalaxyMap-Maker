/**
 * Staging-only CPU/latency benchmark for representative campaigns.
 *
 *   node scripts/bench-cloud.mjs staging https://staging.galaxy-map-maker.pages.dev
 *
 * Creates throwaway accounts and disposable maps, measures request duration,
 * then deletes the fixtures. Refuses production. Pair with
 * `wrangler pages deployment tail <id>` to capture cpuTime.
 */
import { spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";
import { assertSmokeTarget } from "./stagingTarget.mjs";

async function loadKit() {
  const outfile = join(tmpdir(), `gmm-bench-kit-${randomBytes(4).toString("hex")}.mjs`);
  await build({
    stdin: {
      contents: `export { createDemoCampaign } from "./src/lib/seed";
        export { generateGalaxyCampaign } from "./src/lib/generateGalaxy";
        export { withPlay } from "./src/lib/play";
        export { federationTurnOrder, bannerFactionId } from "./src/lib/federation";
        export { isValidFleetMove } from "./src/lib/fleets";`,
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

const [target, base] = process.argv.slice(2);
let ORIGIN;
try {
  if (target !== "staging") throw new Error("Usage: node scripts/bench-cloud.mjs staging <baseUrl>");
  ORIGIN = assertSmokeTarget(target, base);
} catch (err) {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
}
const DB = { name: "galaxy-map-saves-staging", where: "--remote" };
const ACCESS = (() => {
  const id = process.env.CF_ACCESS_CLIENT_ID;
  const secret = process.env.CF_ACCESS_CLIENT_SECRET;
  if (!id || !secret) {
    console.error(
      "Staging benchmarks need CF_ACCESS_CLIENT_ID and CF_ACCESS_CLIENT_SECRET in the environment.",
    );
    process.exit(1);
  }
  return { "CF-Access-Client-Id": id, "CF-Access-Client-Secret": secret };
})();

function wrangler(args) {
  return spawnSync(["npx", "wrangler", ...args].join(" "), { encoding: "utf8", shell: true });
}
function d1(sql) {
  const res = wrangler(["d1", "execute", DB.name, DB.where, "--json", "--command", `"${sql.replace(/\s+/g, " ")}"`]);
  if (res.status !== 0) throw new Error(res.stderr || res.stdout);
  return JSON.parse(res.stdout)[0].results;
}

const run = randomBytes(4).toString("hex");
const users = { a: `bench-a-${run}`, b: `bench-b-${run}` };
const tokens = {};
const mapIds = [];

function newSession(who) {
  tokens[who] = randomBytes(32).toString("base64url");
  const hash = createHash("sha256").update(tokens[who]).digest("hex");
  const now = new Date();
  const later = new Date(now.getTime() + 3600_000).toISOString();
  d1(`INSERT INTO sessions (token_hash, user_id, created_at, refreshed_at, expires_at)
      VALUES ('${hash}', '${users[who]}', '${now.toISOString()}', '${now.toISOString()}', '${later}')`);
}

async function api(path, { method = "GET", as, body } = {}) {
  const headers = { ...ACCESS, Origin: ORIGIN };
  if (as) headers.Cookie = `__Host-gmm_session=${tokens[as]}`;
  if (body !== undefined) headers["Content-Type"] = "application/json";
  const started = Date.now();
  const res = await fetch(base + path, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }
  return { status: res.status, data, ms: Date.now() - started, bytes: text.length };
}

function addPlayableFleet(campaign, factionId) {
  const from = campaign.systems[0];
  const fleet = {
    id: `bench-fleet-${factionId}`,
    name: "Bench Fleet",
    factionId,
    ships: [{ id: `bench-ship-${factionId}`, name: "Lance", role: "line", notes: "" }],
    location: { kind: "system", systemId: from.id },
    notes: "",
  };
  return { ...campaign, fleets: [...(campaign.fleets ?? []), fleet] };
}

async function measure(label, n, fn) {
  const samples = [];
  for (let i = 0; i < n; i++) samples.push(await fn(i));
  const times = samples.map((s) => s.ms).sort((a, b) => a - b);
  const pct = (p) => times[Math.min(times.length - 1, Math.ceil((p / 100) * times.length) - 1)];
  const fail = samples.filter((s) => s.status >= 400).length;
  console.log(
    `${label.padEnd(42)} n=${n} fail=${fail} min=${times[0]} med=${pct(50)} p95=${pct(95)} max=${times[times.length - 1]} bytes=${samples[0]?.bytes ?? 0}`,
  );
  return samples;
}

function padCampaign(campaign, targetBytes) {
  let pad = "";
  let next = campaign;
  while (JSON.stringify(next).length < targetBytes) {
    pad += "x".repeat(Math.min(512 * 1024, targetBytes - JSON.stringify(next).length));
    next = { ...campaign, benchPad: pad };
  }
  return next;
}

async function benchMap(kit, size, campaign) {
  const mapId = `bench-${size}-${run}`;
  mapIds.push(mapId);
  const created = await api("/api/maps", {
    method: "POST",
    as: "a",
    body: {
      id: mapId,
      name: campaign.name,
      campaign: size === "xl" ? { version: 1, name: campaign.name, factions: [], systems: [], planets: [] } : campaign,
    },
  });
  if (created.status !== 201) throw new Error(`create ${size} ${created.status}`);
  if (size === "xl") {
    d1(`UPDATE maps SET size_limit_bytes = ${32 * 1024 * 1024} WHERE id = '${mapId}'`);
  }
  const ownerPlayer = (await api(`/api/maps/${mapId}`, { as: "a" })).data?.playerId;
  const bPlayer = randomBytes(9).toString("hex");
  d1(`INSERT INTO map_access (map_id, user_id, player_id, role, display_name, created_at)
      VALUES ('${mapId}', '${users.b}', '${bPlayer}', 'player', 'B', '${new Date().toISOString()}')`);
  let factions = campaign.factions ?? [];
  if (factions.length === 0) {
    factions = [
      { id: `f-${size}-a`, name: "Alpha", color: "#4aa", symbolIds: [] },
      { id: `f-${size}-b`, name: "Beta", color: "#a4a", symbolIds: [] },
    ];
    campaign = { ...campaign, factions };
  }
  const fleetFaction = factions[0].id;
  campaign = addPlayableFleet(campaign, fleetFaction);
  const turnOrder = kit.federationTurnOrder(factions);
  const root = turnOrder[0] ?? fleetFaction;
  campaign = kit.withPlay(campaign, {
    active: true,
    round: 1,
    turnOrder,
    activeFactionId: root,
    playerEmailsByFactionId: Object.fromEntries(turnOrder.map((id) => [id, id === root ? bPlayer : ownerPlayer])),
  });
  const seeded = await api(`/api/maps/${mapId}`, {
    method: "PUT",
    as: "a",
    body: { campaign, expectedRevision: 1 },
  });
  if (seeded.status !== 200) throw new Error(`seed ${size} ${seeded.status} ${JSON.stringify(seeded.data)}`);
  let rev = seeded.data.revision;
  const bytes = JSON.stringify(campaign).length;
  console.log(`\n== ${size} campaign ${bytes} bytes, ${campaign.systems.length} systems, ${campaign.planets.length} planets ==`);

  await measure(`${size} GET campaign`, 8, () => api(`/api/maps/${mapId}`, { as: "a" }));
  await measure(`${size} PUT campaign`, 5, async () => {
    const got = await api(`/api/maps/${mapId}`, { as: "a" });
    const put = await api(`/api/maps/${mapId}`, {
      method: "PUT",
      as: "a",
      body: { campaign: got.data.campaign, expectedRevision: got.data.revision },
    });
    rev = put.data?.revision ?? rev;
    return put;
  });

  const planet = campaign.planets.find((p) => p.type !== "asteroid_belt");
  if (planet) {
    const stripped = {
      ...campaign,
      planets: campaign.planets.map((p) => (p.id === planet.id ? { ...p, surfaceReady: false } : p)),
    };
    const put = await api(`/api/maps/${mapId}`, {
      method: "PUT",
      as: "a",
      body: { campaign: stripped, expectedRevision: rev },
    });
    rev = put.data.revision;
    const prep = await api(`/api/maps/${mapId}/actions`, {
      method: "POST",
      as: "b",
      body: {
        actionId: crypto.randomUUID(),
        baseRevision: rev,
        action: { type: "preparePlanet", args: [planet.id] },
      },
    });
    console.log(`${size} preparePlanet`.padEnd(42), `status=${prep.status} ${prep.ms}ms`);
    if (prep.status === 200) rev = prep.data.revision;
  }

  const fleet = campaign.fleets[0];
  const dest = campaign.systems.find(
    (s) =>
      s.id !== fleet.location.systemId &&
      kit.isValidFleetMove(campaign, fleet, { kind: "system", systemId: s.id }),
  );
  if (dest) {
    await measure(`${size} moveFleet`, 6, async () => {
      const got = await api(`/api/maps/${mapId}`, { as: "b" });
      rev = got.data.revision;
      const current = got.data.campaign.fleets.find((f) => f.id === fleet.id);
      const to =
        current.location.systemId === dest.id ? fleet.location.systemId : dest.id;
      const moved = await api(`/api/maps/${mapId}/actions`, {
        method: "POST",
        as: "b",
        body: {
          actionId: crypto.randomUUID(),
          baseRevision: rev,
          action: { type: "moveFleet", args: [fleet.id, { kind: "system", systemId: to }] },
        },
      });
      if (moved.status === 200) rev = moved.data.revision;
      return moved;
    });
  }

  await measure(`${size} endTurn`, size === "xl" ? 3 : 4, async () => {
    const got = await api(`/api/maps/${mapId}`, { as: "a" });
    rev = got.data.revision;
    const ended = await api(`/api/maps/${mapId}/actions`, {
      method: "POST",
      as: "a",
      body: { actionId: crypto.randomUUID(), baseRevision: rev, action: { type: "endTurn", args: [] } },
    });
    if (ended.status === 200) rev = ended.data.revision;
    return ended;
  });
}

async function cleanup() {
  try {
    newSession("a");
    for (const id of mapIds) await api(`/api/maps/${id}`, { method: "DELETE", as: "a" });
    d1(`DELETE FROM users WHERE id IN ('${users.a}', '${users.b}')`);
  } catch (err) {
    console.error("cleanup failed", err.message);
  }
}

try {
  const kit = await loadKit();
  const now = new Date().toISOString();
  d1(`INSERT INTO users (id, google_sub, email, display_name, status, created_at, last_login_at, terms_version, terms_accepted_at, eligibility_policy, eligibility_confirmed_at)
      VALUES ('${users.a}', 'bench-sub-a-${run}', 'bench-a-${run}@example.test', 'A', 'active', '${now}', '${now}', '2026-12-27', '${now}', '18:US', '${now}'),
             ('${users.b}', 'bench-sub-b-${run}', 'bench-b-${run}@example.test', 'B', 'active', '${now}', '${now}', '2026-12-27', '${now}', '18:US', '${now}')`);
  newSession("a");
  newSession("b");

  const demo = kit.createDemoCampaign();
  await benchMap(kit, "small", demo);
  await benchMap(kit, "medium", kit.generateGalaxyCampaign("medium", "Bench medium", 42));
  await benchMap(kit, "large", kit.generateGalaxyCampaign("large", "Bench large", 43));
  const xl = padCampaign(kit.generateGalaxyCampaign("large", "Bench xl", 44), Math.floor(22.5 * 1024 * 1024));
  await benchMap(kit, "xl", xl);
} catch (err) {
  console.error(err);
  process.exitCode = 1;
} finally {
  await cleanup();
}
