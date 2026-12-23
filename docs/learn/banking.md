# Where Poppy fits in a bank

Why serve a customer’s personal agent when the bank already has an assistant in its app? A request like “Pay my electricity bill” can start outside the app and involve two companies. Personal Agent Protocol (Poppy) gives the agent a common way to work with both while the bank keeps control of the payment.

## Two ways to reach the same bank

A bank makes two independent decisions: whether to offer its own assistant and whether to accept requests from agents its customers choose.

A bank’s own assistant can use the same private API as its app. Its developers already know how the bank handles sign-in and transfers. It doesn’t need Poppy. When [the customer brings her own agent](for-businesses.md), the bank can offer a separate way in.

![A customer asks to transfer $1,000. The bank’s own channels use its private API. A personal agent uses Poppy to discover the interfaces the bank offers, establish a signed session and request account access. The bank can offer an API, MCP server, chat or website. Its controls apply to both routes, across accounts, payments, cards, loans, mortgages and support.](../../apps/playground/public/learn-media/diagrams/bank-access.svg "The bank can offer the same transfer through its app and a customer’s agent without giving the agent access to its private API.")

## What the bank gains and gives up

A customer planning a trip might ask her agent to compare the cost of using two cards abroad. The bank can supply its fees at the moment she chooses a card, even if she never opens its app. But the agent chooses how to compare the offers: the bank may see a fee enquiry without knowing which card she picked or why, and competition can narrow to price.

Open banking and aggregators already let customers share account data with outside tools. What stays hardest for an outside agent to copy is trust in a regulated institution and advice built on a full view of the customer. The bank can decide service by service what to open to agents and what to keep in its own channels—for example, sharing fees and balances while keeping lending or wealth advice with its own app and advisers.

## Which agents the bank accepts

An agent that knows the bank’s domain can read its [discovery document](https://personalagentprotocol.org/docs/1.0/spec#discovery) at `/.well-known/poppy.json`. The bank can [verify the agent’s identity](https://personalagentprotocol.org/docs/1.0/spec#session-verification) before the customer signs in. Verification alone confers no right to see a balance.

For example, the bank can answer public questions from any compatible agent but [limit sign-in to agents it has reviewed](https://personalagentprotocol.org/docs/1.0/spec#agent-identity). Even an accepted agent still needs the customer’s permission to access an account.

## What changes in the bank’s technology

| Component           | One way to adapt it                                                                                                                                                  |
| ------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Core banking        | Keep the ledger, balances and payment rules. The bank executes the transfer.                                                                                         |
| API gateway         | Publish selected services through an API described by OpenAPI or tools on a Model Context Protocol (MCP) server. Verify signed sessions before relying on them.      |
| Identity and access | Connect existing sign-in to the agent’s request for access. Keep the agent’s identity separate from the customer’s.                                                  |
| Digital channels    | Let the agent’s [browser join its session](https://personalagentprotocol.org/docs/1.0/spec#web-browsing) for selected web tasks, or keep them in the bank’s own app. |
| Risk and audit      | Record which agent acted for which account, the decision on the request and the bank’s execution result.                                                             |

## Which services can a bank offer?

Poppy defines how the parties interact. The bank chooses which products to offer and supplies the business rules.

| Customer request                   | What the bank could offer                                                                     |
| ---------------------------------- | --------------------------------------------------------------------------------------------- |
| “Which branches open on Saturday?” | Public opening hours without sign-in.                                                         |
| “How much did I spend last month?” | Read-only access to transactions on selected accounts.                                        |
| “I’ve lost my card.”               | A temporary freeze through an API and a conversation to arrange a replacement.                |
| “Pay this new supplier.”           | Separate checks for adding a payee and sending the first payment.                             |
| “Can I afford this mortgage?”      | A repayment estimate using the bank’s calculator, followed by an appointment with an adviser. |

A bank can describe a specialised financial interface through a [domain extension](https://personalagentprotocol.org/docs/1.0/spec#extensions) that both sides support. Poppy doesn’t define the financial data format or replace existing open banking obligations.

Permissions do not have to be the same for every action or customer segment. A bank can set different levels across retail, wealth and business accounts:

| Access level         | Example action                               | Typical policy                                                                                 |
| -------------------- | -------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| Read only            | Balances, transactions and product fees      | Open with customer consent across personal accounts.                                           |
| Reversible change    | Freeze a lost card or update contact details | Agent proposes; customer approves the exact terms.                                             |
| Irreversible payment | Transfer to a saved payee or pay a bill      | Agent proposes; customer approves or confirms in the bank’s app under payment limits.          |
| Closed to agents     | Add a new payee or move corporate funds      | Excluded for external agents, or limited to read-only until legal signing authority is proven. |

## Where the AI runs

If the customer has two savings accounts, her agent can ask which one she means. The bank’s transfer service can check balances and move the money without a language model.

For a disputed fee, the personal agent can [talk to the bank’s own agent](conversations.md) or [ask for a member of staff](https://personalagentprotocol.org/docs/1.0/spec#handoff). In a [direct conversation](https://personalagentprotocol.org/docs/1.0/spec#direct-conversations), the customer speaks for herself. Her agent still relays the messages, so the bank needs a separate channel for anything it must keep private from the agent.

## When a task crosses companies

A customer asks her agent to pay an electricity bill. She grants access at each company separately. Her agent carries the amount and reference from the utility to the bank. The bank doesn’t need a custom connection to the utility’s billing system. The utility doesn’t need access to her bank balance.

![A personal agent reads a $183.78 bill from an electric utility and uses the amount and reference to request payment in a separate session at the bank. Reading bills grants no access to funds. In this example the bank checks the payee and amount, the customer confirms in the bank’s app and the bank pays and sends a receipt.](../../apps/playground/public/learn-media/diagrams/bank-bill.svg "In this example the customer starts with her agent and confirms the payment in the bank’s own app.")

## Who approves the payment?

The bank can keep confirmation in its app, as in this example. It designs that step outside the protocol. Another bank could allow the customer to approve routine payments through her agent but require a visit to its app for a new payee.

With the optional [Operations extension](operations.md), the bank can return the exact terms for approval through the agent. Two kinds of approval are possible:

- **The customer approves** after reviewing the bank’s name and the terms in the agent’s interface.
- **The agent approves** under an instruction the customer gave it, such as “Pay this utility up to $200 from checking.” The instruction must cover the terms. If the agent is unsure, it asks. The bank can refuse agent approvals.

> Under [Operations v3, §8.1](https://personalagentprotocol.org/docs/1.0/extensions/operations), the bank receives the agent’s statement about who approved a particular version of the terms. It does not receive an independently verifiable customer signature. A bank that needs to witness approval itself can use its own signed-in app or website.

## What the bank remains responsible for

[Account access through OAuth](https://personalagentprotocol.org/docs/1.0/spec#oauth) and [permissions for specific actions](https://personalagentprotocol.org/docs/1.0/spec#scopes) let the bank distinguish reading an account from proposing a payment. Neither settles whether a particular payment should go ahead.

![Six bank controls. A signed session identifies the agent; the bank decides whether to accept it. The bank authenticates the customer for OAuth access and enforces separate permissions for reading and proposing payments. Operations can carry an approval for specific terms; the bank decides when to require its own confirmation. The bank checks risk and limits before execution and keeps audit evidence alongside request IDs and responses.](../../apps/playground/public/learn-media/diagrams/bank-controls.svg "The bank decides whether to execute a payment even when the agent supplies a valid approval.")

A bank can refer an unusual payment to a fraud analyst even after the customer approves it. The bank sets the review criteria and remains responsible for its audit and reporting obligations.

If an approved API request times out under Operations, the agent [retries with the same approval](https://personalagentprotocol.org/docs/1.0/extensions/operations#at-most-once). The bank must perform that operation at most once. A change to the terms requires a new approval.

## What an unanswered request tells the bank

A customer wants to raise her transfer limit for a week. The bank hasn’t listed this as an excluded task, but the agent can’t find a way to request it. If the bank accepts [task feedback](https://personalagentprotocol.org/docs/1.0/spec#feedback), the agent can report the gap without including an account number or balance. The bank could reply with a link to its limit request form.

That differs from a transfer the bank refuses because it exceeds this customer’s limit. That is a transaction decision, not a missing service. If the bank never offers limit changes through agents, it can [publish that restriction](https://personalagentprotocol.org/docs/1.0/spec#excluded-tasks) and point customers to its app instead.

## A first pilot without moving money

A bank does not need to enable live payments to learn from personal agents. It can test discovery with a public branch and fee directory, test consent and account isolation with read-only access on test accounts, or run a support pilot that hands disputed charges to staff. Simulated payments can validate declined approvals, changed terms and lost responses before any real money is at stake.

## What Poppy Lab demonstrates

The app confirmation, card freeze and mortgage examples above are illustrative. In Poppy Lab, the fictional Harborline Bank requires a saved payee and approval through the agent in [Moving money](how-it-works/moving-money.md) and [Paying a bill from another company](how-it-works/paying-a-bill-from-another-company.md), and declines agent approvals in [Letting the agent approve for you](how-it-works/letting-the-agent-approve-for-you.md). Those are Harborline’s policies, not limits of the protocol.

## Go deeper

- [Company adoption guide](https://personalagentprotocol.org/docs/1.0/guides#company-adoption): choosing protocol capabilities.
- [Build a Company](build-a-company.md): implementation milestones and validation.
- [Bank data through an extension](extensions/fdx.md): an experimental example using FDX-shaped data.
- [Where Poppy fits in retail](retail.md): comparing delivered prices while keeping checkout on the store’s site.
