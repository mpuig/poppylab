# @poppy-lab/pap-company

Shared Hono gateway for Personal Agent Protocol 1.0 Companies with Operations v3, running identically on Node and Cloudflare Workers + Durable Objects. Powers all five lab Companies (`apps/juniper`, `apps/lantern`, `apps/harborline`, `apps/northwind`, `apps/fernwick`).

## Entry points

| Export                           | Purpose                                                                                                                                 |
| -------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| `@poppy-lab/pap-company`         | `createCompany`, `createWorkerCompany`, `mountCustomerPortal`, `approvals.ts`, `splitStore`, `memoryStore`, `site-login`, `site-viewer` |
| `@poppy-lab/pap-company/testing` | Test-only harnesses (`browserJoinSuite`, `mcpMismatches`, test Company helpers)                                                         |

## What the gateway provides

- **Discovery & OAuth (`src/gateway/discovery.ts`, `signin.ts`, `device.ts`, `tokens.ts`):** `poppy.json`, RFC 8414/9728 metadata, Direct Sign-In with PAR, Device Sign-In (opt-out via `deviceSignIn: false`), DPoP-bound tokens, refresh binding, and RFC 7009 revocation.
- **Sessions & tenancy (`sessions.ts`, `tenancy.ts`, `browser-session.ts`):** `Poppy-Session` verification, per-visitor isolation (`isolation: "visitor"`), `Poppy-Extensions` checks, and read-only joined browsers (§6).
- **Interfaces (`conversations.ts`, `mcp.ts`, `feedback.ts`, `skills.ts`):** §8 conversations with SSE streaming and Direct Conversations, Streamable HTTP MCP server at `/mcp`, §9 tasks/feedback/skills.
- **Operations v3 (`approvals.ts`, `activity.ts`):** Pure approval/revision/at-most-once engine and bounded customer activity log.

See [portable runtime](../../docs/portable-runtime.md), [MCP at the Companies](../../docs/mcp-company.md), and [Build a Company](../../docs/learn/build-a-company.md).

## Verify locally

```sh
pnpm --filter @poppy-lab/pap-company typecheck
pnpm --filter @poppy-lab/pap-company test
```
