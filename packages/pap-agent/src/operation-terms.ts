/** Legacy term shapes shared by review and policy. No provider identities,
 * formatting or grants. Recognizing a shape does not authorize a decision. */
const hasOnly = (terms: Record<string, unknown>, keys: string) => {
  const allowed = new Set(keys.split(" "));
  return Object.keys(terms).every((key) => allowed.has(key));
};
const text = (x: unknown) => typeof x === "string" && !!x.trim();
const number = (x: unknown) => typeof x === "number" && Number.isFinite(x);
const nonnegativeInteger = (x: unknown) =>
  typeof x === "number" && Number.isSafeInteger(x) && x >= 0;
const profile = (x: unknown) =>
  !!x &&
  typeof x === "object" &&
  !Array.isArray(x) &&
  hasOnly(x as Record<string, unknown>, "name email address") &&
  Object.values(x).every(text);
const items = (x: unknown, priced = false) =>
  Array.isArray(x) &&
  x.length <= 50 &&
  x.every(
    (item: unknown) =>
      !!item &&
      typeof item === "object" &&
      hasOnly(
        item as Record<string, unknown>,
        priced
          ? "id product_id name quantity unit price line_total_cents stock category image description"
          : "name quantity",
      ) &&
      text((item as Record<string, unknown>).name) &&
      number((item as Record<string, unknown>).quantity),
  );

export function legacyTerms(t: Record<string, unknown>) {
  switch (t.kind) {
    case "profile_change":
      if (
        profile(t.before_profile) &&
        profile(t.after_profile) &&
        hasOnly(t, "kind profile_version before_profile after_profile")
      )
        return "profile";
      break;
    case "support_case":
      if (
        text(t.case_id) &&
        text(t.subject) &&
        text(t.message) &&
        hasOnly(t, "kind case_id topic subject message order_id")
      )
        return "supportCase";
      break;
    case "support_resolution":
      if (
        text(t.case_id) &&
        t.from_status === "open" &&
        t.to_status === "resolved" &&
        hasOnly(
          t,
          "kind case_id case_version from_status to_status subject resolution",
        )
      )
        return "supportClose";
      break;
    case "delivery":
      if (
        text(t.from) &&
        text(t.to) &&
        hasOnly(
          t,
          "kind delivery_id delivery_version from to currency fee_cents change_fee_cents",
        )
      )
        return "deliveryDay";
      break;
    case "basket":
      if (
        text(t.product_name) &&
        number(t.quantity) &&
        hasOnly(
          t,
          "kind product_id product_name from_quantity quantity unit unit_price_cents currency basket_version",
        )
      )
        return "basket";
      break;
    case "delivery_items":
      if (
        text(t.delivery_id) &&
        text(t.product_name) &&
        number(t.quantity) &&
        items(t.next_items, true) &&
        hasOnly(
          t,
          "kind delivery_id product_id product_name from_quantity quantity unit unit_price_cents delivery_version delivery_day frequency next_items subtotal_cents delivery_fee_cents tax_cents total_cents currency",
        )
      )
        return "delivery";
      break;
    case "checkout":
      if (
        items(t.items, true) &&
        number(t.total_cents) &&
        hasOnly(
          t,
          "kind tax_cents items subtotal_cents delivery_fee_cents total_cents currency delivery_day recipient destination profile_version payment basket_version version",
        )
      )
        return "checkout";
      break;
  }
  if (
    text(t.order_id) &&
    text(t.from_slot) &&
    text(t.to_slot) &&
    (number(t.order_version) ||
      (items(t.from_items) && items(t.to_items)) ||
      (number(t.before_total_cents) && number(t.new_total_cents))) &&
    (t.from_items === undefined || items(t.from_items)) &&
    (t.to_items === undefined || items(t.to_items)) &&
    hasOnly(
      t,
      "order_id order_version from_slot to_slot lines from_items to_items before_total_cents new_total_cents price_difference_cents amount_due_cents currency payment",
    )
  )
    return "order";
  if (
    text(t.order_id) &&
    text(t.dish_id) &&
    number(t.quantity) &&
    number(t.refund_cents) &&
    hasOnly(
      t,
      "order_id order_version dish_id quantity refund_cents currency method",
    )
  )
    return "refund";
  return undefined;
}

/** A new field on a known schema falls back to exact, lossless review. */
export function knownOperationTerms(t: Record<string, unknown>) {
  const legacy = legacyTerms(t);
  if (legacy) return legacy;
  const monetary =
    typeof t.currency === "string" && /^[A-Z]{3}$/.test(t.currency);
  if (
    !Object.hasOwn(t, "kind") &&
    monetary &&
    number(t.amount_cents) &&
    Number(t.amount_cents) >= 0 &&
    text(t.source_account_id)
  ) {
    if (
      text(t.destination_account_id) &&
      text(t.source_name) &&
      text(t.destination_name) &&
      !t.recipient_id &&
      hasOnly(
        t,
        "source_account_id destination_account_id amount_cents idempotency_key source_name destination_name source_version destination_version source_balance_before_cents source_balance_after_cents destination_balance_before_cents destination_balance_after_cents currency notice",
      )
    )
      return "transfer";
    if (
      text(t.recipient_id) &&
      text(t.recipient_name) &&
      !t.destination_account_id &&
      hasOnly(
        t,
        "source_account_id recipient_id amount_cents memo idempotency_key source_name source_account_version source_balance_before_cents source_balance_after_cents recipient_name recipient_account_last4 recipient_version fee_cents currency execution notice reference",
      )
    )
      return "payment";
  }
  if (Object.hasOwn(t, "kind")) return undefined;
  if (
    text(t.order_id) &&
    monetary &&
    nonnegativeInteger(t.refund_cents) &&
    text(t.method) &&
    t.lines &&
    typeof t.lines === "object" &&
    !Array.isArray(t.lines) &&
    Object.values(t.lines).length > 0 &&
    Object.values(t.lines).every(
      (quantity) =>
        typeof quantity === "number" &&
        Number.isSafeInteger(quantity) &&
        quantity > 0,
    ) &&
    hasOnly(t, "order_id lines refund_cents currency method")
  )
    return "refund";
  if (
    text(t.flight_id) &&
    text(t.flight_number) &&
    text(t.route) &&
    text(t.departure) &&
    text(t.arrival) &&
    text(t.fare) &&
    text(t.fare_code) &&
    text(t.cabin) &&
    (t.seat === null || text(t.seat)) &&
    nonnegativeInteger(t.inventory_version) &&
    nonnegativeInteger(t.checked_bags) &&
    monetary &&
    nonnegativeInteger(t.total_cents) &&
    text(t.cancellation) &&
    text(t.payment) &&
    hasOnly(
      t,
      "flight_id flight_number route departure arrival fare fare_code cabin seat checked_bags total_cents currency inventory_version cancellation payment",
    )
  )
    return "newBooking";
  const flightChange =
    text(t.old_flight_id) &&
    text(t.new_flight_id) &&
    nonnegativeInteger(t.old_inventory_version) &&
    nonnegativeInteger(t.new_inventory_version);
  if (
    text(t.booking_reference) &&
    (number(t.booking_version) || number(t.preference_version)) &&
    hasOnly(
      t,
      "booking_reference booking_version preference_version passenger_id flight_id inventory_version from_seat to_seat fee_cents currency reversibility payment current_checked_bags additional_pieces new_checked_bags amount_due_cents refund_terms from to fare paid_cents fare_paid_cents baggage_paid_cents upgrade_paid_cents cancellation_fee_cents fare_refund_cents baggage_refund_cents upgrade_refund_cents refund_cents refund_method baggage_refund_terms offer_id from_cabin to_cabin old_flight_id new_flight_id old_inventory_version new_inventory_version change_fee_cents fare_difference_cents" +
        (flightChange ? " seat upgrade" : ""),
    ) &&
    (!Object.hasOwn(t, "seat") || text(t.seat)) &&
    (!Object.hasOwn(t, "upgrade") || text(t.upgrade)) &&
    [t.from, t.to].every(
      (side) =>
        side === undefined ||
        (!!side &&
          typeof side === "object" &&
          !Array.isArray(side) &&
          hasOnly(
            side as Record<string, unknown>,
            "flight_number departure fare_cents seat cabin meal assistance",
          )),
    )
  )
    return "booking";
  if (
    text(t.usage_point_id) &&
    text(t.from_plan_name) &&
    text(t.to_plan_name) &&
    hasOnly(
      t,
      "usage_point_id meter meter_version from_plan to_plan from_plan_name to_plan_name effective_date estimate_basis_month estimate_basis_kwh billed_cents on_new_plan_cents estimated_monthly_difference_cents currency fee_cents notice idempotency_key",
    )
  )
    return "plan";
  if (
    text(t.transaction_id) &&
    number(t.transaction_version) &&
    hasOnly(
      t,
      "transaction_id description amount_cents currency from_category to_category transaction_version notice",
    )
  )
    return "transactionCategory";
  if (
    (text(t.budget_id) &&
      number(t.budget_version) &&
      hasOnly(
        t,
        "budget_id month category budget_version from_name to_name from_limit_cents to_limit_cents spent_cents currency notice",
      )) ||
    (text(t.card_id) &&
      text(t.card_last4) &&
      number(t.card_version) &&
      (!Object.hasOwn(t, "notice") || text(t.notice)) &&
      hasOnly(
        t,
        "card_id card_last4 card_label from_status to_status card_version notice",
      ))
  )
    return "account";
  return undefined;
}

// A renderer cannot opt a shape into consent. Listed shapes support typed
// review; only the listed fields can additionally qualify for a spending
// limit. An empty list means a personal decision, not a zero-cost approval.
const reviewed: Partial<
  Record<NonNullable<ReturnType<typeof knownOperationTerms>>, readonly string[]>
> = {
  profile: [],
  supportCase: [],
  supportClose: [],
  deliveryDay: [],
  basket: [],
  delivery: [],
  checkout: ["total_cents"],
  order: ["amount_due_cents", "new_total_cents"],
  refund: [],
  transfer: ["amount_cents"],
  payment: ["amount_cents"],
  newBooking: ["total_cents"],
  booking: ["amount_due_cents"],
  plan: [],
  transactionCategory: [],
  account: [],
};

export function reviewedAmounts(terms: Record<string, unknown>) {
  const shape = knownOperationTerms(terms);
  return shape && reviewed[shape];
}

export function approvalRequiresCard(op: {
  tapOnly?: boolean;
  terms?: Record<string, unknown>;
}) {
  return !!op.tapOnly || reviewedAmounts(op.terms ?? {}) === undefined;
}
