import { serve } from "@hono/node-server";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createApp } from "./app.ts";

const rootDir = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../..",
);
for (const filename of [".env.local.local", ".env.local"]) {
  const envPath = path.join(rootDir, filename);
  if (existsSync(envPath)) {
    process.loadEnvFile(envPath);
  }
}

const port = Number(process.env.PORT ?? "4600");
const app = createApp();

serve({ fetch: app.fetch, port }, (info) => {
  console.log(
    `Poppy Voice Demo listening on http://localhost:${info.port} (default Poppy target: ${process.env.POPPY_TARGET ?? "http://localhost:3000"})`,
  );
});
