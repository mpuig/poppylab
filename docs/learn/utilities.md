# Where Poppy fits in energy and utilities

“Would another electricity tariff save me money this year? Don’t switch yet.” Can an energy supplier answer a customer’s agent with real usage data without losing control of the contract? Personal Agent Protocol (Poppy) lets the supplier share scoped consumption and tariff quotes while keeping billing, switching and supply rules in its own hands.

## Comparing tariffs with real consumption

A customer who charges an electric vehicle at night rarely knows whether a flat rate or an off-peak tariff costs less over a full year. Her agent can ask her current supplier for last year’s usage totals and ask another supplier to price the same profile.

![A customer asks whether another electricity tariff would be cheaper based on last year’s usage, without switching yet. In separate Poppy sessions, the current supplier provides monthly usage totals and the current annual cost of $1,680, while a competing supplier prices the same usage profile on an off-peak tariff at $1,490. The agent reports a $190 estimated saving and makes no contract change.](../../apps/playground/public/learn-media/diagrams/utilities-tariff.svg "The agent uses last year’s usage summary to compare tariffs without switching the contract.")

The current supplier never sees the competing quote, the competing supplier sees only the usage summary the customer shares, and comparing prices authorizes no switch.

## What an energy supplier gains and gives up

Making usage summaries easy to fetch helps a customer spot an unusual bill spike or choose a cheaper tariff from her existing supplier before she leaves. It also lowers the friction to compare competing tariffs.

The supplier can decide how much to expose. It can publish public tariff calculators without sign-in, let customers grant read-only access to one meter while keeping another private, and require explicit approval before changing a plan or direct debit.

## What a utility can offer behind its existing systems

A utility can [accept personal agents](for-businesses.md) on top of its existing metering, billing and customer-service systems.

| Customer request                     | What the utility could offer                                                                | What stays with the utility                                   |
| ------------------------------------ | ------------------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| “Why was this month’s bill higher?”  | Daily or monthly usage totals and bill line items after sign-in.                            | Meter validation, tariff calculation and billing records.     |
| “Would an off-peak plan save money?” | A tariff estimate based on the customer’s recent consumption.                               | Eligibility, meter compatibility and exit fees.               |
| “Switch my EV charger to off-peak.”  | Contract terms and effective date for approval through the agent or on the supplier’s site. | Contract execution, cooling-off rules and regulatory notices. |
| “Report a power cut at my address.”  | Public outage status and a fault report without exposing billing data.                      | Dispatch, safety advice and restoration estimates.            |

Where the industry already has a data standard on OAuth, such as Energy Services Provider Interface (ESPI / Green Button), a utility can advertise it as a [domain extension](extensions/README.md). Poppy carries discovery, agent identity and delegated access; the domain standard defines the meter data format.

## Who approves a tariff switch or payment

Reading usage grants no right to change a contract or move money. If both sides support the optional [Operations extension](operations.md), the supplier can return exact switch terms (tariff name, standing charge, unit rates, effective date and any exit fee) for the customer to approve.

A supplier can reject an agent’s standing approval and require the customer to review the terms herself, or send her to its own website when local regulation requires a signed-in confirmation. Retrying a timed-out approval under Operations must not switch the contract twice.

Edge cases matter in energy contracts. A customer moving home or sharing a property with two meters may need a final meter reading or a landlord’s transfer rather than a routine tariff switch. If the meter is incompatible with an off-peak tariff or a cooling-off period applies, the supplier returns those conditions in the terms or routes the request to support rather than letting the agent assume the switch can go ahead.

## A pilot without touching contracts

A supplier can start with read-only billing summaries and outage status. Let signed-in customers share one meter at a time and test whether customers can revoke access immediately from the supplier’s portal.

Measure how many high-bill enquiries resolve without a phone call and how often customers ask for services the API does not yet cover through optional [task feedback](https://personalagentprotocol.org/docs/1.0/spec#feedback).

## What Poppy Lab demonstrates

The tariff comparison above is illustrative. In Poppy Lab, the fictional Fernwick Power & Light exposes bills and usage through an [ESPI-shaped extension](extensions/espi.md) while keeping plan switches on its own API behind Operations approvals. [Paying a bill from another company](how-it-works/paying-a-bill-from-another-company.md) shows an agent reading a Fernwick bill and requesting payment at a bank in a separate session.

## Go deeper

- [Opening your services to personal agents](for-businesses.md): discovery, agent admission and reusing existing systems.
- [ESPI: energy data through Poppy](extensions/espi.md): an experimental example using ESPI-shaped XML meter data.
- [Build a Company](build-a-company.md): implementation milestones and validation.
- [Where Poppy fits in a bank](banking.md): how a bill from a utility connects to a bank payment across two sessions.
