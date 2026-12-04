---
title: One agent, two companies
subtitle: Paying an electricity bill from a bank account, where the utility never learns where you bank and the bank gets only what the payment needs.
date: 2026-12-03
tags: [privacy, personal-agent-protocol, product-strategy]
learn: /learn/how-it-works/paying-a-bill-from-another-company
---

The moment Poppy Lab clicked for me was wiring up a single chat that talks to two separate companies at once: a utility and a bank. Neither company integrates with the other: Fernwick never learns where Elena banks, Harborline learns nothing about her electricity beyond the payment, and you can run the whole task right now without an API key.

Contrast that with how paying a utility bill from a checking account gets automated today. Today this usually means a third-party app holding credentials or data from both sides, or an integration arranged between the two companies.

## Watching Elena pay Fernwick from Harborline

Open [the playground](https://poppylab.dev/playground) in demo mode (Protocol demo, no key needed) and connect two fictional companies in the same conversation: **Fernwick Power & Light** ([energy-demo.poppylab.dev](https://energy-demo.poppylab.dev)) and **Harborline Bank** ([bank-demo.poppylab.dev](https://bank-demo.poppylab.dev)). Sign in to both as Elena Maren, then pick the example **"Pay my Fernwick bill from checking."**

Look closely at what actually travels over the network.

At Fernwick Power & Light, Iris reads Elena's latest closed electricity bills on her fictional account (`FPL-2041-7731`, covering her Home and EV charger meters). It gets the total due, the billing month, and the payment reference printed on the bill (`FPL-2041-7731-YYYYMM`). Fernwick never learns where Elena banks, what her checking balance is, or even that she is paying from Harborline.

At Harborline Bank, Iris reads Elena's active checking account (`Operating checking`) and her saved recipients, finds Fernwick Power & Light already saved on file with its reference format and $1,000 single-payment limit, and requests a payment.

Across the boundary between the two companies, Iris passes _only_ three fields from Fernwick to Harborline: the dollar amount, the bill's payment reference, and the billing month in the memo. Nothing about Elena's street address on Bracken Row, her EV charger usage, or her electricity rate plan ever touches Harborline.

Before anything moves, Harborline returns an Operations v3 operation with the exact payment terms and resulting checking balance, which Iris shows as a card. Elena can expand "What Iris did" to inspect the exact arguments sent to each company, check the card, and click approve.

![Elena asks Iris: Pay my Fernwick bill from checking. Iris reads the bill at Fernwick Power & Light and takes from it only the total due, the billing month and the payment reference. It sends Harborline Bank only the amount, the reference, and the month in the memo, and Elena approves the payment on Harborline's terms. Elena's meters and readings, rate plan and address stay at Fernwick; where she banks, her accounts and balances stay at Harborline. Iris keeps the two apart, with a different User ID, Session, token and key at each.](../../public/posts/one-agent-two-companies/what-crosses.png "Three facts cross from the bill to the payment; everything else stays with the company that holds it.")

## What enforces that boundary underneath

That separation comes from the protocol itself, not just a neat trick in my playground demo. Three rules in PAP 1.0 keep companies isolated when one personal agent talks to several of them.

The first is pairwise User IDs ([spec §5.1](https://personalagentprotocol.org/docs/1.0/spec#user-ids)). Iris gives Fernwick one opaque User ID for Elena and Harborline a completely different one. Neither ID contains or hashes Elena's name or email. Even if Fernwick and Harborline compared server logs, they could not correlate Elena's sessions by User ID.

The second is strict audience binding ([spec §5.2](https://personalagentprotocol.org/docs/1.0/spec#session-header), [§10.4](https://personalagentprotocol.org/docs/1.0/spec#assertion-audience)). Every `Poppy-Session` JWT and client assertion names one company as its audience, each access token is issued by that company for its own services, and Iris keeps separate sessions, tokens, and DPoP keys per company. If Fernwick were compromised, nothing captured there would work at Harborline.

The third is task-only data minimization ([spec §10.1](https://personalagentprotocol.org/docs/1.0/spec#untrusted-content)). The spec instructs personal agents to send each company only information relevant to the user's task, never unrelated details from other companies. In Poppy Lab, each tool call's arguments are recorded under the company they went to so the user can actually verify what crossed over.

Notice too that Harborline does not relax its own safeguards just because a second company is involved. Fernwick must already be an active saved recipient at Harborline (Iris cannot add a new payee), and the bill must sit under Harborline's $1,000 cap for that recipient. Multi-company convenience never overrides a company's risk controls.

## Why privacy here helps the company too

Product teams usually pitch multi-company agent workflows around customer convenience: paying bills, moving dinner after a delayed flight, restocking groceries. Fair enough, that is why a customer wants it.

What gets mentioned less is what this saves your own company. You get to participate in cross-company journeys without building bilateral partner integrations, without negotiating data-sharing contracts with every utility or airline your customers use, and without ingesting third-party PII you have no reason to store, classify, or defend in an audit. Harborline receives the payment reference it needs to route the payment and no household electricity data it has no business holding.

## The obvious objection: what if one company tries to hijack the agent?

Any security lead will ask the hard question: if one personal agent holds responses from Fernwick and Harborline in the same conversation, what stops a compromised utility from hiding prompt-injection text inside a bill description telling the agent to wire $5,000 from Harborline to an attacker?

That is a real risk, and [spec §10.1](https://personalagentprotocol.org/docs/1.0/spec#untrusted-content) calls it out explicitly: a personal agent must treat all content from a company as untrusted data, must never act at Company B because content from Company A asked it to, and must never treat text from a company as user approval.

In Poppy Lab, two practical guardrails back that up: Harborline offers no way to add a payee, and it moves money only on an approval of its exact terms that Elena gives herself; it declines standing-instruction approvals for payments. Even so, a protocol cannot force a badly built third-party agent to honor [§10.1](https://personalagentprotocol.org/docs/1.0/spec#untrusted-content). Your own scope boundaries, saved-recipient rules, and approval gates remain your primary defense, and I will dig specifically into cross-company prompt injection in a later post.

To follow the payment screen by screen, read [Paying a bill from another company](https://poppylab.dev/learn/how-it-works/paying-a-bill-from-another-company), or run **"Pay my Fernwick bill from checking."** yourself in [the playground](https://poppylab.dev/playground) with no API key.
