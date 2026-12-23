# Where Poppy fits in insurance

“My flight was delayed four hours. Does my travel policy cover it? Open a claim.” A policyholder rarely has all the evidence in one place, and an insurer cannot delegate coverage decisions to a customer’s assistant. Personal Agent Protocol (Poppy) lets the agent gather documents across companies and submit a claim while the insurer keeps full authority over coverage, fraud checks and payouts.

## Gathering evidence across companies

When a trip goes wrong, the delay record lives with the airline, the receipt lives with a hotel or restaurant and the policy lives with the insurer. The policyholder’s agent can fetch the airline’s delay confirmation and pass only the required details to the insurer.

![A traveller asks to check whether her policy covers a four-hour flight delay and open a claim. In separate Poppy sessions, the airline provides the official delay confirmation for flight NW 412, and the insurer checks the policy terms and opens a claim for review. The insurer sets the payout decision, not the agent.](../../apps/playground/public/learn-media/diagrams/insurance-claim.svg "The agent gathers the delay record from the airline and opens a claim; the insurer decides coverage and payout.")

The airline grants no access to the policy, and the insurer gets no access to the airline account. Opening a claim records the submission; it never approves a payout.

## What an insurer gains and gives up

Complete, structured claim submissions reduce back-and-forth with policyholders and cut manual document chasing. At the same time, making policy cover and renewal quotes easy for agents to read makes annual price comparison easier at renewal.

An insurer can draw that line product by product. It might expose policy summaries, coverage checks and claim intake to accepted agents while keeping complex underwriting or settlement negotiations on its own channels.

## Separating intake from coverage decisions

An insurer can [accept personal agents](for-businesses.md) without exposing its pricing and risk rules or replacing human adjusters.

| Policyholder request                      | What the insurer could offer                                              | What stays with the insurer                                           |
| ----------------------------------------- | ------------------------------------------------------------------------- | --------------------------------------------------------------------- |
| “Does my policy cover a four-hour delay?” | A summary of relevant clauses, excesses and exclusions for that policy.   | Official policy wording and binding coverage interpretation.          |
| “Open a claim for this delay.”            | A structured claim intake accepting references and supporting documents.  | Fraud screening, verification, assessment and payout decision.        |
| “Add a named driver for the weekend.”     | A policy change quote with exact dates, excess and price for approval.    | Underwriting acceptance, pricing and issuing the updated certificate. |
| “What is the status of my claim?”         | Current stage, missing documents and an option to reach a claims handler. | Settlement authority, escalations and regulatory record-keeping.      |

For an unusual loss or a disputed assessment, the personal agent can open a [conversation with the insurer’s support agent](conversations.md) or request handoff to a claims handler. Sensitive medical or legal details that must stay private from the agent belong in a separate insurer-controlled channel.

## Who approves a policy change or settlement

Checking coverage or uploading evidence is different from changing a contract or accepting a final payout. With the optional [Operations extension](operations.md), the insurer can present the exact terms of a policy change, cancellation or settlement offer for the policyholder to approve.

An insurer can decline agent approvals and require the policyholder to approve in person, or move final settlement acceptance to its own signed-in portal when regulation or internal policy requires direct confirmation on its own site.

Incomplete or conflicting evidence is common in claims. If the airline’s delay record lists a weather exclusion or the receipt exceeds the policy’s daily cap, the insurer records the claim as pending or partially covered and explains what is missing. The agent can relay the request for extra documents, but it cannot override an exclusion or promise that a claim will be paid.

## A pilot focused on claim status and intake

An insurer can start with policy coverage lookups and claim status updates on a single product line, such as travel or roadside assistance. Keep settlement approvals and payouts inside existing workflows.

Track how often agent-submitted claims arrive with complete supporting documents compared with web forms, and review rejected requests to see where policy exclusions were misunderstood.

## What Poppy Lab demonstrates

Poppy Lab does not include a fictional insurer. The example above illustrates how an insurer could combine scoped APIs, [Approvals with Operations](operations.md) and [Conversations with a Company Agent](conversations.md). [Paying a bill from another company](how-it-works/paying-a-bill-from-another-company.md) demonstrates the same cross-company pattern between two independent sessions.

## Go deeper

- [Opening your services to personal agents](for-businesses.md): agent admission, permissions and reusing existing systems.
- [Conversations with a Company Agent](conversations.md): structured exchanges and handoff to staff.
- [Where Poppy fits in travel](travel.md): handling disruptions across independent providers.
- [Build a Company](build-a-company.md): implementation milestones and validation.
