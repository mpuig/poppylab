import { build } from "esbuild";
import { expect, it } from "vitest";

it("bundles every Agent UI export without server dependencies or Node shims", async () => {
  const { metafile } = await build({
    stdin: {
      contents: 'export * from "@poppy-lab/pap-agent/ui";',
      resolveDir: process.cwd(),
    },
    platform: "browser",
    format: "esm",
    bundle: true,
    write: false,
    metafile: true,
  });
  const inputs = Object.keys(metafile.inputs).map((path) =>
    path.split("/").at(-1),
  );
  expect(inputs).toContain("ui.ts");
  for (const file of [
    "runs.ts",
    "runtime-config.ts",
    "chat-engine.ts",
    "native-entry.ts",
    "lines.ts",
  ]) {
    expect(inputs).not.toContain(file);
  }
});
