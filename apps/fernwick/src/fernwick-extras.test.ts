import { describe, expect, it } from "vitest";
import { setup } from "./test-harness.ts";

describe("Fernwick public plans, usage summary & autopay", () => {
  it("lists all rate plans publicly at /api/plans without sign-in", async () => {
    const x = await setup();
    const res = await x.call("", "GET", "/api/plans");
    expect(res.statusCode).toBe(200);
    const body = res.json() as {
      plans: Array<{ id: string; name: string }>;
    };
    expect(body.plans.length).toBeGreaterThanOrEqual(2);
  });

  it("returns plain-JSON usage summary with alternative plan comparison", async () => {
    const x = await setup();
    const token = (await x.sign("elena", ["account:read"])).access_token;
    const res = await x.call(token, "GET", "/api/account/usage");
    expect(res.statusCode).toBe(200);
    const body = res.json() as {
      meters: Array<{
        usage_point_id: string;
        last_bill_kwh?: string;
        alternative_plan?: string;
        alternative_bill_cents?: number;
      }>;
    };
    expect(body.meters.length).toBeGreaterThan(0);
    expect(body.meters[0]?.last_bill_kwh).toBeTruthy();
    expect(body.meters[0]?.alternative_plan).toBeTruthy();
  });

  it("enables simulated autopay through Operations v3 approval", async () => {
    const x = await setup();
    const token = (await x.sign("elena", ["account:read", "plan:write"]))
      .access_token;

    const proposed = await x.call(token, "POST", "/api/account/autopay", {
      enabled: true,
      alert_threshold_cents: 15000,
      idempotency_key: "autopay_test_key_1",
    });
    expect(proposed.statusCode).toBe(403);
    const op = proposed.json().operation as {
      operation_id: string;
      revision: string;
      terms: Record<string, unknown>;
    };
    expect(op.terms.autopay_enabled).toBe(true);
    expect(op.terms.alert_threshold_cents).toBe(15000);

    const approved = await x.call(
      token,
      "POST",
      "/api/account/autopay",
      {
        enabled: true,
        alert_threshold_cents: 15000,
        idempotency_key: "autopay_test_key_1",
      },
      { operation_id: op.operation_id, revision: op.revision },
    );
    expect(approved.statusCode).toBe(200);
    expect(approved.json().data.autopay.enabled).toBe(true);

    const acc = (await x.call(token, "GET", "/api/account/account")).json() as {
      autopay: { enabled: boolean; alert_threshold_cents?: number };
    };
    expect(acc.autopay.enabled).toBe(true);
    expect(acc.autopay.alert_threshold_cents).toBe(15000);
  });
});
