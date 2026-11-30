/**
 * Fails when the Worker that `deploy:worker` would upload grows past its
 * budget. Run after `build:worker`: `wrangler deploy --dry-run` bundles
 * exactly what a deploy uploads and prints its size, compressed as Cloudflare
 * measures it against the plan's limit (3 MiB on Workers Free, 10 MiB on
 * Workers Paid). Nothing is uploaded.
 *
 * The budget is the size when it was set plus about 10%. A change that needs
 * more raises it here, on purpose and in review, after checking the new code
 * can't be bundled more tightly (each route that runs the agent core imports
 * it through lib/server.ts, so the Worker carries one copy).
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import process from "node:process";
import console from "node:console";

/**
 * Compressed KiB, as `wrangler deploy` reports it. Set at 2,027 KiB + 10%,
 * when undici left the Worker (next.config.ts): its return, about 250 KiB,
 * fails here.
 */
const BUDGET_GZIP_KIB = 2230;

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const outdir = mkdtempSync(path.join(tmpdir(), "poppy-worker-size-"));
const run = spawnSync(
  "pnpm",
  ["exec", "wrangler", "deploy", "--dry-run", "--outdir", outdir],
  {
    cwd: root,
    encoding: "utf8",
    // As deploy:worker: wrangler bundles this artifact itself.
    env: { ...process.env, OPEN_NEXT_DEPLOY: "true" },
  },
);
rmSync(outdir, { recursive: true, force: true });
const output = `${run.stdout}${run.stderr}`;
if (run.status !== 0) {
  console.error(output);
  console.error("wrangler deploy --dry-run failed; run build:worker first.");
  process.exit(run.status ?? 1);
}
const size = /Total Upload: ([\d.]+) KiB \/ gzip: ([\d.]+) KiB/.exec(output);
if (!size) {
  console.error(output);
  console.error(
    "Couldn't read the Worker's size from wrangler's output above; update the pattern in scripts/check-worker-size.mjs.",
  );
  process.exit(1);
}
const [total, gzip] = [Number(size[1]), Number(size[2])];
const summary = `Worker: ${total} KiB, ${gzip} KiB compressed; budget ${BUDGET_GZIP_KIB} KiB compressed.`;
if (gzip > BUDGET_GZIP_KIB) {
  console.error(
    `${summary}\nThe Worker is ${(gzip - BUDGET_GZIP_KIB).toFixed(2)} KiB over its budget. ` +
      "Look for code bundled more than once (a route that imports the agent core " +
      "directly instead of through lib/server.ts) or a new dependency that only " +
      "Node needs, or raise BUDGET_GZIP_KIB in scripts/check-worker-size.mjs if " +
      "the growth is intended.",
  );
  process.exit(1);
}
console.log(summary);
