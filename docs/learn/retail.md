# Where Poppy fits in retail

“Compare Friday delivery prices for my usual coffee. Don’t order yet.” Can a store win the sale if the shopper never visits its product page? It can quote the delivered price to her personal agent and still keep checkout on its own site.

## What the shopper can compare

The shopper names two stores. Her agent knows she buys a one-kilogram bag of whole beans, so it asks each store for the same roast, size and Friday delivery.

![A shopper asks for a comparison, not a purchase. The agent requests Friday delivery quotes for the same one-kilogram bag of coffee in separate Poppy sessions. Store A quotes $18 plus $6 delivery. Store B quotes $22 including delivery. Store B costs $2 less in total. Neither store receives an order.](../../apps/playground/public/learn-media/diagrams/retail-offers.svg "The lower shelf price becomes the higher delivered price once the agent includes Friday delivery.")

[Retail comparison for slides (SVG, 16:9)](../../apps/playground/public/learn-media/diagrams/retail-offers.svg)

Personal Agent Protocol (Poppy) lets the agent discover the interfaces each store publishes and establish a separate session with each. The stores supply the product details, prices and delivery promises through interfaces both sides understand. Poppy doesn’t match products or rank offers.

If Store B only has ground coffee, its $22 offer no longer answers the question. The agent can ask whether the shopper would accept a substitute. A lower price doesn’t make the two bags interchangeable.

## Why a retailer might share more than a shelf price

With the shopper’s permission, her agent could ask Store A to check her membership. If she qualifies for free Friday delivery, Store A now wins at $18. Store B has no need to see her membership number or Store A’s quote.

A retailer that publishes only list prices may miss a repeat sale even when it has the best offer. Sharing a member price can help retain the shopper, but it also makes comparison easier. The store may lose the chance to show a new blend or suggest a second bag. It sees the quote request, not necessarily which competitor won or why.

## What changes behind the storefront

A retailer can [accept personal agents](for-businesses.md) without building a shopping assistant of its own. Its existing systems can answer most of the questions.

| Shopper’s request                | What the retailer could offer                                 | What the retailer checks                                                                              |
| -------------------------------- | ------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| “Can I get it by Friday?”        | A quote for a product and delivery area, with an expiry time. | Stock, cut-off time, taxes and delivery cost.                                                         |
| “Does my discount apply?”        | A customer-specific quote after sign-in and permission.       | Membership, exclusions and whether using points would spend a balance.                                |
| “Order my usual bag again.”      | A fresh basket based on a previous purchase.                  | Current price, quantity, address and availability. An earlier purchase doesn’t authorize another one. |
| “Can I return the unopened bag?” | Eligibility, return methods, fees and an estimated refund.    | Who bought it, the return window and any inspection required before a refund.                         |

The store chooses which agents it accepts and can let an agent read a product page without letting it read purchase history. It can also accept requests for a return label while reserving refund decisions for staff. A label means the item can travel back. It doesn’t mean the shopper has been credited.

## Where UCP and checkout fit

A retailer already using the [Universal Commerce Protocol (UCP)](compared.md#against-ucp) can keep its commerce integration. If the store and the agent support the same UCP capabilities, they can use them for the cart or checkout. Poppy can describe how to reach the business and support other interactions, such as a conversation with staff about a damaged delivery.

If the only need is checkout and both sides already support it through UCP, adding Poppy for that step may buy the retailer little. If the retailer uses both, each interface still has its own rules for identity and access. A token accepted by one need not work at the other.

## When the shopper decides to buy

Suppose the shopper picks Store B. The store could send her to its checkout to review and pay. Alternatively, if both sides support the optional [Operations extension](operations.md), the store could present an order for approval through the agent. The terms could specify one bag, Friday delivery, the destination and a $22 total. The initial request to compare prices authorizes neither purchase.

If the delivery slot sells out and only Saturday remains, the store needs a new approval for the revised terms. Even a shopper’s standing instruction to reorder for up to $25 **by Friday** would not cover Saturday. The retailer can insist that the shopper review and approve the terms herself, even if she has delegated some purchases to her agent. The retailer still needs to arrange payment and fulfil the order.

## A pilot that keeps checkout on the store’s site

A store could start with a small set of repeat purchases. Give a compatible agent the product identifier and delivery area, return a dated quote and let the shopper continue to the existing checkout. Record how often the price or date changes there and why.

Compare completed orders and margin after delivery costs with similar repeat purchases through the store’s own site. If a member discount appears only at checkout, fix the quote before giving agents more authority. The shopper may have chosen another store long before reaching that screen.

## What Poppy Lab demonstrates

The two coffee stores are illustrative. In Poppy Lab, Iris can search a compatible external store through the lab’s [UCP adapter](../extensions/ucp.md), create a guest cart and send the shopper to the merchant’s checkout. The fictional lab companies don’t serve UCP.

[Changing an order](how-it-works/changing-an-order.md) shows a different part of the journey: the fictional Lantern Noodle Bar prices a change and waits for approval. [Letting the agent approve for you](how-it-works/letting-the-agent-approve-for-you.md) shows how a customer instruction can cover some changes and leave others for the customer, and [Getting help from the company](how-it-works/getting-help-from-the-company.md) follows a delivery problem with Lantern’s own support agent.

## Go deeper

- [Opening your services to personal agents](for-businesses.md): discovery, agent admission and reusing existing systems.
- [Poppy and UCP interoperability](https://personalagentprotocol.org/docs/1.0/guides#mcp-and-ucp-interoperability): what the protocols can share and what each checks separately.
- [Build a Company](build-a-company.md): implementation milestones and validation.
- [Where Poppy fits in travel](travel.md): what happens when two providers must respond to the same customer request.
