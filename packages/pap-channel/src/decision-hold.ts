/** Channels scope their own maps to the authenticated session and exact
 * revision. This is evidence for withholding actions, never authority. */
export type DecisionHold<State extends string, Recovery extends object> = {
  unconfirmed?: Recovery & { state?: State | undefined; retryAt: number };
  cooldown?: { until: number; message: string };
};

export function activeCooldown(
  hold: { cooldown?: { until: number; message: string } } | undefined,
  now = Date.now(),
) {
  const limit = hold?.cooldown;
  if (limit && limit.until > now)
    return { message: limit.message, remaining: limit.until - now };
}

/** A weaker late error cannot erase success evidence or shorten a hold. */
export function holdEvidence<State extends string>(
  previous: { state?: State | undefined; retryAt: number } | undefined,
  state: State | undefined,
  retryAt = 0,
) {
  return {
    state: previous?.state === "succeeded" ? previous.state : state,
    retryAt: Math.max(previous?.retryAt ?? 0, retryAt),
  };
}
