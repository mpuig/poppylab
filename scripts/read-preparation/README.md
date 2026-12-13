# Read-only routing context preparation experiment

Run from the repository root with Node 22.18 or newer:

```sh
node scripts/read-preparation/run.mjs --run
node --test scripts/read-preparation/experiment.test.mjs
```

The experiment is opt-in and entirely offline. It compares two schedules for
assembling the same fallback routing context: **on demand** after the primary
classifier defers, or **speculatively** while the simulated classifier is
pending. A deferral reuses the prepared context; a single-company decision,
catalog offer, no-company result, or abort discards it. Each trial builds at
most one context from at most 16 synthetic entries with capped text and lists.
An abort cannot interrupt the bounded synchronous serialization once it starts,
but no prepared context is returned after cancellation.

The fixtures cover connected and catalog companies, Spanish and English
follow-ups, ambiguous requests, a cross-company refund inquiry, and an
interrupted turn. The script checks that both schedules give identical results
and reports preparation p50 and elapsed p50/p95 by scenario over 20 paired
trials. Only local timers simulate classifier latency and cancellation. The
scenarios and outcomes are hand-scripted, catalog data is fictional, and the
context is a stand-in, not the exact production fallback prompt. Timer jitter
can exceed the preparation cost. These are not measurements of provider
quality, real deferral rates, or end-to-end latency.

## Production boundary

Production still uses System One by default when `TYPESAFE_API_KEY` is set.
`jevRouteCompany` accepts an injected `SemanticClassifier` for the same bounded
routing decision; provider failures, timeouts, and unusable results defer to the
existing routing path. Scores use a common range, but replacing providers does
not establish equivalent calibration for the existing thresholds. No provider
is enabled or selected by this experiment.

Production does **not** prepare fallback context speculatively. The already
available local metadata is cheap to format, and the fallback prompt is needed
only after deferral. A local run put the median preparation around 0.006–0.013
ms by scenario, too small to claim a reliable elapsed-time improvement over
timer jitter; discarded work would still cost CPU. Neither the experiment nor
the production change prefetches company or account data, invokes any tools,
starts discovery or sign-in, or executes or approves actions. Routing confidence
is not authorization.
