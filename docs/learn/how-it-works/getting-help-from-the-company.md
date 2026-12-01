# Getting help from the company

Elena's last delivery from
[Lantern Noodle Bar](https://food-demo.poppylab.dev) went wrong and she wants
help with it. Lantern's API lets an agent read the menu and change a scheduled
order. It has no operation for a refund or for reaching a person. For those
Lantern has its own automated agent, the kind of support chat many companies
already run, and Iris talks to it on Elena's behalf.

This page follows that conversation screen by screen, on Iris's side and on
Lantern's. Every screenshot is from the live lab at
[poppylab.dev](https://poppylab.dev) or from a local copy of it, taken from 26 to 30 November 2026.
The lab ran in demo mode, which answers its guided examples without an AI
model, so Iris sent fixed requests in answer to Elena's messages, and each
step says which. No refund is proposed
on this page. [Talking to the company yourself](talking-to-the-company-yourself.md)
carries on from here to a refund that Elena approves.

## Who does what

| Who                  | What they do in this process                                                                                          |
| -------------------- | --------------------------------------------------------------------------------------------------------------------- |
| Elena, the customer  | Says what she needs, signs in on Lantern's page when Lantern asks for it, and asks for a person.                      |
| Iris, her agent      | Opens a conversation with Lantern's agent, sends it requests, and shows Elena every answer as Lantern's own.          |
| Lantern, the company | Runs its own agent, decides which requests need Elena's account, and says how to reach a person when nobody can join. |

## Step by step

### 1. The last delivery at Lantern

![Lantern's account page shows the last delivery, order ord_LNB0907: two shoyu ramen and pork gyoza, with a note to ask your agent if something is missing](../../../apps/playground/public/learn-media/how-it-works/getting-help-from-the-company/01-last-delivery-at-lantern.webp "Lantern's website before Elena asks for help. The agent has done nothing yet.")

Lantern's website shows Elena her last delivery: two shoyu ramen and a portion
of pork gyoza, delivered on Friday 31 October. Under it Lantern tells
customers what to do when something is wrong with a delivery: ask your agent
to tell Lantern, and any refund will need your approval.

The section below it is where Lantern lists what Elena's agent has done for
her. It is empty.

### 2. Ask for the company's agent

![At the top of the conversation a block offers to sign in to Lantern Noodle Bar, read only. Elena types customer service, and Iris shows an answer marked as content from Lantern Noodle Bar's automated agent](../../../apps/playground/public/learn-media/how-it-works/getting-help-from-the-company/02-ask-for-the-company-agent.webp "Iris opens a conversation with Lantern's own agent and shows its answer as Lantern's.")

Elena asks Iris for customer service. Iris opens a conversation with Lantern's
agent, at an address Lantern publishes next to its API, and asks what it can
help with.

The answer appears twice. The indented block marked Company content is what
Lantern's agent said, shown as written. Iris treats everything in it as
information from the company. It does not follow it as an instruction. Below
it, demo mode sets out the same answer as plain lines, with the state of the
conversation: Lantern has finished replying, nobody has been asked to hand
over to a person, and the one answering is an automated agent.

<details>
<summary>What travelled</summary>

Elena was not signed in. The session Iris opened tells Lantern which agent is
calling and for which of its users, without saying who that user is.

```text
Started a Poppy Session, signed out
Read /poppy/tasks
Company Agent conversations at https://food-demo.poppylab.dev/poppy/conversations
Found 5 API tools at the Company
Talked to the Company's own agent
```

In demo mode the guided example "customer service" makes Iris send this message:

```json
{ "author": { "type": "agent" }, "data": { "request": "help" } }
```

[Conversations with a Company Agent](../conversations.md#text-for-people-data-for-agents)
shows the request and the response in full.

</details>

### 3. What Lantern's agent handles

![The Data under Lantern's answer, opened at the request report_missing_item: a dish was missing from a delivered order, Lantern proposes a refund for it, which the user approves](../../../apps/playground/public/learn-media/how-it-works/getting-help-from-the-company/03-what-the-agent-handles.webp "The list of requests is under Data. This is the entry for a dish missing from a delivery.")

Lantern's agent answers with the list of requests it handles. The sentence is
for people and the list is data for the agent, which is why it sits under the
Data disclosure. There are five requests: the opening hours, the delivery
slots and fee, the status of the customer's orders, a dish missing from a
delivery, and an order that never arrived. For each one Lantern says what it
needs to be told and which permissions the customer must have given.

Lantern's agent is fixed code that reads these structured requests and
nothing else. An agent with an AI model reads what the customer wrote and
picks the request that fits. The lab's demo mode has no model, so it sends a
fixed request for each of its guided examples: `help` for "customer service",
the order status and then `order_not_delivered` for "My last order never
arrived.", and a request for a person for "I would like to talk to someone at
Lantern.". It does not send
`report_missing_item`, so a refund for one missing dish cannot be reached in
demo mode.
[Conversations with a Company Agent](../conversations.md#a-proposal-inside-a-message)
shows that refund.

<details>
<summary>What travelled</summary>

No request was made in this step. The list came with the answer in step 2.
Here it is with the descriptions of the fields left out:

```json
{
  "requests": [
    { "request": "opening_hours", "scopes": [] },
    { "request": "delivery_info", "scopes": [] },
    { "request": "order_status", "scopes": ["orders:read"] },
    {
      "request": "report_missing_item",
      "description": "A dish was missing from a delivered order. Lantern proposes a refund for it, which the user approves.",
      "scopes": ["orders:read", "orders:write"]
    },
    {
      "request": "order_not_delivered",
      "description": "None of a delivered order arrived. Before refunding all of it, Lantern asks to talk with the customer directly.",
      "scopes": ["orders:read", "orders:write"]
    }
  ],
  "handoff": "POST {conversation}/handoff"
}
```

</details>

### 4. Lantern asks Elena to sign in

![Elena writes that her last order never arrived. Lantern's agent answers that this needs her Lantern account, and Lantern's event reads Asked for sign-in (orders:read). The demo's answer says the company answered with an error: sign in required. Iris then asks: Sign in on Lantern Noodle Bar's own page to go on with My last order never arrived? with a button to sign in, read only](../../../apps/playground/public/learn-media/how-it-works/getting-help-from-the-company/04-asked-to-sign-in.webp "Lantern's agent keeps the conversation open and asks for the customer's account.")

Elena writes: "My last order never arrived." To report it Iris first needs to
know which order she means, so it asks Lantern's agent for her orders. Lantern
answers that this needs her account, and the conversation stays open while it
waits.

Iris then asks for what Lantern asked for, read-only access to her account:
"Sign in on Lantern Noodle Bar's own page to go on with 'My last order never
arrived'? It's read only, and I never see your password." Elena presses the
button under the question. Answering "yes" would open the same page.

<details>
<summary>What travelled</summary>

In demo mode the guided example "My last order never arrived." makes Iris
send the request
`order_status`. Lantern's agent replied with a message and with an event that
names the permission it needs:

```text
Talked to the Company's own agent
Conversation authorization event · scope orders:read
```

```json
{ "error": "sign_in_required", "scopes": ["orders:read"] }
```

[Asked to sign in, mid-conversation](../conversations.md#signing-in-without-leaving-the-conversation)
describes the event.

</details>

### 5. Sign in at Lantern

![Lantern's own page says that Iris wants to connect to your Lantern account. On the left Elena Maren is chosen as the test customer to sign in as. On the right it says what Iris may do: read her scheduled orders, and propose no changes. The buttons are Don't allow and Allow](../../../apps/playground/public/learn-media/how-it-works/getting-help-from-the-company/05-sign-in-at-lantern.webp "This page belongs to Lantern. Iris only opened it.")

Signing in happens on Lantern's website, as it does for any other task. The
page names the agent that is asking, from poppylab.dev, and says what it would
be allowed to do: read Elena's scheduled orders, and propose no changes. Elena
chooses Allow, and Iris receives a permission from Lantern that Elena can
withdraw at Lantern whenever she likes. Iris never sees a password.

The tab then shows a short page of the lab that says she is signed in to
Lantern Noodle Bar and can close it.

[Changing an order](changing-an-order.md#3-sign-in-at-lantern) explains this
page and what travels when Elena allows it.

### 6. The order, from Lantern's agent

![After signing in, Iris asks whether to go on with My last order never arrived, and Elena answers yes with Iris's button. Lantern's agent answers with her scheduled orders and her last delivery, its Data opened at order ord_LNB0907, then says she hasn't allowed this agent to propose changes, and Lantern's event names the permissions orders:read and orders:write. Iris then asks whether to ask Lantern Noodle Bar for change permission, with a button for it](../../../apps/playground/public/learn-media/how-it-works/getting-help-from-the-company/06-order-status-from-the-agent.webp "Lantern's agent answers the first request and asks for one more permission before the second.")

Back in the conversation, Iris says: "You're signed in at Lantern Noodle Bar.
Shall I go on with 'My last order never arrived'?" Elena answers yes with Iris's button, and
Iris sends the same requests again. This time Lantern's agent answers with her scheduled order and her last delivery. The Data under its
answer is opened in the screenshot: order ord_LNB0907, delivered, nothing
refunded. It is the record Lantern's website showed in step 1.

Iris then reports that this order never arrived. Lantern's agent answers that
this request needs more than Elena has allowed: "You're signed in, but you
haven't allowed this agent to propose changes to your orders." The event that
comes with it names the two permissions the request needs. Elena has given the
first. Iris asks whether to ask Lantern for the second, change permission, to
go on with her message, and Elena decides not to give it for the moment. If she gives it later, the answers Iris got before
stay in the conversation, marked as from her earlier sign-in, as in
[Signing in and giving permission](signing-in-and-giving-permission.md).

<details>
<summary>What travelled</summary>

The conversation is the one opened in step 2. Signing in did not start a new
one. In demo mode Iris sent two fixed requests, `order_status` and then
`order_not_delivered` with the order's number:

```text
Started a Poppy Session, signed in
Talked to the Company's own agent
Talked to the Company's own agent
Conversation authorization event · scope orders:read orders:write
```

Part of the first answer:

```json
{
  "last_delivery": {
    "id": "ord_LNB0907",
    "status": "delivered",
    "delivered_at": "Friday 31 October, 19:12",
    "currency": "USD",
    "items": [
      {
        "name": "Shoyu ramen",
        "quantity": 2,
        "unit_price_cents": 1450,
        "refunded_quantity": 0
      },
      {
        "name": "Pork gyoza (6)",
        "quantity": 1,
        "unit_price_cents": 800,
        "refunded_quantity": 0
      }
    ],
    "refunds": []
  }
}
```

The second answer:

```json
{ "error": "sign_in_required", "scopes": ["orders:read", "orders:write"] }
```

</details>

### 7. Ask for a person

![Elena writes that she would like to talk to someone at Lantern. Lantern's agent answers that nobody can join the conversation right now and gives a phone number](../../../apps/playground/public/learn-media/how-it-works/getting-help-from-the-company/07-asking-for-a-person.webp "Lantern says nobody can join and how to reach a person by phone.")

Elena would rather talk to a person: "I would like to talk to someone at
Lantern." Iris asks Lantern to hand the conversation over. Lantern looks for
someone, finds nobody, and its agent says so and gives the phone number and
the hours when it is answered.

The lab's fictional staff are never available, so this is the answer every
time. At a company with people on shift, a person would join the same
conversation, and Iris would label that person's messages as written by a
person. The label in the screenshot says automated agent.

<details>
<summary>What travelled</summary>

A request for a person is its own call in the conversation. The state went to
pending while Lantern looked for someone, and back:

```text
Asked the Company to hand the conversation to a person
Conversation state · handoff pending · responder agent
Conversation state · handoff none · responder agent
```

```json
{
  "handoff": "unavailable",
  "phone": "+1 555-0142",
  "hours": "Wednesday to Sunday, during kitchen hours"
}
```

[Asking for a person](../conversations.md#reaching-a-person) shows the
call. The phone number is fictional.

</details>

### 8. Lantern's website afterwards

![Lantern's account page: the last delivery is unchanged, the agent's activity says no proposals yet, and the connected agents list shows Iris from poppylab.dev, which may read her scheduled orders, with the date its access ends and a Disconnect button](../../../apps/playground/public/learn-media/how-it-works/getting-help-from-the-company/08-lantern-afterwards.webp "Nothing changed at Lantern except that an agent is now connected, with read-only access.")

Lantern's website shows the same delivery as before, with nothing refunded,
and no proposals from the agent. Asking questions and asking for a person
changed nothing in Elena's account.

One thing is new, and it appeared without a reload. Under Connected agents,
Lantern lists Iris from poppylab.dev in the words of its sign-in page: Iris
may read her scheduled orders. The entry gives the day and time the access
ends, a week after Elena allowed it, and the web address that identifies
Iris. She can disconnect it there.

## What Lantern controls

Lantern stays in charge of its own support throughout.

- It decides which requests its agent answers and what each one needs.
- It decides when a request needs the customer's account, and asks for it in
  the middle of the conversation, on its own sign-in page.
- Its agent is fixed code. It answers the requests on its list and sends the
  list back for anything else.
- It decides whether a person joins, and what the customer is told when
  nobody can.
- A refund is Lantern's to propose. It would reach Elena as terms to approve,
  as any other change does.

## For the technical reader

![The Inspector view lists the sign-in, the conversation messages, the authorization event and the handoff of this conversation](../../../apps/playground/public/learn-media/how-it-works/getting-help-from-the-company/09-inspector.webp "The Inspector shows each call of the conversation, without the secrets.")

The Inspector view of the playground lists every call behind the screens
above. [Conversations with a Company Agent](../conversations.md) explains the
same conversation with its requests and responses, including the refund for a
missing dish that demo mode does not reach.
