import { timingSafeEqual } from "node:crypto";
import type { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";

/** An authenticating reverse proxy strips the incoming header and sets its
 * own secret only for authorized users. Never expose the secret to the UI. */
export function serverAccess(secret: string | undefined) {
  const expected = Buffer.from(secret?.trim() ?? "");
  return (request: Request) => {
    if (expected.length < 32) return false;
    const proof = Buffer.from(request.headers.get("x-voice-access") ?? "");
    return proof.length === expected.length && timingSafeEqual(proof, expected);
  };
}

/** Per-instance load shedding, not an account quota. No caller-controlled
 * buckets; the edge must enforce the deployment-wide spending budget. */
export function protectApi(app: Hono) {
  let until = 0;
  let writes = 0;
  let sessions = 0;
  app.use("/api/*", async (c, next) => {
    const request = c.req.raw;
    const write = request.method !== "GET" && request.method !== "HEAD";
    const origin = request.headers.get("origin");
    const site = request.headers.get("sec-fetch-site");
    if (
      ((write || origin !== null) && origin !== new URL(request.url).origin) ||
      (site !== null && site !== "same-origin" && !(site === "none" && !write))
    ) {
      return c.json(
        { code: "invalid_origin", error: "Same-origin request required." },
        403,
      );
    }
    if (write) {
      const now = Date.now();
      if (now >= until) {
        until = now + 60_000;
        writes = sessions = 0;
      }
      if (
        ++writes > 180 ||
        (c.req.path === "/api/realtime/session" && ++sessions > 10)
      ) {
        c.header("Retry-After", String(Math.ceil((until - now) / 1000)));
        return c.json({ code: "rate_limited", error: "Try again later." }, 429);
      }
    }
    await next();
  });
  app.use(
    "/api/*",
    bodyLimit({
      maxSize: 256 * 1024,
      onError: (c) =>
        c.json({ code: "body_too_large", error: "Request too large." }, 413),
    }),
  );
}
