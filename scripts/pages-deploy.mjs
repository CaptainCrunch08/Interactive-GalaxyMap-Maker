/**
 * Manual Wrangler deployment to the Git-connected Pages project from a clean, committed tree.
 *   node scripts/pages-deploy.mjs staging     -> preview deployment (staging bindings)
 *   node scripts/pages-deploy.mjs production  -> emergency production deployment (Pages branch "main")
 * Afterwards it lists the older deployments that still answer on their own URLs. It deletes nothing.
 */
import { spawnSync } from "node:child_process";

const target = process.argv[2];
const pagesBranch = { staging: "staging", production: "main" }[target];
if (!pagesBranch) {
  console.error("Usage: node scripts/pages-deploy.mjs <staging|production>");
  process.exit(1);
}

const git = (args) =>
  spawnSync("git", args, { encoding: "utf8", shell: true }).stdout.trim();

if (git(["status", "--porcelain"])) {
  console.error("Refusing to deploy: working tree has uncommitted changes.");
  process.exit(1);
}

const commit = git(["rev-parse", "HEAD"]);
console.log(`Deploying ${target} from commit ${commit}`);
const result = spawnSync(
  "npx",
  [
    "wrangler",
    "pages",
    "deploy",
    "dist",
    "--project-name",
    "galaxy-map-maker",
    "--branch",
    pagesBranch,
    "--commit-hash",
    commit,
  ],
  { stdio: "inherit", shell: true },
);
if (result.status !== 0) process.exit(result.status ?? 1);

const listed = spawnSync(
  "npx",
  ["wrangler", "pages", "deployment", "list", "--project-name", "galaxy-map-maker", "--environment", target === "production" ? "production" : "preview", "--json"],
  { encoding: "utf8", shell: true },
);
try {
  const built = JSON.parse(listed.stdout).filter((d) => d.Branch === pagesBranch && !["Idle", "Failure"].includes(d.Status));
  const [live, ...older] = built;
  console.log(`\nLive ${target} deployment: ${live.Id}`);
  console.log(older.length ? "Still reachable. Retire these after the new one is verified, and answer y (see DEPLOYMENT.md):" : "No older deployment is listed.");
  for (const d of older) console.log(`  npx wrangler pages deployment delete ${d.Id} --project-name galaxy-map-maker`);
} catch {
  console.log("\nCould not list older deployments. Check the Pages dashboard and retire them (see DEPLOYMENT.md).");
}
