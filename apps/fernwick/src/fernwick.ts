/**
 * Fernwick Power & Light: a fully fictional PAP 1.0 electricity utility.
 * Its own API shows the account, meters, rate plans and bills, and
 * proposes one change, a rate plan switch, behind Operations v3 approval.
 * The same data is served read-only as ESPI-shaped Atom XML through the
 * `poppylab.dev/espi` extension (`espi.ts`). No electricity is supplied or
 * billed and no real utility data exists.
 */
import { createHash } from "node:crypto";
import type { Context, Hono } from "hono";
import {
  approvalRequiredResponse,
  GRANT_MS,
  MCP_PATH,
  logoUri,
  mcpToolRowsHtml,
  TOKEN_MS,
  type CompanyDefinition,
  type CompanyMountContext,
} from "@poppy-lab/pap-company";
import { logo } from "./logo.ts";
import {
  addressLine,
  EXPORT_CREDIT_PER_WH,
  energyPersona,
  ESPI_SHAPED,
  FICTION_NOTICE,
  planIds,
  plans,
  type PlanId,
} from "./data.ts";
import { billsFor, type Bill } from "./billing.ts";
import { searchFaqs } from "./faqs.ts";
import { isoDay, nextMonthStart, nowSeconds } from "./time.ts";
import {
  customerStore,
  planStatus,
  withinGrant,
  type SupportCaseTopic,
  type Meter,
  type State,
} from "./state.ts";
import { cannotSwitch, estimate, switchAction } from "./plans.ts";
import { howItWorksPage, type AgentGuide } from "./how-it-works.ts";
import { ESPI, ESPI_BASE, mountEspi } from "./espi.ts";
import {
  espiScopes,
  isEspiScope,
  meterScopes,
  scopeDescriptions,
  scopes,
  type FernwickScope,
} from "./scopes.ts";
import { fernwickAgent } from "./agent.ts";
import { skills } from "./skills.ts";
import { browserSignInHint, browserSignInScope } from "@poppy-lab/pap-core";
import { mountPortal } from "./portal.ts";
import {
  consentExpiredPage,
  consentPage,
  fontSources,
  forAgentsPage,
  homePage,
  pageHeaders,
} from "./site.ts";

export { customers, energyPersona } from "./data.ts";
export { scopes, espiScopes, type FernwickScope } from "./scopes.ts";
export { ESPI, ESPI_BASE } from "./espi.ts";

const object = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);
const idempotencyKey = (value: unknown) =>
  typeof value === "string" && /^[A-Za-z0-9_-]{8,80}$/.test(value)
    ? value
    : undefined;
const generatedId = (prefix: string, key: string) =>
  `${prefix}_${createHash("sha256").update(key).digest("base64url").slice(0, 14)}`;
const cents = (amount: number) => Math.round(amount / 1000);
const kwhText = (wh: number) => (wh / 1000).toFixed(1);

export const meterView = (meter: Meter, now: number) => {
  const status = planStatus(meter, now);
  return {
    usage_point_id: meter.seed.id,
    label: meter.seed.label,
    plan: status.current,
    plan_name: plans[status.current].name,
    ...(status.scheduled
      ? {
          scheduled_change: {
            plan: status.scheduled.plan,
            plan_name: plans[status.scheduled.plan].name,
            effective_date: status.scheduled.effective_date,
          },
        }
      : {}),
    service_charge_cents: cents(meter.seed.serviceCharge),
    readings: meter.seed.readings.map((reading) => ({
      id: reading.id,
      flow: reading.flowDirection === 1 ? "delivered" : "sent_to_grid",
    })),
  };
};
/** A bill is due 20 days after it closes: on the 21st of that month. */
const DUE_AFTER = 20 * 24 * 3600;
/**
 * What a payment of a bill quotes, at any bank: the account number and the
 * month the bill covers ("FPL-2041-7731-202610"). The bills of one month
 * share it, so one payment can cover every meter's bill of that month.
 */
export const paymentReference = (accountNumber: string, bill: Bill) =>
  `${accountNumber}-${bill.id.replace("-", "")}`;
export const billView = (meter: Meter, bill: Bill, accountNumber: string) => ({
  id: bill.id,
  usage_point_id: meter.seed.id,
  meter: meter.seed.label,
  period_start: new Date(bill.start * 1000).toISOString().slice(0, 10),
  period_end: new Date(bill.end * 1000).toISOString().slice(0, 10),
  due_date: new Date((bill.end + DUE_AFTER) * 1000).toISOString().slice(0, 10),
  payment_reference: paymentReference(accountNumber, bill),
  plan: bill.plan,
  delivered_kwh: kwhText(bill.deliveredWh),
  ...(bill.receivedWh ? { sent_to_grid_kwh: kwhText(bill.receivedWh) } : {}),
  total_cents: cents(bill.total),
  lines: bill.lines.map((item) => ({
    note: item.note,
    amount_cents: cents(item.amount + item.rounding),
    ...(item.wh !== undefined ? { kwh: kwhText(item.wh) } : {}),
  })),
});
/** The plans as the own API and the website describe them. */
export const planCatalogue = () =>
  planIds.map((id) => ({
    id,
    name: plans[id].name,
    bands: plans[id].bands.map((band) => ({
      name: band.name,
      from_hour: band.from,
      to_hour: band.to,
      // Hundred-thousandths of USD per Wh are US cents per kWh.
      cents_per_kwh: band.perWh,
    })),
  }));

const response = (description: string) => ({ description });
const auth = (required: FernwickScope[]) => ({
  "x-poppy-scopes": required,
  security: [{ dpop: required }],
});
export const accountPaths: Record<string, unknown> = {
  "/api/plans": {
    get: {
      operationId: "list_plans",
      summary:
        "List all fictional Fernwick Power & Light electricity rate plans (flat and time-of-use), their prices in US cents per kWh by local hour, and solar export credit. Public; no sign-in needed.",
      "x-poppy-scopes": [],
      responses: { "200": response("Electricity rate plans") },
    },
  },
  "/api/faqs": {
    get: {
      operationId: "list_faqs",
      summary:
        "Search Fernwick Power & Light customer service FAQs: kWh definitions, how to read a digital meter, why bills vary, rate plans, moving service, autopay, and outage safety guidance. Public; no sign-in needed.",
      "x-poppy-scopes": [],
      parameters: [
        {
          name: "q",
          in: "query",
          required: false,
          schema: { type: "string", maxLength: 120 },
          description:
            "Optional search keyword or question (e.g. 'meter', 'high bill', 'kwh').",
        },
      ],
      responses: { "200": response("Customer service FAQs") },
    },
  },
  "/api/account/account": {
    get: {
      operationId: "account",
      summary:
        "The fictional customer's service address, autopay setting, and the meters shared with this grant, each with its rate plan (flat or time-of-use), any plan change scheduled for the next bill cycle, and the plans' prices by local hour (Pacific time). Read this before proposing a plan change.",
      ...auth(["account:read"]),
      responses: { "200": response("Account, meters and plans") },
    },
  },
  "/api/account/usage": {
    get: {
      operationId: "usage_summary",
      summary:
        "Plain-JSON energy usage summary for each shared meter: last closed month's kWh delivered, solar sent to grid, billed total in cents, and an estimated comparison against the other rate plan (flat vs time-of-use).",
      ...auth(["account:read"]),
      responses: { "200": response("Usage summary and plan comparison") },
    },
  },
  "/api/account/bills": {
    get: {
      operationId: "bills",
      summary:
        "Closed monthly bills of the shared meters, newest first: period (UTC, closing on the 1st), plan, kWh delivered and sent to the grid, line items and total in whole US cents, the due date (the 21st) and the payment reference to quote when paying at a bank (the account number and the month: one month's bills share it, so one payment can cover them). Computed from the hourly readings.",
      ...auth(["account:read"]),
      responses: { "200": response("Bills") },
    },
  },
  "/api/account/plan": {
    post: {
      operationId: "change_plan",
      summary:
        "Propose switching one shared meter between the flat and time-of-use plans. The exact terms name the meter, both plans, the effective date (the first day of the next bill cycle) and the estimated monthly difference from the last closed bill. Requires Operations v3 approval and a stable idempotency key; performed once, and nothing changes before the effective date.",
      ...auth(["account:read", "plan:write"]),
      "x-poppy-proposal": true,
      requestBody: {
        required: true,
        content: {
          "application/json": {
            schema: {
              type: "object",
              required: ["usage_point_id", "plan", "idempotency_key"],
              properties: {
                usage_point_id: { type: "string", maxLength: 40 },
                plan: { type: "string", enum: [...planIds] },
                idempotency_key: {
                  type: "string",
                  minLength: 8,
                  maxLength: 80,
                  pattern: "^[A-Za-z0-9_-]+$",
                  description:
                    "A caller-generated stable key for this intended change. Reusing it with a different request returns idempotency_conflict; replaying the same approved request returns the first result.",
                },
              },
              additionalProperties: false,
            },
          },
        },
      },
      responses: {
        "200": response("Scheduled once after exact Operations v3 approval"),
        "400": response("Invalid request body"),
        // What the terms' fields are called, for an agent to label them.
        "403": approvalRequiredResponse(
          "approval_required with exact terms, or insufficient_scope/extension_required",
          {
            usage_point_id: "Meter ID",
            effective_date: "Starts on",
            estimate_basis_month: "Estimate from the bill for",
            estimate_basis_kwh: "Energy used that month (kWh)",
            billed_cents: "That bill",
            on_new_plan_cents: "That bill on the new plan",
          },
        ),
        "404": response("meter_not_found: not a meter of this grant"),
        "409": response(
          "plan_unchanged, change_already_scheduled, or idempotency_conflict",
        ),
      },
    },
  },
  "/api/account/autopay": {
    post: {
      operationId: "set_autopay",
      summary:
        "Propose enabling or disabling simulated automatic bill payment and an optional monthly bill alert threshold in US cents. Requires Operations v3 approval.",
      ...auth(["account:read", "plan:write"]),
      "x-poppy-proposal": true,
      requestBody: {
        required: true,
        content: {
          "application/json": {
            schema: {
              type: "object",
              required: ["enabled", "idempotency_key"],
              properties: {
                enabled: { type: "boolean" },
                alert_threshold_cents: {
                  type: "integer",
                  minimum: 1000,
                  maximum: 500000,
                  description:
                    "Optional monthly bill alert threshold in US cents (e.g. 15000 for $150.00).",
                },
                idempotency_key: {
                  type: "string",
                  minLength: 8,
                  maxLength: 80,
                  pattern: "^[A-Za-z0-9_-]+$",
                },
              },
              additionalProperties: false,
            },
          },
        },
      },
      responses: {
        "200": response("Autopay setting updated after approval"),
        "400": response("Invalid request body"),
        "403": approvalRequiredResponse("approval_required with exact terms", {
          autopay_enabled: "Autopay",
          previous_enabled: "Previously",
          alert_threshold_cents: "Monthly alert threshold",
          payment: "Billing",
        }),
      },
    },
  },
  "/api/account/meter-readings": {
    post: {
      operationId: "submit_meter_reading",
      summary:
        "Submit a self-reported digital meter reading (whole kWh) for one shared meter. Validates against the previous baseline reading and requires Operations v3 approval with exact usage terms.",
      ...auth(["account:read", "plan:write"]),
      "x-poppy-proposal": true,
      requestBody: {
        required: true,
        content: {
          "application/json": {
            schema: {
              type: "object",
              required: ["usage_point_id", "reading_kwh", "idempotency_key"],
              properties: {
                usage_point_id: { type: "string", maxLength: 40 },
                reading_kwh: {
                  type: "integer",
                  minimum: 1,
                  maximum: 999999,
                  description: "Whole-number kWh shown on the digital meter.",
                },
                idempotency_key: {
                  type: "string",
                  minLength: 8,
                  maxLength: 80,
                  pattern: "^[A-Za-z0-9_-]+$",
                },
              },
              additionalProperties: false,
            },
          },
        },
      },
      responses: {
        "200": response("Meter reading recorded after approval"),
        "400": response("Invalid meter reading"),
        "403": approvalRequiredResponse("approval_required with exact terms", {
          meter: "Meter",
          previous_kwh: "Previous reading (kWh)",
          reading_kwh: "New reading (kWh)",
          delta_kwh: "Usage since last reading (kWh)",
        }),
      },
    },
  },
  "/api/account/cases": {
    get: {
      operationId: "list_cases",
      summary:
        "List the customer's open and past Fernwick Power & Light customer service support cases and their status.",
      ...auth(["account:read"]),
      responses: { "200": response("Support cases") },
    },
    post: {
      operationId: "open_case",
      summary:
        "Open a customer service support case (billing dispute, meter check, service transfer, payment plan, or general inquiry). Requires Operations v3 approval with exact case terms and returns a case reference number.",
      ...auth(["account:read", "plan:write"]),
      "x-poppy-proposal": true,
      requestBody: {
        required: true,
        content: {
          "application/json": {
            schema: {
              type: "object",
              required: ["topic", "summary", "idempotency_key"],
              properties: {
                topic: {
                  type: "string",
                  enum: [
                    "billing_dispute",
                    "meter_check",
                    "service_transfer",
                    "payment_plan",
                    "general",
                  ],
                },
                summary: {
                  type: "string",
                  minLength: 5,
                  maxLength: 300,
                  description: "Brief description of the customer's issue.",
                },
                usage_point_id: { type: "string", maxLength: 40 },
                bill_period: { type: "string", maxLength: 20 },
                idempotency_key: {
                  type: "string",
                  minLength: 8,
                  maxLength: 80,
                  pattern: "^[A-Za-z0-9_-]+$",
                },
              },
              additionalProperties: false,
            },
          },
        },
      },
      responses: {
        "200": response("Support case opened after approval"),
        "400": response("Invalid support case request"),
        "403": approvalRequiredResponse("approval_required with exact terms", {
          topic: "Topic",
          priority: "Priority",
          summary: "Summary",
          estimated_response: "Estimated response",
        }),
      },
    },
  },
};

const routeScopes = ({
  path,
  method,
}: {
  path: string;
  method: string;
}): string[] => {
  const isGet = method === "GET" || method === "HEAD";
  if (path.startsWith(ESPI_BASE)) {
    const rest = path.slice(ESPI_BASE.length);
    // Read or ended with any token of its grant, which the route checks.
    if (
      (isGet && /^\/Authorization(?:\/[^/]+)?$/.test(rest)) ||
      (method === "DELETE" && /^\/Authorization\/[^/]+$/.test(rest))
    )
      return [];
    if (isGet) {
      if (
        /^\/Batch\/RetailCustomer\/[^/]+$/.test(rest) ||
        /^\/RetailCustomer\/[^/]+\/(Customer|ServiceLocation)$/.test(rest)
      )
        return ["espi:customer"];
      if (
        /^\/Subscription\/[^/]+\/UsagePoint\/[^/]+\/UsageSummary(?:\/[^/]+)?$/.test(
          rest,
        )
      )
        return ["espi:summary"];
      // espi:usage or espi:summary, which the route checks (`espi.ts`).
      if (
        /^\/Subscription\/[^/]+\/UsagePoint(?:\/[^/]+)?$/.test(rest) ||
        /^\/LocalTimeParameters(?:\/[^/]+)?$/.test(rest)
      )
        return [];
      if (
        /^\/Batch\/Subscription\/[^/]+$/.test(rest) ||
        /^\/Subscription\/[^/]+\/UsagePoint\/[^/]+\/MeterReading(?:\/[^/]+(?:\/IntervalBlock(?:\/[^/]+)?)?)?$/.test(
          rest,
        ) ||
        /^\/ReadingType(?:\/[^/]+)?$/.test(rest)
      )
        return ["espi:usage"];
      return [...espiScopes];
    }
    return [...espiScopes, "plan:write"];
  }
  if (
    isGet &&
    (path === "/api/account/account" ||
      path === "/api/account/bills" ||
      path === "/api/account/usage" ||
      path === "/api/account/cases")
  )
    return ["account:read"];
  // Fail closed: plan changes and any unmatched account route need write scope.
  return ["account:read", "plan:write"];
};

function mount(app: Hono, ctx: CompanyMountContext<State>) {
  const customerFor = customerStore(ctx.state);
  /** The request's customer and the meters its grant reaches. */
  const reachOf = (c: Context) => {
    const customer = customerFor(ctx.sessionFor(c).account ?? "elena");
    return {
      customer,
      meters: withinGrant(customer, ctx.grantFor(c)?.resources),
    };
  };
  /**
   * As at Harborline: the gateway's operation for a key reserves it while
   * it can be approved, so a different request under it is refused.
   */
  const reservedForAnother = (
    account: string,
    action: string,
    request: Record<string, unknown>,
  ) =>
    Object.values(ctx.operations()).some(
      (record) =>
        record.account === account &&
        record.key === action &&
        record.revisions.some(
          (revision) =>
            Date.parse(revision.expires_at) > Date.now() &&
            Object.entries(request).some(
              ([name, value]) => revision.terms[name] !== value,
            ),
        ),
    );

  mountPortal(app, ctx, { customerFor });
  ctx.converse(fernwickAgent({ customerFor }));
  mountEspi(app, ctx, { customerFor });

  app.get("/api/plans", (c) =>
    c.json({
      plans: planCatalogue(),
      export_credit_cents_per_kwh: EXPORT_CREDIT_PER_WH,
      local_time: "Pacific time (UTC−8, UTC−7 with daylight saving)",
      currency: "USD",
      note: FICTION_NOTICE,
    }),
  );

  app.get("/api/faqs", (c) => {
    const q = c.req.query("q")?.trim();
    return c.json({
      faqs: searchFaqs(q),
      ...(q ? { query: q } : {}),
      note: FICTION_NOTICE,
    });
  });

  app.get("/api/account/account", (c) => {
    const { customer, meters } = reachOf(c);
    const now = nowSeconds();
    return c.json({
      customer: {
        id: customer.seed.id,
        name: customer.seed.name,
        account_number: customer.seed.accountNumber,
      },
      autopay: customer.customer.autopay ?? { enabled: false },
      service_address: {
        line: addressLine(customer.seed.address),
        ...customer.seed.address,
      },
      meters: meters.map((meter) => meterView(meter, now)),
      plans: planCatalogue(),
      export_credit_cents_per_kwh: EXPORT_CREDIT_PER_WH,
      local_time: "Pacific time (UTC−8, UTC−7 with daylight saving)",
      currency: "USD",
      note: FICTION_NOTICE,
    });
  });

  app.get("/api/account/usage", (c) => {
    const { meters } = reachOf(c);
    const now = nowSeconds();
    const summary = meters.map((meter) => {
      const status = planStatus(meter, now);
      const bills = billsFor(meter.seed, meter.history, now);
      const latest = bills.at(-1);
      const otherPlan = planIds.find((id) => id !== status.current);
      const comparison =
        latest && otherPlan ? estimate(meter, otherPlan, now) : undefined;
      return {
        usage_point_id: meter.seed.id,
        label: meter.seed.label,
        current_plan: status.current,
        current_plan_name: plans[status.current].name,
        ...(latest
          ? {
              last_bill_month: latest.id,
              last_bill_kwh: kwhText(latest.deliveredWh),
              ...(latest.receivedWh
                ? { sent_to_grid_kwh: kwhText(latest.receivedWh) }
                : {}),
              last_bill_total_cents: cents(latest.total),
              currency: "USD",
              ...(comparison && otherPlan
                ? {
                    alternative_plan: otherPlan,
                    alternative_plan_name: plans[otherPlan].name,
                    alternative_bill_cents: cents(
                      comparison.basis.total + comparison.difference,
                    ),
                    estimated_monthly_savings_cents: cents(
                      -comparison.difference,
                    ),
                  }
                : {}),
            }
          : {}),
      };
    });
    return c.json({ meters: summary, note: FICTION_NOTICE });
  });

  app.post("/api/account/autopay", async (c) => {
    const { customer } = reachOf(c);
    let raw: unknown;
    try {
      raw = await c.req.json();
    } catch {
      return c.json({ error: "invalid_json" }, 400);
    }
    if (!object(raw)) return c.json({ error: "invalid_body" }, 400);
    const enabled = raw.enabled;
    const key = idempotencyKey(raw.idempotency_key);
    const threshold = raw.alert_threshold_cents;
    if (typeof enabled !== "boolean" || !key) {
      return c.json({ error: "enabled_and_idempotency_key_required" }, 400);
    }
    if (
      threshold !== undefined &&
      (typeof threshold !== "number" ||
        !Number.isInteger(threshold) ||
        threshold < 1000 ||
        threshold > 500000)
    ) {
      return c.json({ error: "invalid_alert_threshold_cents" }, 400);
    }

    const previous = customer.customer.autopay?.enabled ?? false;
    const actionKey = `autopay:${customer.seed.id}:${key}`;
    const terms = {
      autopay_enabled: enabled,
      previous_enabled: previous,
      ...(threshold !== undefined ? { alert_threshold_cents: threshold } : {}),
      currency: "USD",
      payment: "Simulated autopay preference; no real billing",
    };

    return ctx.gate(c, {
      key: actionKey,
      terms,
      summary: `${enabled ? "Enable" : "Disable"} simulated autopay on Fernwick account ${customer.seed.accountNumber}${threshold !== undefined ? ` with a $${(threshold / 100).toFixed(2)} monthly alert threshold` : ""}. ${FICTION_NOTICE}`,
      perform: () => {
        const updated = {
          enabled,
          ...(threshold !== undefined
            ? { alert_threshold_cents: threshold }
            : {}),
          updated_at: new Date().toISOString(),
        };
        customer.customer.autopay = updated;
        return {
          summary: `Simulated autopay ${enabled ? "enabled" : "disabled"} on ${customer.seed.accountNumber}. ${FICTION_NOTICE}`,
          data: { autopay: updated, note: FICTION_NOTICE },
        };
      },
    });
  });
  app.get("/api/account/bills", (c) => {
    const { customer, meters } = reachOf(c);
    const now = nowSeconds();
    const bills = meters
      .flatMap((meter) =>
        billsFor(meter.seed, meter.history, now).map((bill) =>
          billView(meter, bill, customer.seed.accountNumber),
        ),
      )
      .sort(
        (a, b) =>
          b.period_start.localeCompare(a.period_start) ||
          a.usage_point_id.localeCompare(b.usage_point_id),
      );
    const comparison = meters.flatMap((meter) => {
      const mBills = billsFor(meter.seed, meter.history, now);
      const latest = mBills[0];
      const previous = mBills[1];
      if (!latest || !previous) return [];
      const latestCents = cents(latest.total);
      const prevCents = cents(previous.total);
      const deltaCents = latestCents - prevCents;
      const latestKwh = Math.round(latest.deliveredWh / 1000);
      const prevKwh = Math.round(previous.deliveredWh / 1000);
      const deltaKwh = latestKwh - prevKwh;
      return [
        {
          usage_point_id: meter.seed.id,
          meter_name: meter.seed.label,
          latest_period: isoDay(latest.start).slice(0, 7),
          previous_period: isoDay(previous.start).slice(0, 7),
          latest_total_cents: latestCents,
          previous_total_cents: prevCents,
          delta_cents: deltaCents,
          latest_kwh: latestKwh,
          previous_kwh: prevKwh,
          delta_kwh: deltaKwh,
          summary:
            deltaCents === 0
              ? `Same total as ${isoDay(previous.start).slice(0, 7)}.`
              : deltaCents > 0
                ? `$${(deltaCents / 100).toFixed(2)} higher than ${isoDay(previous.start).slice(0, 7)} (${deltaKwh >= 0 ? "+" : ""}${deltaKwh} kWh).`
                : `$${(Math.abs(deltaCents) / 100).toFixed(2)} lower than ${isoDay(previous.start).slice(0, 7)} (${deltaKwh} kWh).`,
        },
      ];
    });
    return c.json({
      bills,
      comparison,
      currency: "USD",
      note: FICTION_NOTICE,
    });
  });

  app.post("/api/account/meter-readings", async (c) => {
    const { customer, meters } = reachOf(c);
    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      body = undefined;
    }
    if (
      !object(body) ||
      Object.keys(body).some(
        (k) =>
          !["usage_point_id", "reading_kwh", "idempotency_key"].includes(k),
      )
    )
      return c.json({ error: "invalid_meter_reading" }, 400);
    const key = idempotencyKey(body.idempotency_key);
    const readingKwh =
      typeof body.reading_kwh === "number" &&
      Number.isFinite(body.reading_kwh) &&
      body.reading_kwh >= 1 &&
      body.reading_kwh <= 999999
        ? Math.round(body.reading_kwh)
        : undefined;
    if (
      !key ||
      readingKwh === undefined ||
      typeof body.usage_point_id !== "string"
    )
      return c.json({ error: "invalid_meter_reading" }, 400);
    const meter = meters.find((m) => m.seed.id === body.usage_point_id);
    if (!meter) return c.json({ error: "meter_not_found" }, 404);

    const history = (customer.customer.meterReadings ?? []).filter(
      (r) => r.usage_point_id === meter.seed.id,
    );
    const previousKwh =
      history.length > 0
        ? history[history.length - 1]!.reading_kwh
        : Math.min(12400, Math.max(0, readingKwh - 420));
    if (history.length > 0 && readingKwh < previousKwh) {
      return c.json(
        {
          error: "reading_below_previous",
          message: `New reading (${readingKwh} kWh) cannot be lower than the previous reading (${previousKwh} kWh).`,
          previous_kwh: previousKwh,
        },
        400,
      );
    }
    const deltaKwh = readingKwh - previousKwh;
    const id = generatedId("rdg_FPL", `${customer.seed.id}:${key}`);
    const existing = (customer.customer.meterReadings ?? []).find(
      (r) => r.id === id,
    );
    if (existing) {
      return existing.usage_point_id === meter.seed.id &&
        existing.reading_kwh === readingKwh
        ? c.json({
            summary: `Meter reading ${readingKwh} kWh recorded for ${meter.seed.label}. ${FICTION_NOTICE}`,
            data: { reading: existing, note: FICTION_NOTICE },
          })
        : c.json({ error: "idempotency_conflict" }, 409);
    }

    return ctx.gate(c, {
      key: `reading:${key}`,
      summary: `Record meter reading of ${readingKwh} kWh for ${meter.seed.label} (+${deltaKwh} kWh since previous ${previousKwh} kWh)`,
      terms: {
        meter: `${meter.seed.label} (${meter.seed.id})`,
        previous_kwh: previousKwh,
        reading_kwh: readingKwh,
        delta_kwh: deltaKwh,
        idempotency_key: key,
      },
      perform: () => {
        const record = {
          id,
          usage_point_id: meter.seed.id,
          previous_kwh: previousKwh,
          reading_kwh: readingKwh,
          delta_kwh: deltaKwh,
          submitted_at: new Date().toISOString(),
        };
        (customer.customer.meterReadings ??= []).push(record);
        return {
          summary: `Meter reading ${readingKwh} kWh recorded for ${meter.seed.label} (+${deltaKwh} kWh). ${FICTION_NOTICE}`,
          data: { reading: record, note: FICTION_NOTICE },
        };
      },
    });
  });

  app.get("/api/account/cases", (c) => {
    const { customer } = reachOf(c);
    return c.json({
      cases: [...(customer.customer.cases ?? [])].reverse(),
      note: FICTION_NOTICE,
    });
  });

  app.post("/api/account/cases", async (c) => {
    const { customer, meters } = reachOf(c);
    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      body = undefined;
    }
    const allowedTopics: readonly SupportCaseTopic[] = [
      "billing_dispute",
      "meter_check",
      "service_transfer",
      "payment_plan",
      "general",
    ];
    if (
      !object(body) ||
      Object.keys(body).some(
        (k) =>
          ![
            "topic",
            "summary",
            "usage_point_id",
            "bill_period",
            "idempotency_key",
          ].includes(k),
      )
    )
      return c.json({ error: "invalid_case" }, 400);
    const topic = allowedTopics.find((t) => t === body.topic);
    const summary = typeof body.summary === "string" ? body.summary.trim() : "";
    const key = idempotencyKey(body.idempotency_key);
    if (!topic || summary.length < 5 || summary.length > 300 || !key)
      return c.json({ error: "invalid_case" }, 400);

    const meterId =
      typeof body.usage_point_id === "string" && body.usage_point_id.trim()
        ? body.usage_point_id.trim()
        : undefined;
    if (meterId && !meters.some((m) => m.seed.id === meterId))
      return c.json({ error: "meter_not_found" }, 404);
    const billPeriod =
      typeof body.bill_period === "string" && body.bill_period.trim()
        ? body.bill_period.trim().slice(0, 20)
        : undefined;

    const priority: "normal" | "high" =
      topic === "billing_dispute" || topic === "payment_plan"
        ? "high"
        : "normal";
    const estimatedResponse =
      priority === "high" ? "Within 4 business hours" : "Within 1 business day";
    const id = `CASE-${createHash("sha256").update(`${customer.seed.id}:${key}`).digest("hex").slice(0, 6).toUpperCase()}`;
    const existing = (customer.customer.cases ?? []).find((cs) => cs.id === id);
    if (existing) {
      return existing.topic === topic && existing.summary === summary
        ? c.json({
            summary: `Support case ${existing.id} is already open (${existing.topic}). ${FICTION_NOTICE}`,
            data: { case: existing, note: FICTION_NOTICE },
          })
        : c.json({ error: "idempotency_conflict" }, 409);
    }

    return ctx.gate(c, {
      key: `case:${key}`,
      summary: `Open ${priority}-priority ${topic.replace("_", " ")} support case: "${summary}"`,
      terms: {
        topic,
        priority,
        summary,
        estimated_response: estimatedResponse,
        ...(meterId ? { usage_point_id: meterId } : {}),
        ...(billPeriod ? { bill_period: billPeriod } : {}),
        idempotency_key: key,
      },
      perform: () => {
        const created = {
          id,
          topic,
          summary,
          status: "open" as const,
          priority,
          ...(meterId ? { usage_point_id: meterId } : {}),
          ...(billPeriod ? { bill_period: billPeriod } : {}),
          estimated_response: estimatedResponse,
          created_at: new Date().toISOString(),
        };
        (customer.customer.cases ??= []).push(created);
        return {
          summary: `Support case ${id} opened (${priority} priority, ${estimatedResponse}). ${FICTION_NOTICE}`,
          data: { case: created, note: FICTION_NOTICE },
        };
      },
    });
  });

  app.post("/api/account/plan", async (c) => {
    const { customer, meters } = reachOf(c);
    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      body = undefined;
    }
    if (
      !object(body) ||
      Object.keys(body).some(
        (key) => !["usage_point_id", "plan", "idempotency_key"].includes(key),
      )
    )
      return c.json({ error: "invalid_plan_change" }, 400);
    const to = planIds.find((id) => id === body.plan),
      key = idempotencyKey(body.idempotency_key);
    if (!to || !key || typeof body.usage_point_id !== "string")
      return c.json({ error: "invalid_plan_change" }, 400);
    // A meter outside the grant is answered as one that doesn't exist.
    const meter = meters.find((item) => item.seed.id === body.usage_point_id);
    if (!meter) return c.json({ error: "meter_not_found" }, 404);
    const now = nowSeconds();
    const account = customer.seed.id;
    const id = generatedId("chg_FPL", `${account}:${key}`);
    const request = { usage_point_id: meter.seed.id, to_plan: to as PlanId };
    const action = switchAction({
      customer,
      meter,
      to,
      key: `plan:${key}`,
      id,
      now,
      extraTerms: { idempotency_key: key },
    });
    // A key that has switched a plan is answered by its change, with no
    // new approval: the same request gets the first result again.
    const made = customer.customer.changes.find((change) => change.id === id);
    if (made)
      return made.usage_point_id === request.usage_point_id &&
        made.to_plan === request.to_plan
        ? c.json(action.result(made))
        : c.json({ error: "idempotency_conflict" }, 409);
    const refused = cannotSwitch(meter, to, now);
    if (refused) return c.json({ error: refused }, 409);
    if (reservedForAnother(account, `plan:${key}`, request))
      return c.json({ error: "idempotency_conflict" }, 409);
    return ctx.gate(c, action);
  });
}

export const fernwick = {
  name: "Fernwick Power & Light",
  readScope: "account:read",
  writeScope: "plan:write",
  scopes: [...scopes],
  requiredScopes: routeScopes,
  // §7: Fernwick's own account API and the ESPI-shaped one.
  accountPrefixes: ["/api/account", ESPI_BASE],
  // §3.3: the ESPI-shaped routes only for requests that declare it.
  requiredExtension: ({ path }) =>
    path.startsWith("/espi/") ? ESPI : undefined,
  // The meters the User shares, of the chosen persona only, asked whenever
  // the sign-in requests a scope that reads or changes one. They limit the
  // whole grant: both APIs and the Company Agent (`withinGrant`). Sharing
  // no meter shares nothing, so it's turned down rather than granted empty.
  selectResources: ({ persona, body, scopes: granted }) => {
    if (!granted.some((scope) => meterScopes.includes(scope))) return undefined;
    const chosen = (energyPersona(persona)?.meters ?? [])
      .filter((meter) => body[`espi_meter_${meter.id}`] === "yes")
      .map((meter) => meter.id);
    return chosen.length
      ? chosen
      : {
          refuse:
            "Choose at least one meter to share, or go back and don't allow access.",
        };
  },
  // ESPI's token response fields: the subscription and its Authorization.
  tokenFields: (grant, origin) =>
    grant.scopes.some(isEspiScope)
      ? {
          resourceURI: `${origin}${ESPI_BASE}/Batch/Subscription/${grant.id}`,
          authorizationURI: `${origin}${ESPI_BASE}/Authorization/${grant.id}`,
        }
      : {},
  // offline_access is what keeps the grant refreshable: without it, the
  // grant ends with its first access token, after an hour; with it, it
  // lasts 7 days.
  grantLifetime: (granted) =>
    granted.includes("offline_access") ? GRANT_MS : TOKEN_MS,
  selectScopes: ({ requested, body }) =>
    requested.filter((scope) => {
      if (scope === "offline_access") return body.allow_offline === "yes";
      if (scope === "plan:write") return body.allow_plan_write === "yes";
      return true;
    }),
  consent: consentPage,
  consentExpired: consentExpiredPage,
  // The consent page loads the same faces: without this its policy blocks them.
  fontSources,
  persona: energyPersona,
  defaultAccount: "elena",
  paths: accountPaths,
  mount,
  agent: {
    name: "Fernwick's automated account guide",
    handoff: {
      // §8.9: nobody takes the handoff, and the Company Agent says why and
      // what the person can do now.
      text: "No one is available to join: Fernwick Power & Light is a fictional company in a demo, with no customer service staff. You can keep talking to Fernwick's automated account guide here, or leave this direct conversation and go back to your agent.",
      data: { handoff: "unavailable", fictional_company: true },
    },
  },
  logo,
  discovery: (origin, domain) => ({
    protocol_version: "1.0",
    organization: {
      name: "Fernwick Power & Light",
      domain,
      logo_uri: logoUri(origin),
    },
    auth: {
      issuer: origin,
      scopes: { ...scopeDescriptions, ...browserSignInScope("Fernwick") },
      scope_hints: {
        ...Object.fromEntries(
          scopes.map((scope) => [
            scope,
            {
              changes: scope === "plan:write" ? "reversible" : "none",
              personal_data: scope !== "offline_access",
            },
          ]),
        ),
        ...browserSignInHint,
      },
    },
    // The ESPI-shaped API is Atom XML, described by the extension entry
    // below, not by an OpenAPI document.
    apis: [
      {
        type: "openapi",
        url: `${origin}/openapi.json`,
        description:
          "Fictional electricity account: service address, meters and rate plans, monthly bills, and an approval-gated switch between the flat and time-of-use plans",
      },
      {
        type: "mcp",
        url: `${origin}${MCP_PATH}`,
        description:
          "The same operations as MCP tools: the account, its bills, and an approval-gated rate plan switch",
      },
    ],
    agent: {
      protocols: [
        {
          type: "poppy",
          endpoint: `${origin}/poppy/conversations`,
          description:
            'Fernwick\'s deterministic account guide: supported requests, usage this month, the last bill, and an approval-gated rate plan change. Send {"request":"help"} in data.',
        },
      ],
    },
    web: { browser_session_endpoint: `${origin}/poppy/browser-session` },
    tasks: { endpoint: `${origin}/poppy/tasks` },
    extensions: {
      operations: [{ version: "3" }],
      [ESPI.name]: [
        {
          version: ESPI.version,
          espi_version: "4.0",
          resource_endpoint: `${origin}${ESPI_BASE}`,
          resources: [
            "UsagePoint",
            "MeterReading",
            "IntervalBlock",
            "ReadingType",
            "LocalTimeParameters",
            "UsageSummary",
            "Authorization",
            "RetailCustomer",
          ],
          function_blocks: [1, 3, 4, 5, 12, 13, 15, 16, 51, 53, 54, 55],
        },
      ],
    },
  }),
  // §9.4: how to switch a meter's rate plan, for Personal Agents.
  skills,
  excludedTasks: (origin) => [
    {
      task: "Start, stop or move electricity service",
      alternative: {
        instructions:
          "Fernwick only has the two fictional customers' existing meters. Service changes aren't offered through this protocol demo.",
        references: [{ type: "web", url: `${origin}/for-agents` }],
      },
    },
    { task: "Pay a bill or set up automatic payments" },
    {
      task: "Report an outage or a safety hazard",
      alternative: {
        instructions:
          "Fernwick is fictional and has no grid. For a real hazard, contact your own utility or the emergency services.",
      },
    },
    {
      task: "Download usage data as a file",
      alternative: {
        instructions: `The ESPI-shaped API serves the same hourly data as Atom XML to an agent that declares the ${ESPI.name} extension (${ESPI_SHAPED}).`,
        references: [{ type: "web", url: `${origin}/for-agents` }],
      },
    },
  ],
  landing: homePage,
  pages: {
    "/for-agents": (origin): string =>
      forAgentsPage(origin, mcpToolRowsHtml(fernwick)),
    "/how-it-works": (origin) => howItWorksPage(origin, agentGuide(origin)),
  },
  pageHeaders,
  // The ESPI-shaped API, like the gateway's own, is not for search engines.
  privatePaths: [ESPI_BASE],
} satisfies CompanyDefinition<State>;

/**
 * What "How it works" shows, from what the endpoints serve: the discovery
 * document, the own API's operations, the excluded tasks, and Elena's EV
 * charger switching to the flat rate, priced as the switch's terms are.
 */
function agentGuide(origin: string): AgentGuide {
  const elena = energyPersona("elena")!;
  const seed = elena.meters.find((m) => m.id === "UP-E2")!;
  const history = [{ plan: seed.plan, from: 0 }];
  const meter: Meter = {
    seed,
    state: { plans: history, version: 1 },
    history,
  };
  const now = nowSeconds();
  const { basis, difference } = estimate(meter, "flat", now);
  return {
    discovery: fernwick.discovery(origin, new URL(origin).host),
    paths: accountPaths as unknown as AgentGuide["paths"],
    excluded: (fernwick.excludedTasks?.(origin) ?? []).map((task) =>
      String(task.task),
    ),
    espi: `${origin}${ESPI_BASE}`,
    example: {
      ask: "Switch my EV charger to the flat rate.",
      customer: elena.name,
      meter: seed.label,
      from: plans[seed.plan].name,
      to: plans.flat.name,
      effective: isoDay(nextMonthStart(now)),
      basis: {
        month: new Date(basis.start * 1000).toLocaleDateString("en-US", {
          month: "long",
          timeZone: "UTC",
        }),
        kwh: (basis.deliveredWh / 1000).toFixed(1),
        billed: basis.total,
        onNewPlan: basis.total + difference,
      },
    },
  };
}
