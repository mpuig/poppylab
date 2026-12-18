import { createRequire } from "node:module";
import { createIdentity } from "@poppy-lab/pap-client";
import { LOCAL_COMPANY_ORIGINS } from "@poppy-lab/pap-core";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { connected, discovered } from "./company-fixture";
import {
  hasLocalNativeTransport,
  isLocalNativeTransportOrigin,
  localNativeOrigin,
  localNativeTransportOrigin,
  withLocalNativeTransport,
} from "./local-native-transport";
import { runWithAgentRuntime } from "./runtime-config";
import {
  outgoingDiscoverCompany,
  outgoingProtocolRequest,
  papRequest,
} from "./transport";

const { lookup, pinnedFetch } = vi.hoisted(() => ({
  lookup: vi.fn(),
  pinnedFetch: vi.fn<(url: URL, init: RequestInit) => Promise<Response>>(),
}));
vi.mock("node:dns/promises", () => ({ lookup }));
const require = createRequire(import.meta.url);
const clientRequire = createRequire(require.resolve("@poppy-lab/pap-client"));
vi.doMock(clientRequire.resolve("undici"), () => ({
  Agent: class {
    async destroy() {}
  },
  fetch: pinnedFetch,
}));

const [origin, other, third] = LOCAL_COMPANY_ORIGINS as readonly [
  string,
  string,
  string,
  ...string[],
];
const outside = "https://outside.example";
const alias = origin.replace("juniper.localhost", "127.0.0.1");

beforeEach(() => {
  vi.stubEnv("NODE_ENV", "development");
  vi.stubEnv("POPPY_PUBLIC", "false");
  vi.stubEnv("PAP_ALLOW_PRIVATE_NETWORK", "true");
  lookup.mockReset().mockResolvedValue([{ address: "127.0.0.1", family: 4 }]);
  pinnedFetch.mockReset().mockImplementation(async () => {
    throw new Error("Unexpected HTTP request");
  });
});
afterEach(() => vi.unstubAllEnvs());

it("admits only exact configured demo origins in non-public development", async () => {
  expect(LOCAL_COMPANY_ORIGINS).toHaveLength(5);
  expect(LOCAL_COMPANY_ORIGINS.every(localNativeOrigin)).toBe(true);
  const wrongPort = new URL(origin);
  wrongPort.port = String(Number(wrongPort.port) + 1);
  expect(
    [alias, outside, wrongPort.origin, origin + "/"].some(localNativeOrigin),
  ).toBe(false);
  await runWithAgentRuntime({ localOrigins: [origin, alias] }, async () => {
    expect(localNativeOrigin(origin)).toBe(true);
    expect(localNativeOrigin(other)).toBe(false);
    expect(localNativeOrigin(alias)).toBe(false);
  });
  await runWithAgentRuntime(
    { localOrigins: [origin], publicMode: true },
    async () => {
      expect(localNativeOrigin(origin)).toBe(false);
    },
  );
  vi.stubEnv("POPPY_PUBLIC", "true");
  expect(localNativeOrigin(origin)).toBe(false);
  vi.stubEnv("POPPY_PUBLIC", "false");
  vi.stubEnv("NODE_ENV", "production");
  const work = vi.fn(async () => {});
  await expect(withLocalNativeTransport(origin, work)).rejects.toThrow(
    "not allowed",
  );
  expect(work).not.toHaveBeenCalled();
});

it("isolates concurrent work, rejects cross-origin nesting, and leaves ordinary requests unrestricted", async () => {
  const seen: (string | undefined)[] = [];
  pinnedFetch.mockImplementation(async (url) =>
    Response.json({ origin: url.origin }),
  );
  await Promise.all([
    withLocalNativeTransport(origin, async () => {
      await Promise.resolve();
      seen.push(localNativeTransportOrigin());
      await expect(
        withLocalNativeTransport(other, async () => {}),
      ).rejects.toThrow("not allowed");
      for (const blocked of [other, alias, outside]) {
        await expect(outgoingProtocolRequest(blocked)).rejects.toThrow(
          "outside",
        );
        await expect(outgoingDiscoverCompany(blocked)).rejects.toThrow(
          "outside",
        );
      }
      await expect(outgoingProtocolRequest(origin)).resolves.toEqual({
        origin,
      });
    }),
    withLocalNativeTransport(other, async () => {
      await Promise.resolve();
      seen.push(localNativeTransportOrigin());
      await expect(outgoingProtocolRequest(other)).resolves.toEqual({
        origin: other,
      });
    }),
  ]);
  expect(seen).toEqual([origin, other]);
  expect(lookup).toHaveBeenCalledTimes(2);
  expect(localNativeTransportOrigin()).toBeUndefined();
  lookup.mockResolvedValueOnce([{ address: "93.184.216.34", family: 4 }]);
  await expect(outgoingProtocolRequest(outside)).resolves.toEqual({
    origin: outside,
  });
});

it.each([other, alias, outside])(
  "blocks discovery redirect to %s before DNS, even with caller overrides",
  async (target) => {
    pinnedFetch.mockResolvedValueOnce(
      new Response(null, {
        status: 302,
        headers: { location: `${target}/.well-known/poppy.json` },
      }),
    );
    const fetchImpl = vi.fn<typeof fetch>();
    await expect(
      withLocalNativeTransport(origin, () =>
        outgoingDiscoverCompany(origin, {
          allowedPrivateOrigins: [target],
          fetchImpl,
        }),
      ),
    ).rejects.toThrow("outside the required origin");
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(pinnedFetch).toHaveBeenCalledExactlyOnceWith(
      new URL(`${origin}/.well-known/poppy.json`),
      expect.objectContaining({ redirect: "manual" }),
    );
    expect(lookup).toHaveBeenCalledTimes(1);
  },
);

it("allows same-origin discovery and metadata without changing the pinned client", async () => {
  const company = discovered(origin, "Demo");
  pinnedFetch
    .mockResolvedValueOnce(
      new Response(null, { status: 302, headers: { location: "/discovery" } }),
    )
    .mockResolvedValueOnce(
      new Response(null, {
        status: 302,
        headers: { location: "/.well-known/poppy.json" },
      }),
    )
    .mockResolvedValueOnce(Response.json(company.document))
    .mockResolvedValueOnce(
      Response.json({ resource: origin, authorization_servers: [origin] }),
    )
    .mockResolvedValueOnce(Response.json(company.metadata));
  await expect(
    withLocalNativeTransport(origin, () => outgoingDiscoverCompany(origin)),
  ).resolves.toMatchObject({ metadata: { issuer: origin } });
  expect(pinnedFetch.mock.calls.map(([url]) => url.origin)).toEqual(
    Array(5).fill(origin),
  );
});

it("blocks a public issuer advertised in protected-resource metadata before DNS", async () => {
  pinnedFetch
    .mockResolvedValueOnce(Response.json(discovered(origin, "Demo").document))
    .mockResolvedValueOnce(
      Response.json({ resource: origin, authorization_servers: [outside] }),
    );
  await expect(
    withLocalNativeTransport(origin, () => outgoingDiscoverCompany(origin)),
  ).rejects.toThrow("outside the required origin");
  expect(pinnedFetch).toHaveBeenCalledTimes(2);
  expect(lookup).toHaveBeenCalledTimes(2);
});

it("checks papRequest before renewal and never follows a token exchange redirect", async () => {
  const connection = connected(origin, "Demo", "poppy:read");
  const identity = await createIdentity();
  connection.dpop = identity.privateKey;
  connection.tokenExpires = 0;
  await runWithAgentRuntime(
    { localOrigins: [origin, other], identity: JSON.stringify(identity) },
    () =>
      withLocalNativeTransport(origin, async () => {
        await expect(
          papRequest(connection, `${other}/reading`, "GET"),
        ).rejects.toThrow("outside");
        expect(lookup).not.toHaveBeenCalled();
        pinnedFetch.mockResolvedValueOnce(
          new Response(null, {
            status: 307,
            headers: { location: `${other}/oauth/token` },
          }),
        );
        await expect(
          papRequest(connection, `${origin}/reading`, "GET"),
        ).rejects.toThrow("Invalid account renewal");
        expect(pinnedFetch).toHaveBeenCalledExactlyOnceWith(
          new URL(`${origin}/oauth/token`),
          expect.objectContaining({ method: "POST", redirect: "manual" }),
        );
        expect(lookup).toHaveBeenCalledTimes(1);
      }),
  );
});

it("reads service metadata and sends the signed PAP request only to the selected origin", async () => {
  const connection = connected(origin, "Demo", "poppy:read");
  const identity = await createIdentity();
  connection.dpop = identity.privateKey;
  connection.visitor = "native-transport-visitor";
  connection.apiBase = origin;
  pinnedFetch
    .mockResolvedValueOnce(Response.json({ resource: origin }))
    .mockResolvedValueOnce(Response.json({ value: 12 }));
  await runWithAgentRuntime(
    { localOrigins: [origin], identity: JSON.stringify(identity) },
    () =>
      withLocalNativeTransport(origin, async () => {
        await expect(
          papRequest(connection, `${origin}/reading`, "GET"),
        ).resolves.toEqual({ value: 12 });
      }),
  );
  expect(pinnedFetch.mock.calls.map(([url]) => url.href)).toEqual([
    `${origin}/.well-known/oauth-protected-resource`,
    `${origin}/reading`,
  ]);
  expect(
    new Headers(pinnedFetch.mock.calls[1]![1].headers).get("authorization"),
  ).toBe(`DPoP ${connection.token}`);
});

it("rejects empty, duplicate, and non-local origin lists without running work", async () => {
  const work = vi.fn(async () => {});
  for (const invalid of [
    [],
    [origin, origin],
    [origin, outside],
    [origin, alias],
    [origin, `${origin}/`],
  ]) {
    await expect(withLocalNativeTransport(invalid, work)).rejects.toThrow(
      "not allowed",
    );
  }
  expect(work).not.toHaveBeenCalled();
  expect(hasLocalNativeTransport()).toBe(false);
  expect(isLocalNativeTransportOrigin(origin)).toBe(false);
});

it("confines a multi-origin pair immutably, allows narrowing, and rejects widening", async () => {
  pinnedFetch.mockImplementation(async (url) =>
    Response.json({ origin: url.origin }),
  );
  const pair = [origin, other];
  await withLocalNativeTransport(pair, async () => {
    pair.push(third);
    expect(hasLocalNativeTransport()).toBe(true);
    expect(localNativeTransportOrigin()).toBeUndefined();
    expect(isLocalNativeTransportOrigin(origin)).toBe(true);
    expect(isLocalNativeTransportOrigin(other)).toBe(true);
    expect(isLocalNativeTransportOrigin(third)).toBe(false);

    await expect(outgoingProtocolRequest(origin)).resolves.toEqual({ origin });
    await expect(outgoingProtocolRequest(other)).resolves.toEqual({
      origin: other,
    });
    for (const blocked of [third, alias, outside]) {
      await expect(outgoingProtocolRequest(blocked)).rejects.toThrow("outside");
      await expect(outgoingDiscoverCompany(blocked)).rejects.toThrow("outside");
    }

    const work = vi.fn(async () => {});
    for (const widened of [[origin, other, third], [other, third], third]) {
      await expect(withLocalNativeTransport(widened, work)).rejects.toThrow(
        "not allowed",
      );
    }
    expect(work).not.toHaveBeenCalled();

    await withLocalNativeTransport([other, origin], async () => {
      expect(localNativeTransportOrigin()).toBeUndefined();
      expect(isLocalNativeTransportOrigin(origin)).toBe(true);
      expect(isLocalNativeTransportOrigin(other)).toBe(true);
    });

    await withLocalNativeTransport(origin, async () => {
      expect(localNativeTransportOrigin()).toBe(origin);
      expect(isLocalNativeTransportOrigin(origin)).toBe(true);
      expect(isLocalNativeTransportOrigin(other)).toBe(false);
      await expect(outgoingProtocolRequest(origin)).resolves.toEqual({
        origin,
      });
      await expect(outgoingProtocolRequest(other)).rejects.toThrow("outside");
      await expect(
        withLocalNativeTransport([origin, other], work),
      ).rejects.toThrow("not allowed");
      await withLocalNativeTransport([origin], async () => {
        expect(localNativeTransportOrigin()).toBe(origin);
      });
    });

    expect(work).not.toHaveBeenCalled();
    expect(localNativeTransportOrigin()).toBeUndefined();
    expect(isLocalNativeTransportOrigin(other)).toBe(true);
    await expect(outgoingProtocolRequest(other)).resolves.toEqual({
      origin: other,
    });
  });

  expect(hasLocalNativeTransport()).toBe(false);
  expect(localNativeTransportOrigin()).toBeUndefined();
  expect(isLocalNativeTransportOrigin(origin)).toBe(false);
  expect(isLocalNativeTransportOrigin(other)).toBe(false);
});

it("still pins discovery redirects and rejects out-of-set papRequest under multi-origin scope", async () => {
  pinnedFetch.mockResolvedValueOnce(
    new Response(null, {
      status: 302,
      headers: { location: `${other}/.well-known/poppy.json` },
    }),
  );
  await expect(
    withLocalNativeTransport([origin, other], () =>
      outgoingDiscoverCompany(origin),
    ),
  ).rejects.toThrow("outside the required origin");
  expect(pinnedFetch).toHaveBeenCalledExactlyOnceWith(
    new URL(`${origin}/.well-known/poppy.json`),
    expect.objectContaining({ redirect: "manual" }),
  );
  expect(lookup).toHaveBeenCalledTimes(1);

  lookup.mockClear();
  const inSet = connected(origin, "Demo", "poppy:read");
  const outOfSet = connected(third, "Third", "poppy:read");
  await withLocalNativeTransport([origin, other], async () => {
    await expect(papRequest(inSet, `${third}/reading`, "GET")).rejects.toThrow(
      "outside",
    );
    await expect(
      papRequest(outOfSet, `${origin}/reading`, "GET"),
    ).rejects.toThrow("outside");
  });
  expect(lookup).not.toHaveBeenCalled();
});

it("rejects widening from a single-origin scope to a multi-origin pair", async () => {
  const work = vi.fn(async () => {});
  await withLocalNativeTransport(origin, async () => {
    expect(localNativeTransportOrigin()).toBe(origin);
    expect(isLocalNativeTransportOrigin(origin)).toBe(true);
    expect(isLocalNativeTransportOrigin(other)).toBe(false);
    await expect(
      withLocalNativeTransport([origin, other], work),
    ).rejects.toThrow("not allowed");
  });
  expect(work).not.toHaveBeenCalled();
});
