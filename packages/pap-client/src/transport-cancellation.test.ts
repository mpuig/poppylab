import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createIdentity } from "./session.ts";
import { protocolRequest } from "./transport.ts";

const { lookup, send } = vi.hoisted(() => ({
  lookup: vi.fn(),
  send: vi.fn<(url: URL, init: RequestInit) => Promise<Response>>(),
}));
vi.mock("node:dns/promises", () => ({ lookup }));
vi.mock("undici", async (importOriginal) => ({
  ...(await importOriginal<typeof import("undici")>()),
  fetch: send,
}));

const url = "https://store.example/api";
const pending = () => new Promise<never>(() => {});
const turn = () => new Promise<void>((resolve) => setImmediate(resolve));
function stubWorkers() {
  vi.stubGlobal("navigator", { userAgent: "Cloudflare-Workers" });
  vi.stubGlobal("fetch", send);
}
const challenge = () =>
  Response.json(
    { error: "use_dpop_nonce" },
    { status: 401, headers: { "DPoP-Nonce": "server-nonce" } },
  );

beforeEach(() => {
  lookup.mockResolvedValue([{ address: "8.8.8.8", family: 4 }]);
  send.mockImplementation(async () => Response.json({ ok: true }));
});
afterEach(() => {
  lookup.mockReset();
  send.mockReset();
  vi.unstubAllGlobals();
});

it("protocolRequest skips DNS and beforeSend when already aborted", async () => {
  const reason = new Error("caller cancelled");
  const beforeSend = vi.fn();
  await expect(
    protocolRequest(url, { signal: AbortSignal.abort(reason) }, [], undefined, {
      beforeSend,
    }),
  ).rejects.toBe(reason);
  expect(lookup).not.toHaveBeenCalled();
  expect(beforeSend).not.toHaveBeenCalled();
  expect(send).not.toHaveBeenCalled();
});

it("protocolRequest stops waiting for Node DNS on caller abort", async () => {
  const controller = new AbortController();
  const reason = new Error("cancelled during DNS");
  let finishLookup!: (addresses: { address: string; family: number }[]) => void;
  const result = new Promise((resolve) => {
    finishLookup = resolve;
  });
  lookup.mockImplementationOnce(() => {
    controller.abort(reason);
    return result;
  });
  try {
    await expect(
      protocolRequest(url, { signal: controller.signal }),
    ).rejects.toBe(reason);
  } finally {
    finishLookup([{ address: "8.8.8.8", family: 4 }]);
  }
  await turn();
  expect(send).not.toHaveBeenCalled();
}, 1_000);

it.each(["Node", "Workers"])(
  "protocolRequest does not send after beforeSend aborts on %s",
  async (runtime) => {
    if (runtime === "Workers") stubWorkers();
    const controller = new AbortController();
    const reason = new Error("cancelled at send boundary");
    const beforeSend = vi.fn(() => controller.abort(reason));
    await expect(
      protocolRequest(url, { signal: controller.signal }, [], undefined, {
        beforeSend,
      }),
    ).rejects.toBe(reason);
    expect(beforeSend).toHaveBeenCalledOnce();
    expect(send).not.toHaveBeenCalled();
  },
);

it.each(["Node", "Workers"])(
  "protocolRequest propagates caller abort to an in-flight %s sender",
  async (runtime) => {
    if (runtime === "Workers") stubWorkers();
    const controller = new AbortController();
    const reason = new Error("cancelled during fetch");
    let finishSend!: (response: Response) => void;
    const result = new Promise<Response>((resolve) => {
      finishSend = resolve;
    });
    const cancel = vi.fn();
    send.mockImplementationOnce(() => {
      controller.abort(reason);
      return result;
    });
    try {
      await expect(
        protocolRequest(url, { signal: controller.signal }),
      ).rejects.toBe(reason);
    } finally {
      finishSend(new Response(new ReadableStream({ cancel })));
    }
    await turn();
    expect(send).toHaveBeenCalledOnce();
    expect(send.mock.calls[0]![1].signal?.reason).toBe(reason);
    expect(cancel).toHaveBeenCalledOnce();
  },
  1_000,
);

it.each(["Node", "Workers"])(
  "protocolRequest cancels a blocked %s response body",
  async (runtime) => {
    if (runtime === "Workers") stubWorkers();
    const controller = new AbortController();
    const reason = new Error("cancelled reading body");
    const cancel = vi.fn(pending);
    send.mockImplementationOnce(
      async () =>
        new Response(
          new ReadableStream(
            {
              pull() {
                controller.abort(reason);
                return pending();
              },
              cancel,
            },
            { highWaterMark: 0 },
          ),
        ),
    );
    await expect(
      protocolRequest(url, { signal: controller.signal }),
    ).rejects.toBe(reason);
    expect(cancel).toHaveBeenCalledOnce();
  },
  1_000,
);

it("protocolRequest stops a nonce retry while re-signing", async () => {
  const controller = new AbortController();
  const reason = new Error("cancelled during nonce retry");
  const { privateKey: key } = await createIdentity();
  const resign = vi.fn(() => {
    controller.abort(reason);
    return pending();
  });
  send.mockResolvedValueOnce(challenge());
  await expect(
    protocolRequest(url, { signal: controller.signal }, [], { key, resign }),
  ).rejects.toBe(reason);
  expect(resign).toHaveBeenCalledOnce();
  expect(send).toHaveBeenCalledOnce();
}, 1_000);

it("protocolRequest still retries a nonce challenge when not aborted", async () => {
  const controller = new AbortController();
  const { privateKey: key } = await createIdentity();
  const beforeSend = vi.fn();
  send.mockResolvedValueOnce(challenge());
  await expect(
    protocolRequest(
      url,
      { signal: controller.signal },
      [],
      { key },
      { beforeSend },
    ),
  ).resolves.toEqual({ ok: true });
  expect(send).toHaveBeenCalledTimes(2);
  expect(beforeSend).toHaveBeenCalledTimes(2);
  expect(new Headers(send.mock.calls[1]![1].headers).get("dpop")).toBeTruthy();
});
