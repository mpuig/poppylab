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

In the morning, her agent reads last week's EV charger usage from Fernwick Power & Light through an ESPI-shaped extension, limited to the meters she ticked on Fernwick's consent page, and sees October's bills. It asks Harborline Bank to pay them from her Operating checking account, carrying only the dollar amount, the reference and the month across, and Harborline's exact terms wait for her approval: a tap, or a typed yes.

At lunch, her flight on Northwind Air shifts, so she asks her agent to move her Lantern Noodle Bar delivery from Friday to Sunday and add a dessert. Because $43 sits inside the $50 standing instruction she set for Lantern, the agent handles it automatically, tells Lantern `approver: "agent"`, and logs it in both places. When her previous order was missing pork gyoza, her agent reported it to Lantern's deterministic Company Agent, which proposed an $8 refund that Elena approved herself, without waiting on hold. When she tried to use a gift card Lantern does not support through the protocol, Lantern answered with its phone number and kept her agent's report, which its own site lists under Feedback from agents.

At every step, Iris never held a password, every company kept its own brand, pricing, website, and risk rules, and Elena can disconnect an agent from each company's own account page.

![One day of Elena's errands, each done by Iris, her agent. In the morning, Iris reads last week's EV charger usage at Fernwick Power & Light, from the meters she shared, and asks Harborline Bank to pay October's bills with only the amount, the reference and the month; Elena approves Harborline's terms. At lunch, Iris moves her Lantern Noodle Bar delivery to Sunday and adds a dessert: $37 becomes $43, within her $50 standing instruction, so Iris approves as her agent. Earlier, Iris reported missing pork gyoza to Lantern's Company Agent, which proposed an $8 refund that Elena approved; and Elena wanted to pay with a gift card Lantern doesn't take through the protocol, so Lantern answered with its phone number and kept the report. Throughout, Iris holds no password, each company keeps its own brand and rules, and Elena can disconnect Iris from each company's account page.](../../public/posts/where-this-goes/one-day.png "A day of small errands across five companies: the agent does the legwork, and Elena approves what moves money.")

## Why this has a realistic chance of mattering

If PAP 1.0 were just a neat spec written in isolation, it would be an enjoyable weekend project and nothing more. What makes it worth paying attention to right now is the combination of two things: it builds almost entirely on standards companies already run (OAuth 2.0, PKCE, DPoP, OpenAPI, MCP), and its extensions let a company carry sector data it already serves, as Poppy Lab's FDX-shaped and ESPI-shaped experiments do. And the [official introduction](https://personalagentprotocol.org/docs/introduction) lists about a hundred design partners, among them banks, card networks, retailers, airlines, insurers, and cloud, identity and AI companies.

I am not going to pretend to predict dates or declare a winner. Protocols take years to move from a 1.0 publication to everyday consumer traffic, and plenty of hard work sits between a design-partner logo and production endpoints.

## What still has to happen before this is real

Being honest about the gaps is the best way to close a series like this. Four big pieces still need to mature outside any specification document.

First, **companies have to actually ship endpoints**. PAP 1.0 was published only recently, and production endpoints take time. Starting with Milestone 0 (one static discovery file that says who you are and what you already offer) is cheap, yet moving to Milestone 3 (sign-in) and Milestone 4 (Operations, where every consequential change waits for the user's approval of its exact terms) requires real product, legal, and backend commitment, especially where legacy backends lack clean price previews or idempotency.

Second, **personal agents have to earn user trust**. Today, Poppy Lab's Iris is a lab test bench, not a daily-driver pocket assistant. Real personal agents need durable background execution, reliable secret handling, clear approval UX on phones and watches, and honest restraint around cross-company data flow. As I wrote in [What if a company tries to trick the agent?](https://poppylab.dev/posts/what-if-a-company-tries-to-trick-the-agent), preventing read-side prompt-injection leaks across tools in one LLM context is still an unsolved research and systems problem.

Third, **signed approvals and dispute rules have to grow up**. Right now, a company relies on the personal agent's word for who approved and how, with the agent's `client_id` as what it can revoke, because it cannot see the agent's screen. The [official introduction](https://personalagentprotocol.org/docs/introduction#signed-approvals) puts signed approvals for hard-to-undo actions first in its roadmap, which it orders roughly by priority. Alongside the cryptography, card networks, banks, and regulators will have to settle clear liability rules for `approver: "user"` versus `approver: "agent"` disputes.

Fourth, **first contact with real fraudsters will test every assumption**. Demo sandboxes do not face credential stuffing, consent-phishing campaigns, synthetic agent operators, or coordinated refund abuse. Seeing how companies combine `client_id` reputation, RFC 10027 cross-device defenses, and existing fraud engines in live traffic will teach the ecosystem far more than any test bench can.

## Where to start if you work at a company

If you are a product, CX, or engineering lead reading this, you do not need a grand five-year agent strategy next Monday. Spend ten minutes clicking through [the playground](https://poppylab.dev/playground) and [Learn](https://poppylab.dev/learn). Pick one read-only public surface and one low-risk reversible action your customers already ask support about every day, and ask your team what a Milestone 0 discovery file and the terms of a Milestone 4 approval would actually look like for your business.

Building Poppy Lab convinced me that the interesting future of personal agents is not an AI scraping your website behind your back. It is a clean, boring, inspectable protocol where customers keep their agency and companies keep control of their own doors.

Thanks for reading through the series. Everything in the series is live to poke at on [poppylab.dev](https://poppylab.dev).
