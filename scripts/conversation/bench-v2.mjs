import { spawnSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import process from "node:process";
import { fileURLToPath, URL } from "node:url";
import { decisions } from "./decisions.mjs";
import { check, plan, replay, voice } from "./paired.mjs";

const usage =
  "Usage: pnpm -s bench:conversation [--plan [1-6] | --voice CAPTURE.json SHEET.json | --replay TRIPLES.ndjson | --decisions REPORT.json]";
const json = async (path) => JSON.parse(await readFile(path, "utf8"));
async function run(args) {
  if (!args.length) {
    const history = replay(
      await readFile(
        new URL("../audio-ab/parallel.ndjson", import.meta.url),
        "utf8",
      ),
    );
    // Isolate the controller's virtual clock from the analyzer and never pass credentials.
    const script = fileURLToPath(
      new URL(
        "../../apps/voice-demo/scripts/benchmark-controller.mjs",
        import.meta.url,
      ),
    );
    const child = spawnSync(process.execPath, [script], {
      encoding: "utf8",
      timeout: 15000,
      env: { PATH: process.env.PATH },
    });
    check(child.status === 0);
    return {
      schemaVersion: 2,
      offline: true,
      history: {
        source: history.source,
        uniqueClips: history.uniqueClips,
        ...history.all,
      },
      simulation: JSON.parse(child.stdout),
    };
  }
  const [flag, file, sheet] = args;
  if (
    flag === "--plan" &&
    (args.length === 1 || (args.length === 2 && /^[1-6]$/.test(file)))
  )
    return plan(file ? Number(file) : 1);
  if (flag === "--voice" && args.length === 3)
    return voice(await json(file), await json(sheet));
  if (flag === "--replay" && args.length === 2)
    return replay(await readFile(file, "utf8"));
  if (flag === "--decisions" && args.length === 2)
    return decisions(await json(file));
  throw new Error(usage);
}
try {
  const args = process.argv.slice(2);
  if (args.length === 1 && args[0] === "--help")
    process.stdout.write(`${usage}\n`);
  else process.stdout.write(`${JSON.stringify(await run(args), null, 2)}\n`);
} catch {
  process.stderr.write(
    `Cannot complete the offline benchmark. Check the arguments, dependencies and input files.\n${usage}\n`,
  );
  process.exitCode = 1;
}
