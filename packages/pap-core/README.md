# @poppy-lab/pap-core

Shared schemas, protocol types, consent-sheet rendering, HTML escaping, specification anchor constants, and lab site definitions used across all Poppy Lab apps and packages.

## Key modules

- `index.ts` — Zod schemas and parsers for Poppy 1.0 discovery (`poppy.json`, `companyExtensions`, OAuth/resource metadata, scope hints, tasks, skills) and Operations v3.
- `consent-sheet.ts` — Shared zero-script HTML consent sheet used by all five lab Companies (`consentSheetHtml`, `consentWords`, `browserAccess`).
- `how-it-works.ts` — Shared builder for each Company's `/how-it-works` page.
- `html.ts` — `escapeHtml` helper shared by Company portals and the playground.
- `spec-links.ts` — Pinned heading anchors for Personal Agent Protocol 1.0, Operations v3, and the official guides (verified by tests against `spec/1.0/`).
- `lab.ts`, `local.ts` — Lab Company catalog definitions and `POPPY_LOCAL_PORT_OFFSET` local port mapping (guarded by ESLint so `pap-agent` never reads lab defaults outside tests/fixtures).

## Verify locally

```sh
pnpm --filter @poppy-lab/pap-core typecheck
pnpm --filter @poppy-lab/pap-core test
```
