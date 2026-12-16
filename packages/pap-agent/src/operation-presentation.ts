import { agentName } from "./agent";
import { CARD_WORDS, type CardTitle } from "./card-words";
import {
  conversationalOperation,
  customOperationLayout,
} from "./operation-presentation-adapters";
import { readable } from "./demo-text";
import type { Language } from "./language";
import type { OperationState } from "./run-types";

export type { OperationState };

export function isOperationState(value: unknown): value is OperationState {
  return (
    value === "proposed" ||
    value === "succeeded" ||
    value === "declined" ||
    value === "refused" ||
    value === "expired" ||
    value === "superseded" ||
    value === "uncertain"
  );
}

export type ReviewOperation = {
  operation_id: string;
  revision: string;
  state: string;
  summary?: string;
  terms?: Record<string, unknown>;
  expires_at: string;
  result?: { summary: string } | null;
  /** Who approved it: the User, or Iris on their standing instruction. */
  approvedBy?: {
    approver: "user" | "agent";
    rule?: string;
    reference?: string;
  };
  /** The Company declined an approval on the standing instruction (§6). */
  agentDeclined?: { reason?: string };
  /** The Company answered one with new terms instead (§5). */
  agentSuperseded?: true;
  requiresHumanApproval?: true;
  tapOnly?: true;
  /**
   * An approval was sent and nothing was performed: the Company `refused`
   * it, or answered it with these `new_terms` (see `Operation` in
   * `runtime.ts`).
   */
  notPerformed?: "refused" | "new_terms";
  /** Why the standing instruction left these terms to the User, once kept. */
  notApplied?: string;
  /** The approval as sent: when, in seconds (Operations v3 §6). */
  approval?: { approved_at: number };
  /** When it last changed here (its terms came, or the User declined it). */
  changed?: number;
  /** The User's own word on an approval whose outcome was unknown. */
  userSaid?: { outcome: "done" | "not_done"; at: number };
  /**
   * The Company's own names for its terms' fields, by key, as it
   * publishes them (`term-labels.ts`): what the card labels them with.
   */
  labels?: Record<string, string>;
};
/** The full stop a Company's words still need to end a sentence, if any. */
const stop = (words: string) => (/[.!?…]["'”’)\]]*$/.test(words) ? "" : ".");
/**
 * The Company's reason for declining Iris's approval, quoted as a sentence
 * that follows another: " It says: “…”". The reason usually ends its own
 * sentence inside the quotation marks; a full stop is added after them only
 * when it doesn't, so the line is punctuated once. Nothing without a reason.
 */
export function declinedReason(reason: string | undefined) {
  const words = reason?.trim();
  if (!words) return "";
  return ` It says: “${words}”${stop(words)}`;
}
/**
 * The same reason where it isn't quoted, in the sentences the account route
 * writes for a card and for the model: " Its reason: …", ended once whether
 * or not the reason ends its own sentence. Nothing without a reason.
 */
export function statedReason(reason: string | undefined) {
  const words = reason?.trim();
  return words ? ` Its reason: ${words}${stop(words)}` : "";
}
export function money(cents: unknown, currency: unknown) {
  if (typeof cents !== "number" || !Number.isFinite(cents))
    return "Not provided";
  if (typeof currency !== "string" || !/^[A-Z]{3}$/.test(currency))
    return `${cents} cents (currency not provided)`;
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency,
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(cents / 100);
}
export function termValue(
  key: string,
  value: unknown,
  terms: Record<string, unknown>,
): string {
  if (key.endsWith("_cents")) return money(value, terms.currency);
  if (value === null || value === undefined) return "Not provided";
  if (Array.isArray(value)) {
    return value.length
      ? value
          .map((item) => {
            if (item && typeof item === "object" && !Array.isArray(item)) {
              const p = item as Record<string, unknown>;
              if (p.name)
                return `${p.quantity ?? "—"} × ${String(p.name)}${p.unit ? ` (${p.unit})` : ""}${typeof p.line_total_cents === "number" ? ` · ${money(p.line_total_cents, terms.currency)}` : ""}`;
            }
            return termValue("", item, terms);
          })
          .join("\n")
      : "No items";
  }
  if (typeof value === "object")
    return Object.entries(value)
      .map(([k, v]) => `${k.replaceAll("_", " ")}: ${termValue(k, v, terms)}`)
      .join("; ");
  return String(value);
}
/** A list of `{ name, quantity }` in the terms, by name; none when it isn't one. */
function itemList(value: unknown) {
  if (!Array.isArray(value)) return undefined;
  const items = new Map<string, number>();
  for (const item of value.slice(0, 50)) {
    if (!item || typeof item !== "object") return undefined;
    const { name, quantity } = item as Record<string, unknown>;
    if (
      typeof name !== "string" ||
      !name.trim() ||
      typeof quantity !== "number" ||
      !Number.isInteger(quantity) ||
      quantity < 0
    )
      return undefined;
    const key = name.trim().slice(0, 80);
    items.set(key, (items.get(key) ?? 0) + quantity);
  }
  return items;
}

/**
 * What an order change adds, takes away or changes the quantity of, from
 * the terms' own dishes before and after (`from_items`, `to_items`), each
 * by the Company's name for it. Nothing when the terms don't list both.
 */
export function itemChanges(op: ReviewOperation) {
  const t = op.terms ?? {};
  const before = itemList(t.from_items),
    after = itemList(t.to_items);
  if (!before || !after) return [];
  const names = [...new Set([...before.keys(), ...after.keys()])];
  return names
    .map((name) => ({
      name,
      before: before.get(name) ?? 0,
      after: after.get(name) ?? 0,
    }))
    .filter((item) => item.before !== item.after)
    .slice(0, 8);
}

/** One thing terms change, counted or priced, before and after. */
export type TermDifference = {
  /** What changed: an item by the Company's name for it, or a field's label. */
  item: string;
  /** `item` is the Company's own words (an item's name), not a field's label. */
  named: boolean;
  before: number;
  after: number;
  /** `after - before`, worked out here: never left to a model. */
  difference: number;
  /** Money: the values are in the currency's minor units (cents). */
  currency?: string;
};

/** How many differences one change gives. */
export const DIFFERENCE_LIMIT = 8;

const whole = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value);

/**
 * What a change changes in numbers, computed from its stored terms, so no
 * model ever subtracts: each item of an order (`from_items`, `to_items`)
 * or a basket's line (`from_quantity`, `quantity`), by the Company's name
 * for it, and each field the terms give before and after as numbers (the
 * pairs `termRows` reads, and an order's `before_total_cents` beside its
 * `new_total_cents`), `*_cents` as money. Only what differs, at most
 * `DIFFERENCE_LIMIT`. Nothing for terms that give no number twice.
 */
export function termDifferences(op: ReviewOperation): TermDifference[] {
  const t = op.terms ?? {};
  const currency =
    typeof t.currency === "string" && /^[A-Z]{3}$/.test(t.currency)
      ? t.currency
      : undefined;
  const found: TermDifference[] = [];
  const add = (
    item: string,
    named: boolean,
    before: number,
    after: number,
    money: boolean,
  ) => {
    // Cents in no known currency are no amount to say.
    if (before === after || (money && !currency)) return;
    found.push({
      item,
      named,
      before,
      after,
      difference: after - before,
      ...(money && currency ? { currency } : {}),
    });
  };
  for (const item of itemChanges(op))
    add(item.name, true, item.before, item.after, false);
  if (
    (t.kind === "basket" || t.kind === "delivery_items") &&
    whole(t.from_quantity) &&
    whole(t.quantity)
  )
    add(
      String(t.product_name ?? t.product_id ?? "item").slice(0, 80),
      true,
      t.from_quantity,
      t.quantity,
      false,
    );
  if (whole(t.before_total_cents) && whole(t.new_total_cents))
    add(
      fieldLabel("total_cents"),
      false,
      t.before_total_cents,
      t.new_total_cents,
      true,
    );
  for (const key of Object.keys(t)) {
    const side = sides(key);
    if (!side || HIDDEN.test(side.name) || ID_FIELD.test(side.name)) continue;
    // Only the after half: a number that comes from nothing.
    if (key === side.to && side.name && !(side.from in t)) {
      const after = t[side.to];
      if (whole(after))
        add(
          fieldLabel(side.name),
          false,
          0,
          after,
          side.name.endsWith("_cents") || side.to.endsWith("_cents"),
        );
      continue;
    }
    if (key !== side.from || !(side.to in t)) continue;
    const before = t[side.from],
      after = t[side.to];
    if (side.name && whole(before) && whole(after))
      add(
        fieldLabel(side.name),
        false,
        before,
        after,
        side.name.endsWith("_cents") || side.to.endsWith("_cents"),
      );
    else if (!side.name && isObject(before) && isObject(after))
      // A field only one side has goes from or to nothing.
      for (const field of new Set([
        ...Object.keys(before),
        ...Object.keys(after),
      ])) {
        const from = before[field] ?? (field in after ? 0 : undefined);
        const to = after[field] ?? (field in before ? 0 : undefined);
        if (
          !HIDDEN.test(field) &&
          !ID_FIELD.test(field) &&
          whole(from) &&
          whole(to)
        )
          add(fieldLabel(field), false, from, to, field.endsWith("_cents"));
      }
  }
  return found.slice(0, DIFFERENCE_LIMIT);
}

/** A difference's numbers as a person reads them: "5 → 6 (+1)", "$49.00 → $55.00 (+$6.00)". */
export function differenceText(d: TermDifference) {
  const { before, after, difference } = differenceParts(d);
  return `${before} → ${after} (${difference})`;
}

/**
 * A difference's numbers, each written out, the difference signed. Money
 * as `money` writes it ("$49.00") in every language: the line it goes in
 * names the change the same way (`proposalName`), and so do the card and
 * the approval question, so one amount never reads two ways in an answer.
 */
export function differenceParts(d: TermDifference) {
  const value = (n: number) =>
    d.currency ? money(n, d.currency) : String(Number(n.toFixed(6)));
  return {
    before: value(d.before),
    after: value(d.after),
    difference: `${d.difference > 0 ? "+" : "−"}${value(Math.abs(d.difference))}`,
  };
}

/**
 * What the terms of the lab's own kinds change, each field before and
 * after, labelled in the language: English unless one is given, as the
 * agent's questions read them (`approval-question.ts`). The Company's own
 * values stay as they are.
 */
export function changes(op: ReviewOperation, language: Language = "en") {
  return customOperationLayout(op.terms ?? {}) ? demoChanges(op, language) : [];
}

function demoChanges(op: ReviewOperation, language: Language = "en") {
  const t = op.terms ?? {};
  const w = CARD_WORDS[language];
  if (typeof t.from_slot === "string" && typeof t.to_slot === "string")
    return [
      // Each dish added, taken away or changed, by the Company's name.
      ...itemChanges(op).map((item) => ({
        label: item.name,
        before: item.before ? String(item.before) : w.notInOrder,
        after: item.after ? String(item.after) : w.removed,
        item: true as const,
      })),
      ...(t.from_slot === t.to_slot
        ? []
        : [{ label: w.labels.slot, before: t.from_slot, after: t.to_slot }]),
    ];
  if (
    t.kind === "support_resolution" &&
    typeof t.from_status === "string" &&
    typeof t.to_status === "string"
  )
    return [
      {
        label: w.labels.caseStatus,
        before: String(t.from_status ?? w.notProvided),
        after: String(t.to_status ?? w.notProvided),
      },
    ];
  if (t.kind === "profile_change") {
    const before = (
        t.before_profile && typeof t.before_profile === "object"
          ? t.before_profile
          : {}
      ) as Record<string, unknown>,
      after = (
        t.after_profile && typeof t.after_profile === "object"
          ? t.after_profile
          : {}
      ) as Record<string, unknown>;
    return (
      [
        ["name", w.labels.name],
        ["email", w.labels.email],
        ["address", w.labels.address],
      ] as const
    ).map(([key, label]) => ({
      label,
      before:
        typeof before[key] === "string" ? String(before[key]) : w.notProvided,
      after:
        typeof after[key] === "string" ? String(after[key]) : w.notProvided,
    }));
  }
  if (t.kind === "delivery")
    return [
      {
        label: w.labels.deliveryDay,
        before: String(t.from ?? w.notProvided),
        after: String(t.to ?? w.notProvided),
      },
    ];
  if (t.kind === "basket" || t.kind === "delivery_items")
    return [
      {
        label: `${t.kind === "basket" ? w.labels.basket : w.labels.delivery} · ${String(t.product_name ?? t.product_id ?? w.labels.item)}`,
        before:
          t.from_quantity === undefined
            ? w.notProvided
            : `${t.from_quantity} ${t.unit ?? w.units}`,
        after:
          t.quantity === 0 ? w.removed : `${t.quantity} ${t.unit ?? w.units}`,
      },
    ];
  return [];
}
/** Which title a card has, by what its terms are. */
function titleOf(op: ReviewOperation): CardTitle {
  const t = op.terms ?? {};
  const layout = customOperationLayout(t);
  if (layout) return layout;
  return reviewAmount(op)?.role === "refund" ? "refund" : "other";
}
/** What a proposal's card is about, in a few words, in the language. */
export const operationTitle = (
  op: ReviewOperation,
  language: Language = "en",
) => CARD_WORDS[language].titles[titleOf(op)];
/** The card's title says nothing a closed card needs: its first change does. */
export const genericTitle = (op: ReviewOperation) => titleOf(op) === "other";
/**
 * The fields that can hold the amount an approval is about, most specific
 * first. `amount_due_cents` is what this approval charges, even beside a
 * total. `amount_cents` is what a payment or a transfer moves. The totals
 * are what an order comes to. A refund comes last: it leads only where
 * nothing is paid. No other field is ever the amount: a balance says what
 * an account holds, a "before" value what was already so, and a fee or a
 * difference is part of the price.
 */
const AMOUNT_KEYS = [
  "amount_due_cents",
  "amount_cents",
  "new_total_cents",
  "total_cents",
  "refund_cents",
];
/**
 * A field's name as a label: `amount_due_cents` reads "Amount due",
 * `card_id` "Card ID" and `card_last4` "Card last 4".
 */
export const fieldLabel = (key: string) => {
  const words = key
    .replace(/_cents$/, "")
    .replace(/(^|_)id$/i, "$1ID")
    .replace(/([a-z])(\d)/gi, "$1 $2")
    .replace(/_/g, " ")
    .trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
};

/**
 * A field's label: the Company's own name for it, when it publishes one
 * (`ReviewOperation.labels`) that is one short line of text, else a
 * readable form of the field's name (`fallback`: a change's, for its
 * first half). The Company's name is its content, shown as text.
 */
export function termLabel(
  op: Pick<ReviewOperation, "labels">,
  key: string,
  fallback = key,
) {
  const named = op.labels?.[key];
  return typeof named === "string" &&
    /^[^\p{Cc}\p{Cf}\p{Zl}\p{Zp}]{1,60}$/u.test(named.trim())
    ? named.trim()
    : fieldLabel(fallback);
}
/**
 * The amount an approval commits the User to, from the Company's own terms:
 * the first of `AMOUNT_KEYS` that holds one, labelled by its field. A zero
 * gives way to a later field that holds an amount (a flight change with
 * nothing due and a refund), and a negative number is not an amount paid.
 */
export function approvalTotal(op: ReviewOperation) {
  const t = op.terms ?? {};
  const held = AMOUNT_KEYS.filter((key) => {
    const value = t[key];
    return typeof value === "number" && Number.isFinite(value) && value >= 0;
  });
  const key = held.find((name) => t[name] !== 0) ?? held[0];
  if (!key) return null;
  return {
    key,
    label: money(t[key], t.currency),
    // Lantern's new total has always led its card as "Total".
    text: key === "new_total_cents" ? "Total" : fieldLabel(key),
  };
}
/** A decision whose terms must be reviewed on the exact proposal card. */
export function approvalRequiresCard(op: ReviewOperation) {
  return !!op.tapOnly || !conversationalOperation(op.terms ?? {});
}

export const postedTransactionLabel = (language: Language) =>
  ({
    en: "Posted transaction amount",
    es: "Importe de la transacción contabilizada",
    ca: "Import de la transacció comptabilitzada",
    fr: "Montant de l’opération comptabilisée",
  })[language];

/** The amount to display and what it means, independently of approval policy. */
export function reviewAmount(op: ReviewOperation) {
  const t = op.terms ?? {};
  const adapter = conversationalOperation(t);
  if (!adapter) return null;
  if (adapter === "transactionCategory") {
    if (typeof t.amount_cents !== "number" || !Number.isFinite(t.amount_cents))
      return null;
    return {
      key: "amount_cents",
      cents: t.amount_cents,
      label: money(t.amount_cents, t.currency),
      text: postedTransactionLabel("en"),
      role: "informational" as const,
    };
  }
  const total = approvalTotal(op);
  // A total that didn't rise is not what the approval charges.
  if (
    !total ||
    (total.key === "new_total_cents" &&
      typeof t.before_total_cents === "number" &&
      Number(t.new_total_cents) <= t.before_total_cents)
  )
    return null;
  return {
    ...total,
    cents: t[total.key] as number,
    role:
      total.key === "refund_cents"
        ? ("refund" as const)
        : adapter === "transfer"
          ? ("transfer" as const)
          : ("charge" as const),
  };
}

export function amountToApprove(op: ReviewOperation) {
  const amount = reviewAmount(op);
  return amount?.role === "informational" ? null : amount;
}

/** What an Approve button names, never a posted transaction amount. */
export function approvalAmountLabel(op: ReviewOperation, language: Language) {
  const amount = amountToApprove(op);
  if (amount?.role !== "refund") return amount?.label;
  return {
    en: `refund of ${amount.label}`,
    es: `el reembolso de ${amount.label}`,
    ca: `el reemborsament de ${amount.label}`,
    fr: `le remboursement de ${amount.label}`,
  }[language];
}
/** Historical kinds used by proposal admission to detect a no-op. */
const NO_OP_KINDS = new Set([
  "profile_change",
  "support_case",
  "support_resolution",
  "delivery",
  "basket",
  "delivery_items",
  "checkout",
]);
/**
 * Whether the card lays these terms out itself: Juniper's kinds, and
 * Lantern's order change and refund. Any other terms are read from their
 * shape, by `termRows`.
 */
export function ownLayout(op: ReviewOperation) {
  return customOperationLayout(op.terms ?? {}) !== undefined;
}

// Historical no-op detection is used by proposal admission, not presentation.
function noOpUsesDemoChanges(op: ReviewOperation) {
  const t = op.terms ?? {};
  return (
    (typeof t.kind === "string" && NO_OP_KINDS.has(t.kind)) ||
    (typeof t.from_slot === "string" && typeof t.to_slot === "string") ||
    (typeof t.order_id === "string" && typeof t.refund_cents === "number")
  );
}
/**
 * Bookkeeping a reader doesn't need: versions, links, request keys and
 * the currency, which each amount says. "All exact terms" lists them.
 */
const HIDDEN =
  /^(note|currency|image|images|version|revision|operation_id|expires_at|terms_url)$|_version$|_url$|(^|_)key$/;
/**
 * A field that names a thing by its ID: `card_id`, `source_account_id`.
 * Its value is the Company's internal code ("acc_HLB_A100"), which tells a
 * person nothing about which thing it is: the card says that with the
 * terms' own words for it (`source_name`, `card_last4`), and the code is
 * under "All exact terms" with everything else. A Company whose terms name
 * a thing only by its ID should add its name to them.
 */
const ID_FIELD = /(^|_)id$/i;
const isObject = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);
const BEFORE = /_before(?=_|$)/,
  AFTER = /_after(?=_|$)/;
/** The two fields of a change, when a field's name says it is one of them. */
export function sides(key: string) {
  if (key === "from" || key === "to")
    return { name: "", from: "from", to: "to" };
  if (key.startsWith("from_"))
    return { name: key.slice(5), from: key, to: `to_${key.slice(5)}` };
  if (key.startsWith("to_"))
    return { name: key.slice(3), from: `from_${key.slice(3)}`, to: key };
  if (BEFORE.test(key))
    return {
      name: key.replace(BEFORE, ""),
      from: key,
      to: key.replace(BEFORE, "_after"),
    };
  if (AFTER.test(key))
    return {
      name: key.replace(AFTER, ""),
      from: key.replace(AFTER, "_before"),
      to: key,
    };
  return undefined;
}
/**
 * A known schema's terms as rows, read from their shape. A field's name
 * is its label and `*_cents` is money. Two fields named as a pair (`from_x`
 * and `to_x`, `x_before` and `x_after`, or `from` and `to` holding the same
 * fields) are one change, before and after. An ID is never a change and
 * never a row: it is left to the exact terms with the bookkeeping
 * (`ID_FIELD`). Lists and nested fields are put into lines
 * by the reader the protocol demo uses for a Company's answers. Nothing
 * here says what a field means beyond its name.
 *
 * `titles`: label the fields with the Company's own names for them
 * (`termLabel`), as the card does, where they are shown as the Company's.
 * Anywhere the agent says the terms in its own words, in the
 * conversation's language (its question, its spoken words, the inbox),
 * they are labelled from their names, never in a Company's words.
 */
export function termRows(op: ReviewOperation, { titles = false } = {}) {
  return conversationalOperation(op.terms ?? {})
    ? describedTermRows(op, titles)
    : exactTermRows(op, titles);
}

/** Unknown schemas get every field, without a domain interpretation. */
function exactTermRows(op: ReviewOperation, titles: boolean) {
  const terms = op.terms ?? {};
  return {
    changes: [],
    rows: Object.entries(terms).map(([key, value]) => ({
      key,
      label:
        titles && termLabel(op, key) !== fieldLabel(key)
          ? `${termLabel(op, key)} (${exactText(key)})`
          : /^[\p{L}\p{N}_-]+$/u.test(key)
            ? key
            : exactText(key),
      value: exactText(value),
    })),
  };
}

function exactText(value: unknown) {
  return (JSON.stringify(value) ?? "undefined").replace(
    /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu,
    (char) =>
      char
        .split("")
        .map((unit) => `\\u${unit.charCodeAt(0).toString(16).padStart(4, "0")}`)
        .join(""),
  );
}

function describedTermRows(op: ReviewOperation, titles = false) {
  const t = op.terms ?? {};
  const named: Pick<ReviewOperation, "labels"> = titles ? op : {};
  const changes: { label: string; before: string; after: string }[] = [];
  const rows: { key: string; label: string; value: string }[] = [];
  for (const [key, value] of Object.entries(t)) {
    const side = sides(key);
    if (
      side &&
      side.from in t &&
      side.to in t &&
      !HIDDEN.test(side.name) &&
      !ID_FIELD.test(side.name)
    ) {
      const before = t[side.from],
        after = t[side.to];
      if (side.name) {
        // Shown once, where the terms name its first half.
        if (key === side.from)
          changes.push({
            // A change is named by its first half's label.
            label: termLabel(named, side.from, side.name),
            before: termValue(side.from, before, t),
            after: termValue(side.to, after, t),
          });
        continue;
      }
      if (isObject(before) && isObject(after)) {
        // `from` and `to` hold the same fields: each field is one change.
        if (key === side.from)
          for (const field of new Set([
            ...Object.keys(before),
            ...Object.keys(after),
          ]))
            if (!HIDDEN.test(field) && !ID_FIELD.test(field))
              changes.push({
                label: termLabel(named, field),
                before: termValue(field, before[field], t),
                after: termValue(field, after[field], t),
              });
        continue;
      }
    }
    if (HIDDEN.test(key) || value === null || value === "") continue;
    if (ID_FIELD.test(key)) continue;
    if (typeof value !== "object") {
      rows.push({
        key,
        label: termLabel(named, key),
        value: termValue(key, value, t),
      });
      continue;
    }
    // A list or nested fields: the demo's reader writes "Label: …" and any
    // further lines. An unknown currency is left out, not taken for dollars.
    const currency =
      typeof t.currency === "string" && /^[A-Z]{3}$/.test(t.currency)
        ? t.currency
        : "";
    const text = readable({ [key]: value, currency });
    const lines = text.slice(text.indexOf(":") + 1).trim();
    if (lines) rows.push({ key, label: termLabel(named, key), value: lines });
  }
  return { changes: inWords(changes), rows };
}
/**
 * Terms whose every change leaves things as they are: "from Thursday to
 * Thursday". Read the way the card reads them, so what it would show as
 * the change is what is compared. Terms that name no before and after
 * (an order, a transfer) change something by being done, and aren't.
 */
export function changesNothing(op: ReviewOperation) {
  const t = op.terms ?? {};
  const rows = noOpUsesDemoChanges(op)
    ? demoChanges(op)
    : describedTermRows(op).changes;
  // An order's change lists only what differs (`changes`): none is nothing.
  if (typeof t.from_slot === "string" && typeof t.to_slot === "string")
    return rows.length === 0;
  return rows.length > 0 && rows.every((row) => row.before === row.after);
}
/**
 * A change the terms also name in words ("plan" beside "plan name", as
 * `time-of-use` beside "Time of use") is told once, in those words, under
 * the field's own label.
 */
export function inWords<T extends { label: string }>(rows: readonly T[]): T[] {
  const labels = new Set(rows.map((row) => row.label.toLowerCase()));
  return rows
    .filter((row) => !labels.has(`${row.label.toLowerCase()} name`))
    .map((row) =>
      / name$/i.test(row.label) &&
      labels.has(row.label.toLowerCase().replace(/ name$/, ""))
        ? { ...row, label: row.label.replace(/ name$/i, "") }
        : row,
    );
}
/**
 * Where a summary names an amount the terms do not contain. The summary is
 * the Company's wording and the terms are what it commits to, so a summary
 * that quotes only other figures is worth a second look before approving.
 */
export function summaryDisagreements(op: ReviewOperation): string[] {
  const t = op.terms ?? {};
  const cents = Object.entries(t).flatMap(([key, value]) =>
    key.endsWith("_cents") && typeof value === "number" ? [value] : [],
  );
  if (!op.summary || !cents.length) return [];
  const named = [
    ...op.summary.matchAll(/[$€£]\s?(\d{1,3}(?:,\d{3})*|\d+)(?:\.(\d{1,2}))?/g),
  ].map((m) =>
    Math.round(
      Number(
        `${(m[1] ?? "0").replaceAll(",", "")}.${(m[2] ?? "0").padEnd(2, "0")}`,
      ) * 100,
    ),
  );
  return named
    .filter((amount) => !cents.includes(amount))
    .map(
      (amount) =>
        `The summary mentions ${money(amount, typeof t.currency === "string" ? t.currency : "USD")}, which is not one of the amounts in the terms.`,
    )
    .filter((line, index, all) => all.indexOf(line) === index);
}

/** Whether an operation still waits for the User: open and in time, or unresolved. */
export function needsYou(op: ReviewOperation, now = Date.now()) {
  return (
    op.state === "uncertain" ||
    (op.state === "proposed" && Date.parse(op.expires_at) > now)
  );
}

/**
 * Why a proposal waits again, in a few words for its line in the inbox of
 * what waits, where the note in its card's foot does not show. What became of the
 * approval sent last comes first: `result` is its sentence while the terms
 * still wait, and `notPerformed` says whether it was refused or answered
 * with new terms. Then what the Company did with an approval Iris sent,
 * which stays with the proposal. Last, a standing instruction that left it
 * to the User (`leftToUser`). Empty for a proposal nobody has answered yet.
 */
export function waitsAgain(
  op: ReviewOperation,
  notApplied?: string | null,
  language: Language = "en",
) {
  const w = CARD_WORDS[language].again;
  if (op.notPerformed === "new_terms") return w.newTerms;
  if (op.notPerformed || op.result) return w.refused;
  if (op.agentSuperseded) return w.newTerms;
  if (op.agentDeclined) return w.agentDeclined(agentName());
  return notApplied ? w.notApplied : "";
}

/** What the account route records when a Company's result has no summary. */
const NO_SUMMARY = "The Company performed the approved operation.";
/**
 * How a finished operation ended, for its entry in the transcript, so it
 * reads without opening it. `says` is the Company's own result sentence, to
 * show as its words. `note` is Poppy's: who approved, why nothing was done,
 * or what the User can do next. `state` is the state the card shows, where a
 * proposal past its expiry is already "expired". Poppy's notes are in the
 * language; the route's own sentences are kept as it wrote them, and its
 * sentence for a result without a summary is left out in another language,
 * where who approved it says enough.
 */
export function outcome(
  op: ReviewOperation,
  state: string,
  company: string,
  language: Language = "en",
): { says?: string; note?: string } {
  const w = CARD_WORDS[language].ended;
  const result = op.result?.summary;
  // The User's word on an unknown outcome, said as theirs.
  if (op.userSaid)
    return {
      note:
        op.userSaid.outcome === "done"
          ? w.saidDone(company)
          : w.saidNotDone(company),
    };
  if (state === "succeeded") {
    const who =
      op.approvedBy?.approver === "agent"
        ? w.byAgent(agentName())
        : op.approvedBy
          ? w.byYou
          : "";
    const plain = language === "en" ? result : undefined;
    return result && result !== NO_SUMMARY
      ? { says: result, ...(who ? { note: who } : {}) }
      : { note: [plain, who].filter(Boolean).join(" ") };
  }
  if (state === "declined") return { note: w.declined(agentName(), company) };
  // A refusal, new terms or an ended conversation: the route's own sentence
  // says what happened. A proposal that ran out on its own clock has none,
  // or only one about an approval sent while it still waited.
  if (result && op.state !== "proposed") return { note: result };
  if (state !== "expired") return {};
  // That sentence says the terms still wait, so it isn't shown. The
  // approval it was about is part of what happened: these terms didn't run
  // out with nothing approved.
  return {
    note: `${
      op.notPerformed === "refused"
        ? w.refusedThenExpired(company)
        : op.notPerformed === "new_terms"
          ? w.newTermsExpired(company)
          : w.expired
    } ${w.askAgain}`,
  };
}
