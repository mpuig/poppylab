/**
 * Protocol demo (no model): the changes its scripted examples prepare at a
 * Company other than Juniper, each from its plan (`demo-examples.ts`):
 * scheduled orders (`change_order`), bank accounts (`transfer_between_accounts`,
 * `request_payment`) and flight bookings (`accept_upgrade`, `add_baggage`).
 * No rule reads the User's words: the plan says what to ask for.
 *
 * The demo never invents an identifier. It reads the account first (orders,
 * accounts, recipients, trips), checks what the plan names against it, and
 * builds the request from what it read; the Company still answers
 * `approval_required` and holds the change for the User. When the account
 * doesn't have what the plan names, the demo says so instead of guessing,
 * and offers the examples that fit as buttons.
 */
import { agentName } from "./agent";
import { demoExampleById, type DemoPlan } from "./demo-examples";
import { HOLDING } from "./demo-text";

type Tool = {
  execute: (input?: Record<string, unknown>) => Promise<unknown>;
  /** The Company's own description of the arguments, when it gave one. */
  schema?: Record<string, unknown>;
};
export type DemoTools = Record<string, Tool | undefined>;
export type Prepared =
  /** The tool to call, its exact arguments, and how they were chosen. */
  | { call: string; args: Record<string, unknown>; because: string }
  /**
   * Not what the account allows: what to say instead, and the examples to
   * offer as buttons, by their IDs.
   */
  | { say: string; next?: string[] };
type Plan<K extends string> = Extract<DemoPlan, Record<K, unknown>>;

export const list = (
  value: unknown,
  key: string,
): Array<Record<string, unknown>> => {
  const items = (value as Record<string, unknown> | undefined)?.[key];
  return Array.isArray(items)
    ? items.filter(
        (item): item is Record<string, unknown> =>
          !!item && typeof item === "object",
      )
    : [];
};
const text = (value: unknown) => (typeof value === "string" ? value : "");
/** The error a tool answered with instead of data, if it did. */
const refusal = (value: unknown) => {
  const error = (value as Record<string, unknown> | null | undefined)?.error;
  return typeof error === "string" ? error : undefined;
};
/** A read that was answered with an error: there is nothing to plan from. */
class Unread extends Error {}
/**
 * Reads a list from the account. Signed in without the permission a read
 * needs, the answer is an error, not data: that is never an empty list.
 */
const read = async (tool: Tool, key: string) => {
  const value = await tool.execute();
  const error = refusal(value);
  if (error) throw new Unread(error);
  return list(value, key);
};
/** Says why a request wasn't sent, from an error code that is safe to show. */
const unsent = (error: string) =>
  error === "insufficient_scope"
    ? "your access to this Company doesn't include the permission it needs"
    : error === "sign_in_required"
      ? "you're not signed in"
      : `the answer was an error${/^[a-z_]{1,40}$/.test(error) ? ` (${error})` : ""}`;
/** Names compared as their letters and digits, whatever the case. */
const plain = (value: string) => value.toLowerCase().replace(/[^a-z0-9]/g, "");
/**
 * The examples among `ids` whose plan `fits` what the account has: the
 * buttons an answer offers.
 */
const offered = (
  ids: readonly string[] | undefined,
  fits: (plan: DemoPlan) => boolean,
) =>
  (ids ?? []).filter((id) => {
    const plan = demoExampleById(id)?.plan;
    return !!plan && fits(plan);
  });

/** Scheduled orders: add or remove dishes, move the delivery slot. */
async function orderChange(
  { order: plan, next }: Plan<"order">,
  tools: DemoTools,
): Promise<Prepared> {
  const dishes = await read(tools.menu!, "dishes");
  const dish = (id: string) => dishes.find((item) => item.id === id);
  const missing = [
    ...(plan.add ?? []).map(({ dish }) => dish),
    ...(plan.remove ?? []),
  ].filter((id) => !dish(id));
  if (missing.length)
    return { say: "The menu doesn't have the dish this example is for." };
  const order = (await read(tools.my_orders!, "orders")).find(
    (item) => item.status === "scheduled",
  );
  if (!order) return { say: "There is no scheduled order to change." };
  let slot: Record<string, unknown> | undefined;
  if (plan.day) {
    const slots = await read(tools.delivery_slots!, "slots");
    // Slots come in time order: the first of the day is its lunch slot.
    slot = slots.find((item) =>
      text(item.label).toLowerCase().startsWith(plan.day!.toLowerCase()),
    );
    if (!slot)
      return {
        say: `There is no delivery slot on ${plan.day}.`,
        next: offered(next, () => true),
      };
    // Moving it to where it already is changes nothing: the Company would refuse.
    const now = (order.slot ?? {}) as Record<string, unknown>;
    if (slot.id === now.id) {
      if (!plan.add?.length && !plan.remove?.length)
        return {
          say: `Your order is already scheduled for ${text(slot.label)}, so there is nothing to move.`,
        };
      slot = undefined;
    }
  }
  const named = (id: string) => text(dish(id)!.name);
  const add = (plan.add ?? []).map(({ dish, quantity }) => ({
    dish_id: dish,
    name: named(dish),
    quantity,
  }));
  const remove = (plan.remove ?? []).map((id) => ({
    dish_id: id,
    name: named(id),
  }));
  // A dish comes off only an order that has it: the Company refuses any
  // other. An order that doesn't list its dishes can't say, so it is asked.
  const has = list(order, "items").filter((item) => text(item.dish_id));
  const absent = has.length
    ? remove.filter(
        ({ dish_id }) => !has.some((item) => item.dish_id === dish_id),
      )
    : [];
  if (absent.length)
    return {
      say: `${absent.map(({ name }) => name).join(" and ")} ${absent.length === 1 ? "isn't" : "aren't"} in your order. Your order has ${has.map((item) => `${typeof item.quantity === "number" ? `${item.quantity} × ` : ""}${text(item.name) || text(item.dish_id)}`).join(" and ")}.`,
    };
  return {
    call: "change_order",
    args: {
      order_id: order.id,
      ...(slot ? { slot_id: slot.id } : {}),
      ...(add.length
        ? { add: add.map(({ dish_id, quantity }) => ({ dish_id, quantity })) }
        : {}),
      ...(remove.length
        ? { remove: remove.map(({ dish_id }) => dish_id) }
        : {}),
    },
    because: `The demo read your scheduled order ${text(order.id)}, the menu and the delivery slots, and asked for: ${[
      remove.length
        ? `remove ${remove.map(({ name }) => name).join(", ")}`
        : "",
      add.length
        ? `add ${add.map(({ name, quantity }) => `${quantity} × ${name}`).join(", ")}`
        : "",
      slot ? `move to ${text(slot.label)}` : "",
    ]
      .filter(Boolean)
      .join("; ")}.`,
  };
}

const usd = (amount: number) => `$${(amount / 100).toFixed(2)}`;
/**
 * A limit the Company's description of a tool puts on one argument, such as
 * the most a bank takes in one request. Undefined when it states none.
 */
const limit = (
  tool: Tool | undefined,
  argument: string,
  name: "maximum" | "maxLength",
) => {
  const properties = tool?.schema?.properties as
    Record<string, Record<string, unknown> | undefined> | undefined;
  const value = properties?.[argument]?.[name];
  return typeof value === "number" ? value : undefined;
};

/** A transfer between two of the User's accounts, by their type. */
async function transferChange(
  { transfer: plan, next }: Plan<"transfer">,
  tools: DemoTools,
  key: () => string,
): Promise<Prepared> {
  const tool = tools.transfer_between_accounts;
  if (!tool) return { say: "This bank doesn't offer transfers to agents." };
  const most = limit(tool, "amount_cents", "maximum");
  if (most !== undefined && plan.cents > most)
    return {
      say: `${usd(plan.cents)} is more than this bank takes in one request: ${usd(most)} at most. The demo didn't ask the bank for it.`,
      next: offered(
        next,
        (other) => "transfer" in other && other.transfer.cents <= most,
      ),
    };
  const accounts = (await read(tools.accounts!, "accounts")).filter(
    (account) => account.status === "active",
  );
  const from = accounts.find((account) => account.type === plan.from);
  const to = accounts.find((account) => account.type === plan.to);
  if (!from || !to)
    return {
      say: `There is no active ${plan.from} and ${plan.to} account to transfer between. Your accounts are ${accounts.map((account) => `${text(account.name)} (${text(account.type)})`).join(" and ") || "none"}.`,
    };
  return {
    call: "transfer_between_accounts",
    args: {
      source_account_id: from.id,
      destination_account_id: to.id,
      amount_cents: plan.cents,
      idempotency_key: key(),
    },
    because: `The demo read your accounts and asked to transfer ${usd(plan.cents)} from ${text(from.name)} to ${text(to.name)}.`,
  };
}

/** A payment from checking to a saved, active recipient. */
async function paymentChange(
  { payment: plan, next }: Plan<"payment">,
  tools: DemoTools,
  key: () => string,
): Promise<Prepared> {
  const pay = tools.request_payment;
  if (!pay || !tools.recipients)
    return { say: "This bank doesn't offer payments to agents." };
  const accounts = (await read(tools.accounts!, "accounts")).filter(
    (account) => account.status === "active",
  );
  // Only a recipient the bank would pay: an inactive one is not offered.
  const recipients = (await read(tools.recipients, "recipients")).filter(
    (item) => item.status === "active",
  );
  const named = (name: string) =>
    recipients.find((item) => plain(text(item.name)).startsWith(plain(name)));
  const to = named(plan.to);
  if (!to)
    return {
      say: `Who should be paid? Your active saved recipients are ${recipients.map((item) => text(item.name)).join(" and ") || "none"}.`,
      next: offered(
        next,
        (other) => "payment" in other && !!named(other.payment.to),
      ),
    };
  const from = accounts.find((account) => account.type === "checking");
  if (!from) return { say: "There is no active checking account to pay from." };
  const most = limit(pay, "amount_cents", "maximum");
  if (most !== undefined && plan.cents > most)
    return {
      say: `${usd(plan.cents)} is more than this bank takes in one request: ${usd(most)} at most. The demo didn't ask the bank for it.`,
    };
  const memo = (plan.memo ?? "Payment asked for in the demo").slice(
    0,
    limit(pay, "memo", "maxLength") ?? 100,
  );
  return {
    call: "request_payment",
    args: {
      source_account_id: from.id,
      recipient_id: to.id,
      amount_cents: plan.cents,
      memo,
      idempotency_key: key(),
    },
    because: `The demo read your accounts and saved recipients, and asked to pay ${text(to.name)} ${usd(plan.cents)} from ${text(from.name)}.`,
  };
}

/** Flight bookings: accept an upgrade offer, or add checked bags. */
async function tripChange(
  plan: Plan<"upgrade"> | Plan<"bag">,
  tools: DemoTools,
): Promise<Prepared> {
  const trips = await read(tools.upcoming_trips!, "trips");
  if (!trips.length) return { say: "There is no upcoming trip to change." };
  const segments = (trip: Record<string, unknown>) => list(trip, "itinerary");
  const booked = trips
    .flatMap((trip) => segments(trip).map((item) => text(item.flight_number)))
    .filter(Boolean);
  const yours = `Your flights are ${booked.join(" and ") || "none"}.`;
  const wanted = "upgrade" in plan ? plan.upgrade.flight : plan.bag.flight;
  if (wanted && !booked.includes(wanted))
    return { say: `${wanted} isn't in your bookings. ${yours}` };
  const onFlight = (segment: Record<string, unknown>) =>
    !wanted || text(segment.flight_number) === wanted;

  if ("upgrade" in plan) {
    if (!tools.accept_upgrade)
      return { say: "This airline doesn't offer upgrades to agents." };
    for (const trip of trips) {
      const offer = trip.upgrade_offer as Record<string, unknown> | null;
      if (!offer) continue;
      const segment = segments(trip).find(
        (item) => item.id === offer.flight_id,
      );
      if (!segment || !onFlight(segment)) continue;
      return {
        call: "accept_upgrade",
        args: { booking_reference: trip.booking_reference, offer_id: offer.id },
        because: `The demo read your trips and found an upgrade offer on ${text(segment.flight_number)} in booking ${text(trip.booking_reference)}, and asked to accept it.`,
      };
    }
    return {
      say: `There is no upgrade offer${wanted ? ` on ${wanted}` : ""} in your bookings.`,
    };
  }
  if (!tools.add_baggage)
    return { say: "This airline doesn't offer checked bags to agents." };
  const pieces = plan.bag.pieces;
  if (pieces < 1 || pieces > 2)
    return {
      say: `The demo adds 1 or 2 checked bags at a time; you asked for ${pieces}.`,
    };
  // A bag goes on one flight: with several and none named, the demo asks,
  // with a button for each booked flight it has an example for.
  if (!wanted && booked.length > 1)
    return {
      say: `Which flight should the ${pieces === 1 ? "bag" : "bags"} go on? ${yours}`,
      next: offered(
        plan.next,
        (other) =>
          "bag" in other &&
          !!other.bag.flight &&
          booked.includes(other.bag.flight),
      ),
    };
  for (const trip of trips) {
    const segment = segments(trip).find(onFlight);
    if (!segment) continue;
    return {
      call: "add_baggage",
      args: {
        booking_reference: trip.booking_reference,
        flight_id: segment.id,
        additional_pieces: pieces,
      },
      because: `The demo read your trips and asked to add ${pieces} checked ${pieces === 1 ? "bag" : "bags"} to ${text(segment.flight_number)} in booking ${text(trip.booking_reference)}.`,
    };
  }
  return { say: "There is no flight in your bookings to add a bag to." };
}

/**
 * Whether the plan is for a change the demo prepares at a Company with
 * these tools, decided from the plan and the tools alone: nothing is read
 * yet, so the caller can ask for sign-in first.
 */
export function demoChangeKind(plan: DemoPlan, tools: DemoTools) {
  if (
    "order" in plan &&
    tools.change_order &&
    tools.my_orders &&
    tools.menu &&
    tools.delivery_slots
  )
    return "order" as const;
  if ("transfer" in plan && tools.accounts) return "transfer" as const;
  if ("payment" in plan && tools.accounts) return "payment" as const;
  if (("upgrade" in plan || "bag" in plan) && tools.upcoming_trips)
    return "trip" as const;
  return undefined;
}

/**
 * The request the plan's change comes to, from what the demo reads of the
 * account; undefined when the Company's tools aren't of the kind the plan
 * is for.
 */
export async function demoChange(
  plan: DemoPlan,
  tools: DemoTools,
  /** A fresh idempotency key for a payment or transfer. */
  key: () => string,
): Promise<Prepared | undefined> {
  try {
    switch (demoChangeKind(plan, tools)) {
      case "order":
        return await orderChange(plan as Plan<"order">, tools);
      case "transfer":
        return await transferChange(plan as Plan<"transfer">, tools, key);
      case "payment":
        return await paymentChange(plan as Plan<"payment">, tools, key);
      case "trip":
        return await tripChange(plan as Plan<"upgrade"> | Plan<"bag">, tools);
      default:
        return undefined;
    }
  } catch (error) {
    if (!(error instanceof Unread)) throw error;
    return {
      say: `The demo couldn't read your account to prepare this change: ${unsent(error.message)}. It didn't ask the Company for the change. Sign in again and keep every permission ticked on the Company's consent page.`,
    };
  }
}

/** The parts of the demo's answer about a change that the page reads again. */
const ANSWERED = "The company answered:\n\n",
  HOLDS = "The Company holds the change until you approve it. ",
  /** The same, as answers stored before it was said without a control. */
  OLD_HOLDS = "The Company holds a change until you click Approve. ",
  MODEL = "For natural-language reasoning, select a model.";

/**
 * What the demo says after asking the Company for the change in `plan`;
 * `show` puts the Company's answer into lines. Signed in to read only, the
 * request is never sent: the answer is an error, there is nothing of the
 * Company's to show, and saying it holds a change for approval would be false.
 * It would be false too for a change whose approval was already sent with an
 * unknown outcome (Operations v3 §7): its card has no Approve to click.
 */
export function demoChangeReply(
  plan: Extract<Prepared, { call: string }>,
  result: unknown,
  show: (answer: unknown) => string,
) {
  const error = refusal(result);
  if (error)
    return `The demo read your account and prepared this change, but didn't send it to the Company: ${unsent(error)}.${error === "insufficient_scope" ? ` ${agentName()} asks you next for the change permission, and can then go on with it.` : ""}`;
  const held =
    (result as { status?: unknown } | null)?.status !== "outcome_unknown";
  return `${plan.because}\n\n${ANSWERED}${show(result)}\n\n${held ? HOLDS : ""}${MODEL}`;
}

/**
 * The demo's answer about a change, as it reads once Iris approved that
 * change on the User's standing instruction. The answer is written while
 * the Company holds the change, before the page checks the instruction, so
 * it says the change waits for a click. Once Iris approved it nothing is
 * held, and the demo's two sentences about that say what happened instead.
 *
 * `data` is the Company's exact answer, which names the operation, and
 * `approvedByAgent` says whether the instruction approved that one. The
 * answer stays as written while the change waits for the User and after
 * they approved it themselves, and so does an answer about anything else.
 * A Company's own words are never changed: only the demo's sentences, where
 * the demo puts them.
 */
export function demoChangeReplyNow(
  text: string,
  data: string | undefined,
  approvedByAgent: (operationId: string) => boolean,
) {
  let answer: { status?: unknown; operation_id?: unknown } | null;
  try {
    answer = JSON.parse(data ?? "");
  } catch {
    return text;
  }
  if (
    answer?.status !== "approval_required" ||
    typeof answer.operation_id !== "string" ||
    !approvedByAgent(answer.operation_id)
  )
    return text;
  const said = text.replace(
    `${ANSWERED}${HOLDING}`,
    () => `${ANSWERED}The company held this change until it was approved:`,
  );
  const held = [HOLDS, OLD_HOLDS].find((h) => said.endsWith(h + MODEL));
  return held
    ? `${said.slice(0, -(held + MODEL).length)}${agentName()} approved this change on your standing instruction, so there is nothing for you to approve. ${MODEL}`
    : said;
}
