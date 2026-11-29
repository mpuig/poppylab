/**
 * Protocol demo (no model): a Company's JSON answer as a few plain lines.
 * The demo has no model to put an answer into words, so it used to print the
 * raw JSON. This turns any answer into labelled lines a person can read; the
 * chat keeps the exact JSON one click away, under "Data".
 *
 * It knows nothing about any one Company: it reads the shape. Field names
 * become labels, amounts in cents become money, lists become bullets led by
 * each item's name, and bookkeeping (notes, versions, image links) is left
 * to the raw data.
 */
type Json = Record<string, unknown>;
const isObject = (value: unknown): value is Json =>
  !!value && typeof value === "object" && !Array.isArray(value);

/** Bookkeeping a reader doesn't need; it stays in the raw data. */
const HIDDEN =
  /^(note|currency|image|images|version|revision|operation_id|expires_at|terms_url)$|_version$|_url$|_id$/;
/** The field that names an item, in order of preference. */
const TITLES = [
  "name",
  "label",
  "title",
  "flight_number",
  "booking_reference",
  // What a Company's agent handles: each request by its name.
  "request",
  "description",
  "summary",
  "day",
  "id",
];
const MONEY =
  /(^|_)(price|total|subtotal|fee|amount|balance|available|limit|paid|due|refund|cost|spent|delivery)(_|$)/;
/** What names a nested object when it has no name of its own (an airport). */
const PLACES = ["city", "code"];
const MAX_ITEMS = 8,
  MAX_FACTS = 8,
  MAX_LINES = 40;

const label = (key: string) => {
  const words = key
    .replace(/_cents$/, "")
    .replace(/_/g, " ")
    .trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
};
const money = (cents: number, currency: string) =>
  `${cents < 0 ? "−" : ""}${currency === "USD" ? "$" : ""}${(
    Math.abs(cents) / 100
  ).toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}${currency && currency !== "USD" ? ` ${currency}` : ""}`;

/** One value on one line. `currency` is set where amounts are in cents. */
function scalar(key: string, value: unknown, currency: string | undefined) {
  if (typeof value === "number") {
    if (
      Number.isInteger(value) &&
      (key.endsWith("_cents") || (currency !== undefined && MONEY.test(key)))
    )
      return money(value, currency ?? "USD");
    return String(value);
  }
  if (typeof value === "boolean") return value ? "yes" : "no";
  if (typeof value === "string") {
    // 2027-05-18T08:20:00-04:00 reads as 2027-05-18 08:20.
    const time = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})/.exec(value);
    if (time) return `${time[1]} ${time[2]}`;
    // on_time reads as "on time"; an identifier (ord_LNB1001) stays whole.
    return (
      /^[a-z]+(_[a-z]+)+$/.test(value) ? value.replace(/_/g, " ") : value
    ).slice(0, 160);
  }
  return "";
}

const shown = (object: Json) =>
  Object.entries(object).filter(
    ([key, value]) => !HIDDEN.test(key) && value !== null && value !== "",
  );
const currencyOf = (object: Json, inherited: string | undefined) =>
  typeof object.currency === "string" ? object.currency : inherited;

/** An object on one line: its name, then a few of its plain facts. */
function inline(object: Json, inherited: string | undefined): string {
  const currency = currencyOf(object, inherited);
  const titleKey = TITLES.find(
    (key) => typeof object[key] === "string" || typeof object[key] === "number",
  );
  const facts = shown(object)
    .filter(([key, value]) => key !== titleKey && !isObject(value))
    .map(([key, value]) =>
      Array.isArray(value)
        ? value.every((item) => !isObject(item)) && value.length
          ? `${label(key).toLowerCase()} ${value.slice(0, 4).join(", ")}`
          : ""
        : `${label(key).toLowerCase()} ${scalar(key, value, currency)}`,
    )
    .filter(Boolean)
    // An item's own ID adds nothing once it has a name.
    .filter((fact) => titleKey === "id" || !fact.startsWith("id "))
    .slice(0, MAX_FACTS);
  // A nested object that only names something ("slot": {"label": …}).
  const nested = shown(object)
    .filter(([, value]) => isObject(value))
    .map(([key, value]) => {
      const inner = value as Json;
      const name = [...TITLES, ...PLACES].find(
        (title) => title !== "id" && typeof inner[title] === "string",
      );
      return name ? `${label(key).toLowerCase()} ${String(inner[name])}` : "";
    })
    .filter(Boolean)
    .slice(0, 3);
  const title = titleKey ? scalar(titleKey, object[titleKey], currency) : "";
  return [title, [...facts, ...nested].join(" · ")].filter(Boolean).join(": ");
}

function lines(
  object: Json,
  inherited: string | undefined,
  depth: number,
): string[] {
  const currency = currencyOf(object, inherited);
  const out: string[] = [];
  for (const [key, value] of shown(object)) {
    if (Array.isArray(value)) {
      if (!value.length) {
        out.push(`${label(key)}: none`);
        continue;
      }
      if (value.every((item) => !isObject(item))) {
        out.push(`${label(key)}: ${value.slice(0, 12).join(", ")}`);
        continue;
      }
      out.push(`${label(key)} (${value.length}):`);
      for (const item of value.slice(0, MAX_ITEMS)) {
        if (!isObject(item)) out.push(`- ${String(item)}`);
        else if (depth === 0 && value.length <= 2) {
          // One or two items: room to show each in full, lists and all.
          const itemCurrency = currencyOf(item, currency);
          const titleKey = TITLES.find(
            (title) =>
              typeof item[title] === "string" ||
              typeof item[title] === "number",
          );
          out.push(
            `- ${titleKey ? scalar(titleKey, item[titleKey], itemCurrency) : label(key)}`,
          );
          // Its name leads; its own ID adds nothing beside a name.
          const rest = Object.fromEntries(
            Object.entries(item).filter(
              ([field]) => field !== titleKey && (field !== "id" || !titleKey),
            ),
          );
          out.push(...lines(rest, itemCurrency, 1).map((line) => `  ${line}`));
        } else out.push(`- ${inline(item, currency)}`);
      }
      if (value.length > MAX_ITEMS)
        out.push(`- …and ${value.length - MAX_ITEMS} more`);
    } else if (isObject(value)) {
      // A list of objects doesn't fit on one line and would be dropped there,
      // such as the requests in a Company agent's reply.
      const listed = Object.values(value).some(
        (inner) => Array.isArray(inner) && inner.some(isObject),
      );
      if (depth >= 1 && !listed)
        out.push(`${label(key)}: ${inline(value, currency)}`);
      else {
        const inner = lines(value, currency, depth + 1);
        if (inner.length <= 3 && !listed)
          out.push(`${label(key)}: ${inline(value, currency)}`);
        else out.push(`${label(key)}:`, ...inner.map((line) => `  ${line}`));
      }
    } else out.push(`${label(key)}: ${scalar(key, value, currency)}`);
  }
  return out;
}

/**
 * Why Iris stopped before asking the Company, when a tool's answer says so
 * (`sent: false`, from the runtime): signed out, or signed in without a
 * permission the request needs. Undefined for an answer of the Company's.
 */
function notSent(value: unknown) {
  if (!isObject(value) || value.sent !== false) return undefined;
  return value.error === "sign_in_required"
    ? ("sign_in" as const)
    : value.error === "insufficient_scope"
      ? ("permission" as const)
      : undefined;
}

/**
 * What the demo says when Iris stopped before asking: what the request
 * needs, and that the request wasn't sent. Undefined for an answer of the
 * Company's. Iris's own question about it follows (`account-needs.ts`), so
 * no control is named here. `changes` says whether a scope lets Iris
 * propose changes (the Company's own hints).
 */
export function notSentReply(
  value: unknown,
  company: string,
  changes: (scope: string) => boolean,
) {
  const reason = notSent(value);
  if (!reason) return undefined;
  if (reason === "sign_in")
    return `This needs your account at ${company}, and you are not signed in. ${agentName()} didn't send this request to the Company, and asks you next to sign in; it can then go on with it.`;
  const missing = (value as Json).missing;
  return Array.isArray(missing) &&
    missing.some((scope) => typeof scope === "string" && changes(scope))
    ? `This needs the change permission, which your sign-in to ${company} doesn't include. ${agentName()} didn't send this request to the Company, and asks you next for that permission; it can then go on with it.`
    : `This needs a permission your sign-in to ${company} doesn't include. ${agentName()} didn't send this request to the Company, and asks you next for it; it can then go on with it.`;
}

/**
 * What the demo says when a change to every occurrence was asked about one
 * (`broader_than_asked`, from the OpenAPI adapter): nothing went to the
 * Company. Undefined for any other answer.
 */
export function broaderReply(value: unknown, company: string) {
  if (!isObject(value) || value.reason !== "broader_than_asked") return;
  return `${company} only offers this change for every delivery from now on, and you asked about one. Nothing was sent or proposed. To change every delivery, ask for your recurring delivery.`;
}

/** How the demo words a change the Company holds for the User's approval. */
export const HOLDING =
  "The company is holding this change until you approve it:";

/**
 * What the Company's agent answered, as the demo says it (§8). Each reply
 * is shown above the demo's answer as the Company's own content, so the
 * demo points to it in one sentence instead of repeating it, and puts into
 * plain lines only what the replies' data carries, which the reply itself
 * shows as raw data. An answer with no replies (an error, a note of Iris's)
 * is read as any other.
 */
export function agentAnswer(value: unknown, company: string) {
  const replies =
    isObject(value) && Array.isArray(value.replies)
      ? value.replies.filter(isObject)
      : [];
  if (!replies.length) return readable(value);
  const carried = replies
    .filter((reply) => isObject(reply.data))
    .map((reply) => readable(reply.data));
  return carried.length
    ? `${company} answered; its reply is shown above, and its data reads:\n\n${carried.join("\n\n")}`
    : `${company} answered; its reply is shown above.`;
}

/**
 * A feedback report's answer, as the demo says it (§9.3). An alternative
 * the Company answered with is the Company's own content, shown above as
 * its own entry, so the demo points to it instead of repeating it.
 */
export function feedbackAnswer(value: unknown, company: string) {
  if (!isObject(value) || value.alternative == null) return readable(value);
  const rest = Object.fromEntries(
    Object.entries(value).filter(
      ([key]) => key !== "alternative" && key !== "untrusted_company_content",
    ),
  );
  return `${readable(rest)}\n\n${company} answered with another way to do this, shown above.`;
}

/** A Company's answer in plain lines. */
export function readable(value: unknown): string {
  if (Array.isArray(value))
    return readable({ items: value }).replace(/^Items/, "Results");
  if (!isObject(value)) return value == null ? "No data." : String(value);
  // Not an answer of the Company's: Iris never asked.
  const stopped = notSent(value);
  if (stopped)
    return `${agentName()} didn't send this request to the Company: ${stopped === "sign_in" ? "this needs your account, and you are not signed in" : "your sign-in doesn't include a permission this needs"}.`;
  // A change the Company holds: its own summary says it best.
  if (value.status === "approval_required" && typeof value.summary === "string")
    return `${HOLDING}\n${value.summary}`;
  // Asked for again while its approval's outcome is unknown (Operations v3
  // §7): nothing is held for a new approval. The note that says so is
  // hidden with the other bookkeeping, so it is said here.
  if (value.status === "outcome_unknown")
    return `The company offered this change again, but an approval for it was already sent and its outcome is unknown. Nothing new is waiting for your approval. Retry that same approval, or check with the company whether it was made and say what you found: “It was done” or “It wasn't done”.${typeof value.summary === "string" ? `\n${value.summary}` : ""}`;
  if (typeof value.error === "string")
    return `The company answered with an error: ${value.error.replace(/_/g, " ")}${typeof value.message === "string" ? ` (${value.message})` : ""}.`;
  const out = lines(value, undefined, 0);
  if (!out.length) return "The company answered with no details.";
  return out.length > MAX_LINES
    ? [...out.slice(0, MAX_LINES), "…more under Data."].join("\n")
    : out.join("\n");
}
import { agentName } from "./agent";
