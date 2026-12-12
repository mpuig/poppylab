import { spawn } from "node:child_process";
import { mkdirSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import * as esbuild from "esbuild";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const outdir = path.join(root, "dist", "client");
mkdirSync(outdir, { recursive: true });

const args = process.argv.slice(2);
const watch = args.includes("--watch");
const sep = args.indexOf("--");
const cmd = sep >= 0 ? args.slice(sep + 1) : [];

/** @type {import("esbuild").BuildOptions} */
const buildOptions = {
  entryPoints: [path.join(root, "src", "client", "main.tsx")],
  bundle: true,
  format: "esm",
  target: ["es2022"],
  jsx: "automatic",
  sourcemap: true,
  minify: !watch,
  outfile: path.join(outdir, "app.js"),
  define: {
    "process.env.NODE_ENV": JSON.stringify(
      watch ? "development" : "production",
    ),
  },
};

if (!watch) {
  await esbuild.build(buildOptions);
  process.exit(0);
}

const ctx = await esbuild.context(buildOptions);
await ctx.rebuild();
await ctx.watch();

if (cmd.length > 0) {
  const child = spawn(cmd[0], cmd.slice(1), {
    cwd: root,
    stdio: "inherit",
    shell: process.platform === "win32",
  });
  const shutdown = async () => {
    child.kill("SIGTERM");
    await ctx.dispose();
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
  child.on("exit", async (code) => {
    await ctx.dispose();
    process.exit(code ?? 0);
  });
}
