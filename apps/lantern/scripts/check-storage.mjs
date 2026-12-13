/** Local workerd + SQLite restart check. Never deploys or calls a live Company. */
import assert from "node:assert/strict";
import console from "node:console";
import { URLSearchParams } from "node:url";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { unstable_dev } from "wrangler";

const origin = "https://lantern.example";
const persistTo = await mkdtemp(join(tmpdir(), "lantern-storage-"));
async function withWorker(check) {
  const worker = await unstable_dev("src/worker.ts", {
    local: true,
    port: 0,
    persist: true,
    persistTo,
    vars: { PUBLIC_ORIGIN: origin },
    experimental: {
      forceLocal: true,
      disableDevRegistry: true,
      disableExperimentalWarning: true,
      watch: false,
    },
  });
  try {
    await check(worker);
  } finally {
    await worker.stop();
  }
}
const cookies = new Map();
function remember(response) {
  for (const header of response.headers.getSetCookie()) {
    const [name, value] = header.split(";", 1)[0].split("=");
    if (value) cookies.set(name, value);
    else cookies.delete(name);
  }
}
const cookie = () => Array.from(cookies, ([k, v]) => `${k}=${v}`).join("; ");
async function read(worker) {
  const response = await worker.fetch("/site/state", {
    headers: { cookie: cookie() },
    redirect: "manual",
  });
  assert.equal(response.status, 200);
  assert.match(await response.text(), /robin/i);
}
try {
  await withWorker(async (worker) => {
    const page = await worker.fetch("/site/login");
    remember(page);
    await page.text();
    assert.ok(cookies.has("lantern_login"));
    const login = await worker.fetch("/site/login", {
      method: "POST",
      redirect: "manual",
      headers: {
        cookie: cookie(),
        origin,
        "content-type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams({
        account: "robin",
        login_token: cookies.get("lantern_login"),
      }).toString(),
    });
    assert.equal(login.status, 302);
    remember(login);
    await login.text();
    await read(worker);
  });
  await withWorker(read);
  console.log("Lantern: local Durable Object session survived restart.");
} finally {
  await rm(persistTo, { recursive: true, force: true });
}
