import { describe, expect, it } from "vitest";
import type { CompanyDefinition } from "./gateway/types.ts";
import { memoryStore } from "./memory.ts";
import { createNodeCompany, resolveNodeIsolation } from "./node.ts";

const acme: CompanyDefinition = {
  name: "Acme Books",
  readScope: "books:read",
  writeScope: "books:write",
  consent: ({ nonce }) => `<p>${nonce}</p>`,
  persona: (id) => (id === "alex" ? { id: "alex" } : undefined),
  defaultAccount: "alex",
  discovery: (origin, domain) => ({
    protocol_version: "1.0",
    organization: { name: "Acme Books", domain },
    auth: {
      issuer: origin,
      scopes: {
        "books:read": "Read catalog and orders",
        "books:write": "Place or update orders",
      },
    },
    web: { browser_session_endpoint: `${origin}/poppy/browser-session` },
  }),
  paths: {},
  mount: () => {},
};

describe("resolveNodeIsolation", () => {
  it("defaults to shared when unset", () => {
    expect(resolveNodeIsolation({})).toBe("shared");
  });

  it("respects defaultMode when COMPANY_ISOLATION is unset or unrecognized", () => {
    expect(resolveNodeIsolation({}, "visitor")).toBe("visitor");
    expect(
      resolveNodeIsolation({ COMPANY_ISOLATION: "other" }, "visitor"),
    ).toBe("visitor");
  });

  it("honors explicit COMPANY_ISOLATION overrides", () => {
    expect(
      resolveNodeIsolation({ COMPANY_ISOLATION: "visitor" }, "shared"),
    ).toBe("visitor");
    expect(
      resolveNodeIsolation({ COMPANY_ISOLATION: "shared" }, "visitor"),
    ).toBe("shared");
  });
});

describe("createNodeCompany", () => {
  it("serves a valid PAP 1.0 discovery document for a new 6th Company with visitor isolation", async () => {
    const result = createNodeCompany(acme, {
      key: "acme",
      defaultPort: 4800,
      defaultDomain: "acme.localhost",
      defaultIsolation: "visitor",
      env: {},
      store: memoryStore(),
    });

    expect(result.port).toBe(4800);
    expect(result.hostname).toBe("127.0.0.1");
    expect(result.origin).toBe("http://acme.localhost:4800");
    expect(result.isolation).toBe("visitor");
    expect(result.local).toBe(true);

    const response = await result.app.request(
      "http://acme.localhost:4800/.well-known/poppy.json",
    );
    expect(response.status).toBe(200);
    const doc = (await response.json()) as {
      protocol_version: string;
      organization: { name: string; domain: string };
      auth?: { issuer?: string };
    };
    expect(doc.protocol_version).toBe("1.0");
    expect(doc.organization).toEqual({
      name: "Acme Books",
      domain: "acme.localhost:4800",
    });
    expect(doc.auth?.issuer).toBe("http://acme.localhost:4800");
  });

  it("allows COMPANY_ISOLATION=shared to override defaultIsolation", () => {
    const result = createNodeCompany(acme, {
      key: "acme",
      defaultPort: 4800,
      defaultDomain: "acme.localhost",
      defaultIsolation: "visitor",
      env: { COMPANY_ISOLATION: "shared" },
      store: memoryStore(),
    });

    expect(result.isolation).toBe("shared");
  });

  it("honors PORT, HOST, and PUBLIC_ORIGIN env vars and disables local mode for public origins", async () => {
    const result = createNodeCompany(acme, {
      key: "acme",
      defaultPort: 4800,
      defaultDomain: "acme.localhost",
      env: {
        PORT: "5100",
        HOST: "0.0.0.0",
        PUBLIC_ORIGIN: "https://books.example.com",
      },
      store: memoryStore(),
    });

    expect(result.port).toBe(5100);
    expect(result.hostname).toBe("0.0.0.0");
    expect(result.origin).toBe("https://books.example.com");
    expect(result.local).toBe(false);
    expect(result.isolation).toBe("shared");

    const response = await result.app.request(
      "https://books.example.com/.well-known/poppy.json",
    );
    expect(response.status).toBe(200);
    const doc = (await response.json()) as {
      protocol_version: string;
      organization: { name: string; domain: string };
    };
    expect(doc.protocol_version).toBe("1.0");
    expect(doc.organization).toEqual({
      name: "Acme Books",
      domain: "books.example.com",
    });
  });

  it("passes resolved local/origin context to a definition factory and rejects malformed password hashes", () => {
    let seenContext: { local: boolean; origin: string } | undefined;
    const result = createNodeCompany(
      (context) => {
        seenContext = context;
        return acme;
      },
      {
        key: "acme",
        defaultPort: 4800,
        defaultDomain: "acme.localhost",
        env: {},
        store: memoryStore(),
      },
    );
    expect(result.local).toBe(true);
    expect(seenContext).toEqual({
      local: true,
      origin: "http://acme.localhost:4800",
    });

    expect(() =>
      createNodeCompany(acme, {
        key: "acme",
        defaultPort: 4800,
        defaultDomain: "acme.localhost",
        passwordEnvVar: "ACME_PASSWORD_HASH",
        env: { ACME_PASSWORD_HASH: "not-a-valid-scrypt-hash" },
        store: memoryStore(),
      }),
    ).toThrow(/passwordHash/);
  });
});
