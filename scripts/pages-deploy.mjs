/**
 * Manual Wrangler deployment to the Git-connected Pages project from a clean, committed tree.
 *   node scripts/pages-deploy.mjs staging     -> preview deployment (staging bindings)
 *   node scripts/pages-deploy.mjs production  -> emergency production deployment (Pages branch "main")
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
process.exit(result.status ?? 1);
