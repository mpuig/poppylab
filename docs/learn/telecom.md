# Where Poppy fits in telecommunications

“I’m in Japan for ten days. Compare my roaming pass with a travel eSIM. Don’t buy.” Can a telecom operator serve customers who ask their own agent about roaming, outages or plan changes without surrendering its customer relationship? Personal Agent Protocol (Poppy) lets the operator answer with accurate plan pricing and diagnostics while keeping provisioning, contract terms and billing under its control.

## Competing at the moment the customer decides

Before a trip, a subscriber wants to know what her existing plan includes and what an add-on costs. Her agent can ask her carrier for a ten-day roaming quote and compare it with a travel eSIM provider in separate sessions.

![A customer asks what ten days of mobile data in Japan will cost and asks the agent not to buy anything yet. In separate Poppy sessions, the home carrier quotes a ten-day roaming pass on the customer’s plan at $40, while a travel eSIM provider quotes a ten-day data plan at $18. The agent reports both options without activating either.](../../apps/playground/public/learn-media/diagrams/telecom-roaming.svg "The customer’s carrier and a travel eSIM provider quote the same ten-day trip in separate sessions.")

Neither provider sees the other’s quote. The home carrier can highlight what a data-only eSIM lacks, such as keeping the customer’s phone number active for calls and bank verification texts, so the comparison reflects the actual service, not just the headline price.

## What a telecom operator gains and gives up

Answering roaming, billing and line-fault questions through agents can reduce high-volume support calls and let the carrier offer a tailored add-on before the customer looks elsewhere. The trade-off is easier comparison on price and lower friction when a customer checks exit fees or number portability rules.

The operator chooses which agents it accepts and which actions stay in its own app. It can expose public coverage maps and read-only plan details widely while restricting SIM changes or number porting to verified channels.

## Reusing existing billing, network and support systems

A carrier can [accept personal agents](for-businesses.md) on top of its existing billing, provisioning and fault-management systems.

| Subscriber request                 | What the carrier could offer                                       | What stays with the carrier                                       |
| ---------------------------------- | ------------------------------------------------------------------ | ----------------------------------------------------------------- |
| “What will roaming cost in Japan?” | Plan allowances, daily caps and roaming pass quotes after sign-in. | Tariff rules, usage limits and billing.                           |
| “My home broadband is down.”       | Automated line test, known outage check and a fault ticket.        | Network diagnostics, engineer dispatch and service credits.       |
| “Add the 10-day roaming pass.”     | Exact price, validity window and data cap for approval.            | Provisioning, activation timing and account limits.               |
| “Can I change my monthly plan?”    | Eligible plans, new monthly price and any early-termination fee.   | Credit checks, contract renewal terms and regulatory disclosures. |

Operators that already expose **TM Forum Open APIs** can map selected read and service-management endpoints behind Poppy or advertise a domain extension built on OAuth. Poppy does not replace telecom provisioning standards; it gives personal agents a standard way to discover and authenticate against them.

## Keeping SIM swaps and porting safe

High-risk account changes, such as issuing a replacement eSIM, changing the account holder or starting a number port, are common targets for fraud. A carrier can [exclude those tasks](https://personalagentprotocol.org/docs/1.0/spec#excluded-tasks) from agent interfaces and direct the subscriber to its own app or store with strong identity verification.

For lower-risk add-ons, the optional [Operations extension](operations.md) lets the carrier present exact terms (price, duration and auto-renewal rules) and perform the activation at most once when approved. For a line fault that automated diagnostics cannot fix, the agent can [hand off to a support technician](https://personalagentprotocol.org/docs/1.0/spec#handoff).

Shared family plans and corporate accounts add another boundary. A subscriber asking to add roaming or upgrade a device may not be the account holder who can authorize charges. Because the carrier enforces account roles on its own side, it can allow a member to check usage while requiring the primary holder’s sign-in and approval for any paid add-on or plan change.

## A pilot on roaming quotes and line diagnostics

A carrier can start with two high-volume, read-heavy journeys: roaming cost checks and broadband outage diagnostics. Keep plan changes, SIM swaps and cancellations on existing channels during the pilot.

Measure fewer support calls on roaming and outage queries, and track whether customers who receive a clear roaming quote through an agent activate the carrier’s pass more often than before.

## What Poppy Lab demonstrates

Poppy Lab does not include a fictional telecom operator. The example above illustrates how a carrier could combine scoped APIs, excluded tasks for high-risk SIM actions and [Approvals with Operations](operations.md). [When the company can’t do it](how-it-works/when-the-company-cant-do-it.md) shows how a company publishes excluded tasks and receives feedback on missing services.

## Go deeper

- [Opening your services to personal agents](for-businesses.md): discovery, agent admission and reusing existing systems.
- [Domain extensions](extensions/README.md): how industry OAuth standards such as TM Forum Open APIs can ride on Poppy.
- [Approvals with Operations](operations.md): exact terms, declines and at-most-once retries.
- [Build a Company](build-a-company.md): implementation milestones and validation.
