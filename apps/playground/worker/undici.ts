/**
 * What `undici` resolves to in the Worker build (`next.config.ts` aliases it
 * here when `build-worker` sets `POPPY_WORKER_BUILD`), so the Worker doesn't
 * carry it. `pap-client` loads undici only on Node, to pin the DNS answers it
 * checked to the connection. On Workers it never does: `onWorkers()` sends
 * every request through the platform's `fetch`, which
 * `global_fetch_strictly_public` keeps off private networks.
 */
const unavailable = (): never => {
  throw new Error("undici isn't in the Worker: requests use fetch there");
};

export const fetch = unavailable;
export class Agent {
  constructor() {
    unavailable();
  }
}
