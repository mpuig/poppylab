/**
 * Juniper Market on Node (development or a VPS). Same app as the Cloudflare
 * Worker; only the store and the network client differ.
 */
import { relative } from "node:path";
import { loadEnvFile } from "node:process";
import { fileURLToPath } from "node:url";
try {
  loadEnvFile(".env.local");
} catch (error) {
  if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
}
import { serve } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import { Hono } from "hono";
import { createNodeCompany } from "@poppy-lab/pap-company";
import { LOCAL_ORIGINS } from "@poppy-lab/pap-core";
import { juniperCompany } from "./juniper.js";
import { dpopNonces } from "./dpop-nonce.js";

// A public VPS should set COMPANY_ISOLATION=visitor (see portable-runtime.md).
const { app, origin, port, hostname } = createNodeCompany(
  ({ local }) => juniperCompany({ portal: local }),
  {
    key: "juniper",
    defaultPort: Number(new URL(LOCAL_ORIGINS.juniper).port),
    defaultDomain: "juniper.localhost",
    passwordEnvVar: "JUNIPER_PASSWORD_HASH",
    ...(process.env.JUNIPER_DPOP_NONCE === "required"
      ? { dpopNonces: dpopNonces() }
      : {}),
  },
);
// Product photos from ./public, then the Company itself.
const server = new Hono();
// The folder is found from this file, not from where the server was started.
const photos = relative(
  process.cwd(),
  fileURLToPath(new URL("../public", import.meta.url)),
);
server.use("/img/*", serveStatic({ root: photos }));
server.all("*", (c) => app.fetch(c.req.raw));
serve({ fetch: server.fetch, port, hostname });
console.log(`Juniper Market (Poppy 1.0) on ${origin}`);
