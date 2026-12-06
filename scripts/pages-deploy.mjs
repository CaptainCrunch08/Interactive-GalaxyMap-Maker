/**
 * Cloudflare Pages rejects `-c wrangler.pages.toml`, so temporarily swap
 * wrangler.toml for the Pages config during deploy, then restore Workers config.
 */
import { copyFileSync, unlinkSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const workers = join(root, "wrangler.toml");
const pages = join(root, "wrangler.pages.toml");
const backup = join(root, "wrangler.workers.toml.bak");

copyFileSync(workers, backup);
copyFileSync(pages, workers);

let code = 1;
try {
  const result = spawnSync(
    "npx",
    [
      "wrangler",
      "pages",
      "deploy",
      "dist",
      "--project-name",
      "galaxy-map-maker",
      "--commit-dirty=true",
    ],
    { cwd: root, stdio: "inherit", shell: true },
  );
  code = result.status ?? 1;
} finally {
  copyFileSync(backup, workers);
  unlinkSync(backup);
}

process.exit(code);
