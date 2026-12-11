---
title: Giving permission and taking it back
subtitle: Why read-first consent, per-resource limits, and one-click revocation beat handing an agent your password.
date: 2026-12-09
tags: [oauth, security, customer-experience]
learn: /learn/how-it-works/signing-in-and-giving-permission
---

Most consumers who experiment with AI agents today end up doing something every security engineer winces at: they hand a browser-driving agent their actual login password. Once you do that, the company cannot tell the agent apart from the customer, the customer cannot grant read-only access without granting full account takeover, and the only way to revoke the agent later is to change your password and kick out every real device you own ([spec §10.5](https://personalagentprotocol.org/docs/1.0/spec#credentials)).

Watching how clean scoped consent and revocation feel in Poppy Lab is what convinced me that the user experience here is not just safer than password sharing, it is also much easier to explain to ordinary customers.

## Read first, propose changes later, disconnect in one click

Poppy Lab records the whole lifecycle screen by screen in [Signing in and giving permission](https://poppylab.dev/learn/how-it-works/signing-in-and-giving-permission), following Elena Maren at Juniper Market ([grocery-demo.poppylab.dev](https://grocery-demo.poppylab.dev)).

Before signing in, Iris can only ask public questions, like what Juniper sells. When Elena wants Iris to check her weekly Thursday grocery delivery, Iris opens Juniper's own sign-in and consent page (via Pushed Authorization Requests, `POST /oauth/par`, so the requested scopes cannot be tampered with in the browser URL, [spec §4.2](https://personalagentprotocol.org/docs/1.0/spec#direct-sign-in)).

Look at what Elena sees on Juniper's page: Juniper's branding, Juniper's wording, the verified agent identity ("Iris, from poppylab.dev"), what Iris may read, and under "Propose changes" the word **None**. Elena clicks Allow. Iris receives a DPoP-bound token carrying only `poppy:read` and reads her Thursday oranges-and-coffee delivery ($23.50).

Now Elena tries asking too early: "Move my recurring delivery to Saturday."

Iris does not even send the request to Juniper. Juniper's OpenAPI description marks `/api/account/delivery-change` as requiring both `poppy:read` and `poppy:write`, and Iris knows it only holds read access. Nothing changes on Juniper's website. Instead, Iris tells Elena she needs to grant change permission first.

When Elena presses "Request change permission" (or answers yes), Juniper's consent page opens again, now showing one ticked box under "Propose changes" (which she can still untick) along with Juniper's plain-language disclaimer: every change still waits for her own approval, and granting this permission confirms no purchase. Under [PAP 1.0 §4.7](https://personalagentprotocol.org/docs/1.0/spec#scopes), upgrading access requests all scopes together so the user always sees the full picture on one consent screen, and the new grant replaces the old one cleanly rather than leaving stray grants behind.

Only after Elena approves that second consent can Iris propose moving her delivery to Saturday, and even then Juniper still holds the move behind an Operations v3 approval card until Elena approves it.

## Taking permission back from either side

Equally important is how access ends. On Juniper's own customer website, Elena sees a "Connected agents" panel listing Iris from `poppylab.dev`, the exact permissions it holds in Juniper's own consent wording, its expiry date, and a **Disconnect** button.

Elena can end access from either side:

- Clicking **Sign out** inside Iris sends `POST /oauth/revoke` ([spec §4.6](https://personalagentprotocol.org/docs/1.0/spec#revocation), RFC 7009) to Juniper, ending both the refresh token and its access tokens. Seconds later, Juniper's website updates to "No agents connected."
- Clicking **Disconnect** on Juniper's website revokes the grant from the company's side. Iris's very next request fails cleanly, and Iris removes the account-derived answers from the active conversation and drops back to public access.

And the Saturday delivery she already moved stays moved. Revoking an agent stops future access without mysteriously rolling back completed orders.

![Elena's permission at Juniper Market, step by step. Signed out, Iris can ask public questions only, such as what Juniper sells. Elena signs in and allows on Juniper's own page, and Iris gets a token with poppy:read; the consent page says Propose changes: None, and Iris doesn't even send a request to move the delivery. Elena then allows change permission too: poppy:read and poppy:write on one consent screen, replacing the old grant, and each change still waits for her approval. Signing out in Iris, or Disconnect on Juniper's site, ends it: the refresh and access tokens end, Iris drops back to public access, and the delivery already moved stays moved. Sign out in Iris sends POST /oauth/revoke; Disconnect on Juniper's website revokes the grant from the company's side, and Iris's next request fails. At Harborline and Fernwick, Elena also picks which accounts or meters to share, and the rest are hidden on every channel, the APIs answering 404 as if they didn't exist.](../../public/posts/giving-permission-and-taking-it-back/permission-steps.png "Each step up in permission is the customer's own, on the company's page, and either side can take it back.")

## Going narrower than scopes: choosing specific accounts or meters

At a grocery store, `read` versus `write` is plenty. At a bank or an electricity utility, customers want finer control than "read all my accounts."

That is why Harborline Bank ([bank-demo.poppylab.dev](https://bank-demo.poppylab.dev)) and Fernwick Power & Light ([energy-demo.poppylab.dev](https://energy-demo.poppylab.dev)) add resource checkboxes right on their consent pages: Elena can share her Operating checking account while keeping her Reserve savings hidden, or share her EV charger meter while hiding her home meter. The gateway stores that choice on the grant, and Harborline's and Fernwick's code applies it on every channel (the extension API, the company's own REST API, MCP, and the Company Agent): an unshared account or meter is hidden, and the APIs answer `404` as if it did not exist.

For a product or CX lead, that consent screen becomes an actual trust surface instead of a scary wall of all-or-nothing OAuth warnings. Customers are much more willing to connect an agent when they can start read-only on one checking account and see a clear Disconnect button right inside their normal account settings.

## The obvious objection: won't users just blindly click "Allow" anyway?

Anyone who has watched real users blow past OAuth dialogs knows consent fatigue is real. If a company asks for twelve cryptic scopes on the very first click, people stop reading and either click Allow blindly or abandon the flow.

Poppy does not magically cure human impatience. What it makes easy is incremental, least-privilege consent: starting with public access (no sign-in at all), asking for read-only first, separating `read` from `propose changes`, attaching `scope_hints` (`changes: "none"` vs `"reversible"` vs `"irreversible"`, [spec §4.7](https://personalagentprotocol.org/docs/1.0/spec#scopes)) so personal agents can explain what they are about to ask for, and keeping a second safety net (Operations v3 approval cards) on actual mutations even after a customer clicks Allow on consent.

Even if a user clicks through consent quickly, the worst a read-only scope can do is read, and at Juniper even the write scope only lets the agent _propose_ changes for her approval.

Walk through all thirteen screenshots of Elena's Juniper sign-in, upgrade, and sign-out in [Signing in and giving permission](https://poppylab.dev/learn/how-it-works/signing-in-and-giving-permission).
