---
title: Your agent talking to our agent
subtitle: Structured support conversations, deterministic company agents with zero LLM spend, and stepping aside when a person is needed.
date: 2026-12-06
tags: [personal-agent-protocol, customer-experience, support]
learn: /learn/conversations
---

Not every customer problem fits neatly into a REST endpoint. Changing a delivery slot or checking an account balance is clean API work. Reporting a missing dish, disputing a charge, or handling an exception usually involves back-and-forth questions, policy checks, and occasionally a human support agent.

Companies already run support chats and automated support bots for that kind of work. Section 8 of PAP 1.0 (Conversations) gives a customer's personal agent a structured way to talk to a company's own agent, without scraping a web chat widget and without forcing the company to lose control of the conversation.

## A refund handled inside a conversation

In Poppy Lab, Lantern Noodle Bar ([food-demo.poppylab.dev](https://food-demo.poppylab.dev)) deliberately has no refund endpoint in its OpenAPI spec. When a customer's delivery arrives missing a dish, Iris talks to Lantern's Company Agent at `/poppy/conversations` ([Conversations with a Company Agent](https://poppylab.dev/learn/conversations)).

The exchange looks very different from two chatbots improvising English at each other.

First, every message carries both `text` (for humans reading the transcript) and `data` (for agents, so neither side has to parse prose). When Iris starts the conversation with `data: { "request": "help" }`, Lantern's agent replies with a structured list of the requests it handles, including `report_missing_item` with its exact fields and required scopes.

Second, sign-in and approvals work _inside_ the conversation without dropping context. If Iris reports a missing order of pork gyoza while holding only `orders:read`, Lantern does not fail the thread; it emits an `authorization` event ([§8.11](https://personalagentprotocol.org/docs/1.0/spec#conversation-sign-in)) asking for `orders:read orders:write` and keeps the conversation open while the user signs in. Once Iris holds `orders:write` and repeats the report, Lantern's agent replies with a message carrying an Operations v3 proposal: refund $8.00 for one missing Pork gyoza (6) on order `ord_LNB0907`. The customer approves in Iris (with the card's button, or in words when a model is connected), Iris sends the approval object inside the next message, and Lantern issues the simulated refund once. (Every `POST` carries a client-chosen request `id`, so network retries return the original reply rather than refunding twice, [§8.3](https://personalagentprotocol.org/docs/1.0/spec#sending-messages).)

## Why none of Poppy Lab's five company agents use an LLM

When CX leads hear "agent-to-agent conversations," they immediately picture a runaway billing nightmare: thousands of external bots chatting with their LLM support bot and burning inference budget (or social-engineering it into handing out free refunds).

Building all five company agents in Poppy Lab forced a useful realization: a PAP Company Agent does not have to run an LLM at all. Lantern's Company Agent is about 650 lines of deterministic code. Structured `data` comes in; policy-checked `data` and a fixed sentence go out. It spends zero model tokens per turn, and since it reads only structured `data` and answers free text with its list of requests, there is no model for a personal agent's words to steer.

Of course, a real company can put a conversational AI agent behind `/poppy/conversations` if it already runs one for customer support (and rate-limit it like any public endpoint). The nice part of [§8](https://personalagentprotocol.org/docs/1.0/spec#conversations) is that the wire protocol works identically whether the company side is a deterministic state machine, a full LLM support agent, or a human queue.

## Reaching a human, and stepping aside

Two details in [§8](https://personalagentprotocol.org/docs/1.0/spec#conversations) make this feel designed by people who have actually operated customer support desks.

The first is handoff ([§8.9](https://personalagentprotocol.org/docs/1.0/spec#handoff)). The personal agent asks for a person with `POST /poppy/conversations/{id}/handoff`, and the Company Agent can hand off on its own. The conversation's state flips `handoff` to `pending`, and at a real company a staff member joins and `responder` changes from `agent` to `human`. In Poppy Lab, Lantern's fictional staff are never online, so `handoff` goes back to `none` and Lantern's agent says so in a message, with its phone number (`+1 555-0142`).

The second is Direct Conversations ([§8.10](https://personalagentprotocol.org/docs/1.0/spec#direct-conversations)), which is the mirror image: the _company_ decides it needs to hear directly from the customer, not from their AI agent. Before refunding an entire order that supposedly never arrived, Lantern emits a `user_requested` event explaining why it wants to speak with the customer directly. Only the user can accept. When they do, Iris opens a linked child conversation with no initial message so Lantern speaks first.

While that Direct Conversation is open, two hard guardrails hold. On Lantern's side, the parent conversation rejects messages and handoff requests with `409 direct_conversation_open`, so the personal agent cannot talk over the customer. On Iris's side, the LLM is taken completely out of the loop: what the customer types goes straight to Lantern tagged `author.type: "human"`, and Lantern's replies come straight back. A message from an agent pretending to answer "yes" does not count.

![Two ways a person comes into a conversation between a Personal Agent and a Company Agent. A person at the company: the agent asks for one with a handoff request, or the Company Agent hands off on its own, and handoff becomes pending; a staff member joins and responder becomes human, and if no one is available the Company Agent says why, as Lantern does with its phone number. The user themself: the company asks for the user with a user_requested event and its reason; only the user can accept, and the agent asks them rather than starting anything on its own; a Direct Conversation opens, the company speaks first and the user's words go as written; and the agent steps aside, its messages and handoff requests to the first conversation refused with direct_conversation_open.](../../public/posts/your-agent-talking-to-our-agent/two-ways-to-a-person.png "A handoff brings in a person at the company; a Direct Conversation brings in the user, and their agent steps aside.")

## The obvious objection: won't agent-to-agent support chats create a flood of automated tickets?

If every customer's agent can open support threads at API speed, a VP of Support will rightly ask whether this just automates ticket volume and buries human queues in noise.

That is a real operational concern, and Poppy does not make ticket volume magically vanish. What it does give you is far better control than automated bots scraping your web chat widget. Every conversation belongs to the agent's `client_id`, the user and, once signed in, the account; every request carries a signed `Poppy-Session` header; the Company caps conversations per user and messages per conversation; and conversations are structured enough that routine cases (status checks, simple item refunds, policy lookups) can resolve deterministically without touching a human queue. When a specific agent starts spamming handoffs, you see which `client_id` did it and throttle it directly.

What [§8](https://personalagentprotocol.org/docs/1.0/spec#conversations) does not solve is your own support policy or staffing. If your support organization cannot decide what a deterministic rule may refund versus what needs a human agent, a cleaner protocol will not make that policy decision for you.

Read the wire details in [Conversations with a Company Agent](https://poppylab.dev/learn/conversations), or step through the live screenshots in [Getting help from the company](https://poppylab.dev/learn/how-it-works/getting-help-from-the-company) and [Talking to the company yourself](https://poppylab.dev/learn/how-it-works/talking-to-the-company-yourself).
