# Where Poppy fits in public services

“What do I need for the housing grant, and can you submit my application?” Public agencies want to make procedures easier to understand without weakening legal identity or formal accountability. Personal Agent Protocol (Poppy) lets an agency help a citizen’s agent check requirements, gather checklists and track status while keeping legal authentication and formal filing on the government’s own portal.

## Preparing a procedure without delegating a legal signature

Citizens often abandon or resubmit applications because requirements, deadlines and supporting documents are scattered across pages. A personal agent can fetch the agency’s current checklist and confirm whether filing must happen on the official portal.

![A resident asks what documents are needed for a housing grant and wants to submit the application. In a Poppy session, the public agency lists required documents, checks eligibility criteria and reports that formal filing is excluded for agents. The resident signs in directly on the government portal with legal identity to submit and sign the application.](../../apps/playground/public/learn-media/diagrams/public-services-case.svg "The agent prepares the checklist and tracks status; legal identity and formal filing stay on the public portal.")

Publishing formal filing as an [excluded task](https://personalagentprotocol.org/docs/1.0/spec#excluded-tasks) stops the agent from attempting to submit the form and sends the citizen straight to the official portal.

## What a public agency gains and gives up

Structured access to eligibility rules, document checklists and case status can cut repetitive enquiries at service desks and reduce incomplete submissions. The risk is that an agent summarises a legal rule inaccurately or implies that a citizen qualifies when the agency has not decided yet.

Agencies can mitigate that risk by returning authoritative criteria, official references and clear disclaimers, while keeping binding determinations, payments and legal signatures strictly on government-controlled systems.

## What can be delegated and what cannot

A public body can [accept personal agents](for-businesses.md) for information and status tracking without changing its legal identity framework.

| Citizen request                              | What the agency could offer                                             | What stays with the agency                                           |
| -------------------------------------------- | ----------------------------------------------------------------------- | -------------------------------------------------------------------- |
| “Am I eligible for this grant?”              | Structured eligibility rules, deadlines and required document lists.    | Official eligibility determination once an application is assessed.  |
| “Book an appointment at the civil registry.” | Available office slots and confirmation after citizen sign-in.          | Identity verification at the counter and issuance of documents.      |
| “What is the status of my case?”             | Current stage, pending documents and expected timescales after sign-in. | Case review, legal notices and administrative decisions.             |
| “Sign and submit my tax return.”             | Excluded for agents; direct link to the authenticated citizen portal.   | Legal identity verification, electronic signature and formal filing. |

Representation, such as acting for an elderly parent or a small company, follows the agency’s existing mandate and power-of-attorney records. Poppy does not create legal representation; the agency checks whether the signed-in person is authorized to view or act on a case.

## Why legal identity stays on the government portal

Even when an agency uses the optional [Operations extension](operations.md) for low-risk actions such as booking a counter appointment, an approval under Operations is the agent’s statement about what the user approved—not an independently verifiable legal signature.

Any formal filing, sworn declaration or benefit claim that requires a qualified electronic signature or national eID belongs on the agency’s own signed-in portal. Keeping those steps outside Poppy preserves the legal audit trail required by administrative law.

Deadlines and changing rules make authoritative answers essential. If a grant window closes at midnight or a mandate for representing a relative has expired, the agency’s own response settles whether an appointment or status check is still valid. An agent can remind the citizen of a deadline it read earlier, but the agency’s current record always prevails.

## Learning where citizens get stuck

When a citizen’s agent cannot find a way to complete an administrative task that is not listed as excluded, optional [task feedback](https://personalagentprotocol.org/docs/1.0/spec#feedback) lets the agent report the gap without sending names, national ID numbers or case references.

Aggregated reports can highlight recurring friction, such as a missing appointment type or an unclear prerequisite, while the agency can respond with an [alternative](https://personalagentprotocol.org/docs/1.0/spec#alternatives) pointing to the right form or helpline.

## A pilot on eligibility checklists and counter appointments

An agency can start with public discovery, structured procedure checklists and counter appointment booking, keeping all formal filings and personal records on existing portals.

Measure incomplete applications and service-desk enquiries before and after the pilot, and audit every excluded-task notice to confirm agents direct citizens to the right official URL.

## What Poppy Lab demonstrates

Poppy Lab does not include a fictional public agency. The example above illustrates how a government service could combine public discovery, excluded tasks with official alternatives and scoped appointment APIs. [When the company can’t do it](how-it-works/when-the-company-cant-do-it.md) shows how excluded tasks, alternatives and anonymous task feedback work end to end.

## Go deeper

- [Opening your services to personal agents](for-businesses.md): discovery, agent admission and task feedback.
- [When the company can’t do it](how-it-works/when-the-company-cant-do-it.md): a worked example of excluded tasks and alternatives.
- [Signing in](sign-in.md): keeping authentication and consent on the organisation’s own pages.
- [Build a Company](build-a-company.md): implementation milestones and validation.
