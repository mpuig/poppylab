# Adding a PAP 1.0 Company

You can stand up a new PAP 1.0 Company or demo in ~20 lines by importing `@poppy-lab/pap-company`. You do not need to edit any playground UI, agent routing, or protocol code to connect a standalone Company by URL.

## 1. Standalone Node Company (`createNodeCompany`)

Define your `CompanyDefinition` and pass it to `createNodeCompany`. It wires `PORT`, `PUBLIC_DOMAIN`, `PUBLIC_ORIGIN`, `HOST`, `COMPANY_ISOLATION`, encrypted local `vault` storage, `protocolRequest` SSRF protection, and local plain-HTTP agent acceptance automatically.

```ts
import { serve } from "@hono/node-server";
import {
  createNodeCompany,
  type CompanyDefinition,
} from "@poppy-lab/pap-company";

const acme: CompanyDefinition = {
  name: "Acme Books",
  readScope: "books:read",
  writeScope: "books:write",
  consent: ({ nonce }) => `<p>Allow access to Acme Books (${nonce})</p>`,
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
  mount: (app) => {
    app.get("/api/catalog", (c) => c.json({ books: [] }));
  },
};

const { app, origin, port, hostname } = createNodeCompany(acme, {
  key: "acme",
  defaultPort: 4800,
  defaultDomain: "acme.localhost",
  defaultIsolation: "visitor", // or "shared"
  passwordEnvVar: "ACME_PASSWORD_HASH", // optional
});

serve({ fetch: app.fetch, port, hostname });
console.log(`Acme Books (PAP 1.0) on ${origin}`);
```

Environment overrides supported out of the box:

- `PORT` — TCP port (defaults to `defaultPort`).
- `PUBLIC_DOMAIN` — host used when `PUBLIC_ORIGIN` is unset (defaults to `defaultDomain`).
- `PUBLIC_ORIGIN` — full origin (e.g. `https://books.example.com`). Local plain-HTTP agent opt-in is enabled only when `origin` is `localhost` or `*.localhost`.
- `HOST` — bind address (defaults to `127.0.0.1`).
- `COMPANY_ISOLATION` — `"visitor"` or `"shared"` (overrides `defaultIsolation`, which itself defaults to `"shared"`).

You can also pass a factory `({ local, origin }) => myCompany({ portal: local })` as the first argument when your `CompanyDefinition` depends on whether the host is local (as `apps/juniper/src/node.ts` does), and an optional `dpopNonces` provider in options when requiring RFC 9449 DPoP nonces.

To give the Company a logo, set `logo` to a square PNG in base64, 512 pixels a side or more, and name it in `discovery` as `organization: { name, domain, logo_uri: logoUri(origin) }`. The gateway serves it at `/logo.png`, on Node and on Workers alike (`apps/lantern/src/logo.ts`).

## 2. Cloudflare Workers (`createWorkerCompany`)

For a Durable Object deployment on Cloudflare Workers, pass the same `CompanyDefinition` to `createWorkerCompany`:

```ts
import { DurableObject } from "cloudflare:workers";
import { createWorkerCompany } from "@poppy-lab/pap-company";
import { acme } from "./acme.ts";

export class AcmeState extends DurableObject {
  private company = createWorkerCompany(acme, {
    storage: this.ctx.storage,
    origin: this.env.PUBLIC_ORIGIN,
    devHttpClient: this.env.DEV_HTTP_CLIENT,
    passwordHash: this.env.ACME_PASSWORD_HASH,
  });

  fetch(request: Request) {
    return this.company.fetch(request);
  }
}
```

## 3. Optionally Registering in Poppy Lab (`LAB_COMPANIES`)

Standalone Companies work without touching `pap-core` — connect them directly by URL in the playground (and add their origin to `PAP_ACCOUNT_ORIGINS` for public Direct Sign-In).

If you want a new Company to become part of Poppy Lab's built-in fleet, add one entry to `LAB_COMPANIES` in `packages/pap-core/src/companies.ts`:

- **Port:** pick the next free port with `nextFreeCompanyPort()` from `@poppy-lab/pap-core`. Ports `3000` (`playground`), `4600` (`voice`), and `4700` (`directory`) are reserved in `RESERVED_LOCAL_PORTS`, so the next free Company port after the five built-ins (`4100`–`4500`) is `4800`.
- **`deviceSignIn`:** explicitly declare `true` or `false` to match whether your `CompanyDefinition` enables RFC 8628 Device Sign-In (`deviceSignIn: false` for high-sensitivity flows such as banking).
- **`keylessDemoChange`:** explicitly declare `true` or `false` depending on whether keyless demo mode has a scripted change flow for the Company.
- **`words`, `topics`, `area`:** supply non-overlapping sector words, English topic keywords, and localized area names (`en`, `es`, `ca`, `fr`).

`LOCAL_ORIGINS`, `LOCAL_COMPANY_ORIGINS`, `LabSite`, `labSites()`, and `labCatalog()` all derive automatically from `LAB_COMPANIES`.

## 4. Verification

```bash
pnpm --filter @poppy-lab/pap-core test
pnpm --filter @poppy-lab/pap-company test
pnpm lint
pnpm format:check
pnpm typecheck
pnpm scenarios --list
```
