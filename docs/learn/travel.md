# Where Poppy fits in travel

“My flight is late. Keep my room and move my airport pickup.” The traveller booked the hotel and the car separately, yet expects both to adapt. With Personal Agent Protocol (Poppy), the hotel can hold the room without integrating with the car service while her agent handles the ride.

## A delay that crosses midnight

The flight now lands at 23:45 on Friday. The traveller expects to reach the pickup point at 00:30 on Saturday, local time. She still needs **Friday night’s room**. Moving the hotel reservation to Saturday could leave her waiting until Saturday afternoon to check in.

![A traveller asks an agent to arrange late check-in and move an airport pickup. In separate Poppy sessions the hotel confirms check-in after midnight, but the car service has no driver for 00:30 on Saturday. The original Friday pickup remains booked. The agent reports both results and asks whether to look for another ride.](../../apps/playground/public/learn-media/diagrams/travel-delay.svg "The hotel can confirm late arrival even when the car service cannot move the pickup.")

[Travel disruption for slides (SVG, 16:9)](../../apps/playground/public/learn-media/diagrams/travel-delay.svg)

Because the original ride is **still booked**, the traveller could incur a no-show fee. Before arranging another car, the agent should find out whether she can cancel the first one and at what cost.

## What personal agents change for a travel business

An airline’s app can help passengers rebook its flights. A customer’s agent can also follow up with a hotel or driver the airline knows nothing about. Personal Agent Protocol (Poppy) gives the agent a common way to discover and use the interfaces each provider offers. It supplies neither a shared reservation system nor a guarantee that all changes will succeed together.

A hotel could keep a booking that might otherwise turn into a no-show. A car service could offer a new slot while there’s still time to reassign the original driver. Both may get fewer direct visits to their apps and fewer opportunities to sell extras. The hotel can measure how many late arrivals it accommodates, even if it never sees the rest of the itinerary.

## Which company can change the booking?

The company that delivers the service may not control the sale. A hotel might accept a late-arrival note directly but require the guest to change a prepaid rate through the agency that sold it. The agent needs to find out who can act before promising a result.

| Provider      | What it could offer an agent                                    | What stays with the provider                                                   |
| ------------- | --------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| Airline       | Flight status, alternative flights, a seat or a checked bag.    | Availability, fare rules, the price difference and issuing the revised ticket. |
| Hotel         | Late arrival, an extra night or a change of room.               | Whether someone can admit the guest after hours, room inventory and the rate.  |
| Car service   | A revised pickup time, a cancellation quote or another vehicle. | Driver availability, waiting time, fees and dispatch.                          |
| Travel agency | Changes to a package it sold or help from a specialist.         | Which parts it can change together, the package terms and any refund it owes.  |

If an agency already manages an entire package, one request to the agency may be safer than separate changes that break the package terms. Poppy leaves that choice to the businesses and the traveller.

## What each provider needs to know

The hotel needs to identify the reservation and learn the expected arrival time. It usually doesn’t need the flight’s price or the traveller’s other bookings. A driver may need a flight number to track delays, but has no use for the hotel’s booking reference.

Each provider can [decide which agents to accept](for-businesses.md) and ask the traveller to sign in and grant access to its own booking. Access to the airline account gives no access to the hotel. The agent can work through existing reservation and dispatch APIs. A hotel could also offer a conversation with the night manager for an unusual arrival.

The desk should send a door code through a hotel-controlled channel if only the guest should see it. Even when the guest writes directly in a [Poppy conversation](conversations.md), the personal agent relays the messages.

## When the answer is uncertain

A refusal and a lost reply call for different responses. Suppose the car service instead offers a 00:30 pickup for an extra $15. It uses the optional [Operations extension](operations.md) and requires the traveller to approve the change. She approves the time, pickup point and fee, but the connection drops before the result arrives.

The agent cannot safely say the ride changed or that it failed. It can check the booking with the provider or retry the same approval under the extension’s [retry rules](operations.md#retries-and-at-most-once). The provider must not perform the same operation twice. A fresh reservation with a different company would be a separate purchase and could leave the traveller paying for two cars.

If the service can now offer only 01:00, the new terms need fresh approval. If the original change remains uncertain near the cancellation deadline, the agent can ask dispatch for help and tell the traveller what still needs resolving. Neither outcome reverses the hotel’s confirmation.

## A pilot for the night desk

A hotel could start with late arrivals on existing bookings, without changing rates or dates. Connect the request to the reservation system and the night desk. Distinguish “message received” from “room held and check-in available”. A property with an unattended desk might need a staff member to arrange entry before confirming.

Compare late-arrival calls and no-shows with similar nights before the pilot. Check each confirmed arrival against the desk record. A guest who reaches a locked door after receiving confirmation is a failure even if call volumes fall.

## What Poppy Lab demonstrates

[Changing a trip](how-it-works/changing-a-trip.md) follows Iris and the fictional Northwind Air through a two-flight booking. The traveller upgrades one flight and adds a bag to the other. Northwind sets the terms and carries out each approved change. The hotel and car service above illustrate what independent providers could build.

## Go deeper

- [Opening your services to personal agents](for-businesses.md): how an existing booking system can serve a customer’s agent.
- [Build a Company](build-a-company.md): implementation milestones and validation.
- [Where Poppy fits in a bank](banking.md): another task with separate permissions at two companies.
- [Where Poppy fits in retail](retail.md): comparing offers across stores without placing an order.
