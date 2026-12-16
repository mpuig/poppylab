# @poppy-lab/pap-client

Protocol transport, discovery, Session/DPoP signing, and interface adapters for Personal Agent Protocol 1.0 and Operations v3.

## Entry points

| Export                       | Runtime             | Purpose                                                                                                                                                                         |
| ---------------------------- | ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `@poppy-lab/pap-client`      | Node & Workers      | Full client: `discoverCompany`, `protocolRequest`, `publicFetch`, OpenAPI/MCP/FDX/ESPI/UCP adapters, Device Sign-In, SSE, and vaults                                            |
| `@poppy-lab/pap-client/core` | Node & Workers safe | Portable crypto/protocol subset (`session`, `session-header`, `headers`, `operator-signature`, `approvalHeader`, `ProtocolError`, `escapeHtml`) without `undici` or DNS pinning |

On Cloudflare Workers, `next.config.ts` stubs `undici` during Worker builds and relies on `global_fetch_strictly_public` plus `publicFetch` host checks; on Node, `transport.ts` resolves DNS once and pins the verified address with `undici`.

## Key modules

- `transport.ts` — `protocolRequest`, `publicFetch`, SSRF/redirect guards, `Retry-After` cooldowns, DPoP nonce retry.
- `session.ts`, `session-header.ts`, `operator-signature.ts` — delegated `Poppy-Session` JWTs, replay cache, Web Bot Auth (RFC 9421).
- `openapi.ts`, `mcp.ts`, `fdx.ts`, `espi.ts`, `xml.ts`, `ucp.ts` — bounded tool adapters and strict XML parser.
- `device-sign-in.ts` — RFC 8628 Device Sign-In client helpers.
- `sse.ts`, `vault.ts` — conversation event streaming and encrypted local Node vaults.

See [OpenAPI & extension adapters](../../docs/openapi-tools.md), [MCP read-only](../../docs/mcp-readonly.md), and [portable runtime](../../docs/portable-runtime.md).

## Verify locally

```sh
pnpm --filter @poppy-lab/pap-client typecheck
pnpm --filter @poppy-lab/pap-client test
```
