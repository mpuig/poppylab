# Extension adapter: `ucp` v1 (Universal Commerce Protocol)

**Status:** implemented on the Personal Agent side (`packages/pap-client/src/ucp.ts` and `packages/pap-agent/src/ucp-runtime.ts`). None of the five fictional lab Companies serves UCP; Iris uses this adapter when connecting to compatible external stores (such as Shopify or Tiendanube stores publishing `/.well-known/ucp` with an HTTPS MCP transport).

For how UCP relates to Personal Agent Protocol conceptually, see [Poppy compared](../learn/compared.md#against-ucp).

## Discovery

`discoverUcpProfileUrl(document, companyOrigin)` checks a Company's `poppy.json` in two places:

1. An `agent.protocols` entry with `type: "ucp"` and a public HTTPS `endpoint`.
2. An `extensions.ucp` entry, falling back to `{companyOrigin}/.well-known/ucp` when that origin is public HTTPS.

`discoverUcpService(profileUrl, ...)` fetches the UCP profile JSON via `publicFetch` (`Accept: application/json`, 12-second timeout, redirect hops validated by `publicFetch`). It requires a top-level `ucp` object containing at least one service entry with `transport: "mcp"` and a public HTTPS `endpoint` (no credentials, no localhost or private-network hosts).

## Tools exposed to the model

`ucpTools()` builds four tools over the store's MCP endpoint (`tools/call`, JSON-RPC 2.0, accepting `application/json` or `text/event-stream` via `sseRpc`):

| Tool                 | Read-only | Underlying MCP call | Arguments & bounds                                                                           |
| -------------------- | --------- | ------------------- | -------------------------------------------------------------------------------------------- |
| `ucp_search_catalog` | Yes       | `search_catalog`    | `query` (required, ≤ 200 chars), `limit` (1–10, default 6), `country` (optional ISO alpha-2) |
| `ucp_get_product`    | Yes       | `get_product`       | `id` (required product identifier)                                                           |
| `ucp_ask_business`   | Yes       | `ask_business`      | `query` (required, ≤ 1,000 chars)                                                            |
| `ucp_create_cart`    | No        | `create_cart`       | `line_items`: 1–20 `{ id, quantity }` items (positive integers)                              |

Each call attaches `meta["ucp-agent"].profile`, resolved from `AGENT_PUBLIC_ORIGIN` (`https://{origin}/.well-known/ucp`) or defaulting to `https://poppylab.dev/.well-known/ucp`.

## Safety and operational bounds

- **Checkout stays on the merchant's site:** `ucp_create_cart` creates a guest cart only. Iris never collects payment credentials or completes payment inside the agent; the user reviews and checks out at the unmodified merchant checkout URL.
- **Public HTTPS only:** Both the profile URL and the MCP endpoint must pass `isPublicHttpsUrl()` and `publicFetch` (DNS pinning on Node, private/loopback addresses refused).
- **Resource bounds:** 12-second timeout per request, 2,000,000-byte maximum raw tool response (terminating SSE streams as soon as `sseRpc` decodes a JSON-RPC result), and 8,000-character truncation on results returned to the model (`{ truncated: true, preview }`).
- **Sanitized operator logs:** Failures emit `UcpFailure` (`{ event, origin, tool?, status?, code? }`) carrying only the store's origin, HTTP/JSON-RPC status or error class — never a URL path/query, response body or raw error message.

## Verification

- `packages/pap-client/src/ucp.test.ts` covers profile discovery, public-HTTPS enforcement, MCP JSON/SSE responses, truncation, argument clamping and error sanitization.
