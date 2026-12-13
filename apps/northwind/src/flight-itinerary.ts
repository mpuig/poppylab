import type { ScheduleFlight } from "./dynamic-schedule.ts";

// A uniform fictional minimum leaves time to get between gates at a connection airport.
const MIN_CONNECTION_MS = 45 * 60_000;

type ItineraryLeg = Pick<
  ScheduleFlight,
  "origin" | "destination" | "departure" | "arrival"
>;

export function hasValidConnections(
  legs: readonly (ItineraryLeg | undefined)[],
): boolean {
  return legs.every((leg, index) => {
    if (!leg) return false;
    if (index === 0) return true;
    const previous = legs[index - 1];
    return (
      !!previous &&
      previous.destination === leg.origin &&
      Date.parse(leg.departure) - Date.parse(previous.arrival) >=
        MIN_CONNECTION_MS
    );
  });
}
