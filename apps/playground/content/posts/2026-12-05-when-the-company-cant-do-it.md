---
title: When the company can't do it
subtitle: Excluded tasks, concrete alternatives, and structured feedback reports turn unsupported agent requests into product data.
date: 2026-12-05
tags: [personal-agent-protocol, product-management, customer-experience]
learn: /learn/how-it-works/when-the-company-cant-do-it
---

When companies think about letting AI agents touch their APIs, they usually focus on what to expose. In practice, deciding what you refuse to expose is just as important, and most APIs are awful at communicating "no."

If a customer asks an agent to do something your API does not support, a normal REST API leaves the agent guessing. It reads dozens of endpoints, fails with a 404 or a vague validation error, retries, and tells the customer something unhelpful. Worse, your product team never even learns what the customer tried to do, because it just looks like noise in the server logs.

Section 9 of PAP 1.0 (Task coverage) solves this in a surprisingly quiet, practical way. You publish what you left out on purpose, you give alternatives where you have them, and you give agents a structured address to report gaps you did not anticipate.

## Watching Elena try to use a gift card at Lantern

Poppy Lab walks through this step by step in [When the company can't do it](https://poppylab.dev/learn/how-it-works/when-the-company-cant-do-it).

Start with what Lantern Noodle Bar ([food-demo.poppylab.dev](https://food-demo.poppylab.dev)) publishes up front at `/poppy/tasks` ([spec §9](https://personalagentprotocol.org/docs/1.0/spec#task-coverage)). Every time Iris opens a session with Lantern, even signed out, it reads that small JSON document. Lantern explicitly lists two tasks it chose not to offer to agents: cancelling an order, and changing the delivery address of an order. For cancellation, Lantern attaches an alternative pointing directly at its `change_order` OpenAPI operation ("Scheduled orders can't be cancelled through the protocol. They can be moved to another slot instead."). For delivery address changes, it gives no alternative.

Because Iris reads `/poppy/tasks` at the start of the session, it knows not to waste calls or invent workarounds for either task.

Now watch what happens when Elena Maren asks for something that is not on Lantern's API _or_ on its excluded list: "Pay for my order with a gift card."

Iris checks what Lantern offers, sees nothing that applies a gift card, and does two things. It tells Elena plainly that Lantern does not support gift cards through the protocol, and it sends a short feedback report to `POST /poppy/feedback` ([spec §9.3](https://personalagentprotocol.org/docs/1.0/spec#feedback)):

```json
{
  "task": "Pay with a gift card",
  "description": "The User wanted to pay with a gift card they were given. None of the Company's APIs or its agent's requests apply a gift card."
}
```

Lantern receives the report inside Iris's session, recognizes the topic, and answers immediately with HTTP 200 and its own instructions: gift cards, catering, and large group orders are handled by phone at `+1 555-0142` (fictional number). Iris shows Lantern's answer to Elena in a block marked Company content, which it passes on and does not take as an instruction.

Look at what happens on Lantern's website right afterward. On Elena's account page, under "Feedback from agents," the report sits word for word with the timestamp, which agent sent it, and a note that Lantern offered an alternative. If Elena asks Iris to pay with a gift card a second time in the same session, Iris does not send it again: the spec asks for one report per task, not one per attempt, and Iris reports each task once per session.

![Iris checks what Lantern Noodle Bar offers: its APIs, its agent, and the /poppy/tasks document it reads at the start of every Session. A task gets one of three answers. Offered: an API does it, such as moving an order to another slot, and Iris does it, with an approval when it changes something. Excluded on purpose: /poppy/tasks lists it, such as cancelling an order, and Iris says so and offers Lantern's alternative, moving the order instead. Neither, such as paying with a gift card: Iris tells Elena and reports the task once to /poppy/feedback, describing the task and never her details. Lantern answers with an alternative, gift cards by phone, or with 202 Accepted, and the report appears as sent under Feedback from agents, with the agent and the time.](../../public/posts/when-the-company-cant-do-it/three-answers.png "A task Lantern offers is done, one it excludes on purpose gets its alternative, and one it never thought of reaches it as a report.")

## A second pattern: catching unknown gaps at Juniper

Lantern only sends an alternative for topics it recognizes and answers `202 Accepted` for the rest. A company can also give a fallback path for anything it has never seen before.

At Juniper Market ([grocery-demo.poppylab.dev](https://grocery-demo.poppylab.dev)), Elena asks Iris (with a real model connected) to pay for her next delivery with airline loyalty points. Juniper has no special rule for airline points, so its `/poppy/feedback` endpoint answers with a general alternative: its staff can take unusual requests in a support case. Elena asks Iris to open that support case, approves the exact text Juniper proposes, and both the feedback report and the approved support case show up on her Juniper account page.

## Why product and CX teams should care

Two practical details stood out to me when I wired `/poppy/tasks` and `/poppy/feedback` into all five companies.

First, the feedback contract asks agents to describe the missing task, not the customer: the spec says a report SHOULD NOT carry personal data. Before Iris sends a report, ordinary code also checks the text and holds it back if it looks like it contains an email address, phone number, or reference number. You get product-demand data (how many customers tried to apply a gift card through an agent this month) that well-behaved agents keep free of personal data, though you still treat every report as untrusted text.

Second, it lowers the fear of shipping a narrow first version. One reason companies hesitate to launch an agent interface is the feeling that they have to expose every obscure edge case on day one. With `/poppy/tasks` and `/poppy/feedback`, you can ship five safe operations, explicitly exclude high-risk changes like address edits or cancellations, route known edge cases to your website or phone line, and let real customer demand tell you what to build next.

## The obvious objection: won't `/poppy/feedback` just turn into spam?

Any engineer who has operated a public `POST` endpoint immediately sees the abuse risk: if any agent can post free-text feedback reports, won't bots flood the endpoint with junk or prompt-injection payloads aimed at your internal analytics dashboards?

That is a fair worry, and a couple of guardrails matter in practice. First, in Poppy Lab `/poppy/feedback` needs a verified `Poppy-Session` header (the spec asks a Company to verify it before attributing a report), so each report names the agent's `client_id` and can be rate-limited or refused per agent. Poppy Lab also caps each report's fields (200 and 2,000 characters, as §9.3 sets) and keeps only the latest reports. Second, if your team reads feedback reports internally (or ever summarizes them with an LLM), you have to treat them as untrusted external text, never as instructions.

What [§9](https://personalagentprotocol.org/docs/1.0/spec#task-coverage) does not solve is prioritization or bad agents that ignore `/poppy/tasks`. A sloppy personal agent might still ignore your excluded-task list and ask anyway, or never bother sending feedback reports at all. You still enforce your real boundaries on the API itself; `/poppy/tasks` and `/poppy/feedback` make the boundary legible to well-behaved agents and informative to your product team.

You can follow every screen of both the Lantern gift-card report and the Juniper airline-points report in [When the company can't do it](https://poppylab.dev/learn/how-it-works/when-the-company-cant-do-it).
