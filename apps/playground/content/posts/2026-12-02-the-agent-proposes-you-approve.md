---
title: The agent proposes, you approve
subtitle: Why nothing a model or a company writes can count as customer approval, and what revision-bound approvals buy a company.
date: 2026-12-02
tags: [personal-agent-protocol, operations, risk-management]
learn: /learn/operations
---

Suppose a customer types "Sure, go ahead" in an AI chat, and their agent fires a $1,000 bank transfer. Except the model picked the wrong payee, or a fee shifted two minutes earlier, or a stray line inside a supplier invoice nudged the model into confirming the transfer. When that customer calls support, who eats the dispute?

That is usually the moment risk and legal stop nodding in agent meetings. Watching how Poppy's Operations extension (version 3) handles this was the part of the spec that made me want to build Poppy Lab in the first place, because it draws a sharp mechanical line between what an agent proposes and what a human approved.

## Two changes waiting for a click

Start with a small example from [Changing an order](https://poppylab.dev/learn/how-it-works/changing-an-order). Elena Maren has a Friday noodle order at Lantern Noodle Bar ([food-demo.poppylab.dev](https://food-demo.poppylab.dev)) and tells Iris: "Add a matcha ice cream and move it to Sunday lunchtime."

Iris calls Lantern's order-update endpoint. Lantern does not touch the order. It replies with `approval_required` and an operation object carrying five fields ([Operations v3, §3](https://personalagentprotocol.org/docs/1.0/extensions/operations#operation-object)–[§4](https://personalagentprotocol.org/docs/1.0/extensions/operations#approval-required)): a stable `operation_id`, a `revision`, a plain-language `summary`, structured `terms` (the exact dishes, the $6.00 matcha ice cream, the new Sunday 13:00–13:30 slot, the updated total), and an `expires_at` timestamp.

Now look at the banking version in [Moving money](https://poppylab.dev/learn/how-it-works/moving-money). Elena asks Iris to move $1,000 from her Operating checking account ($12,845) to her Reserve savings account ($42,500) at Harborline Bank ([bank-demo.poppylab.dev](https://bank-demo.poppylab.dev)), and later to pay Beacon Studio LLC. Harborline computes the exact resulting balances inside `terms` and holds each request until Elena approves those exact terms. When Elena later asks for a payment larger than her checking balance, Harborline refuses outright and never creates an approval card.

In Iris, Elena approves by clicking the approval card, or, when a model is connected, by answering in her own words the question Iris asked about those exact terms. Iris's own code takes that answer only for the question it asked, at the revision it named. Nothing a model or a company writes counts as her approval. The one other path is a standing instruction Elena gives Iris, which I will cover in a later post (Harborline itself declines standing-instruction approvals for payments and transfers: there, Elena approves each one herself). Either way, ordinary non-LLM code attaches the `Poppy-Approval` header and resends the request ([spec §10.1](https://personalagentprotocol.org/docs/1.0/spec#untrusted-content); [Operations v3, §5](https://personalagentprotocol.org/docs/1.0/extensions/operations#approval)–[§6](https://personalagentprotocol.org/docs/1.0/extensions/operations#sending-approval)).

![Elena asks Iris in the chat to move $1,000 to savings, and Iris asks Harborline for the transfer. Harborline answers approval_required with its exact terms, a revision and an expiry time, and holds the transfer until Elena approves; only her own answer counts, never text from a model or the bank. Elena approves those terms on the card, Iris sends the same request again with a Poppy-Approval header, and Harborline makes the transfer once. If Iris sends the approved request again, Harborline returns the first result and nothing moves twice.](../../public/posts/the-agent-proposes-you-approve/held-for-approval.png "Harborline writes the terms and holds the change; only Elena's own approval counts, and the transfer is made once.")

## Why this changes the risk conversation

Once you build both sides of Operations v3, four properties stand out for a company letting external agents near real accounts.

First, your backend writes the terms, never the LLM. Models paraphrase loosely, drop delivery fees, or invent refund rules. Here your server produces the authoritative `terms` and `summary` and ties them to a `revision`. The customer approves what your server actually quoted.

Second, stale quotes fail safely. If Elena asks Iris to move her Lantern delivery, pauses for a few minutes, and edits the order herself on Lantern's website, or if a cabin upgrade price changes on Northwind Air ([airline-demo.poppylab.dev](https://airline-demo.poppylab.dev)), the old `revision` no longer matches current state. When the stale approval arrives, your server rejects it and returns a fresh revision with updated terms ([Operations v3, §4](https://personalagentprotocol.org/docs/1.0/extensions/operations#approval-required), [§6](https://personalagentprotocol.org/docs/1.0/extensions/operations#sending-approval)).

Third, network retries do not double-charge. Mobile connections drop right after someone taps approve. Under [Operations v3 §7](https://personalagentprotocol.org/docs/1.0/extensions/operations#at-most-once), an approved operation runs at most once: if the agent retries with the same approval after a timeout, your company replays the original result instead of moving $1,000 twice.

Fourth, agents without approval support cannot bypass the gate. A company using Operations v3 advertises `"operations": [{ "version": "3" }]` in `poppy.json`, and an agent has to declare `Poppy-Extensions: "operations";v="3"` on each request ([Operations v3, §2](https://personalagentprotocol.org/docs/1.0/extensions/operations#support)). In Poppy Lab, a change requested without that header gets `403 extension_required` before it reaches the business logic; §2 also lets a company handle approval itself instead.

On each company's customer website in Poppy Lab, every approved operation also appears in an activity log saying what was asked, what came of it, when, and whether the customer or their agent approved it. That turns an angry "I never changed my order!" ticket into a dated record both sides can read.

## The obvious objection: don't you still have to trust the agent's UI?

Any security or compliance lead sees the remaining trust boundary immediately: Harborline authors the exact terms, yes, but Harborline cannot see inside Iris's screen. What stops a sloppy or rogue personal agent from attaching a `Poppy-Approval` header without ever showing Elena the card?

Nothing on the wire stops a dishonest client from lying about its own UI, and the Operations v3 spec says so directly in [§8.1](https://personalagentprotocol.org/docs/1.0/extensions/operations#approval-proof) (What an approval proves). Because a company cannot inspect the personal agent's interface, it relies on the agent for the approval metadata (`approver`, `approved_at`, `input_type`, `reference`), much as it relies on the agent to handle sign-in honestly.

What the protocol gives you is attribution and a remedy: each approval arrives in a request signed under the agent's `client_id` and names one revision, which you can record. If an agent sends approvals its users never gave, you can raise it with the operator and revoke that `client_id` ([spec §4.1](https://personalagentprotocol.org/docs/1.0/spec#agent-identity); [Operations v3, §8.1](https://personalagentprotocol.org/docs/1.0/extensions/operations#approval-proof)).

Poppy also never forces you to delegate your highest-risk actions to an agent's approval UI at all. At Harborline Bank, Iris can propose payments to _saved_ recipients under a per-recipient limit, while Harborline's API has no way to add a payee at all, and its task list names adding one as something an agent can't do. A real bank would keep that step on its own website or app. Operations v3 narrows everyday risk, and your company still decides where the hard stop sits.

If you want the full wire format, read [Approvals with Operations](https://poppylab.dev/learn/operations), or step through the live screenshots in [Changing an order](https://poppylab.dev/learn/how-it-works/changing-an-order) and [Moving money](https://poppylab.dev/learn/how-it-works/moving-money).
