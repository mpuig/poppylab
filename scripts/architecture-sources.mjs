/** Shared B0/B1 scope: tracked implementation files, read from the worktree. */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { URL, fileURLToPath } from "node:url";
import ts from "typescript";

export const root = fileURLToPath(new URL("../", import.meta.url));

export function inventory() {
  const paths = execFileSync(
    "git",
    [
      "ls-files",
      "-z",
      "--",
      "packages",
      "apps/voice-demo/src",
      "apps/playground/app",
      "apps/playground/lib",
      "apps/playground/worker",
      "apps/playground/worker.ts",
    ],
    { cwd: root, encoding: "utf8" },
  )
    .split("\0")
    .filter(
      (p) =>
        /\.(?:[cm]?[jt]sx?)$/.test(p) &&
        (!p.startsWith("packages/") ||
          /^packages\/(?:llm-adapters|pap-(?:agent|core|channel|client|company))\/src\//.test(
            p,
          )) &&
        !/(?:\.test\.|\.spec\.|\.d\.ts$|fixture|\/(?:test-|testing\.|__tests__\/))/.test(
          p,
        ),
    )
    .sort();
  if (!paths.length) throw Error("No tracked sources");
  const hash = createHash("sha256");
  const sources = new Map();
  for (const path of paths) {
    const text = readFileSync(join(root, path), "utf8");
    hash.update(path + "\0" + text + "\0");
    const source = ts.createSourceFile(
      path,
      text,
      ts.ScriptTarget.Latest,
      true,
    );
    if (source.parseDiagnostics.length) throw Error(`Parse error: ${path}`);
    sources.set(path, source);
  }
  return { sources, sourceSha256: hash.digest("hex") };
}
