import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  memoryStore,
  restartingStore,
  SHARED_TENANT,
} from "@poppy-lab/pap-company";
import { harborline } from "./harborline.ts";
import { scopes } from "./scopes.ts";
import { inject, lab, origin, setup } from "./test-harness.ts";

const reads = [
  "accounts:read",
  "transactions:read",
  "cards:read",
  "recipients:read",
  "budgets:read",
];
const all = [...scopes];
const operation = (response: Awaited<ReturnType<typeof inject>>) =>
  response.json().operation as {
    operation_id: string;
    revision: string;
    terms: Record<string, unknown>;
    summary: string;
  };

describe("Harborline Bank", () => {
  beforeEach(async () => {
    await setup();
  });

  it("publishes Poppy 1.0 discovery, narrow scope hints, tasks and useful OpenAPI", async () => {
    const discovery = (await inject("/.well-known/poppy.json")).json();
    expect(discovery).toMatchObject({
      protocol_version: "1.0",
      organization: {
        name: "Harborline Bank",
        domain: "harbor.localhost:4300",
      },
      extensions: { operations: [{ version: "3" }] },
    });
    // The Company's own, then the protocol's for an agent's browser (§6).
    expect(Object.keys(discovery.auth.scopes)).toEqual([
      ...all,
      "poppy:browser-sign-in",
    ]);
    expect(discovery.auth.scope_hints["cards:write"]).toEqual({
      changes: "reversible",
      personal_data: true,
    });
    expect(discovery.auth.scope_hints["payments:request"]).toEqual({
      changes: "irreversible",
      personal_data: true,
    });
    expect(discovery.auth.scope_hints.offline_access).toEqual({
      changes: "none",
      personal_data: false,
    });
    const tasks = (await inject("/poppy/tasks")).json();
    expect(
      tasks.excluded_tasks.map((item: { task: string }) => item.task),
    ).toContain("Create, edit or verify a payment recipient");
    const openapi = (await inject("/openapi.json")).json();
    expect(openapi.paths["/api/account/payments"].post).toMatchObject({
      operationId: "request_payment",
      "x-poppy-proposal": true,
      "x-poppy-scopes": [
        "accounts:read",
        "recipients:read",
        "payments:request",
      ],
    });
    expect(
      openapi.paths["/api/account/payments"].post.requestBody.content[
        "application/json"
      ].schema.properties.idempotency_key.description,
    ).toContain("Reusing it with different terms");
    expect(await inject("/")).toMatchObject({ statusCode: 200 });
    expect((await inject("/")).body).toContain("Never enter real bank details");
  });

  it("ends every page with what Harborline is, then the lab's groups of links", async () => {
    const { body } = await inject("/");
    const foot = body.slice(body.indexOf("<footer>"));
    expect(foot).toContain(
      '<p class="lab-foot-name">Harborline Bank</p><p><strong>Harborline Bank is entirely fictional.</strong> No real money moves, no financial service is provided, and no real banking data or credentials should be entered.</p><p>Part of <a href="http://localhost:3000">Poppy&nbsp;Lab</a>, an independent experiment that is not affiliated with or endorsed by any real bank or by the authors of the Personal Agent Protocol.',
    );
    expect(foot).toContain('<span aria-current="page">Harborline Bank</span>');
  });

  it("lets consent omit offline and change scopes without widening the grant", async () => {
    const { sign } = await setup();
    const requested = [...reads, "cards:write", "offline_access"];
    const limited = await sign("elena", requested, {
      allowChanges: false,
      allowOffline: false,
    });
    expect(limited.scope).toBe(reads.join(" "));
    const full = await sign("robin", requested, {
      allowChanges: true,
      allowOffline: true,
    });
    expect(full.scope?.split(" ")).toEqual(requested);
  });

  it("keeps the grant refreshable past its first access token only with offline access", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const { sign, token, authorize, call } = await setup();
      // The consent page offers offline access unticked.
      const { page } = await authorize("elena", [...reads, "offline_access"]);
      expect(page.body).toMatch(/<input[^>]*name="allow_offline"[^>]*>/);
      expect(page.body).not.toMatch(
        /<input[^>]*name="allow_offline"[^>]*checked/,
      );
      const start = Date.now();
      const refresh = (refreshToken: string) =>
        token({ grant_type: "refresh_token", refresh_token: refreshToken });
      const once = await sign("elena", ["accounts:read", "offline_access"]);
      const offline = await sign("robin", ["accounts:read", "offline_access"], {
        allowOffline: true,
      });
      // Both get a refresh token (§4.4), and an hour-long access token.
      expect(once.scope).toBe("accounts:read");
      expect(once.refresh_token).toEqual(expect.any(String));
      expect(offline.refresh_token).toEqual(expect.any(String));
      // Within the hour, a refresh gets a token that ends with the grant.
      vi.setSystemTime(start + 45 * 60000);
      const early = await refresh(once.refresh_token);
      expect(early.expires_in).toBe(15 * 60);
      expect(
        (await call(early.access_token, "GET", "/api/account/accounts"))
          .statusCode,
      ).toBe(200);
      // After it, only the offline grant refreshes.
      vi.setSystemTime(start + 3600000 + 1);
      expect(await refresh(once.refresh_token)).toEqual({
        error: "invalid_grant",
      });
      expect(
        (await call(early.access_token, "GET", "/api/account/accounts"))
          .statusCode,
      ).toBe(401);
      const later = await refresh(offline.refresh_token);
      expect(later.expires_in).toBe(3600);
      vi.setSystemTime(start + 6 * 86400000);
      expect((await refresh(offline.refresh_token)).access_token).toEqual(
        expect.any(String),
      );
      vi.setSystemTime(start + 7 * 86400000 + 1);
      expect(await refresh(offline.refresh_token)).toEqual({
        error: "invalid_grant",
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("enforces route-specific scopes and returns each persona's matching reads", async () => {
    const { sign, call } = await setup();
    const token = await sign("robin", ["accounts:read"]);
    const accounts = await call(
      token.access_token,
      "GET",
      "/api/account/accounts",
    );
    expect(accounts.statusCode).toBe(200);
    expect(accounts.json().customer.name).toBe("Robin Ito");
    expect(accounts.json().accounts[0].balance_cents).toBe(382740);
    const transactions = await call(
      token.access_token,
      "GET",
      "/api/account/transactions",
    );
    expect(transactions.statusCode).toBe(403);
    expect(transactions.json().error).toBe("insufficient_scope");
    expect(transactions.headers["www-authenticate"]).toContain(
      'scope="transactions:read"',
    );
  });

  it("requests a payment with exact terms, performs it once, and rejects idempotency conflicts", async () => {
    const { sign, call } = await setup();
    const token = await sign("elena", all, { allowOffline: true });
    const payload = {
      source_account_id: "acc_HLB_A100",
      recipient_id: "rcp_HLB_A501",
      amount_cents: 12500,
      memo: "November design work",
      idempotency_key: "payment-demo-001",
    };
    const proposed = await call(
      token.access_token,
      "POST",
      "/api/account/payments",
      payload,
    );
    expect(proposed.statusCode).toBe(403);
    const op = operation(proposed);
    expect(op.summary).toContain("USD 125.00");
    expect(op.summary).toContain("No real money moves");
    expect(op.terms).toMatchObject({
      recipient_name: "Beacon Studio LLC",
      source_balance_before_cents: 1284500,
      source_balance_after_cents: 1272000,
      fee_cents: 0,
    });
    const approved = await call(
      token.access_token,
      "POST",
      "/api/account/payments",
      payload,
      op,
    );
    expect(approved.statusCode).toBe(200);
    expect(approved.json().data.account.balance_cents).toBe(1272000);
    const replay = await call(
      token.access_token,
      "POST",
      "/api/account/payments",
      payload,
      op,
    );
    expect(replay.json()).toEqual(approved.json());
    const conflict = await call(
      token.access_token,
      "POST",
      "/api/account/payments",
      { ...payload, amount_cents: 13000 },
    );
    expect(conflict.statusCode).toBe(409);
    expect(conflict.json().error).toBe("idempotency_conflict");
    const accounts = await call(
      token.access_token,
      "GET",
      "/api/account/accounts",
    );
    expect(accounts.json().accounts[0].balance_cents).toBe(1272000);
  });

  it("gives a customer stored before a saved recipient was seeded that recipient, and keeps what is stored", async () => {
    const store = memoryStore();
    const first = await setup({ store });
    for (const customer of ["elena", "robin"] as const) {
      const token = await first.sign(customer, all);
      await first.call(token.access_token, "GET", "/api/account/recipients");
    }
    // As kept before Fernwick was a saved recipient at Harborline, with
    // a balance the customer's payments changed since.
    type Kept = {
      recipients: Array<{ id: string; name: string }>;
      accounts: Array<{ id: string; balance_cents: number }>;
    };
    const kept = (
      store.value.tenants[SHARED_TENANT]!.business as {
        customers: Record<string, Kept>;
      }
    ).customers;
    for (const customer of Object.values(kept))
      customer.recipients = customer.recipients.filter(
        (r) => r.name !== "Fernwick Power & Light",
      );
    kept.elena!.accounts[0]!.balance_cents = 1200000;
    // The Company starts again from the store.
    const { sign, call } = await setup({ store });
    for (const [customer, id, others] of [
      ["elena", "rcp_HLB_A503", ["rcp_HLB_A501", "rcp_HLB_A502"]],
      ["robin", "rcp_HLB_J502", ["rcp_HLB_J501"]],
    ] as const) {
      const token = await sign(customer, all);
      const listed = (
        await call(token.access_token, "GET", "/api/account/recipients")
      ).json().recipients as Array<{ id: string; status: string }>;
      expect(listed.map((r) => r.id)).toEqual([...others, id]);
      expect(listed.at(-1)).toMatchObject({ id, status: "active" });
    }
    const token = await sign("elena", all);
    const accounts = (
      await call(token.access_token, "GET", "/api/account/accounts")
    ).json().accounts;
    expect(accounts[0].balance_cents).toBe(1200000);
    // And the bill can be paid to it.
    const proposed = await call(
      token.access_token,
      "POST",
      "/api/account/payments",
      {
        source_account_id: "acc_HLB_A100",
        recipient_id: "rcp_HLB_A503",
        amount_cents: 18378,
        memo: "Fernwick bill for October 2026",
        reference: "FPL-2041-7731-202610",
        idempotency_key: "payment-fernwick-seeded",
      },
    );
    expect(proposed.statusCode).toBe(403);
    expect(proposed.json().error).toBe("approval_required");
  });

  it("pays Fernwick, a saved biller, only with a bill reference in its format and within its limit", async () => {
    const { sign, call } = await setup();
    for (const [customer, id] of [
      ["elena", "rcp_HLB_A503"],
      ["robin", "rcp_HLB_J502"],
    ] as const) {
      const token = await sign(customer, all);
      const listed = (
        await call(token.access_token, "GET", "/api/account/recipients")
      ).json().recipients;
      expect(listed.find((r: { id: string }) => r.id === id)).toMatchObject({
        name: "Fernwick Power & Light",
        status: "active",
        payment_limit_cents: 100000,
        reference_format: {
          pattern: "^FPL-[0-9]{4}-[0-9]{4}-[0-9]{6}$",
          example: "FPL-2041-7731-202610",
        },
      });
    }
    const token = await sign("elena", all);
    const bill = {
      source_account_id: "acc_HLB_A100",
      recipient_id: "rcp_HLB_A503",
      amount_cents: 18378,
      memo: "Fernwick bill for October 2026",
      reference: "FPL-2041-7731-202610",
      idempotency_key: "payment-fernwick-01",
    };
    const pay = (body: Record<string, unknown>) =>
      call(token.access_token, "POST", "/api/account/payments", body);
    // A biller is paid under the bill's reference, and nothing else is.
    const { reference, ...without } = bill;
    void reference;
    for (const body of [
      without,
      { ...bill, reference: "2041-7731" },
      {
        ...without,
        recipient_id: "rcp_HLB_A501",
        reference: "FPL-2041-7731-202610",
      },
    ]) {
      const refused = await pay(body);
      expect(refused.statusCode).toBe(422);
      expect(refused.json().error).toBe("invalid_reference");
    }
    expect((await pay(without)).json().reference_format).toMatchObject({
      example: "FPL-2041-7731-202610",
    });
    // The recipient's limit is USD 1,000.00, well above a month's bill.
    const over = await pay({
      ...bill,
      amount_cents: 100001,
      idempotency_key: "payment-fernwick-02",
    });
    expect(over.json()).toEqual({
      error: "recipient_limit_exceeded",
      limit_cents: 100000,
      currency: "USD",
    });
    const proposed = await pay(bill);
    expect(proposed.statusCode).toBe(403);
    const op = operation(proposed);
    expect(op.summary).toBe(
      "Send USD 183.78 from Operating checking to Fernwick Power & Light (account ending 2041) for “Fernwick bill for October 2026”, reference FPL-2041-7731-202610. Fee USD 0.00. Resulting fictional balance USD 12661.22. No real money moves.",
    );
    expect(op.terms).toMatchObject({
      reference: "FPL-2041-7731-202610",
      amount_cents: 18378,
    });
    const approved = await call(
      token.access_token,
      "POST",
      "/api/account/payments",
      bill,
      op,
    );
    expect(approved.statusCode).toBe(200);
    expect(approved.json().data.payment).toMatchObject({
      reference: "FPL-2041-7731-202610",
      amount_cents: 18378,
    });
    // Another reference under the same key is another payment.
    const other = await pay({ ...bill, reference: "FPL-2041-7731-202609" });
    expect(other.json().error).toBe("idempotency_conflict");
  });

  it("declines an agent's approval to move money, performs nothing, and takes the customer's own (Operations v3 §6)", async () => {
    const { sign, call } = await setup();
    const token = await sign("elena", all, { allowOffline: true });
    const payload = {
      source_account_id: "acc_HLB_A100",
      recipient_id: "rcp_HLB_A501",
      amount_cents: 2500,
      memo: "Coffee for the team",
      idempotency_key: "payment-agent-001",
    };
    const proposed = await call(
      token.access_token,
      "POST",
      "/api/account/payments",
      payload,
    );
    const op = operation(proposed);
    const byAgent = await call(
      token.access_token,
      "POST",
      "/api/account/payments",
      payload,
      { ...op, approver: "agent" },
    );
    expect(byAgent.statusCode).toBe(403);
    expect(byAgent.json()).toMatchObject({
      error: "approval_declined",
      operation_id: op.operation_id,
      revision: op.revision,
      reason: expect.stringContaining("approve it yourself"),
    });
    // No reason codes, and no new operation (§6).
    expect(byAgent.json()).not.toHaveProperty("operation");
    const before = await call(
      token.access_token,
      "GET",
      "/api/account/accounts",
    );
    expect(before.json().accounts[0].balance_cents).toBe(1284500);
    // The customer's own approval of the same revision performs it.
    const mine = await call(
      token.access_token,
      "POST",
      "/api/account/payments",
      payload,
      op,
    );
    expect(mine.statusCode).toBe(200);
    expect(mine.json().data.account.balance_cents).toBe(1282000);
  });

  it("returns meaningful payment and transfer errors before creating an operation", async () => {
    const { sign, call } = await setup();
    const token = await sign("elena", all);
    const inactive = await call(
      token.access_token,
      "POST",
      "/api/account/payments",
      {
        source_account_id: "acc_HLB_A100",
        recipient_id: "rcp_HLB_A502",
        amount_cents: 1000,
        memo: "Storage",
        idempotency_key: "payment-inactive",
      },
    );
    expect(inactive.statusCode).toBe(409);
    expect(inactive.json().error).toBe("recipient_inactive");
    const recipientLimit = await call(
      token.access_token,
      "POST",
      "/api/account/payments",
      {
        source_account_id: "acc_HLB_A100",
        recipient_id: "rcp_HLB_A501",
        amount_cents: 600000,
        memo: "Over recipient limit",
        idempotency_key: "payment-too-large",
      },
    );
    expect(recipientLimit.statusCode).toBe(422);
    expect(recipientLimit.json().error).toBe("recipient_limit_exceeded");
    const robin = await sign("robin", all);
    const insufficient = await call(
      robin.access_token,
      "POST",
      "/api/account/payments",
      {
        source_account_id: "acc_HLB_J100",
        recipient_id: "rcp_HLB_J501",
        amount_cents: 400000,
        memo: "Beyond available balance",
        idempotency_key: "payment-insufficient",
      },
    );
    expect(insufficient.statusCode).toBe(409);
    expect(insufficient.json().error).toBe("insufficient_funds");
    const limit = await call(
      token.access_token,
      "POST",
      "/api/account/transfers",
      {
        source_account_id: "acc_HLB_A100",
        destination_account_id: "acc_HLB_A200",
        amount_cents: 250001,
        idempotency_key: "transfer-limit-01",
      },
    );
    expect(limit.statusCode).toBe(422);
    expect(limit.json()).toMatchObject({
      error: "transfer_limit_exceeded",
      limit_cents: 250000,
    });
  });

  it("says the currency of every amount in a refusal, as the terms of the same operation do", async () => {
    const { sign, call } = await setup();
    const token = await sign("robin", all);
    const pay = (amount_cents: number, key: string) =>
      call(token.access_token, "POST", "/api/account/payments", {
        source_account_id: "acc_HLB_J100",
        recipient_id: "rcp_HLB_J501",
        amount_cents,
        memo: "Deposit",
        idempotency_key: key,
      });
    const move = (
      amount_cents: number,
      key: string,
      approval?: Parameters<typeof call>[4],
    ) =>
      call(
        token.access_token,
        "POST",
        "/api/account/transfers",
        {
          source_account_id: "acc_HLB_J100",
          destination_account_id: "acc_HLB_J200",
          amount_cents,
          idempotency_key: key,
        },
        approval,
      );
    const overRecipient = await pay(600000, "currency-recipient-01");
    expect(overRecipient.statusCode).toBe(422);
    expect(overRecipient.json()).toEqual({
      error: "recipient_limit_exceeded",
      limit_cents: 500000,
      currency: "USD",
    });
    const uncovered = await pay(400000, "currency-funds-01");
    expect(uncovered.statusCode).toBe(409);
    expect(uncovered.json()).toEqual({
      error: "insufficient_funds",
      available_cents: 382740,
      currency: "USD",
    });
    const overTransfer = await move(250001, "currency-limit-01");
    expect(overTransfer.statusCode).toBe(422);
    expect(overTransfer.json()).toEqual({
      error: "transfer_limit_exceeded",
      limit_cents: 250000,
      currency: "USD",
    });
    // A transfer the account covers is proposed with the same currency in
    // its terms; once it is made, the next one is more than what is left.
    const op = operation(await move(250000, "currency-out-01"));
    expect(op.terms.currency).toBe("USD");
    expect((await move(250000, "currency-out-01", op)).statusCode).toBe(200);
    const drained = await move(200000, "currency-funds-02");
    expect(drained.statusCode).toBe(409);
    expect(drained.json()).toEqual({
      error: "insufficient_funds",
      available_cents: 132740,
      currency: "USD",
    });
    // The published description says so for both kinds of answer.
    const responses = (await inject("/openapi.json")).json().paths[
      "/api/account/payments"
    ].post.responses;
    expect(responses["409"].description).toContain("available_cents");
    expect(responses["409"].description).toContain("currency");
    expect(responses["422"].description).toContain("limit_cents");
    expect(responses["422"].description).toContain("currency");
  });

  it("describes for each amount the most its handler takes", async () => {
    const { sign, call } = await setup();
    const token = await sign("elena", all);
    const openapi = (await inject("/openapi.json")).json();
    const body = (path: string) =>
      openapi.paths[path].post.requestBody.content["application/json"].schema
        .properties;
    // A transfer: the description's maximum is the bank's limit.
    const transfer = openapi.paths["/api/account/transfers"].post;
    const most = body("/api/account/transfers").amount_cents.maximum;
    expect(most).toBe(250000);
    expect(body("/api/account/transfers").amount_cents.description).toContain(
      "At most 250000 (USD 2,500.00) in one transfer.",
    );
    expect(transfer.summary).toContain(
      "One transfer moves at most USD 2,500.00.",
    );
    const send = (amount: number, key: string) =>
      call(token.access_token, "POST", "/api/account/transfers", {
        source_account_id: "acc_HLB_A200",
        destination_account_id: "acc_HLB_A100",
        amount_cents: amount,
        idempotency_key: key,
      });
    expect((await send(most, "transfer-at-limit")).json().error).toBe(
      "approval_required",
    );
    const over = await send(most + 1, "transfer-over-limit");
    expect(over.statusCode).toBe(422);
    expect(over.json()).toEqual({
      error: "transfer_limit_exceeded",
      limit_cents: most,
      currency: "USD",
    });
    // A payment and a budget: one more than the description's maximum is
    // not an amount the handler reads.
    const payment = body("/api/account/payments").amount_cents.maximum;
    expect(
      (
        await call(token.access_token, "POST", "/api/account/payments", {
          source_account_id: "acc_HLB_A200",
          recipient_id: "rcp_HLB_A501",
          amount_cents: payment + 1,
          memo: "Over the most a request can name",
          idempotency_key: "payment-over-most",
        })
      ).json(),
    ).toEqual({ error: "invalid_payment" });
    // Below it, the recipient's own limit decides, as the summary says.
    expect(openapi.paths["/api/account/payments"].post.summary).toContain(
      "payment_limit_cents",
    );
    const limited = await call(
      token.access_token,
      "POST",
      "/api/account/payments",
      {
        source_account_id: "acc_HLB_A200",
        recipient_id: "rcp_HLB_A501",
        amount_cents: payment,
        memo: "Over the recipient's limit",
        idempotency_key: "payment-over-recipient",
      },
    );
    expect(limited.statusCode).toBe(422);
    expect(limited.json().error).toBe("recipient_limit_exceeded");
    const budget = body("/api/account/budgets").limit_cents.maximum;
    expect(budget).toBe(
      body("/api/account/budgets/{budget_id}").limit_cents.maximum,
    );
    const create = (limit: number, key: string) =>
      call(token.access_token, "POST", "/api/account/budgets", {
        name: "Travel",
        category: "travel",
        limit_cents: limit,
        month: "2026-12",
        idempotency_key: key,
      });
    expect((await create(budget, "budget-at-most")).json().error).toBe(
      "approval_required",
    );
    expect((await create(budget + 1, "budget-over-most")).json()).toEqual({
      error: "invalid_budget",
    });
  });

  it("answers a stale transfer approval with a new revision after another approved transfer changes the account", async () => {
    const { sign, call } = await setup();
    const token = await sign("elena", all);
    const firstPayload = {
      source_account_id: "acc_HLB_A100",
      destination_account_id: "acc_HLB_A200",
      amount_cents: 50000,
      idempotency_key: "transfer-stale-01",
    };
    const secondPayload = {
      ...firstPayload,
      amount_cents: 60000,
      idempotency_key: "transfer-stale-02",
    };
    const first = operation(
      await call(
        token.access_token,
        "POST",
        "/api/account/transfers",
        firstPayload,
      ),
    );
    const second = operation(
      await call(
        token.access_token,
        "POST",
        "/api/account/transfers",
        secondPayload,
      ),
    );
    expect(
      (
        await call(
          token.access_token,
          "POST",
          "/api/account/transfers",
          firstPayload,
          first,
        )
      ).statusCode,
    ).toBe(200);
    const stale = await call(
      token.access_token,
      "POST",
      "/api/account/transfers",
      secondPayload,
      second,
    );
    // The approved terms no longer describe the accounts: nothing moves, and
    // the same operation comes back with a revision for the current balances.
    expect(stale.statusCode).toBe(403);
    expect(stale.json().error).toBe("approval_required");
    const fresh = operation(stale);
    expect(fresh.operation_id).toBe(second.operation_id);
    expect(fresh.revision).not.toBe(second.revision);
    expect(fresh.terms).toMatchObject({
      source_balance_before_cents: 1234500,
      source_balance_after_cents: 1174500,
    });
    const accounts = await call(
      token.access_token,
      "GET",
      "/api/account/accounts",
    );
    expect(accounts.json().accounts).toMatchObject([
      { id: "acc_HLB_A100", balance_cents: 1234500 },
      { id: "acc_HLB_A200", balance_cents: 4300000 },
    ]);
  });

  it("re-proposes a payment on the current balance when its idempotency key is reused after the account changed", async () => {
    const { sign, call } = await setup();
    const token = await sign("elena", all);
    const post = (
      url: string,
      payload: Record<string, unknown>,
      approval?: ReturnType<typeof operation>,
    ) => call(token.access_token, "POST", url, payload, approval);
    const payment = {
      source_account_id: "acc_HLB_A100",
      recipient_id: "rcp_HLB_A501",
      amount_cents: 30000,
      memo: "Logo revisions",
      idempotency_key: "payment-reuse-001",
    };
    const transfer = {
      source_account_id: "acc_HLB_A100",
      destination_account_id: "acc_HLB_A200",
      amount_cents: 100000,
      idempotency_key: "payment-reuse-other",
    };
    const first = operation(await post("/api/account/payments", payment));
    expect(first.terms.source_balance_before_cents).toBe(1284500);
    // Another approved transfer changes the account before the approval.
    const other = operation(await post("/api/account/transfers", transfer));
    expect(
      (await post("/api/account/transfers", transfer, other)).statusCode,
    ).toBe(200);
    const again = await post("/api/account/payments", payment);
    expect(again.statusCode).toBe(403);
    const second = operation(again);
    expect(second.operation_id).toBe(first.operation_id);
    expect(second.revision).not.toBe(first.revision);
    // The new revision's terms and summary describe the same, current balance.
    expect(second.terms).toMatchObject({
      source_account_version: Number(first.terms.source_account_version) + 1,
      source_balance_before_cents: 1184500,
      source_balance_after_cents: 1154500,
    });
    expect(second.summary).toContain(
      "Resulting fictional balance USD 11545.00",
    );
    // The key still stands for one request only.
    const conflict = await post("/api/account/payments", {
      ...payment,
      amount_cents: 31000,
    });
    expect(conflict.statusCode).toBe(409);
    expect(conflict.json().error).toBe("idempotency_conflict");
    // The first revision describes a balance that is gone: nothing is paid.
    const outdated = await post("/api/account/payments", payment, first);
    expect(outdated.statusCode).toBe(403);
    expect(operation(outdated).revision).toBe(second.revision);
    const approved = await post("/api/account/payments", payment, second);
    expect(approved.statusCode).toBe(200);
    expect(approved.json().data.account.balance_cents).toBe(1154500);
    const replay = await post("/api/account/payments", payment, second);
    expect(replay.json()).toEqual(approved.json());
    const accounts = await call(
      token.access_token,
      "GET",
      "/api/account/accounts",
    );
    expect(accounts.json().accounts[0].balance_cents).toBe(1154500);
  });

  it("re-proposes a transfer on the current balances when its idempotency key is reused after the accounts changed", async () => {
    const { sign, call } = await setup();
    const token = await sign("elena", all);
    const post = (
      payload: Record<string, unknown>,
      approval?: ReturnType<typeof operation>,
    ) =>
      call(
        token.access_token,
        "POST",
        "/api/account/transfers",
        payload,
        approval,
      );
    const transfer = {
      source_account_id: "acc_HLB_A100",
      destination_account_id: "acc_HLB_A200",
      amount_cents: 30000,
      idempotency_key: "transfer-reuse-001",
    };
    const between = {
      ...transfer,
      amount_cents: 100000,
      idempotency_key: "transfer-reuse-other",
    };
    const first = operation(await post(transfer));
    expect(first.terms.source_balance_before_cents).toBe(1284500);
    const other = operation(await post(between));
    expect((await post(between, other)).statusCode).toBe(200);
    const again = await post(transfer);
    expect(again.statusCode).toBe(403);
    const second = operation(again);
    expect(second.operation_id).toBe(first.operation_id);
    expect(second.revision).not.toBe(first.revision);
    expect(second.terms).toMatchObject({
      source_version: Number(first.terms.source_version) + 1,
      destination_version: Number(first.terms.destination_version) + 1,
      source_balance_before_cents: 1184500,
      source_balance_after_cents: 1154500,
      destination_balance_before_cents: 4350000,
      destination_balance_after_cents: 4380000,
    });
    expect(second.summary).toContain(
      "Operating checking USD 11545.00; Reserve savings USD 43800.00",
    );
    const conflict = await post({ ...transfer, amount_cents: 31000 });
    expect(conflict.statusCode).toBe(409);
    expect(conflict.json().error).toBe("idempotency_conflict");
    const approved = await post(transfer, second);
    expect(approved.statusCode).toBe(200);
    expect(approved.json().data.accounts).toMatchObject([
      { id: "acc_HLB_A100", balance_cents: 1154500 },
      { id: "acc_HLB_A200", balance_cents: 4380000 },
    ]);
    const replay = await post(transfer, second);
    expect(replay.json()).toEqual(approved.json());
    const accounts = await call(
      token.access_token,
      "GET",
      "/api/account/accounts",
    );
    expect(accounts.json().accounts).toMatchObject([
      { id: "acc_HLB_A100", balance_cents: 1154500 },
      { id: "acc_HLB_A200", balance_cents: 4380000 },
    ]);
  });

  it("answers a performed idempotency key with its first result and no new approval, even after the gateway has forgotten the operation", async () => {
    const store = memoryStore();
    const { sign, call } = await setup({ store });
    const token = await sign("elena", all);
    const post = (
      url: string,
      payload: Record<string, unknown>,
      approval?: ReturnType<typeof operation>,
    ) => call(token.access_token, "POST", url, payload, approval);
    const accounts = async () =>
      (await call(token.access_token, "GET", "/api/account/accounts")).json()
        .accounts;
    const requests: Array<[string, Record<string, unknown>]> = [
      [
        "/api/account/payments",
        {
          source_account_id: "acc_HLB_A100",
          recipient_id: "rcp_HLB_A501",
          amount_cents: 30000,
          memo: "Logo revisions",
          idempotency_key: "payment-once-001",
        },
      ],
      [
        "/api/account/transfers",
        {
          source_account_id: "acc_HLB_A100",
          destination_account_id: "acc_HLB_A200",
          amount_cents: 100000,
          idempotency_key: "transfer-once-001",
        },
      ],
    ];
    const performed = [];
    for (const [url, payload] of requests) {
      const op = operation(await post(url, payload));
      const first = await post(url, payload, op);
      expect(first.statusCode).toBe(200);
      performed.push({ op, first: first.json() });
    }
    const [paid, moved] = performed;
    const after = await accounts();
    expect(after).toMatchObject([
      { id: "acc_HLB_A100", balance_cents: 1154500 },
      { id: "acc_HLB_A200", balance_cents: 4350000 },
    ]);
    // What each replay says: the first result, with the accounts as they
    // are now and without the operation the gateway no longer has.
    const results = [
      {
        summary: paid!.first.summary,
        data: { payment: paid!.first.data.payment, account: after[0] },
      },
      { summary: moved!.first.summary, data: moved!.first.data },
    ];
    // A performed operation is only kept until its revision would expire.
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(Date.now() + 11 * 60000);
      // The gateway drops what has expired when it next gates a request.
      const freeze = { status: "frozen", expected_version: 1 };
      await post("/api/account/cards/card_HLB_A401/status", freeze);
      const kept = Object.keys(store.value.tenants[SHARED_TENANT]!.operations);
      expect(kept).toHaveLength(1);
      expect(kept).not.toContain(paid!.op.operation_id);
      expect(kept).not.toContain(moved!.op.operation_id);
      for (const [index, [url, payload]] of requests.entries()) {
        const again = await post(url, payload);
        expect(again.statusCode).toBe(200);
        expect(again.json()).toEqual(results[index]);
        // The approval that performed it is answered the same way.
        const approved = await post(url, payload, performed[index]!.op);
        expect(approved.statusCode).toBe(200);
        expect(approved.json()).toEqual(results[index]);
        const conflict = await post(url, { ...payload, amount_cents: 500 });
        expect(conflict.statusCode).toBe(409);
        expect(conflict.json().error).toBe("idempotency_conflict");
      }
      expect(await accounts()).toEqual(after);
    } finally {
      vi.useRealTimers();
    }
  });

  it("answers a performed payment with its first result when the account no longer covers it", async () => {
    const { sign, call } = await setup();
    const token = await sign("robin", all);
    const post = (approval?: ReturnType<typeof operation>) =>
      call(
        token.access_token,
        "POST",
        "/api/account/payments",
        {
          source_account_id: "acc_HLB_J100",
          recipient_id: "rcp_HLB_J501",
          amount_cents: 250000,
          memo: "Workbench deposit",
          idempotency_key: "payment-drained-001",
        },
        approval,
      );
    const first = await post(operation(await post()));
    expect(first.statusCode).toBe(200);
    expect(first.json().data.account.balance_cents).toBe(132740);
    const again = await post();
    expect(again.statusCode).toBe(200);
    expect(again.json()).toEqual({
      summary: first.json().summary,
      data: first.json().data,
    });
  });

  it("answers the key of a created budget with that budget and no new approval", async () => {
    const { sign, call } = await setup();
    const token = await sign("elena", all);
    const post = (
      url: string,
      payload: Record<string, unknown>,
      approval?: ReturnType<typeof operation>,
    ) => call(token.access_token, "POST", url, payload, approval);
    const create = {
      name: "Harbor trips",
      category: "travel",
      limit_cents: 90000,
      month: "2026-12",
      idempotency_key: "budget-once-001",
    };
    const first = await post(
      "/api/account/budgets",
      create,
      operation(await post("/api/account/budgets", create)),
    );
    expect(first.statusCode).toBe(200);
    const { summary, data } = first.json();
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(Date.now() + 11 * 60000);
      const again = await post("/api/account/budgets", create);
      expect(again.statusCode).toBe(200);
      expect(again.json()).toEqual({ summary, data });
      const renamed = { ...create, name: "Coastal travel" };
      expect((await post("/api/account/budgets", renamed)).json().error).toBe(
        "idempotency_conflict",
      );
      // Once the budget is changed, the key still answers with it as it is.
      const update = { name: "Coastal travel", expected_version: 1 };
      const url = `/api/account/budgets/${data.budget.id}`;
      const updated = await post(
        url,
        update,
        operation(await post(url, update)),
      );
      expect(updated.statusCode).toBe(200);
      const later = await post("/api/account/budgets", create);
      expect(later.statusCode).toBe(200);
      expect(later.json()).toEqual({
        summary:
          "Created Coastal travel with a USD 900.00 limit. Fictional budget only.",
        data: { budget: updated.json().data.budget },
      });
      expect(
        (
          await post("/api/account/budgets", { ...create, month: "2027-01" })
        ).json().error,
      ).toBe("idempotency_conflict");
      const budgets = await call(
        token.access_token,
        "GET",
        "/api/account/budgets",
      );
      expect(budgets.json().budgets).toHaveLength(3);
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps nothing of its own for an idempotency key, whether or not the gateway takes the request", async () => {
    const store = memoryStore();
    const { sign, call } = await setup({ store });
    const token = await sign("elena", all);
    const budget = (n: number) =>
      call(token.access_token, "POST", "/api/account/budgets", {
        name: `Harbor trips ${n}`,
        category: "travel",
        limit_cents: 90000,
        month: "2026-12",
        idempotency_key: `budget-fresh-${n}`,
      });
    expect((await budget(0)).statusCode).toBe(403);
    const tenant = store.value.tenants[SHARED_TENANT]!;
    const kept = () => JSON.stringify(tenant.business);
    const before = kept();
    // Fill the gateway's own cap, so it refuses every further key.
    for (let n = 0; Object.keys(tenant.operations).length < 2000; n++)
      tenant.operations[`op_filler_${n}`] = {
        client: "filler",
        user: "filler",
        account: "filler",
        key: `filler:${n}`,
        revisions: [
          {
            revision: "filler",
            summary: "",
            terms: {},
            expires_at: new Date(Date.now() + 10 * 60000).toISOString(),
          },
        ],
      };
    for (let n = 1; n <= 5; n++) {
      const refused = await budget(n);
      expect(refused.statusCode).toBe(429);
      expect(refused.json().error).toBe("too_many_operations");
    }
    expect(kept()).toBe(before);
    expect(Object.keys(tenant.operations)).toHaveLength(2000);
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      // Keys the gateway takes are held in its operations and nowhere else.
      vi.setSystemTime(Date.now() + 11 * 60000);
      for (let n = 6; n <= 10; n++)
        expect((await budget(n)).statusCode).toBe(403);
      expect(Object.keys(tenant.operations)).toHaveLength(5);
      expect(kept()).toBe(before);
      // The operations expire, and nothing of their keys is left behind.
      vi.setSystemTime(Date.now() + 11 * 60000);
      expect((await budget(11)).statusCode).toBe(403);
      expect(Object.keys(tenant.operations)).toHaveLength(1);
      expect(kept()).toBe(before);
    } finally {
      vi.useRealTimers();
    }
  });

  it("frees an idempotency key when its operation expires unapproved, and keeps one that was performed", async () => {
    const { sign, call } = await setup();
    const token = await sign("elena", all);
    const post = (
      payload: Record<string, unknown>,
      approval?: ReturnType<typeof operation>,
    ) =>
      call(
        token.access_token,
        "POST",
        "/api/account/payments",
        payload,
        approval,
      );
    const balance = async () =>
      (await call(token.access_token, "GET", "/api/account/accounts")).json()
        .accounts[0].balance_cents;
    const payment = {
      source_account_id: "acc_HLB_A100",
      recipient_id: "rcp_HLB_A501",
      amount_cents: 30000,
      memo: "Logo revisions",
      idempotency_key: "payment-expire-001",
    };
    const other = { ...payment, amount_cents: 31000 };
    const first = operation(await post(payment));
    // While the operation can be approved, its key stands for that request.
    expect((await post(other)).json().error).toBe("idempotency_conflict");
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      // Nobody approved it: nothing was done under the key, so it is free.
      vi.setSystemTime(Date.now() + 11 * 60000);
      const proposed = await post(other);
      expect(proposed.statusCode).toBe(403);
      const second = operation(proposed);
      expect(second.terms.amount_cents).toBe(31000);
      // Now the key stands for the second request, and only for it.
      expect((await post(payment)).json().error).toBe("idempotency_conflict");
      expect((await post(payment, first)).json().error).toBe(
        "idempotency_conflict",
      );
      expect((await post(other, second)).statusCode).toBe(200);
      expect(await balance()).toBe(1253500);
      // Performed: the payment answers for the key after the gateway forgets.
      vi.setSystemTime(Date.now() + 11 * 60000);
      const conflict = await post(payment);
      expect(conflict.statusCode).toBe(409);
      expect(conflict.json().error).toBe("idempotency_conflict");
      expect(await balance()).toBe(1253500);
    } finally {
      vi.useRealTimers();
    }
  });

  it("freezes and unfreezes active cards while refusing inactive or stale cards", async () => {
    const { sign, call } = await setup();
    const token = await sign("elena", all);
    const freezePayload = { status: "frozen", expected_version: 1 };
    const proposal = operation(
      await call(
        token.access_token,
        "POST",
        "/api/account/cards/card_HLB_A401/status",
        freezePayload,
      ),
    );
    const frozen = await call(
      token.access_token,
      "POST",
      "/api/account/cards/card_HLB_A401/status",
      freezePayload,
      proposal,
    );
    expect(frozen.json().data.card).toMatchObject({
      status: "frozen",
      version: 2,
    });
    const stale = await call(
      token.access_token,
      "POST",
      "/api/account/cards/card_HLB_A401/status",
      { status: "active", expected_version: 1 },
    );
    expect(stale.json().error).toBe("card_changed");
    const unfreezePayload = { status: "active", expected_version: 2 };
    const unfreeze = operation(
      await call(
        token.access_token,
        "POST",
        "/api/account/cards/card_HLB_A401/status",
        unfreezePayload,
      ),
    );
    const active = await call(
      token.access_token,
      "POST",
      "/api/account/cards/card_HLB_A401/status",
      unfreezePayload,
      unfreeze,
    );
    expect(active.json().data.card).toMatchObject({
      status: "active",
      version: 3,
    });
    const inactive = await call(
      token.access_token,
      "POST",
      "/api/account/cards/card_HLB_A402/status",
      { status: "frozen", expected_version: 1 },
    );
    expect(inactive.json().error).toBe("card_inactive");
  });

  it("edits transaction categories and creates then updates a budget through approvals", async () => {
    const { sign, call } = await setup();
    const token = await sign("elena", all);
    const categoryPayload = { category: "dining", expected_version: 1 };
    const categoryOp = operation(
      await call(
        token.access_token,
        "POST",
        "/api/account/transactions/txn_HLB_A301/category",
        categoryPayload,
      ),
    );
    const categorized = await call(
      token.access_token,
      "POST",
      "/api/account/transactions/txn_HLB_A301/category",
      categoryPayload,
      categoryOp,
    );
    expect(categorized.json().data.transaction).toMatchObject({
      category: "dining",
      version: 2,
    });
    const robin = await sign("robin", all);
    const pending = await call(
      robin.access_token,
      "POST",
      "/api/account/transactions/txn_HLB_J302/category",
      categoryPayload,
    );
    expect(pending.statusCode).toBe(409);
    expect(pending.json().error).toBe("transaction_pending");

    const createPayload = {
      name: "Harbor trips",
      category: "travel",
      limit_cents: 90000,
      month: "2026-12",
      idempotency_key: "budget-create-01",
    };
    const createOp = operation(
      await call(
        token.access_token,
        "POST",
        "/api/account/budgets",
        createPayload,
      ),
    );
    const created = await call(
      token.access_token,
      "POST",
      "/api/account/budgets",
      createPayload,
      createOp,
    );
    expect(created.statusCode).toBe(200);
    const budget = created.json().data.budget;
    const updatePayload = {
      name: "Coastal travel",
      limit_cents: 120000,
      expected_version: 1,
    };
    const updateOp = operation(
      await call(
        token.access_token,
        "POST",
        `/api/account/budgets/${budget.id}`,
        updatePayload,
      ),
    );
    const updated = await call(
      token.access_token,
      "POST",
      `/api/account/budgets/${budget.id}`,
      updatePayload,
      updateOp,
    );
    expect(updated.json().data.budget).toMatchObject({
      name: "Coastal travel",
      limit_cents: 120000,
      version: 2,
    });
  });

  it("requires Operations v3 for every mutation", async () => {
    const { sign, call } = await setup();
    const token = await sign("elena", all);
    const response = await call(
      token.access_token,
      "POST",
      "/api/account/cards/card_HLB_A401/status",
      { status: "frozen", expected_version: 1 },
      undefined,
      "usr_harborline",
      { "Poppy-Extensions": "" },
    );
    expect(response.statusCode).toBe(403);
    expect(response.json()).toEqual({
      error: "extension_required",
      extension: "operations",
    });
  });

  it("serves a customer portal that observes the same approved API state", async () => {
    const { sign, call } = await setup();
    const token = await sign("elena", all);
    const payload = {
      source_account_id: "acc_HLB_A100",
      destination_account_id: "acc_HLB_A200",
      amount_cents: 50000,
      idempotency_key: "portal-transfer-01",
    };
    const op = operation(
      await call(token.access_token, "POST", "/api/account/transfers", payload),
    );
    await call(
      token.access_token,
      "POST",
      "/api/account/transfers",
      payload,
      op,
    );
    const login = await inject("/site/login");
    const loginCookie = String(login.headers["set-cookie"]).split(";")[0]!;
    const signed = await inject({
      method: "POST",
      url: "/site/login",
      headers: { cookie: loginCookie, origin },
      payload: { account: "elena", login_token: loginCookie.split("=")[1] },
    });
    const portalCookie = String(signed.headers["set-cookie"])
      .split(",")
      .find((value) => value.includes("harborline_web="))!
      .trim()
      .split(";")[0]!;
    const state = await inject({
      url: "/site/state",
      headers: { cookie: portalCookie },
    });
    expect(state.statusCode).toBe(200);
    expect(state.json().accounts).toMatchObject([
      { id: "acc_HLB_A100", balance_cents: 1234500 },
      { id: "acc_HLB_A200", balance_cents: 4300000 },
    ]);
    expect(state.json().activity[0].state).toBe("succeeded");
    expect(state.json().note).toContain("No real money moves");
  });

  it("lists the connected agents with the portal's state, in the consent page's words, and drops one when it is disconnected", async () => {
    const { sign } = await setup();
    await sign(
      "elena",
      ["accounts:read", "payments:request", "offline_access"],
      { allowOffline: true },
    );
    const login = await inject("/site/login");
    const loginCookie = String(login.headers["set-cookie"]).split(";")[0]!;
    const signed = await inject({
      method: "POST",
      url: "/site/login",
      headers: { cookie: loginCookie, origin },
      payload: { account: "elena", login_token: loginCookie.split("=")[1] },
    });
    const cookie = String(signed.headers["set-cookie"])
      .split(",")
      .find((value) => value.includes("harborline_web="))!
      .trim()
      .split(";")[0]!;
    // The portal's own two-second read of the account carries the list.
    const agents = async () =>
      (await inject({ url: "/site/state", headers: { cookie } })).json()
        .agents as Array<Record<string, unknown>>;
    const listed = await agents();
    expect(listed).toMatchObject([
      {
        name: "Iris",
        host: "localhost:3000",
        client: "http://localhost:3000/agent/client.json",
        permissions: [
          "Read: Owned accounts and balances.",
          "Propose changes: Request an outgoing payment.",
          "While you're away: Keep the agent connected.",
        ],
        expires: expect.stringMatching(
          /^[A-Z][a-z]{2} \d{1,2}, \d{2}:\d{2} UTC$/,
        ),
      },
    ]);
    // Nothing to press to see it.
    const page = await inject({ url: "/account", headers: { cookie } });
    expect(page.body).toContain("<h2>Connected agents</h2>");
    expect(page.body).not.toContain("load-access");
    const revoked = await inject({
      method: "POST",
      url: `/site/access/${String(listed[0]!.id)}/revoke`,
      headers: { cookie, origin, "x-harborline-account": "elena" },
    });
    expect(revoked.statusCode).toBe(200);
    expect(await agents()).toEqual([]);
  });

  it("keeps the customer's record of a request and of who approved it after the gateway has forgotten the operation", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const { sign, call } = await setup();
      const token = await sign("elena", all);
      const transfer = (key: string, approval?: Parameters<typeof call>[4]) =>
        call(
          token.access_token,
          "POST",
          "/api/account/transfers",
          {
            source_account_id: "acc_HLB_A100",
            destination_account_id: "acc_HLB_A200",
            amount_cents: 50000,
            idempotency_key: key,
          },
          approval,
        );
      // Harborline declines the agent's own approval, then takes Elena's.
      const op = operation(await transfer("history-01"));
      expect(
        (await transfer("history-01", { ...op, approver: "agent" })).statusCode,
      ).toBe(403);
      expect((await transfer("history-01", op)).statusCode).toBe(200);
      const login = await inject("/site/login");
      const loginCookie = String(login.headers["set-cookie"]).split(";")[0]!;
      const signed = await inject({
        method: "POST",
        url: "/site/login",
        headers: { cookie: loginCookie, origin },
        payload: { account: "elena", login_token: loginCookie.split("=")[1] },
      });
      const cookie = String(signed.headers["set-cookie"])
        .split(",")
        .find((value) => value.includes("harborline_web="))!
        .trim()
        .split(";")[0]!;
      const activity = async () =>
        (await inject({ url: "/site/state", headers: { cookie } })).json()
          .activity as Array<Record<string, unknown>>;
      const applied = {
        state: "succeeded",
        approver: "user",
        summary: op.summary,
      };
      expect((await activity())[0]).toMatchObject(applied);

      // Eleven minutes on, the next request makes the gateway forget the
      // performed operation. The customer's record of it stays.
      vi.setSystemTime(Date.now() + 11 * 60000);
      const next = operation(await transfer("history-02"));
      const later = await activity();
      expect(later).toHaveLength(3);
      expect(later[0]).toMatchObject({
        state: "proposed",
        summary: next.summary,
      });
      expect(later[1]).toMatchObject(applied);
      expect(later[1]!.when).toMatch(
        /^[A-Z][a-z]{2} \d{1,2}, \d{2}:\d{2} UTC$/,
      );
      // The proposal that waits says until when, and what a decline in the
      // agent, which the Company is not told about, means.
      expect(later[0]!.when).toMatch(
        /^[A-Z][a-z]{2} \d{1,2}, \d{2}:\d{2} UTC$/,
      );
      expect(later[0]!.result).toBe(
        `It waits for your approval in your agent until ${later[0]!.when}. If you decline it there or let it run out, no fictional state changes. Your agent does not tell us when you decline, so it shows as awaiting until then.`,
      );
      expect(later[2]).toMatchObject({
        state: "declined",
        approver: "agent",
        summary: op.summary,
        result: expect.stringContaining("only when you approve it yourself"),
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("records an approved payment the balance no longer covers, and leaves the proposal to be approved once", async () => {
    const { sign, call } = await setup();
    const token = await sign("robin", all);
    const pay = (approval?: Parameters<typeof call>[4]) =>
      call(
        token.access_token,
        "POST",
        "/api/account/payments",
        {
          source_account_id: "acc_HLB_J100",
          recipient_id: "rcp_HLB_J501",
          amount_cents: 200000,
          memo: "Deposit",
          idempotency_key: "payment-refused-01",
        },
        approval,
      );
    /** An approved transfer of USD 2,500.00 between Robin's accounts. */
    const move = async (from: string, to: string, key: string) => {
      const payload = {
        source_account_id: from,
        destination_account_id: to,
        amount_cents: 250000,
        idempotency_key: key,
      };
      const op = operation(
        await call(
          token.access_token,
          "POST",
          "/api/account/transfers",
          payload,
        ),
      );
      expect(
        (
          await call(
            token.access_token,
            "POST",
            "/api/account/transfers",
            payload,
            op,
          )
        ).statusCode,
      ).toBe(200);
    };
    const login = await inject("/site/login");
    const loginCookie = String(login.headers["set-cookie"]).split(";")[0]!;
    const signed = await inject({
      method: "POST",
      url: "/site/login",
      headers: { cookie: loginCookie, origin },
      payload: { account: "robin", login_token: loginCookie.split("=")[1] },
    });
    const cookie = String(signed.headers["set-cookie"])
      .split(",")
      .find((value) => value.includes("harborline_web="))!
      .trim()
      .split(";")[0]!;
    const activity = async () =>
      (await inject({ url: "/site/state", headers: { cookie } })).json()
        .activity as Array<Record<string, unknown>>;

    // Proposed with USD 3,827.40 in the account; USD 1,327.40 is left when
    // Robin approves it.
    const op = operation(await pay());
    await move("acc_HLB_J100", "acc_HLB_J200", "refused-out-01");
    const refused = await pay(op);
    expect(refused.statusCode).toBe(409);
    expect(refused.json()).toEqual({
      error: "insufficient_funds",
      available_cents: 132740,
      currency: "USD",
    });
    const attempt = {
      state: "refused",
      approver: "user",
      summary: op.summary,
      result:
        "Everyday checking had USD 1327.40 available when this was approved, less than the payment. No fictional state changed.",
      when: expect.stringMatching(/^[A-Z][a-z]{2} \d{1,2}, \d{2}:\d{2} UTC$/),
    };
    expect(await activity()).toMatchObject([
      // The proposal still waits: it can be approved until it expires.
      { state: "proposed", summary: op.summary },
      attempt,
      { state: "succeeded" },
    ]);
    // The same request without an approval is not an attempt to record.
    expect((await pay()).statusCode).toBe(409);
    expect(await activity()).toHaveLength(3);

    // With the money back, the payment is proposed on the account as it is
    // now and made once: the refused attempt used nothing up.
    await move("acc_HLB_J200", "acc_HLB_J100", "refused-back-01");
    const again = await pay(op);
    expect(again.statusCode).toBe(403);
    const paid = await pay(operation(again));
    expect(paid.statusCode).toBe(200);
    expect(paid.json().data.account.balance_cents).toBe(182740);
    expect((await pay(operation(again))).json()).toEqual(paid.json());
    expect((await activity()).map((item) => item.state)).toEqual([
      "succeeded",
      "succeeded",
      "refused",
      "succeeded",
    ]);
    expect((await activity())[2]).toMatchObject(attempt);
  });

  it("accepts the login form after a restart, and gives a form without its token a page with a way back", async () => {
    const load = restartingStore();
    await setup({ store: load(), isolation: "visitor" });
    // A browser the site has seen: opening the form again saves nothing.
    const first = await lab.app.request("/site/login");
    const browser = first.headers
      .getSetCookie()
      .find((entry) => entry.includes("pap_browser="))!
      .split(";")[0]!;
    const page = await lab.app.request("/site/login", {
      headers: { cookie: browser },
    });
    const login = page.headers
      .getSetCookie()
      .find((entry) => entry.startsWith("harborline_login="))!
      .split(";")[0]!;
    const post = (fields: Record<string, string>) =>
      lab.app.request("/site/login", {
        method: "POST",
        headers: {
          cookie: `${browser}; ${login}`,
          origin,
          "content-type": "application/x-www-form-urlencoded",
        },
        body: new URLSearchParams({ account: "robin", ...fields }).toString(),
      });
    // The Durable Object was dropped from memory while the form was open.
    await setup({ store: load(), isolation: "visitor" });
    const refused = await post({});
    expect(refused.status).toBe(403);
    const html = await refused.text();
    expect(html).toContain("This login page has expired.");
    expect(html).toContain(
      '<a href="/site/login">Open the login page again</a>',
    );
    const entered = await post({ login_token: login.split("=")[1]! });
    expect(entered.status).toBe(302);
    expect(entered.headers.get("location")).toBe("/account");
    // The form is used up.
    expect(
      entered.headers
        .getSetCookie()
        .some((entry) => entry.startsWith("harborline_login=;")),
    ).toBe(true);
  });

  it("enforces scopes on percent-encoded paths and fails closed on unmatched account routes", async () => {
    const { sign, call } = await setup();
    const accountsOnly = await sign("elena", ["accounts:read"]);
    const transactions = await call(
      accountsOnly.access_token,
      "GET",
      "/api/account/%74ransactions",
    );
    expect(transactions.statusCode).toBe(403);
    expect(transactions.headers["www-authenticate"]).toContain(
      'scope="transactions:read"',
    );
    const payments = await call(
      accountsOnly.access_token,
      "POST",
      "/api/account/%70ayments",
      {
        source_account_id: "acc_HLB_A100",
        recipient_id: "rcp_electric",
        amount_cents: 500,
        memo: "test",
        idempotency_key: "encoded-pay-0001",
      },
    );
    expect(payments.statusCode).toBe(403);
    expect(payments.headers["www-authenticate"]).toContain("payments:request");
    for (const [method, url] of [
      ["GET", "/api/account/unknown"],
      ["POST", "/api/account/unknown"],
    ] as const) {
      const unmatched = await call(accountsOnly.access_token, method, url);
      expect(unmatched.statusCode).toBe(403);
      expect(unmatched.headers["www-authenticate"]).toContain(
        "payments:request",
      );
    }
    expect(
      harborline.requiredScopes?.({
        path: "/api/account/accounts",
        method: "HEAD",
      }),
    ).toEqual(["accounts:read"]);
    expect(
      harborline.requiredScopes?.({
        path: "/fdx/v6/accounts",
        method: "HEAD",
      }),
    ).toEqual(["fdx:ACCOUNT_BASIC"]);
  });
});
