---
title: Extending Poppy with extensions
subtitle: Carrying banking (FDX) and energy (ESPI) standards through Poppy without forking the core protocol.
date: 2026-12-04
tags: [personal-agent-protocol, fdx, espi]
learn: /learn/write-an-extension
---

Every open protocol eventually hits the same fork in the road. People ask, "How does this work for banking?" and then "What about utility meters, or health records, or airline tickets?" If you cram every industry's data model into the core spec, the core never finishes shipping. If you leave every company to invent bespoke JSON shapes, personal agents end up guessing field names at every single bank.

PAP 1.0 answers this in [§3.3](https://personalagentprotocol.org/docs/1.0/spec#extensions): extensions. The core protocol stays general (discovery, identity, sign-in and sessions, and how agents use a company's website, APIs and conversations), and domain standards sit in the `extensions` block of `poppy.json`, namespaced by a domain their author controls. To see whether that actually holds up outside a diagram, I built two experimental, read-only extensions in Poppy Lab: `poppylab.dev/fdx` v1 at Harborline Bank ([bank-demo.poppylab.dev](https://bank-demo.poppylab.dev)) and `poppylab.dev/espi` v1 at Fernwick Power & Light ([energy-demo.poppylab.dev](https://energy-demo.poppylab.dev)).

Neither API is certified. The FDX licence forbids copying or publishing its specification, so Harborline writes its own descriptions and rules around the FDX 6.4 resource paths and field names that public implementers document. ESPI's schemas are Apache-2.0, so Fernwick reuses their element names and codes to build an ESPI-shaped API modelled on NAESB REQ.21 ESPI, without any NAESB text.

## Two domains, one pattern

At Harborline Bank, Elena Maren asks Iris for her checking balance, recent transactions, and latest statement, while sharing only her Operating checking account and leaving her Reserve savings unticked ([FDX: bank data through Poppy](https://poppylab.dev/learn/extensions/fdx)).

Harborline lists `poppylab.dev/fdx` v1 in `poppy.json` alongside five FDX consent clusters mapped to OAuth scopes (`fdx:ACCOUNT_BASIC`, `fdx:TRANSACTIONS`, `fdx:STATEMENTS`, and so on). Iris declares `"poppylab.dev/fdx";v="1"` in `Poppy-Extensions` on every request of that Session. If an agent calls `/fdx/v6/accounts` without declaring the extension, Harborline refuses with `403 extension_required` before even inspecting the token.

Once Elena approves access on Harborline's consent page, the token response carries a `consent_id` tied directly to the Poppy grant. Revoking the consent via FDX (`PUT /fdx/v6/consents/{id}/revocation`), revoking the OAuth refresh token, or clicking Disconnect on Harborline's website all end the exact same grant. Elena's account choice applies everywhere: her unshared savings account is a `404` on the FDX routes and is invisible to Harborline's own API and its Company Agent. And when Elena downloads a PDF statement, Iris hands the PDF directly to Elena and gives the model only its size and hash.

Then I tried the exact same pattern on a much stranger format: electricity meter data at Fernwick Power & Light ([ESPI: energy data through Poppy](https://poppylab.dev/learn/extensions/espi)).

Elena asks Iris how much electricity her EV charger used last week, sharing only her EV charger meter (`UP-E2`) and not her home meter (`UP-E1`). Fernwick's ESPI-shaped API serves Atom XML, not JSON, and has no OpenAPI file at all. The `poppylab.dev/espi` v1 entry in `poppy.json` is the only place an agent learns where the ESPI resource endpoint lives; the descriptions of its three scopes (`espi:usage`, `espi:summary`, `espi:customer`) name the function blocks each covers.

![Three companies over the same Poppy core of discovery, identity, OAuth consent and Sessions. Harborline Bank adds the poppylab.dev/fdx extension, version 1: FDX consent clusters as scopes, such as fdx:TRANSACTIONS, accounts chosen at consent with a consent_id tied to the grant, and JSON at /fdx/v6. Fernwick Power & Light adds poppylab.dev/espi, version 1: espi:usage, espi:summary and espi:customer as scopes, meters chosen at consent, and Atom XML with no OpenAPI file. Lantern Noodle Bar adds no extension, because its menu and orders need no shared standard and OpenAPI and MCP describe them. An agent declares an extension in Poppy-Extensions on every request, and without it gets 403 extension_required. Both extensions only read; moving money and switching plans stay behind Operations v3 approvals.](../../public/posts/extending-poppy-with-extensions/sector-shapes.png "A sector's standard sits on top of the core where an industry has one, and the core stays the same at every company.")

## What implementing both taught me

Wiring FDX and ESPI side by side exposed two practical engineering details that explain why extensions exist instead of dumping everything into generic OpenAPI adapters.

The first is schema scale and vocabulary. Iris's generic OpenAPI adapter caps out at 24 tools and 64 paths and does not chase `$ref` chains, which a real FDX spec quickly exceeds. More importantly, an OpenAPI description cannot guarantee that `fdx:TRANSACTIONS` means the same consent cluster at every bank, or that `espi:usage` maps to the same utility function blocks everywhere. A named extension lets an agent ship a dedicated client for that domain once and talk to every bank or utility that adopts it.

The second is untrusted parsing and data volume. Company XML is untrusted input ([spec §10.1](https://personalagentprotocol.org/docs/1.0/spec#untrusted-content)), so Iris parses Fernwick's Atom feeds with a strict hand-written XML 1.0 parser that refuses `<!DOCTYPE>`, custom entities, and processing instructions while bounding depth and element count. And a single ESPI meter returns up to 2,208 hourly intervals across its longest window. Dumping 2,208 raw intervals into an LLM context wastes tokens and invites arithmetic mistakes, so Iris's ESPI adapter aggregates them into daily kWh and dollar totals in ordinary code before the model ever sees the numbers.

Notice also what stayed out of both extensions: writes. Both `poppylab.dev/fdx` and `poppylab.dev/espi` are strictly read-only. Moving money at Harborline and switching rate plans at Fernwick stay behind Operations v3 approvals, so customers still approve exact server-computed terms.

For a company already serving a standard such as FDX or ESPI, this is a practical pitch: you do not rebuild that API for agents. You put Poppy's identity, consent, and session lifecycle in front of it. SMART on FHIR and TM Forum Open APIs look like candidates for the same pattern, though the lab has built neither.

## The obvious objection: won't extensions fragment the ecosystem?

If any domain can mint its own `example.com/foo` extension, won't we end up with fifty incompatible dialects that no personal agent supports?

That is a real risk if individual companies invent private extensions for ordinary business APIs. Lantern Noodle Bar's menu and orders should never be an extension; an OpenAPI description or MCP server handles bespoke company APIs well. Extensions only pay off when an industry already has a shared data standard and consent vocabulary, as FDX has for bank data; the protocol's own `ucp` extension does the same for shopping by handing it to the Universal Commerce Protocol.

And there is a fallback built in: a company can still publish its own regular API alongside an extension, so a personal agent that does not recognize `poppylab.dev/fdx` or `poppylab.dev/espi` can still work with the company without breaking. What extensions do not solve is industry governance or certification. Getting banks or utilities to agree on one official namespace and keeping it maintained is still committee work, not code.

If you want to see every rule for both sides (including why an agent must verify every extension URL against the company's origin before sending a Session header there), read [Write a domain extension](https://poppylab.dev/learn/write-an-extension), or trace the live requests in [FDX](https://poppylab.dev/learn/extensions/fdx) and [ESPI](https://poppylab.dev/learn/extensions/espi).
