/**
 * A Company's Durable Object starts its gateway once, however many
 * requests arrive cold, and again from storage after a failed save. The
 * documents it fetches come over HTTPS, small and quick.
 */
import { afterEach, expect, it, vi } from "vitest";
import type { CompanyDefinition } from "./gateway/types.ts";
import type { KeyValue } from "./split-store.ts";
import { createWorkerCompany, workerFetchJson } from "./worker.ts";

const company: CompanyDefinition = {
  name: "Test Company",
  readScope: "things:read",
  writeScope: "things:write",
  consent: ({ nonce }) => `<p>${nonce}</p>`,
  persona: (id) => (id === "elena" ? { id: "elena" } : undefined),
  defaultAccount: "elena",
  discovery: () => ({}),
  paths: {},
  mount: () => {},
};

/** Durable Object storage in memory, counting loads; `wait` holds a load. */
function storage() {
  const data = new Map<string, unknown>();
  const kv: KeyValue & {
    loads: number;
    failCommit?: boolean;
    wait?: Promise<void>;
  } = {
    loads: 0,
    async get<T>(key: string) {
      kv.loads++;
      await kv.wait;
      return structuredClone(data.get(key)) as T | undefined;
    },
    async list<T>({ prefix }: { prefix: string }) {
      return new Map(
        [...data]
          .filter(([key]) => key.startsWith(prefix))
          .map(([key, value]) => [key, structuredClone(value) as T]),
      );
    },
    async transaction(write) {
      const staged = new Map(data);
      const result = await write({
        async put(entries) {
          for (const [key, value] of Object.entries(entries))
            staged.set(key, structuredClone(value));
        },
        async delete(keys) {
          return keys.filter((key) => staged.delete(key)).length;
        },
      });
      if (kv.failCommit) {
        delete kv.failCommit;
        throw new Error("storage down");
      }
      data.clear();
      for (const [key, value] of staged) data.set(key, value);
      return result;
    },
  };
  return kv;
}
const discovery = "https://company.test/.well-known/oauth-authorization-server";

afterEach(() => vi.unstubAllGlobals());

it("starts one gateway for requests that arrive while it starts", async () => {
  const kv = storage();
  let release!: () => void;
  kv.wait = new Promise((done) => (release = done));
  const define = vi.fn(() => company);
  const worker = createWorkerCompany(define, {
    storage: kv,
    origin: "https://company.test",
  });
  const both = Promise.all([
    worker.fetch(new Request(discovery)),
    worker.fetch(new Request(discovery)),
  ]);
  release();
  const statuses = (await both).map((r) => r.status);
  expect(statuses).toEqual([200, 200]);
  expect(kv.loads).toBe(1);
  expect(define).toHaveBeenCalledOnce();
});

it("starts again from storage after a failed save", async () => {
  const kv = storage();
  const worker = createWorkerCompany(company, {
    storage: kv,
    origin: "https://company.test",
  });
  expect((await worker.fetch(new Request(discovery))).status).toBe(200);
  kv.failCommit = true;
  const failed = await worker.fetch(
    new Request("https://company.test/anything", { method: "POST" }),
  );
  expect(failed.status).toBe(503);
  expect(kv.loads).toBe(1);
  // The next request gets a new gateway, loaded from what is stored.
  expect((await worker.fetch(new Request(discovery))).status).toBe(200);
  expect(kv.loads).toBe(2);
});

it("tries a start that failed again on the next request", async () => {
  const kv = storage();
  kv.wait = Promise.reject(new Error("storage down"));
  kv.wait.catch(() => {});
  const worker = createWorkerCompany(company, {
    storage: kv,
    origin: "https://company.test",
  });
  await expect(worker.fetch(new Request(discovery))).rejects.toThrow(
    "storage down",
  );
  delete kv.wait;
  expect((await worker.fetch(new Request(discovery))).status).toBe(200);
});

it("passes trusted clients' shares to the gateway, which checks them", async () => {
  // A share outside (0, 1] stops the gateway from starting, so a request
  // fails only if the shares reached it.
  const kv = storage();
  const refused = createWorkerCompany(company, {
    storage: kv,
    origin: "https://company.test",
    clientShares: { "https://agent.test/client.json": 2 },
  });
  await expect(refused.fetch(new Request(discovery))).rejects.toThrow();
  const fine = createWorkerCompany(company, {
    storage: storage(),
    origin: "https://company.test",
    clientShares: { "https://agent.test/client.json": 0.6 },
  });
  expect((await fine.fetch(new Request(discovery))).status).toBe(200);
});

it("accepts a plain-HTTP Personal Agent only on a local origin", async () => {
  const devHttpClient = "http://localhost:3000/agent/client.json";
  const csp = async (origin: string) => {
    const worker = createWorkerCompany(company, {
      storage: storage(),
      origin,
      devHttpClient,
    });
    const response = await worker.fetch(
      new Request(`${origin}/.well-known/oauth-authorization-server`),
    );
    return response.headers.get("content-security-policy") ?? "";
  };
  // The development client's origin is a form target only where it is accepted.
  expect(await csp("http://company.localhost:8787")).toContain(
    "form-action 'self' http://localhost:3000",
  );
  expect(await csp("https://company.test")).not.toContain("localhost:3000");
});

/** `fetch` answering with `body`, recording what it was asked. */
function serve(body: BodyInit | null, init: ResponseInit = {}) {
  const calls: Array<[string, RequestInit | undefined]> = [];
  vi.stubGlobal("fetch", async (url: string, options?: RequestInit) => {
    calls.push([url, options]);
    return new Response(body, init);
  });
  return calls;
}

it("fetches JSON over HTTPS, without following redirects, with a timeout", async () => {
  const calls = serve(JSON.stringify({ keys: [] }));
  expect(await workerFetchJson("https://agent.test/jwks.json")).toEqual({
    keys: [],
  });
  const [, options] = calls[0]!;
  expect(options?.redirect).toBe("manual");
  expect(options?.signal).toBeInstanceOf(AbortSignal);
});

it("refuses plain HTTP, except for the development origin", async () => {
  const calls = serve("{}");
  await expect(
    workerFetchJson("http://agent.test/client.json"),
  ).rejects.toThrow("HTTPS required");
  expect(calls).toHaveLength(0);
  expect(
    await workerFetchJson(
      "http://localhost:3000/agent/client.json",
      "http://localhost:3000",
    ),
  ).toEqual({});
  await expect(
    workerFetchJson(
      "http://localhost:3001/client.json",
      "http://localhost:3000",
    ),
  ).rejects.toThrow("HTTPS required");
});

it("refuses URLs with credentials, even for the development origin", async () => {
  const calls = serve("{}");
  for (const [url, devOrigin] of [
    ["https://user:pass@agent.test/client.json", undefined],
    ["https://user@agent.test/client.json", undefined],
    [
      "http://user:pass@localhost:3000/agent/client.json",
      "http://localhost:3000",
    ],
  ] as const) {
    await expect(workerFetchJson(url, devOrigin), url).rejects.toThrow(
      "URLs with credentials are not allowed",
    );
  }
  expect(calls).toHaveLength(0);
});

it("refuses local, internal, single-label, and private or loopback IP hosts", async () => {
  const calls = serve("{}");
  for (const url of [
    "https://localhost/client.json",
    "https://sub.localhost/client.json",
    "https://localhost./client.json",
    "https://router.local/client.json",
    "https://router.local../client.json",
    "https://api.internal/client.json",
    "https://box.localdomain/client.json",
    "https://nas.home.arpa/client.json",
    "https://intranet/client.json",
    "https://intranet./client.json",
    "https://127.0.0.1/client.json",
    "https://10.0.0.1/client.json",
    "https://172.16.0.1/client.json",
    "https://192.168.1.1/client.json",
    "https://169.254.169.254/client.json",
    "https://100.64.0.1/client.json",
    "https://0.0.0.0/client.json",
    "https://[::1]/client.json",
    "https://[::ffff:127.0.0.1]/client.json",
    "https://[fe80::1]/client.json",
  ]) {
    await expect(workerFetchJson(url), url).rejects.toThrow(
      "Private, loopback, and link-local destinations are blocked",
    );
  }
  expect(calls).toHaveLength(0);
  // Public unicast IPv4 literals are still allowed.
  expect(await workerFetchJson("https://1.1.1.1/client.json")).toEqual({});
  expect(calls).toHaveLength(1);
});

it("refuses non-443 HTTPS ports while allowing explicit 443 and devOrigin", async () => {
  const calls = serve("{}");
  for (const url of [
    "https://agent.test:8443/client.json",
    "https://agent.test:80/client.json",
  ]) {
    await expect(workerFetchJson(url), url).rejects.toThrow(
      "Default HTTPS port required",
    );
  }
  expect(calls).toHaveLength(0);
  expect(await workerFetchJson("https://agent.test:443/client.json")).toEqual(
    {},
  );
  expect(
    await workerFetchJson(
      "http://localhost:3000/agent/client.json",
      "http://localhost:3000",
    ),
  ).toEqual({});
  expect(calls).toHaveLength(2);
});

it("refuses a redirect or an error", async () => {
  serve(null, { status: 302, headers: { Location: "https://elsewhere.test" } });
  await expect(workerFetchJson("https://agent.test/a")).rejects.toThrow(
    "HTTP 302",
  );
  serve("{}", { status: 500 });
  await expect(workerFetchJson("https://agent.test/a")).rejects.toThrow(
    "HTTP 500",
  );
});

it("refuses more than 64 KB, declared or streamed", async () => {
  serve("{}", { headers: { "Content-Length": String(64 * 1024 + 1) } });
  await expect(workerFetchJson("https://agent.test/a")).rejects.toThrow(
    "Response too large",
  );
  // No length declared: counted as the bytes arrive, and cut off.
  const chunk = new Uint8Array(16 * 1024).fill(32);
  let sent = 0;
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      sent++;
      controller.enqueue(chunk);
    },
  });
  serve(body);
  await expect(workerFetchJson("https://agent.test/a")).rejects.toThrow(
    "Response too large",
  );
  expect(sent).toBeLessThan(10);
  // 64 KB exactly is read.
  serve(`"${"a".repeat(64 * 1024 - 2)}"`);
  expect(await workerFetchJson("https://agent.test/a")).toHaveLength(
    64 * 1024 - 2,
  );
});
