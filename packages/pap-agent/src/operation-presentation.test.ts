import { it, expect } from "vitest";
import {
  differenceText,
  money,
  termDifferences,
  changes,
  termValue,
  operationTitle,
  outcome,
  type ReviewOperation,
} from "./operation-presentation";
const op = (terms: Record<string, unknown>) => ({ terms }) as ReviewOperation;
it("labels support proposals without inventing historical case state", () => {
  expect(
    operationTitle(
      op({
        kind: "support_case",
        case_id: "case_1",
        subject: "Question",
        message: "Details",
      }),
    ),
  ).toBe("Open support request");
  expect(
    operationTitle(
      op({
        order_id: "ord_LNB0907",
        dish_id: "gyoza",
        quantity: 1,
        refund_cents: 800,
      }),
    ),
  ).toBe("Review refund");
  expect(
    operationTitle(
      op({
        kind: "support_resolution",
        case_id: "case_1",
        from_status: "open",
        to_status: "resolved",
      }),
    ),
  ).toBe("Close support case");
  expect(
    changes(
      op({
        kind: "support_resolution",
        case_id: "case_1",
        from_status: "open",
        to_status: "resolved",
      }),
    ),
  ).toEqual([{ label: "Case status", before: "open", after: "resolved" }]);
  expect(changes(op({ kind: "support_resolution" }))).toEqual([]);
});
it("shows exact profile fields and labels missing before values", () => {
  const proposal = op({
    kind: "profile_change",
    before_profile: {
      name: "Elena",
      email: "a@example.invalid",
      address: "Old demo address",
    },
    after_profile: {
      name: "Elena Demo",
      email: "a@example.invalid",
      address: "New demo address",
    },
  });
  expect(operationTitle(proposal)).toBe("Update profile");
  expect(changes(proposal)[2]).toEqual({
    label: "Address",
    before: "Old demo address",
    after: "New demo address",
  });
  expect(
    changes(
      op({
        kind: "profile_change",
        before_profile: {},
        after_profile: { name: "Elena" },
      }),
    )[0]!.before,
  ).toBe("Not provided");
});
it("formats cents without losing zero or inventing currency", () => {
  expect(money(0, "USD")).toBe("$0.00");
  expect(money(1950, "USD")).toBe("$19.50");
  expect(money(100, undefined)).toContain("currency not provided");
});
it("shows exact before/after quantities and removal, not guessed old values", () => {
  expect(
    changes(
      op({
        kind: "basket",
        product_name: "Oranges",
        from_quantity: 2,
        quantity: 0,
        unit: "bag",
      }),
    ),
  ).toEqual([{ label: "Basket · Oranges", before: "2 bag", after: "Removed" }]);
  expect(
    changes(op({ kind: "basket", quantity: 1, product_name: "Oranges" }))[0]!
      .before,
  ).toBe("Not provided");
});
it("shows days as changes and items as readable prices, never raw JSON", () => {
  expect(
    changes(op({ kind: "delivery", from: "Thursday", to: "Saturday" }))[0],
  ).toMatchObject({ before: "Thursday", after: "Saturday" });
  expect(
    termValue(
      "items",
      [{ quantity: 2, name: "Oranges", unit: "bag", line_total_cents: 900 }],
      { currency: "USD" },
    ),
  ).toBe("2 × Oranges (bag) · $9.00");
  expect(termValue("items", [], {})).toBe("No items");
});

import {
  amountToApprove,
  approvalTotal,
  summaryDisagreements,
} from "./operation-presentation";

it("names the amount an approval commits to", () => {
  const op = {
    operation_id: "op_1",
    revision: "1",
    state: "proposed",
    expires_at: "2099-01-01T00:00:00Z",
    terms: { total_cents: 1450, currency: "USD" },
  };
  expect(approvalTotal(op)?.label).toBe("$14.50");
  expect(approvalTotal({ ...op, terms: {} })).toBeNull();
});

it("flags a summary that quotes an amount the terms lack", () => {
  const op = {
    operation_id: "op_1",
    revision: "1",
    state: "proposed",
    expires_at: "2099-01-01T00:00:00Z",
    terms: { subtotal_cents: 1000, total_cents: 1450, currency: "USD" },
  };
  expect(summaryDisagreements({ ...op, summary: "Order for $14.50." })).toEqual(
    [],
  );
  expect(
    summaryDisagreements({ ...op, summary: "Order for $9.99 total." }),
  ).toHaveLength(1);
  expect(summaryDisagreements({ ...op, summary: "No amounts here." })).toEqual(
    [],
  );
});

import { needsYou } from "./operation-presentation";

const pending = (terms: Record<string, unknown>, extra = {}) => ({
  operation_id: "op_1",
  revision: "1",
  state: "proposed",
  expires_at: new Date(Date.now() + 60_000).toISOString(),
  terms,
  ...extra,
});

it("says which operations wait for the User", () => {
  expect(needsYou(pending({}))).toBe(true);
  expect(needsYou(pending({}, { state: "uncertain" }))).toBe(true);
  expect(needsYou(pending({}, { state: "succeeded" }))).toBe(false);
  expect(needsYou(pending({}, { expires_at: "2000-01-01T00:00:00Z" }))).toBe(
    false,
  );
});

import { waitsAgain } from "./operation-presentation";

it("says in a few words why a proposal waits again", () => {
  const op = pending({ amount_cents: 2500, currency: "USD" });
  const refused = {
    notPerformed: "refused" as const,
    result: { summary: "The Company refused this request (HTTP 409)." },
  };
  // Nobody has answered it yet.
  expect(waitsAgain(op)).toBe("");
  expect(waitsAgain(op, null)).toBe("");
  // An approval was sent and nothing was performed.
  expect(waitsAgain({ ...op, ...refused })).toBe("Last approval refused");
  expect(
    waitsAgain({
      ...op,
      notPerformed: "new_terms",
      result: { summary: "The Company returned these new terms." },
    }),
  ).toBe("Came back with new terms");
  // New terms in answer to Iris's approval come without a sentence, and
  // the mark stays when the terms are asked for again.
  expect(
    waitsAgain({ ...op, notPerformed: "new_terms", agentSuperseded: true }),
  ).toBe("Came back with new terms");
  expect(waitsAgain({ ...op, agentSuperseded: true })).toBe(
    "Came back with new terms",
  );
  expect(waitsAgain({ ...op, agentDeclined: {} })).toBe(
    "Iris’s approval declined",
  );
  // What became of the approval sent last comes first: the User's own,
  // refused after the Company had declined or answered Iris's.
  expect(waitsAgain({ ...op, agentDeclined: {}, ...refused })).toBe(
    "Last approval refused",
  );
  expect(waitsAgain({ ...op, agentSuperseded: true, ...refused })).toBe(
    "Last approval refused",
  );
  // The standing instruction left it to the User, and nothing else happened.
  expect(waitsAgain(op, "the amount is over your limit")).toBe(
    "Standing instruction did not apply",
  );
  expect(
    waitsAgain(
      { ...op, agentDeclined: {} },
      "Harborline Bank declined the approval Iris sent on it",
    ),
  ).toBe("Iris’s approval declined");
});

import { ownLayout, termRows } from "./operation-presentation";
import {
  approvalQuestion,
  firstChange,
  spokenProposal,
} from "./approval-question";

// The Companies' terms, as their own code writes them.
const usd = { currency: "USD" };
const northwind = {
  booking: {
    flight_id: "flt_na118_20270518",
    flight_number: "NA 118",
    route: "Boston (BOS) -> New York (JFK)",
    departure: "2027-05-18T08:20:00-04:00",
    arrival: "2027-05-18T09:30:00-04:00",
    fare: "Flex",
    fare_code: "FLEX",
    cabin: "Economy",
    seat: null,
    checked_bags: 1,
    total_cents: 31200,
    ...usd,
    inventory_version: 1,
    cancellation: "Fictional fare terms",
    payment: "Simulated charge; fictional booking only",
  },
  upgrade: {
    booking_reference: "NW7K2P",
    booking_version: 1,
    offer_id: "upg_elena_1",
    flight_id: "flt_na118_20270518",
    inventory_version: 1,
    from_cabin: "Economy",
    to_cabin: "Business",
    amount_due_cents: 24800,
    ...usd,
    refund_terms:
      "The fictional upgrade is refundable only if Northwind Air cancels this segment.",
    payment: "Simulated card on file — no real charge",
  },
  bag: {
    booking_reference: "NW7K2P",
    booking_version: 2,
    flight_id: "flt_na402_20270518",
    current_checked_bags: 1,
    additional_pieces: 1,
    new_checked_bags: 2,
    amount_due_cents: 4500,
    ...usd,
    refund_terms:
      "The fictional bag fee is refundable until 24 hours before departure; no real payment is taken.",
    payment: "Simulated card on file — no real charge",
  },
  seat: {
    booking_reference: "NW7K2P",
    booking_version: 1,
    flight_id: "flt_na118_20270518",
    inventory_version: 1,
    from_seat: null,
    to_seat: "14C",
    fee_cents: 0,
    ...usd,
    reversibility:
      "May be changed again while another standard seat is available.",
    payment: "No payment; fictional booking only",
  },
  flightChange: (amount_due_cents: number, refund_cents: number) => ({
    booking_reference: "NW7K2P",
    booking_version: 1,
    old_flight_id: "flt_na118_20270518",
    new_flight_id: "flt_na120_20270518",
    old_inventory_version: 1,
    new_inventory_version: 1,
    from: {
      flight_number: "NA 118",
      departure: "2027-05-18T08:20:00-04:00",
      fare_cents: 31200,
      seat: "12A",
      cabin: "Economy",
    },
    to: {
      flight_number: "NA 120",
      departure: "2027-05-18T13:05:00-04:00",
      fare_cents: 35000,
      seat: "9C",
      cabin: "Economy",
    },
    change_fee_cents: 7500,
    fare_difference_cents: 3800,
    amount_due_cents,
    refund_cents,
    ...usd,
    seat: "The current seat does not carry over; standard seat 9C is assigned on NA 120.",
    payment: "Simulated card on file — no real charge or refund",
  }),
  cancel: {
    booking_reference: "NW7K2P",
    booking_version: 1,
    fare: "Flex",
    paid_cents: 62400,
    cancellation_fee_cents: 5000,
    refund_cents: 57400,
    ...usd,
    refund_method: "Simulated return to the card on file",
  },
};
const harborline = {
  transfer: {
    source_account_id: "acct_checking",
    destination_account_id: "acct_savings",
    amount_cents: 2500,
    idempotency_key: "demo-transfer-1",
    source_name: "Operating checking",
    destination_name: "Reserve savings",
    source_version: 4,
    destination_version: 2,
    source_balance_before_cents: 1172000,
    source_balance_after_cents: 1169500,
    destination_balance_before_cents: 4350000,
    destination_balance_after_cents: 4352500,
    ...usd,
    notice:
      "Fictional Harborline Bank data. No real money moves; never enter real banking data or credentials.",
  },
  payment: {
    source_account_id: "acct_checking",
    recipient_id: "rcp_landlord",
    amount_cents: 12500,
    memo: "June rent share",
    idempotency_key: "demo-payment-1",
    source_account_version: 4,
    source_balance_before_cents: 1172000,
    source_balance_after_cents: 1159500,
    recipient_name: "Maple Court Rentals",
    recipient_account_last4: "4471",
    recipient_version: 1,
    fee_cents: 0,
    ...usd,
    execution: "Immediate fictional payment after approval",
  },
  category: {
    transaction_id: "txn_1",
    description: "Harbor Grocer",
    amount_cents: -5420,
    ...usd,
    from_category: "groceries",
    to_category: "dining",
    transaction_version: 1,
  },
  budget: {
    budget_id: "bud_1",
    month: "2027-05",
    category: "dining",
    budget_version: 2,
    from_name: "Dining",
    to_name: "Eating out",
    from_limit_cents: 40000,
    to_limit_cents: 30000,
    spent_cents: 12000,
    ...usd,
  },
};
const lantern = {
  order: {
    order_id: "ord_LNB1001",
    order_version: 1,
    from_slot: "fri-1830",
    to_slot: "sun-1300",
    lines: { "shoyu-ramen": 2, edamame: 1, "matcha-ice": 1 },
    before_total_cents: 3700,
    new_total_cents: 4300,
    price_difference_cents: 600,
    ...usd,
    payment: "Simulated card on file — no real charge",
  },
  refund: {
    order_id: "ord_LNB0907",
    dish_id: "gyoza",
    quantity: 1,
    refund_cents: 800,
    ...usd,
    method: "Simulated refund to the card used for the order",
  },
};
const juniperCheckout = {
  kind: "checkout",
  tax_cents: 0,
  items: [{ quantity: 2, name: "Oranges", unit: "bag", line_total_cents: 900 }],
  subtotal_cents: 900,
  delivery_fee_cents: 500,
  total_cents: 1400,
  ...usd,
  delivery_day: "Saturday",
};
const headline = (terms: Record<string, unknown>) => {
  const total = approvalTotal(pending(terms));
  return total && `${total.text} ${total.label}`;
};

it("leads with what the customer pays or moves, labelled by its field", () => {
  expect(headline(northwind.upgrade)).toBe("Amount due $248.00");
  expect(headline(northwind.bag)).toBe("Amount due $45.00");
  expect(headline(harborline.transfer)).toBe("Amount $25.00");
  expect(headline(harborline.payment)).toBe("Amount $125.00");
  // What is due leads even beside a refund of zero; a refund leads only
  // where nothing is due.
  expect(headline(northwind.flightChange(11300, 0))).toBe("Amount due $113.00");
  expect(headline(northwind.flightChange(0, 2500))).toBe("Refund $25.00");
  expect(headline(northwind.cancel)).toBe("Refund $574.00");
  // Lantern's and Juniper's cards lead as they always have.
  expect(headline(lantern.order)).toBe("Total $43.00");
  expect(headline(lantern.refund)).toBe("Refund $8.00");
  expect(headline(juniperCheckout)).toBe("Total $14.00");
});

it("presents Northwind's new booking as a flight to book with a total", () => {
  const op = pending(northwind.booking);
  const question = approvalQuestion(
    [{ op, company: "Northwind Air" }],
    [],
    Date.now(),
  )!;
  expect(question.text).toContain("Northwind Air wants to book flight NA 118");
  expect(question.text).toContain("Total: $312.00.");
  expect(question.spoken).toContain("book flight NA 118, for 312 dollars");
  expect(amountToApprove(op)?.label).toBe("$312.00");
  expect(termRows(op).rows).toContainEqual({
    key: "flight_number",
    label: "Flight number",
    value: "NA 118",
  });
});

it("speaks a booking refund as money coming back, not a charge", () => {
  const op = pending(northwind.flightChange(0, 31200));
  const question = approvalQuestion(
    [{ op, company: "Northwind Air" }],
    [],
    Date.now(),
  )!;
  expect(operationTitle(op)).toBe("Review refund");
  expect(question.text).toContain("Refund: $312.00.");
  expect(question.spoken).toContain("with a refund of 312 dollars");
  expect(question.spoken).not.toContain("for 312 dollars");
});

it("presents a positive posted credit as information, not an approval amount", () => {
  const op = pending({
    transaction_id: "txn_1",
    transaction_version: 1,
    description: "Credit from cafe",
    amount_cents: 5420,
    currency: "USD",
    from_category: "Other",
    to_category: "Dining",
  });
  const question = approvalQuestion(
    [{ op, company: "Harborline Bank" }],
    [],
    Date.now(),
  )!;
  expect(amountToApprove(op)).toBeNull();
  expect(question.text).toContain("Posted transaction amount: $54.20.");
  expect(question.spoken).toContain(
    "Posted transaction amount: 54 dollars 20.",
  );
  expect(question.spoken).toContain(
    "Changing the category does not move money.",
  );
  expect(question.spoken).not.toContain("for 54 dollars");
});

it("preserves Northwind's optional upgrade notice on a flight change", () => {
  const upgrade =
    "The upgrade offer for NA 118 does not carry over and is withdrawn.";
  const op = pending({ ...northwind.flightChange(11300, 0), upgrade });
  expect(amountToApprove(op)?.label).toBe("$113.00");
  expect(termRows(op).rows).toContainEqual({
    key: "upgrade",
    label: "Upgrade",
    value: upgrade,
  });
});

it("reads the refund amount for Lantern's whole order as well as a single dish", () => {
  const terms = {
    order_id: "ord_LNB0907",
    lines: { gyoza: 1, ramen: 2 },
    refund_cents: 4300,
    ...usd,
    method: lantern.refund.method,
  };
  const op = pending(terms);
  expect(operationTitle(op)).toBe("Review refund");
  expect(amountToApprove(op)?.label).toBe("$43.00");
  const question = approvalQuestion(
    [{ op, company: "Lantern Noodle Bar" }],
    [],
    Date.now(),
  )!;
  expect(question.text).toContain("Refund: $43.00.");
  expect(question.spoken).toContain("a refund of 43 dollars for your order");
  const unfamiliar = pending({ ...terms, lines: { gyoza: { quantity: 1 } } });
  const genericQuestion = approvalQuestion(
    [{ op: unfamiliar, company: "Lantern Noodle Bar" }],
    [],
    Date.now(),
  )!;
  expect(genericQuestion.text).toContain("Review its exact terms");
  expect(genericQuestion.text).not.toContain("$43.00");
  expect(amountToApprove(unfamiliar)).toBeNull();
  expect(termRows(unfamiliar).rows).toContainEqual({
    key: "lines",
    label: "lines",
    value: '{"gyoza":{"quantity":1}}',
  });
});

it("names an order's new total on the card only when it is more than before", () => {
  const card = (terms: Record<string, unknown>) => {
    const total = amountToApprove(pending(terms));
    return total && `${total.text} ${total.label}`;
  };
  // A dish added: the order comes to more, as the card has always said.
  expect(card(lantern.order)).toBe("Total $43.00");
  // A dish removed: $6.00 comes back, and nobody pays $37.00.
  const cheaper = {
    ...lantern.order,
    before_total_cents: 4300,
    new_total_cents: 3700,
    price_difference_cents: -600,
  };
  expect(card(cheaper)).toBeNull();
  // Only the slot moves: approving costs nothing.
  expect(
    card({
      ...lantern.order,
      new_total_cents: 3700,
      price_difference_cents: 0,
    }),
  ).toBeNull();
  // The order's total is still the amount of these terms.
  expect(headline(cheaper)).toBe("Total $37.00");
  // Every other amount leads its card as it is.
  for (const terms of [
    northwind.upgrade,
    northwind.bag,
    northwind.flightChange(11300, 0),
    northwind.flightChange(0, 2500),
    northwind.cancel,
    harborline.transfer,
    harborline.payment,
    lantern.refund,
    juniperCheckout,
  ]) {
    expect(card(terms)).not.toBeNull();
    expect(card(terms)).toBe(headline(terms));
  }
  for (const terms of [
    northwind.seat,
    harborline.category,
    harborline.budget,
    { new_total_cents: 3700, ...usd },
  ])
    expect(card(terms)).toBeNull();
});

it("names no amount where the terms hold none to pay or move", () => {
  // A fee of zero, a posted transaction's amount, a budget's limits.
  expect(headline(northwind.seat)).toBeNull();
  expect(headline(harborline.category)).toBeNull();
  expect(headline(harborline.budget)).toBeNull();
});

it("calls it a refund only where the refund is the amount", () => {
  const title = (terms: Record<string, unknown>) =>
    operationTitle(pending(terms));
  expect(title(northwind.flightChange(11300, 0))).toBe(
    "Review Company proposal",
  );
  expect(title(northwind.flightChange(0, 2500))).toBe("Review refund");
  expect(title(lantern.refund)).toBe("Review refund");
  expect(title(lantern.order)).toBe("Review order change");
});

it("keeps Lantern's and Juniper's own layouts and reads the others from their shape", () => {
  for (const terms of [lantern.order, lantern.refund, juniperCheckout])
    expect(ownLayout(pending(terms))).toBe(true);
  for (const terms of [
    ...Object.values(northwind).map((t) =>
      typeof t === "function" ? t(0, 0) : t,
    ),
    ...Object.values(harborline),
  ])
    expect(ownLayout(pending(terms))).toBe(false);
});

it("reads an airline's terms as rows without knowing the airline", () => {
  expect(termRows(pending(northwind.upgrade))).toEqual({
    changes: [{ label: "Cabin", before: "Economy", after: "Business" }],
    rows: [
      { key: "booking_reference", label: "Booking reference", value: "NW7K2P" },
      { key: "amount_due_cents", label: "Amount due", value: "$248.00" },
      {
        key: "refund_terms",
        label: "Refund terms",
        value: northwind.upgrade.refund_terms,
      },
      {
        key: "payment",
        label: "Payment",
        value: "Simulated card on file — no real charge",
      },
    ],
  });
  const seat = termRows(pending(northwind.seat));
  // The Company named no seat before: said so, not guessed.
  expect(seat.changes).toEqual([
    { label: "Seat", before: "Not provided", after: "14C" },
  ]);
  // A fee is a fee: nothing says it is a change fee.
  expect(seat.rows).toContainEqual({
    key: "fee_cents",
    label: "Fee",
    value: "$0.00",
  });
  expect(
    termRows(pending(northwind.bag)).rows.map((r) => `${r.label}: ${r.value}`),
  ).toEqual([
    "Booking reference: NW7K2P",
    "Current checked bags: 1",
    "Additional pieces: 1",
    "New checked bags: 2",
    "Amount due: $45.00",
    `Refund terms: ${northwind.bag.refund_terms}`,
    "Payment: Simulated card on file — no real charge",
  ]);
  // `from` and `to` with the same fields: each field before and after.
  const change = termRows(pending(northwind.flightChange(11300, 0)));
  expect(change.changes).toEqual([
    { label: "Flight number", before: "NA 118", after: "NA 120" },
    {
      label: "Departure",
      before: "2027-05-18T08:20:00-04:00",
      after: "2027-05-18T13:05:00-04:00",
    },
    { label: "Fare", before: "$312.00", after: "$350.00" },
    { label: "Seat", before: "12A", after: "9C" },
    { label: "Cabin", before: "Economy", after: "Economy" },
  ]);
  expect(change.rows.map((r) => `${r.label}: ${r.value}`)).toEqual([
    "Booking reference: NW7K2P",
    "Change fee: $75.00",
    "Fare difference: $38.00",
    "Amount due: $113.00",
    "Refund: $0.00",
    `Seat: ${northwind.flightChange(11300, 0).seat}`,
    "Payment: Simulated card on file — no real charge or refund",
  ]);
});

it("labels each term as the Company names it, on the card only", () => {
  // Harborline's titles for its payment's terms, from its OpenAPI
  // description of the answer that carries the operation.
  const labels = {
    source_name: "Paying from account",
    recipient_name: "Recipient",
    recipient_account_last4: "Recipient account ending in",
    source_balance_before_cents: "Balance of the paying account",
  };
  const op = {
    ...pending({ ...harborline.payment, source_name: "Operating checking" }),
    labels,
  };
  const payment = termRows(op, { titles: true });
  expect(payment.changes).toEqual([
    {
      label: "Balance of the paying account",
      before: "$11,720.00",
      after: "$11,595.00",
    },
  ]);
  expect(payment.rows.map((r) => `${r.label}: ${r.value}`)).toEqual([
    "Amount: $125.00",
    "Memo: June rent share",
    "Recipient: Maple Court Rentals",
    "Recipient account ending in: 4471",
    "Fee: $0.00",
    "Execution: Immediate fictional payment after approval",
    // Which account pays, in the bank's words: never its internal code.
    "Paying from account: Operating checking",
  ]);
  // Anywhere else, the agent's own labels: a Company's words are never
  // said in the agent's voice.
  expect(termRows(op).changes[0]!.label).toBe("Source balance");
  expect(termRows(op).rows.map((r) => r.label)).toContain("Source name");
  // A label of the Company's is text, one short line: anything else is
  // left for the field's own name.
  const odd = termRows(
    { ...pending({ memo: "x" }), labels: { memo: "Line one\nLine two" } },
    { titles: true },
  );
  expect(odd.rows[0]!.label).toBe("memo");
});

it("never says a Company's label in the agent's own sentences", () => {
  // Harborline names `from_name` "Budget name": the card's label. The
  // agent's question says the change in its own words, in its language.
  const op = {
    ...pending(harborline.budget),
    labels: { from_name: "Budget name", from_limit_cents: "Monthly limit" },
  };
  const at = [{ op, company: "Harborline Bank" }];
  const es = approvalQuestion(at, [], Date.now(), "es")!;
  expect(es.text).toContain("cambiar tu nombre de Dining a Eating out");
  expect(`${es.text} ${es.spoken}`).not.toMatch(/budget name|monthly limit/i);
  expect(spokenProposal(op, "Harborline Bank", "fr")).not.toMatch(
    /budget name|monthly limit/i,
  );
  expect(firstChange(op)).toBe("name from Dining to Eating out");
});

it("omits known bookkeeping in adapted rows but keeps unknown identifiers", () => {
  // The card says which it is in words, its last four digits, and its ID
  // stays in the exact terms.
  const card = termRows(
    pending({
      card_id: "card_1",
      card_last4: "1842",
      card_label: "Debit card",
      from_status: "active",
      to_status: "frozen",
      card_version: 3,
      notice: harborline.transfer.notice,
    }),
  );
  expect(card.changes).toEqual([
    { label: "Status", before: "active", after: "frozen" },
  ]);
  expect(card.rows.map((r) => `${r.label}: ${r.value}`)).toEqual([
    "Card last 4: 1842",
    "Card label: Debit card",
    `Notice: ${harborline.transfer.notice}`,
  ]);
  // A code is no way of saying which flight to a person, even when the
  // terms have nothing else: the summary and the exact terms say it.
  expect(
    termRows(pending(northwind.seat)).rows.map((r) => r.key),
  ).not.toContain("flight_id");
  // A flight change names both flights by number, in `from` and `to`.
  const change = termRows(pending(northwind.flightChange(11300, 0)));
  expect(change.rows.map((r) => r.key)).not.toContain("old_flight_id");
  expect(change.rows.map((r) => r.key)).not.toContain("new_flight_id");
  // A thing the Company's label names ("Meter" for its meter ID) is said
  // by that field.
  const plan = termRows(
    {
      ...pending({
        usage_point_id: "UP-E1",
        meter: "Home",
        effective_date: "2026-12-01",
      }),
      labels: { usage_point_id: "Meter ID" },
    },
    { titles: true },
  );
  expect(plan.rows.map((r) => r.key)).toEqual([
    "usage_point_id",
    "meter",
    "effective_date",
  ]);
  // The generic card does not assume an ID is bookkeeping.
  const moved = pending({ from_meter_id: "m1", to_meter_id: "m2" });
  expect(termRows(moved).rows.map((r) => r.key)).toEqual([
    "from_meter_id",
    "to_meter_id",
  ]);
  expect(firstChange(moved)).toBeUndefined();
});

it("reads a bank's terms as rows: balances before and after, and the accounts by name", () => {
  const transfer = termRows(pending(harborline.transfer));
  expect(transfer.changes).toEqual([
    { label: "Source balance", before: "$11,720.00", after: "$11,695.00" },
    {
      label: "Destination balance",
      before: "$43,500.00",
      after: "$43,525.00",
    },
  ]);
  expect(transfer.rows.map((r) => `${r.label}: ${r.value}`)).toEqual([
    "Amount: $25.00",
    "Source name: Operating checking",
    "Destination name: Reserve savings",
    `Notice: ${harborline.transfer.notice}`,
  ]);
  const payment = termRows(pending(harborline.payment));
  expect(payment.rows.map((r) => `${r.label}: ${r.value}`)).toEqual([
    "Amount: $125.00",
    "Memo: June rent share",
    "Recipient name: Maple Court Rentals",
    "Recipient account last 4: 4471",
    "Fee: $0.00",
    "Execution: Immediate fictional payment after approval",
  ]);
  expect(termRows(pending(harborline.budget)).changes).toEqual([
    { label: "Name", before: "Dining", after: "Eating out" },
    { label: "Limit", before: "$400.00", after: "$300.00" },
  ]);
  expect(termRows(pending(harborline.category)).changes).toEqual([
    { label: "Category", before: "groceries", after: "dining" },
  ]);
});

it("keeps unknown nested fields and amounts as supplied", () => {
  const { changes: none, rows } = termRows(
    pending({
      from: "Thursday",
      to: "Saturday",
      lines: { "shoyu-ramen": 2, edamame: 1 },
      passengers: [{ name: "Elena Maren", seat: "12A", fare_cents: 31200 }],
      price_cents: 500,
    }),
  );
  // `from` and `to` that are not fields of the same thing stay two rows.
  expect(none).toEqual([]);
  expect(
    Object.fromEntries(rows.map((row) => [row.key, JSON.parse(row.value)])),
  ).toEqual({
    from: "Thursday",
    to: "Saturday",
    lines: { "shoyu-ramen": 2, edamame: 1 },
    passengers: [{ name: "Elena Maren", seat: "12A", fare_cents: 31200 }],
    price_cents: 500,
  });
});

it("says a card's own words in the conversation's language, and the Company's values as they are", () => {
  const slot = {
    operation_id: "op_1",
    revision: "r1",
    state: "declined",
    expires_at: new Date(0).toISOString(),
    terms: {
      order_id: "L-1042",
      from_slot: "sat-1230",
      to_slot: "sun-1300",
      from_items: [{ name: "Shoyu ramen", quantity: 1 }],
      to_items: [{ name: "Matcha ice cream", quantity: 1 }],
    },
  } satisfies ReviewOperation;
  expect(operationTitle(slot, "es")).toBe("Revisar el cambio de pedido");
  expect(
    operationTitle(
      op({ kind: "basket", quantity: 1, product_name: "Oranges" }),
      "fr",
    ),
  ).toBe("Mettre à jour le panier");
  expect(changes(slot, "ca")).toEqual([
    { label: "Shoyu ramen", before: "1", after: "Tret", item: true },
    {
      label: "Matcha ice cream",
      before: "No és a la comanda",
      after: "1",
      item: true,
    },
    { label: "Franja d'entrega", before: "sat-1230", after: "sun-1300" },
  ]);
  // English is what the agent's questions read, unchanged.
  expect(changes(slot).at(-1)?.label).toBe("Delivery slot");
  expect(outcome(slot, "declined", "Lantern Noodle Bar", "es").note).toMatch(
    /^La rechazaste, así que .+ no envió ninguna aprobación a Lantern Noodle Bar/,
  );
  expect(
    outcome(
      { ...slot, state: "proposed", notPerformed: "refused" },
      "expired",
      "Lantern Noodle Bar",
      "fr",
    ).note,
  ).toBe(
    "Cette proposition a été approuvée, mais Lantern Noodle Bar a refusé l'approbation et n'a rien fait. Ses conditions ont ensuite expiré. Redemandez la modification pour obtenir de nouvelles conditions.",
  );
  expect(waitsAgain({ ...slot, notPerformed: "new_terms" }, null, "es")).toBe(
    "Volvió con términos nuevos",
  );
});

it("works out what a change changed, item by item, so no model subtracts", () => {
  // Five gyoza became six: one more, never "six added".
  const order = op({
    order_id: "ord_1",
    from_slot: "Sat 12:00",
    to_slot: "Sat 12:00",
    from_items: [
      { name: "Pork gyoza", quantity: 5 },
      { name: "Shoyu ramen", quantity: 2 },
    ],
    to_items: [
      { name: "Pork gyoza", quantity: 6 },
      { name: "Shoyu ramen", quantity: 2 },
      { name: "Matcha ice cream", quantity: 1 },
    ],
    before_total_cents: 4900,
    new_total_cents: 5500,
    currency: "USD",
  });
  const found = termDifferences(order);
  expect(found).toEqual([
    { item: "Pork gyoza", named: true, before: 5, after: 6, difference: 1 },
    {
      item: "Matcha ice cream",
      named: true,
      before: 0,
      after: 1,
      difference: 1,
    },
    {
      item: "Total",
      named: false,
      before: 4900,
      after: 5500,
      difference: 600,
      currency: "USD",
    },
  ]);
  expect(found.map(differenceText)).toEqual([
    "5 → 6 (+1)",
    "0 → 1 (+1)",
    "$49.00 → $55.00 (+$6.00)",
  ]);
  // Any Company's pair of numbers, by the shape of its terms alone; a
  // pair of words, or one that stays the same, is no difference.
  expect(
    termDifferences(
      op({
        from_seats: 3,
        to_seats: 1,
        fee_before_cents: 1250,
        fee_after_cents: 1250,
        from_plan: "basic",
        to_plan: "plus",
        currency: "EUR",
      }),
    ).map((d) => [d.item, differenceText(d)]),
  ).toEqual([["Seats", "3 → 1 (−2)"]]);
  // A field only the terms after the change have is one from nothing.
  expect(
    termDifferences(op({ to_bags: 2, to_plan: "plus" })).map(differenceText),
  ).toEqual(["0 → 2 (+2)"]);
  expect(
    termDifferences(
      op({
        from: { seats: 2 },
        to: { seats: 3, bags: 1, fee_cents: 1500 },
        currency: "USD",
      }),
    ).map((d) => [d.item, differenceText(d)]),
  ).toEqual([
    ["Seats", "2 → 3 (+1)"],
    ["Bags", "0 → 1 (+1)"],
    ["Fee", "$0.00 → $15.00 (+$15.00)"],
  ]);
  // A basket's line; cents in no known currency say nothing.
  expect(
    termDifferences(
      op({
        kind: "basket",
        product_name: "Oat milk",
        from_quantity: 2,
        quantity: 0,
        before_total_cents: 100,
        new_total_cents: 300,
      }),
    ),
  ).toEqual([
    { item: "Oat milk", named: true, before: 2, after: 0, difference: -2 },
  ]);
});

it("does not choose a custom layout from a kind, slot or ID collision", () => {
  for (const terms of [
    { kind: "basket", quantity: 20, sensor_id: "CO₂-7" },
    { order_id: "编号-2", from_slot: "A01", to_slot: "C04" },
    { booking_id: "図書-7", refund_cents: 3500, currency: "JPY" },
    { ...northwind.booking, seat_conditions: { refundable: false } },
    { ...northwind.booking, total_cents: -31200 },
    { ...northwind.flightChange(11300, 0), upgrade: { fee_cents: 2100 } },
    { ...northwind.seat, upgrade: "Not a flight change" },
    {
      ...juniperCheckout,
      items: [{ ...juniperCheckout.items[0], allergy: "arachides" }],
    },
    {
      ...lantern.order,
      cancellation_fee_cents: 4260,
      note: "Las plazas no son reembolsables",
    },
    {
      ...northwind.seat,
      from: { specimen_id: "m1" },
      to: { specimen_id: "m2" },
    },
  ]) {
    const proposal = pending(terms);
    expect(ownLayout(proposal)).toBe(false);
    expect(operationTitle(proposal, "es")).toBe(
      "Revisar la propuesta de la empresa",
    );
    expect(amountToApprove(proposal)).toBeNull();
    expect(termRows(proposal).rows.map((row) => row.key)).toEqual(
      Object.keys(terms),
    );
  }
});

it("exposes every unfamiliar term including IDs, links and nested constraints", () => {
  const terms = {
    specimen_id: "標本-2",
    重量: {
      before: 450,
      after: 420,
      unit: "µg",
      constraints: ["asegurar la humedad", false, null],
    },
    note: "保管条件は未確認\u202e",
    handling_key: "cryo-3",
    safety_url: "https://archive.example/handling",
    empty_field: "",
    max_fee_cents: 7300,
    currency: "MXN",
  };
  const rows = termRows(
    pending(terms, { labels: { 重量: "Masse de l’échantillon" } }),
    { titles: true },
  ).rows;
  expect(rows.find((r) => r.key === "重量")?.label).toBe(
    'Masse de l’échantillon ("重量")',
  );
  expect(
    Object.fromEntries(rows.map((row) => [row.key, JSON.parse(row.value)])),
  ).toEqual(terms);
});
