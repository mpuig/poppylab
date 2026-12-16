"use client";
import { useEffect, useState, type MouseEvent, type ReactNode } from "react";
import { ArrowRight, Check } from "lucide-react";
import {
  approvalAmountLabel,
  postedTransactionLabel,
  reviewAmount,
  changes,
  money,
  summaryDisagreements,
  operationTitle,
  outcome,
  ownLayout,
  genericTitle,
  termRows,
  termValue,
  type ReviewOperation,
} from "@poppy-lab/pap-agent/operation-presentation";
import type { Language } from "@poppy-lab/pap-agent/language";
import { say } from "@poppy-lab/pap-agent/lines";
import { dateIn, valueIn } from "@poppy-lab/pap-agent/words";
import {
  dateTimeIn,
  MONEY_KEYS,
  pageSay,
  saysReason,
  whenIn,
} from "@/lib/page-lines";

/** "17:42": a time of today, as the card says when something happened. */
export function hourOf(at: number | undefined) {
  if (at === undefined || !Number.isFinite(at)) return "";
  const d = new Date(at);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** The operation without who approved it, which the card's state says. */
function unsigned(op: ReviewOperation): ReviewOperation {
  const rest = { ...op };
  delete rest.approvedBy;
  return rest;
}

/** The headline amount's label: "Total", "Amount due", in the language. */
const headline = (language: Language, total: { key: string; text: string }) =>
  pageSay(language, "amountLabel", total);

/** "17:42", or "27 Nov, 17:42" when it isn't today. */
export const whenOf = (at: number, now = Date.now()) => whenIn("en", at, now);

/**
 * What the card says of where its proposal stands, in a few words, and
 * the tone of the mark beside them: `waiting` (amber, it is the person's
 * to do), `done` (green, performed), or `ended` (neutral).
 */
export function cardState(
  op: ReviewOperation,
  now = Date.now(),
  language: Language = "en",
): { words: string; tone: "waiting" | "done" | "ended" } {
  const pending = op.state === "proposed" && Date.parse(op.expires_at) > now;
  if (pending)
    return { words: pageSay(language, "cardWaiting"), tone: "waiting" };
  const at = (time: number | undefined) =>
    time !== undefined ? whenIn(language, time, now) : undefined;
  // An approval's time is in seconds, as it was sent to the Company.
  const approved =
    op.approval?.approved_at !== undefined
      ? op.approval.approved_at * 1000
      : undefined;
  // The User checked an unknown outcome: their word, never the Company's.
  if (op.userSaid?.outcome === "done")
    return { words: pageSay(language, "cardSaidDone"), tone: "done" };
  if (op.userSaid?.outcome === "not_done")
    return { words: pageSay(language, "cardSaidNotDone"), tone: "ended" };
  switch (op.state) {
    case "proposed":
    case "expired":
      return { words: pageSay(language, "cardExpired"), tone: "ended" };
    case "uncertain":
      return { words: pageSay(language, "cardUnknown"), tone: "waiting" };
    case "succeeded":
      return {
        words:
          op.approvedBy?.approver === "agent"
            ? pageSay(language, "cardApprovedByAgent", { when: at(approved) })
            : op.approvedBy?.approver === "user"
              ? pageSay(language, "cardApprovedByYou", { when: at(approved) })
              : pageSay(language, "cardDoneByCompany"),
        tone: "done",
      };
    case "declined":
      return {
        words: pageSay(language, "cardDeclinedByYou", { when: at(op.changed) }),
        tone: "ended",
      };
    case "refused":
      return {
        words: pageSay(language, "cardDeclinedByCompany"),
        tone: "ended",
      };
    case "failed":
      return { words: pageSay(language, "cardNotApplied"), tone: "ended" };
    // The Company answered an approval with new terms under another ID.
    case "superseded":
      return { words: pageSay(language, "cardReplaced"), tone: "ended" };
    default:
      return { words: op.state, tone: "ended" };
  }
}

/**
 * One proposal, as a card in the transcript where it arrived: the
 * Company's name and host, what changes before and after, what the
 * Company says (as its words, §10.1), when the terms run out, and one
 * Approve and Decline. Once it is decided or has run out, the same card
 * folds to how it ended; it stays where it was.
 */
export function OperationReview({
  op,
  company,
  domain,
  busy,
  signedIn,
  onAction,
  notApplied,
  mark,
  error,
  id,
  language = "en",
}: {
  op: ReviewOperation;
  company: string;
  /**
   * With several Companies, the Company's mark: the card's line then names
   * its Company too, so cards from two Companies read apart when closed.
   */
  mark?: ReactNode;
  /** §10.3: the name is the Company's claim; the domain is what discovery proved. */
  domain?: string | undefined;
  busy: boolean;
  signedIn: boolean;
  /**
   * The person's decision. `keyboard` is true when it was pressed from
   * the keyboard, so the page can give the message box its focus back.
   */
  onAction: (action: string, op: ReviewOperation, keyboard?: boolean) => void;
  /** Why the User's standing instruction left this to them (`leftToUser`). */
  notApplied?: string | null | undefined;
  /** What went wrong with the person's last decision on this card. */
  error?: string | undefined;
  /** The card's element ID, for the inbox to bring it into view. */
  id?: string | undefined;
  /**
   * The conversation's language, for the card's own words. The Company's
   * name, its summary and its exact terms are shown as they came.
   */
  language?: Language;
}) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (op.state !== "proposed" || !(Date.parse(op.expires_at) > now)) return;
    const timer = setTimeout(
      () => setNow(Date.now()),
      Math.min(
        Math.max(Date.parse(op.expires_at) - Date.now() + 10, 100),
        2147483647,
      ),
    );
    return () => clearTimeout(timer);
  }, [op.state, op.expires_at, now]);
  const pending = op.state === "proposed" && Date.parse(op.expires_at) > now,
    state = op.state === "proposed" && !pending ? "expired" : op.state;
  // Terms the card has no layout for are read from their shape.
  const own = ownLayout(op),
    read = own ? undefined : termRows(op, { titles: true });
  // A slot's code, a day or a date is said as a person says it ("Sunday
  // at 13:00", "1 December"); the exact terms below keep the Company's
  // own values.
  const said = (value: string) =>
    dateIn(language, value) ?? valueIn(language, value);
  const diff = (read ? read.changes : changes(op, language)).map((row) => ({
      ...row,
      before: said(row.before),
      after: said(row.after),
    })),
    t = op.terms ?? {};
  const active = pending || state === "uncertain";
  const total = reviewAmount(op);
  // The amounts a summary names that the terms don't hold.
  const disagreements = summaryDisagreements(op).map((line) => {
    const amount = /^The summary mentions (.+), which is not/.exec(line)?.[1];
    return amount ? pageSay(language, "summaryAmount", { amount }) : line;
  });
  const stand = cardState(op, now, language);
  // A finished operation says how it ended on its closed entry. Who
  // approved it is in its state already.
  const told = active
    ? {}
    : outcome(
        state === "succeeded" ? unsigned(op) : op,
        state,
        company,
        language,
      );
  const ended = { says: told.says, note: told.note || undefined };
  // The generic title says nothing a closed card needs: its first change does.
  const title =
    genericTitle(op) && diff[0]
      ? `${diff[0].label}: ${diff[0].before} → ${diff[0].after}`
      : operationTitle(op, language);
  const act = (action: string) => (event: MouseEvent<HTMLButtonElement>) =>
    // A click from the keyboard has no pointer, and no click count.
    onAction(action, op, event.detail === 0);
  return (
    <details
      className={`operation-review ${stand.tone}`}
      open={active}
      {...(id ? { id } : {})}
    >
      <summary className="operation-summary">
        <span className="operation-company">
          {mark}
          <strong>{company}</strong>
          {domain ? <span> · {domain}</span> : null}
        </span>
        <span className={`operation-state ${stand.tone}`}>
          {stand.tone === "done" && (
            <Check size={14} strokeWidth={2.5} aria-hidden="true" />
          )}
          {stand.words}
          {pending && (
            <span className="operation-expiry">
              {" "}
              ·{" "}
              {pageSay(language, "cardExpires", {
                when: whenIn(language, Date.parse(op.expires_at), now),
              })}
            </span>
          )}
        </span>
        <span className="operation-title">{title}</span>
        {(ended.says || ended.note) && (
          <span className="operation-outcome">
            {ended.says && (
              // The Company's words, marked as they are in the open card.
              <span className="company-says">
                <small>{pageSay(language, "says", { name: company })}</small>
                {ended.says}
              </span>
            )}
            {ended.note && <span>{ended.note}</span>}
          </span>
        )}
      </summary>
      <div className="operation-content">
        {total && pending && (
          <p className="operation-headline" data-total>
            <span>
              {total.role === "informational"
                ? postedTransactionLabel(language)
                : headline(language, total)}
            </span>
            <strong>{total.label}</strong>
          </p>
        )}
        {diff.map((row, index) => (
          <div className="operation-diff" key={`${row.label}-${index}`}>
            <strong>{row.label}</strong>
            <div>
              <span>
                <small>{pageSay(language, "before")}</small>
                {row.before}
              </span>
              <ArrowRight size={18} aria-hidden="true" />
              <span>
                <small>{pageSay(language, "after")}</small>
                {row.after}
              </span>
            </div>
          </div>
        ))}
        {op.summary ? (
          // Quoted as the Company's words and shown as text: a summary's
          // Markdown, links or images never render.
          <figure className="company-says">
            <figcaption>
              {pageSay(language, "says", { name: company })}{" "}
              <span className="company-badge">
                {pageSay(language, "companyContent")}
              </span>
            </figcaption>
            <blockquote>{op.summary}</blockquote>
          </figure>
        ) : (
          <p>{pageSay(language, "noSummary", { name: company })}</p>
        )}
        {disagreements.length > 0 && (
          <div className="operation-warning" role="alert">
            <strong>
              {pageSay(language, "summaryDiffers", { name: company })}
            </strong>
            <ul>
              {disagreements.map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
          </div>
        )}
        {!!read?.rows.length && (
          <dl className="operation-money operation-fields">
            {read.rows.map((row) => (
              <div key={row.key}>
                <dt>{row.label}</dt>
                <dd>{said(row.value)}</dd>
              </div>
            ))}
          </dl>
        )}
        {own && (t.items !== undefined || t.next_items !== undefined) && (
          <div className="operation-items">
            <h3>
              {pageSay(
                language,
                t.next_items ? "resultingDelivery" : "orderItems",
              )}
            </h3>
            <p>{termValue("items", t.next_items ?? t.items, t)}</p>
          </div>
        )}
        {own && MONEY_KEYS.some((k) => typeof t[k] === "number") && (
          <dl className="operation-money">
            {MONEY_KEYS.filter((key) => typeof t[key] === "number").map(
              (key) => (
                <div
                  key={key}
                  className={
                    key === "total_cents" || key === "new_total_cents"
                      ? "money-total"
                      : ""
                  }
                >
                  <dt>{pageSay(language, "moneyRow", { key })}</dt>
                  <dd>{money(t[key], t.currency)}</dd>
                </div>
              ),
            )}
          </dl>
        )}
        {op.approvedBy?.approver === "agent" && (
          <p className="operation-ledger">
            {pageSay(language, "ledgerAgent", {
              name: company,
              rule: op.approvedBy.rule,
            })}
            {op.approvedBy.reference ? (
              <>
                {" "}
                {pageSay(language, "ledgerReference")}{" "}
                <code>{op.approvedBy.reference}</code>
              </>
            ) : null}
            .
          </p>
        )}
        <details className="operation-terms" open={!op.summary}>
          <summary>{pageSay(language, "allExactTerms")}</summary>
          <pre className="operation-exact">
            {JSON.stringify(op.terms ?? {}, null, 2)}
          </pre>
        </details>
        {pending && (
          <p className="quiet">
            {pageSay(language, "approvingCovers", {
              when: dateTimeIn(language, Date.parse(op.expires_at)),
            })}
          </p>
        )}
        {state === "uncertain" && (
          <p className="quiet">{pageSay(language, "uncertainNote")}</p>
        )}
        {error && (
          <p className="operation-error" role="alert">
            {error}
          </p>
        )}
        {active && (
          // Why the card still waits belongs with its buttons.
          <div className="operation-foot">
            {pending && op.agentDeclined && (
              <p className="operation-ledger declined" role="status">
                {pageSay(language, "agentDeclinedNote", {
                  name: company,
                  reason: saysReason(language, op.agentDeclined.reason),
                })}
              </p>
            )}
            {pending && op.agentSuperseded && (
              // Not a decline, but the same kind of note: it waits for the User.
              <p className="operation-ledger declined" role="status">
                {pageSay(language, "agentSupersededNote", { name: company })}
              </p>
            )}
            {pending &&
              notApplied &&
              !op.agentDeclined &&
              !op.agentSuperseded && (
                // The two notes above already say it for a decline and new terms.
                <p className="operation-ledger declined" role="status">
                  {pageSay(language, "notAppliedNote", { why: notApplied })}
                </p>
              )}
            {op.result && (
              // What became of an approval already sent, while this still
              // waits: the Company refused the request, or answered a retry
              // with new terms. A notice, not a success line.
              <p className="operation-ledger declined" role="status">
                {op.result.summary}
              </p>
            )}
            <div className="operation-actions">
              {pending ? (
                <>
                  <button
                    type="button"
                    className="connect-button"
                    disabled={busy || !signedIn}
                    onClick={act("approve")}
                  >
                    {say(language, "approveButton", {
                      what:
                        approvalAmountLabel(op, language) ??
                        say(language, "thisChange"),
                    })}
                  </button>
                  <button
                    type="button"
                    className="ghost-button"
                    disabled={busy}
                    onClick={act("decline")}
                  >
                    {pageSay(language, "decline")}
                  </button>
                </>
              ) : (
                <>
                  <button
                    type="button"
                    className="connect-button"
                    disabled={busy || !signedIn}
                    onClick={act("retry")}
                  >
                    {pageSay(language, "retrySame")}
                  </button>
                  {/* Once the User has checked with the Company (§7). */}
                  <button
                    type="button"
                    className="ghost-button"
                    disabled={busy}
                    onClick={act("done")}
                  >
                    {pageSay(language, "saidDone")}
                  </button>
                  <button
                    type="button"
                    className="ghost-button"
                    disabled={busy}
                    onClick={act("not_done")}
                  >
                    {pageSay(language, "saidNotDone")}
                  </button>
                </>
              )}
            </div>
          </div>
        )}
      </div>
    </details>
  );
}
