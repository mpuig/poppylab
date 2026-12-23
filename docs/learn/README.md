# Learn Personal Agent Protocol

Learn teaches Personal Agent Protocol ("Poppy"), the open protocol that lets a
person's agent work with a company's own website and services, while the
company decides what the agent may do. [Poppy Lab](https://poppylab.dev) is the
working example: a personal agent, Iris, and fictional companies running the
protocol.

[How it works](how-it-works/README.md) follows the customer’s experience.
[For businesses](for-businesses.md) explains what changes when a customer brings
an agent. Implementers start at [One task, request by request](one-task.md).

![You ask your agent. Your agent sends signed requests to the company, and the company holds any change for approval. You sign in on the company's own page, not through the agent, and you approve the exact change in your agent. Those two things, signing in and approving, are the ones only you do.](../../apps/playground/public/learn-media/diagrams/who-talks-to-whom.svg "You ask your agent, your agent sends signed requests to the company, and only you sign in and approve.")

Read Learn next to the official material:

- the [specification](https://personalagentprotocol.org/docs/1.0/spec) and the
  [Operations extension](https://personalagentprotocol.org/docs/1.0/extensions/operations),
  which define the protocol;
- the [guides](https://personalagentprotocol.org/docs/1.0/guides), which advise
  topic by topic;
- the [Company implementation kit](https://personalagentprotocol.org/kit/company),
  a skill and validator for the company's side.

## Follow a process

| Page                                        | Covers                                                                                  |
| ------------------------------------------- | --------------------------------------------------------------------------------------- |
| [How it works](how-it-works/README.md)      | Everyday processes, one screen at a time: who does what, and who decides.               |
| [One task, request by request](one-task.md) | A noodle-order change, first fetch to approval, every request and response written out. |

## For businesses

| Page                                                          | Covers                                                                                 |
| ------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| [Opening your services to personal agents](for-businesses.md) | What to offer, which agents to accept and how to reuse existing services.              |
| [Where Poppy fits in a bank](banking.md)                      | Two routes to a transfer, a bill across two companies and the controls the bank keeps. |
| [Where Poppy fits in retail](retail.md)                       | Delivered prices, loyalty benefits, checkout and returns.                              |
| [Where Poppy fits in travel](travel.md)                       | One delay, separate bookings and what happens when only one change succeeds.           |
| [Where Poppy fits in energy and utilities](utilities.md)      | Comparing tariffs with real usage while keeping billing and switching under control.   |
| [Where Poppy fits in insurance](insurance.md)                 | Gathering evidence across companies and opening a claim without delegating coverage.   |
| [Where Poppy fits in telecommunications](telecom.md)          | Roaming quotes, fault diagnostics and keeping SIM swaps and porting safe.              |
| [Where Poppy fits in healthcare](healthcare.md)               | Scheduling visits through an agent while keeping clinical records in the portal.       |
| [Where Poppy fits in public services](public-services.md)     | Preparing procedures and status checks while keeping legal signatures on the portal.   |

## Understand

| Page                                                   | Covers                                                                                                                                              |
| ------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| [Poppy compared](compared.md)                          | Poppy beside an API with OAuth, MCP, browser automation and UCP.                                                                                    |
| [Conversations with a Company Agent](conversations.md) | A refund, agent to agent: structured data, mid-conversation sign-in, proposals, approval, asking for a person.                                      |
| [Approvals with Operations](operations.md)             | The life of an operation: terms, who approves, how approvals travel, declines, at-most-once retries.                                                |
| [Signing in](sign-in.md)                               | Direct, Device and Mediated Sign-In, why Harborline offers Direct only, and the lab's test sign-in pages.                                           |
| [Domain extensions](extensions/README.md)              | How a domain's own standard rides on a Poppy extension, with [FDX for bank data](extensions/fdx.md) and [ESPI for energy data](extensions/espi.md). |

## Build

| Page                                              | Covers                                                                                                 |
| ------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| [Build a Company](build-a-company.md)             | The kit's milestones, from one static file to sign-in and approvals, with code to adapt.               |
| [Build a Personal Agent](build-an-agent.md)       | What the kit doesn't cover: identity, sessions, safe fetching, sign-in, approvals, the model's limits. |
| [Write a domain extension](write-an-extension.md) | Define an extension for a domain you control and list it under `extensions` in `poppy.json`.           |

## Look up

| Page                              | Covers                                                                              |
| --------------------------------- | ----------------------------------------------------------------------------------- |
| [Validator results](validator.md) | What the official validator checks, and how it ran against the lab's companies.     |
| [The agent's API](agent-api.md)   | What the lab's agent offers its own client apps, and where each part is documented. |
| [Glossary](glossary.md)           | The protocol's words in plain language, each linked to where it is explained.       |

Learn covers version 1.0 with Operations version 3. The business guides explore
possible implementations. The walkthroughs use fictional companies and accounts;
no real money, food or flight is involved. Poppy Lab is independent and not affiliated with the protocol's
authors; "Personal Agent Protocol" and "Poppy" are their names.
[Writing Learn pages](WRITING.md) holds the rules these pages follow.
