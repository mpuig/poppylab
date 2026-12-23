# Opening your services to personal agents

What changes when a customer asks her own assistant to deal with a business? The request can start outside the company’s app, but the company still decides what it will do. Personal Agent Protocol (Poppy) gives the two sides a common way to work together.

## Who owns the conversation?

“My flight lands after midnight. Can I still check in?” A traveller could ask the hotel’s chatbot. She could also ask her personal agent, which already has her itinerary, to check with the hotel.

In the first case, the hotel chooses the questions, the wording and which offers appear alongside the answer. In the second, the hotel can help a guest who never opens its app. Her agent decides how to present the answer, perhaps alongside alternatives from other hotels. Blocking external agents keeps control of the interface, but it does not stop customers from asking their agents to compare options elsewhere.

Building or buying a chatbot and accepting requests from personal agents are independent decisions. The hotel can do either without doing the other.

A company does not face an all-or-nothing choice. It can keep every interaction inside its own channels, open selected services to personal agents while keeping complex advice in its own app, or serve customers broadly through whichever agent they use. Most businesses set that boundary service by service, across four levels:

- **Closed.** Kept off agent interfaces altogether and published as an [excluded task](https://personalagentprotocol.org/docs/1.0/spec#excluded-tasks).
- **Read.** Public facts, or account information shared only after the customer signs in.
- **Propose.** The agent prepares a request and the customer approves the exact terms.
- **Act within limits.** Routine changes handled under rules the customer and the company both accept.

## From a message to a service

The same messaging app can host both conversations. What matters is who acts for the customer and how that party reaches the business.

| Term              | Question                           | In the hotel example                                                                                                |
| ----------------- | ---------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| Customer channel  | Where does the traveller ask?      | A messaging app on her phone.                                                                                       |
| Personal agent    | Who acts on her behalf?            | The assistant she asks to check her booking.                                                                        |
| Protocol          | What rules do the two sides share? | Poppy describes how the agent finds the hotel’s interfaces, identifies itself and requests access.                  |
| Company interface | Where does the request go?         | A reservations API, a tool on a Model Context Protocol (MCP) server, a support conversation or the hotel’s website. |
| Business service  | Who can change the booking?        | The hotel’s reservations system or its staff.                                                                       |

The agent can ask about reception hours without naming the guest. Arranging a late arrival for a specific reservation is a different request. The hotel can require sign-in, check the booking and ask the guest to accept a fee before making a change.

## Finding a company and discovering its services

“Find a hotel near the airport” calls for a search. An agent might use a directory, search results or a previous booking. Poppy doesn’t rank hotels or guarantee that any agent will recommend one.

Once the agent knows the hotel’s domain, it can read the [discovery document](https://personalagentprotocol.org/docs/1.0/spec#discovery) at `/.well-known/poppy.json`. The hotel publishes the interfaces it offers and how to request access. The agent contacts the hotel directly. There is no central Poppy service handling the booking.

## Which agents may connect?

Public discovery does not grant access to a customer account. The hotel makes separate decisions:

- **Identity.** The hotel can [verify a signed request](https://personalagentprotocol.org/docs/1.0/spec#session-verification) against the agent’s published keys. That identifies the agent, not the guest.
- **Admission.** The hotel [chooses which agents it accepts](https://personalagentprotocol.org/docs/1.0/spec#agent-identity). It can let an agent ask public questions but refuse it access to sign-in, and apply rate limits or block abuse per agent without affecting other agents.
- **Account access.** The guest can [sign in with the hotel](sign-in.md) and allow the agent to read a booking without allowing changes. The hotel enforces those [permissions](https://personalagentprotocol.org/docs/1.0/spec#scopes).
- **Approval.** The hotel can keep confirmation on its own site. If both sides support the optional [Operations extension](operations.md), it can instead send the exact fee and terms to the agent for approval.

> Under [Operations v3, §8.1](https://personalagentprotocol.org/docs/1.0/extensions/operations), the company receives the agent’s statement about who approved a specific version of the terms, not an independently verifiable customer signature. When a company must witness confirmation itself (for high-risk payments, clinical consent or legal filings), it keeps that step on its own signed-in app or website.

The company’s own record remains the source of truth in any dispute. If an agent summarises a price, deadline or rule inaccurately, the binding terms are what the company published and what was approved, not the agent’s summary.

Both sides have to support the interface they use. An agent that doesn’t implement Poppy still needs another route, such as an existing partner integration. Publishing the document doesn’t upgrade other assistants or oblige compatible ones to connect.

## What to reuse, adapt or add

![A customer reaches a company through two routes. The company’s own channels (app, web, phone or own assistant) connect directly to private APIs. A customer’s personal agent uses Poppy for discovery, agent identity, sessions and OAuth to reach published agent interfaces: API, MCP, chat or browser join. Both routes pass through shared company controls (customer sign-in, permissions, approvals, risk rules and audit) above existing deterministic business systems such as bookings, orders, billing, accounts, CRM and staff tools.](../../apps/playground/public/learn-media/diagrams/company-architecture.svg "Own channels stay on private APIs; personal agents enter through Poppy above the same controls and business systems.")

| Decision     | What it means for the business                                                                                                                                   |
| ------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Reuse        | Keep the booking system, pricing rules and staff tools. The service can run without a language model.                                                            |
| Adapt        | Connect the chosen interfaces to existing sign-in, permission checks and records. Distinguish requests from an agent from actions the guest takes directly.      |
| Add          | Publish the discovery document. For requests that rely on session identity, verify the agent and associate the request with the right session.                   |
| Build or buy | A team can implement the protocol in its own gateway or use a provider. The business still decides what the gateway may expose and what its services must check. |

A company does not need to build everything at once: it can start with a static `/.well-known/poppy.json` and public read-only endpoints without touching sign-in or core systems, then add OAuth and Operations later. If the only clients are applications the company already integrates individually, [an existing API may be enough](compared.md). A shared protocol becomes useful when unrelated agents need to find and use the same services.

## What the business can learn from a missing service

Suppose the hotel offers late arrivals but its agent-facing services give no way to request one. If the hotel invites [feedback](https://personalagentprotocol.org/docs/1.0/spec#feedback), the agent can report the missing task. The report should describe the obstacle without names, booking references or other personal details. It must never contain secrets.

The hotel can reply with an [alternative](https://personalagentprotocol.org/docs/1.0/spec#alternatives), such as a link to the right form. Repeated reports can suggest a service worth adding. They don’t reveal the full conversation or measure all demand: reporting is optional.

If the hotel deliberately keeps a task out of every agent interface, publishing it in advance lets agents stop trying and normally skip feedback for that task.

## Business decisions by sector

- [Banking](banking.md): who can propose, approve and execute a payment?
- [Energy and utilities](utilities.md): how can a supplier share real usage without losing control of the contract?
- [Healthcare](healthcare.md): how can a clinic support scheduling while keeping clinical records private?
- [Insurance](insurance.md): how can an agent gather evidence and open a claim while the insurer decides coverage?
- [Public services](public-services.md): how can an agency help citizens prepare procedures without delegating legal signatures?
- [Retail](retail.md): what can a shopper compare before committing to an order?
- [Telecommunications](telecom.md): how can a carrier answer roaming and fault enquiries while keeping SIM changes safe?
- [Travel](travel.md): what happens when one provider accepts a change and another refuses?

## Go deeper

- [When the company can’t do it](how-it-works/when-the-company-cant-do-it.md): a worked example of task feedback.
- [Build a Company](build-a-company.md): how to add capabilities in stages.
- [Company adoption guide](https://personalagentprotocol.org/docs/1.0/guides#company-adoption): the protocol authors’ guidance.
