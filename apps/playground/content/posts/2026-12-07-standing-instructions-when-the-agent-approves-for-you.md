---
title: Standing instructions: when the agent approves for you
subtitle: How a customer lets an agent approve small changes automatically, and why a bank can still say no.
date: 2026-12-07
tags: [personal-agent-protocol, operations, risk-management]
learn: /learn/how-it-works/letting-the-agent-approve-for-you
---

If a personal agent has to tap you on the shoulder for every six-dollar dessert change, people get approval fatigue fast. On the other hand, if an agent can auto-approve arbitrary changes in the background, nobody at a bank or an airline is going to sleep well.

Operations v3 handles that tension with a clean distinction: every approval carries an `approver` field naming either `"user"` (the person approved it themselves, with a button or, when a model is connected, a typed answer to Iris's question) or `"agent"` (the personal agent approved it under a standing instruction the user set in advance). Building both sides of that in Poppy Lab made me appreciate how much cleaner it is than trying to guess whether a human was watching.

## A $50 rule at Lantern, and the exact same rule at Harborline

In [Letting the agent approve for you](https://poppylab.dev/learn/how-it-works/letting-the-agent-approve-for-you), Elena Maren sets a standing instruction inside Iris for Lantern Noodle Bar ([food-demo.poppylab.dev](https://food-demo.poppylab.dev)): approve exchanges up to $50 without asking.

Notice first where that rule lives: on Elena's side, inside her personal agent, scoped to Lantern only. Lantern is not asked to store her personal spending rules.

When Elena says "Add a matcha ice cream," Lantern behaves the exact same way it always does. It refuses the first request with `approval_required` and returns its server-computed terms: her $37 order becomes $43. Iris checks those numbers against Elena's $50 rule in fixed, deterministic code. The LLM never decides whether a standing instruction applies. Because $43 is within $50, Iris resends the request with `approver: "agent"` and a ledger reference. Lantern makes the change and records on its own website: "Approved by your agent, on a standing instruction you gave it."

Now look at the guardrails Iris enforces on Elena's side before it ever touches `approver: "agent"`:

- Adding two pork gyoza brings the order to $59, over her $50 limit, so it waits on its card in the conversation, and the card says why.
- Removing the ice cream produces a negative price difference (a $6 refund). Because the rule only covers amounts she pays or moves, Iris leaves refunds to Elena.
- After three auto-approvals in an hour totaling $134, a fourth change keeping the order at $48 still stops for Elena, because Iris caps hourly auto-approvals at five actions or three times the limit ($150). You cannot salami-slice a $50 rule into a $500 spree.
- Any currency mismatch, unreadable terms, or terms that disagree with their own summary comes to Elena to approve or decline.

Now try the exact same $50 instruction at Harborline Bank ([bank-demo.poppylab.dev](https://bank-demo.poppylab.dev)).

Elena asks Iris to transfer $25 from checking to savings. Harborline returns its terms. Notice a subtle engineering point here: Harborline's terms include her $12,845 checking balance and $42,500 savings balance, which are well above $50, so Iris compares the _change_ ($25), not the account balances, against the limit. Seeing $25 within $50, Iris sends `approver: "agent"`.

Harborline declines it (`403 approval_declined`, [Operations v3 §6](https://personalagentprotocol.org/docs/1.0/extensions/operations#declining-approval)). Harborline's policy is simple: money only moves when the customer approves directly. Harborline changes nothing, returns its reason, and Iris does not retry the standing instruction. The $25 transfer comes back to Elena on its card, with Harborline's reason. When Elena clicks Approve $25.00 herself (or answers yes), Iris sends `approver: "user"`, Harborline moves the money, and Harborline's website logs _both_ entries: the declined agent approval ("Not applied") and the completed user approval.

![Elena keeps a standing instruction in Iris: approve changes up to $50 without asking. At Lantern, the terms turn a $37 order into $43, $6 more; Iris's code checks the rule, finds the $43 total within $50 and approves with approver agent; Lantern makes the change and records it as approved by her agent on a standing instruction. At Harborline, the terms move $25 from checking to savings; Iris's code compares the $25 change, not the balances, and approves with approver agent; Harborline declines with 403 approval_declined, because money moves only when the customer approves; the transfer waits for Elena with Harborline's reason, and Iris doesn't try the rule again; once Elena approves herself, with approver user, Harborline moves the $25 and its site logs both attempts. Outside the rule, Iris asks Elena from the start: for more than $50, a refund, anything past its hourly cap of five changes or $150, or terms it can't read.](../../public/posts/standing-instructions-when-the-agent-approves-for-you/the-rule-and-the-company.png "The rule lives in the agent and is checked in code, and each company still decides whether it accepts an agent's approval.")

## Why companies like this split

From a company's side, you never have to choose between "allow blind automation everywhere" and "force every tiny edit to fail."

Because `approver` is explicit on the wire, a grocery store or restaurant can accept `"agent"` approvals for low-stakes delivery tweaks, while a bank or an airline can reject `"agent"` approvals outright, or accept them only for changes that cost nothing while requiring `"user"` on paid upgrades. A company can record `approver` and the agent's `reference` with each change, so support can look into an approval alongside the user's ledger.

## The obvious objection: what if an agent lies and sends `approver: "user"` anyway?

This is the same trust boundary I ran into in [The agent proposes, you approve](https://poppylab.dev/posts/the-agent-proposes-you-approve), and it gets the same answer. The protocol cannot cryptographically prove that a human finger pressed a button on a remote personal agent's screen ([Operations v3, §8.1](https://personalagentprotocol.org/docs/1.0/extensions/operations#approval-proof)). A dishonest agent could always claim `approver: "user"` when it actually auto-approved.

What explicit `"agent"` approvals do is align incentives for honest, reputable personal agents, the traffic you actually want to serve. Reputable agents want to tell you truthfully when a rule fired rather than a human tap, because it protects _them_ in disputes too and lets your risk engine treat the two differently. If an agent operator ever falsifies `approver: "user"`, the combination of user complaints and `client_id` attribution gives you grounds to cut that `client_id` off.

And remember: Poppy does not standardize how users author standing instructions. Iris's refund exclusion, its five-per-hour cap and its ceiling of three times the limit are design choices I made in Poppy Lab, not mandatory spec rules. Different personal agents will implement stricter or looser rules, which is precisely why companies keep the unilateral right to decline `approver: "agent"` on any operation they want.

Walk through all twelve screenshots at Lantern and Harborline in [Letting the agent approve for you](https://poppylab.dev/learn/how-it-works/letting-the-agent-approve-for-you).
