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

  it("serves public customer service FAQs with keyword search", async () => {
    const x = await setup();
    const res = await x.call("", "GET", "/api/faqs?q=meter");
    expect(res.statusCode).toBe(200);
    const body = res.json() as { faqs: Array<{ id: string }> };
    expect(body.faqs.some((f) => f.id === "digital-meter-reading")).toBe(true);
  });

  it("includes month-over-month comparison in /api/account/bills", async () => {
    const x = await setup();
    const token = (await x.sign("elena", ["account:read"])).access_token;
    const res = await x.call(token, "GET", "/api/account/bills");
    expect(res.statusCode).toBe(200);
    const body = res.json() as {
      bills: unknown[];
      comparison: Array<{ usage_point_id: string; summary: string }>;
    };
    expect(body.bills.length).toBeGreaterThan(0);
    expect(body.comparison.length).toBeGreaterThan(0);
    expect(body.comparison[0]!.summary.length).toBeGreaterThan(5);
  });

  it("submits a digital meter reading and opens a support case behind Operations v3", async () => {
    const x = await setup();
    const token = (await x.sign("elena", ["account:read", "plan:write"]))
      .access_token;

    const accMeters = (
      (await x.call(token, "GET", "/api/account/account")).json() as {
        meters: Array<{ usage_point_id: string }>;
      }
    ).meters;
    const meterId = accMeters[0]!.usage_point_id;

    // 1. Meter reading via Operations v3
    const rdgBody = {
      usage_point_id: meterId,
      reading_kwh: 12950,
      idempotency_key: "rdg_key_001",
    };
    const rdgProposal = await x.call(
      token,
      "POST",
      "/api/account/meter-readings",
      rdgBody,
    );
    expect(rdgProposal.statusCode).toBe(403);
    const rdgOp = rdgProposal.json().operation as {
      operation_id: string;
      revision: string;
    };
    const rdgDone = await x.call(
      token,
      "POST",
      "/api/account/meter-readings",
      rdgBody,
      { operation_id: rdgOp.operation_id, revision: rdgOp.revision },
    );
    expect(rdgDone.statusCode).toBe(200);
    expect(
      (rdgDone.json() as { data: { reading: { delta_kwh: number } } }).data
        .reading.delta_kwh,
    ).toBe(550);

    // 2. Support case via Operations v3 + GET /api/account/cases
    const caseBody = {
      topic: "billing_dispute",
      summary: "Last month's bill was unusually high on the home meter.",
      usage_point_id: meterId,
      idempotency_key: "case_key_001",
    };
    const caseProposal = await x.call(
      token,
      "POST",
      "/api/account/cases",
      caseBody,
    );
    expect(caseProposal.statusCode).toBe(403);
    const caseOp = caseProposal.json().operation as {
      operation_id: string;
      revision: string;
    };
    const caseDone = await x.call(
      token,
      "POST",
      "/api/account/cases",
      caseBody,
      { operation_id: caseOp.operation_id, revision: caseOp.revision },
    );
    expect(caseDone.statusCode).toBe(200);
    const created = (
      caseDone.json() as { data: { case: { id: string; priority: string } } }
    ).data.case;
    expect(created.id).toMatch(/^CASE-/);
    expect(created.priority).toBe("high");

    const listed = (
      await x.call(token, "GET", "/api/account/cases")
    ).json() as {
      cases: Array<{ id: string }>;
    };
    expect(listed.cases.map((c) => c.id)).toContain(created.id);
  });
});
