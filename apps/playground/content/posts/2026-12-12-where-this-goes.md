---
title: Where this goes: an always-on agent in your pocket
subtitle: What changes when personal agents actually speak a shared protocol, and the real obstacles still standing in the way.
date: 2026-12-12
tags: [personal-agent-protocol, ai-agents, product-strategy]
learn: /learn
---

Think about how much quiet administrative work a person carries around every week. Moving a grocery delivery because travel plans changed. Checking whether an electricity bill spiked because the car charged during peak hours, then paying it from checking. Asking a restaurant for an $8 refund when a dish was left out of the bag. Upgrading a flight seat when a work trip moves. None of those are creative problems. They are tiny, fragmented errands scattered across twenty logins, twenty apps, and twenty support queues.

Across this series I spent a lot of time on HTTP headers, OAuth grants, XML feeds, and approval cards, and it is easy to lose sight of that ordinary problem sitting underneath all the plumbing. What makes Personal Agent Protocol interesting to me is not the sci-fi pitch of an autonomous bot running your life unsupervised. It is something much quieter: an always-on personal agent in your pocket that handles the tedious legwork across all the companies you already use, while keeping you clearly in charge of what gets shared and what gets approved.

## Putting the five pieces together

Step back and look at what the five fictional companies in Poppy Lab show when you view them as one day in Elena Maren's life rather than five separate demos.

In the morning, her agent reads last week's EV charger usage from Fernwick Power & Light through an ESPI-shaped extension (without ever seeing her home meter) and sees the latest electricity bill. It proposes paying that exact bill from her Operating checking account at Harborline Bank, passing only the dollar amount, reference, and month across the boundary, and pauses for her tap on Harborline's exact terms.

At lunch, her flight on Northwind Air shifts, so she asks her agent to move her Lantern Noodle Bar delivery from Friday to Sunday and add a dessert. Because $43 sits inside the $50 standing instruction she set for Lantern, the agent handles it automatically, tells Lantern `approver: "agent"`, and logs it in both places. When her previous order was missing pork gyoza, her agent sorted out the $8 refund through Lantern's deterministic Company Agent without waiting on hold, and when she tried to use a gift card Lantern does not support through the protocol, Lantern returned its phone number and captured the demand signal.

At every step, zero passwords were shared, every company kept its own brand, pricing, website, and risk rules, and Elena can disconnect any agent from any company in one click.

## Why this has a realistic chance of mattering

If PAP 1.0 were just a neat spec written in isolation, it would be an enjoyable weekend project and nothing more. What makes it worth paying attention to right now is the combination of two things: it builds almost entirely on standards companies already run (OAuth 2.0, PKCE, DPoP, OpenAPI, MCP, existing sector APIs like FDX and ESPI), and the [official introduction](https://personalagentprotocol.org/docs/introduction) already lists a wide coalition of design partners across banking, card networks, retail, travel, cloud, identity, and AI.

I am not going to pretend to predict dates or declare a winner. Protocols take years to move from a 1.0 publication to everyday consumer traffic, and plenty of hard work sits between a design-partner logo and production endpoints.

## What still has to happen before this is real

Being honest about the gaps is the best way to close a series like this. Four big pieces still need to mature outside any specification document.

First, **companies have to actually ship endpoints**. Right now, almost nobody has a live `/.well-known/poppy.json` in production. Starting with Milestone 0 (a static discovery file over public read-only data) is cheap, yet moving all the way to Milestone 4 (scoped OAuth plus Operations v3 writes) requires real product, legal, and backend commitment, especially where legacy backends lack clean price previews or idempotency.

Second, **personal agents have to earn user trust**. Today, Poppy Lab's Iris is a lab test bench, not a daily-driver pocket assistant. Real personal agents need durable background execution, rock-solid secret handling, clear approval UX on phones and watches, and honest restraint around cross-company data flow. As I wrote in [What if a company tries to trick the agent?](https://poppylab.dev/posts/what-if-a-company-tries-to-trick-the-agent), preventing read-side prompt-injection leaks across tools in one LLM context is still an unsolved research and systems problem.

Third, **signed approvals and dispute rules have to grow up**. Right now, Operations v3 relies on `client_id` attribution because the company cannot see inside the personal agent's screen. The official PAP roadmap already lists cryptographically signed approvals for hard-to-undo actions as a top future priority. Alongside the cryptography, card networks, banks, and regulators will have to settle clear liability rules for `approver: "user"` versus `approver: "agent"` disputes.

Fourth, **first contact with real fraudsters will test every assumption**. Demo sandboxes do not face credential stuffing, consent-phishing campaigns, synthetic agent operators, or coordinated refund abuse. Seeing how companies combine `client_id` reputation, RFC 10027 cross-device defenses, and existing fraud engines in live traffic will teach the ecosystem far more than any test bench can.

## Where to start if you work at a company

If you are a product, CX, or engineering lead reading this, you do not need a grand five-year agent strategy next Monday. Spend ten minutes clicking through [the playground](https://poppylab.dev/playground) and [Learn](https://poppylab.dev/learn). Pick one read-only public surface and one low-risk reversible action your customers already ask support about every day, and ask your team what a Milestone 0 discovery file and a Milestone 4 approval card would actually look like for your business.

Building Poppy Lab convinced me that the interesting future of personal agents is not an AI scraping your website behind your back. It is a clean, boring, inspectable protocol where customers keep their agency and companies keep control of their own doors.

Thanks for reading through the series. Everything in the series is live to poke at on [poppylab.dev](https://poppylab.dev).
