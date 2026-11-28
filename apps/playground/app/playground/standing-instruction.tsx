"use client";
import { useState } from "react";
import {
  formatLimit,
  parseLimit,
  type Instruction,
} from "@poppy-lab/pap-agent/standing-instructions";
import { type ReviewOperation } from "@poppy-lab/pap-agent/operation-presentation";
import type { Language } from "@poppy-lab/pap-agent/language";
import { pageSay, saysReason } from "@/lib/page-lines";

/**
 * One rule the User can write for this Company: approve exchanges up to an
 * amount without asking. Anything larger, or that the check cannot settle,
 * still waits for the User, on its card.
 */
export function StandingInstruction({
  instruction,
  currency,
  onChange,
  operations = [],
  leftToUser = () => null,
  language = "en",
}: {
  instruction: Instruction | undefined;
  currency: string;
  onChange: (next: Instruction | null) => void;
  /** This conversation's operations, for the ledger of what Iris approved. */
  operations?: ReviewOperation[];
  /** Why the instruction left a waiting operation to the User, if it did. */
  leftToUser?: (op: ReviewOperation) => string | null;
  /** The conversation's language, for the page's own words here. */
  language?: Language;
}) {
  // The ledger (Operations v3 §6): each approval Iris sent as the agent,
  // with the reference the Company received, and each waiting operation the
  // instruction left to the User, with the reason.
  const ledger = operations
    .map((op) => ({ op, why: leftToUser(op) }))
    .filter(
      ({ op, why }) =>
        op.approvedBy?.approver === "agent" || op.agentDeclined || why,
    );
  const [value, setValue] = useState("");
  const [invalid, setInvalid] = useState(false);
  return (
    <details className="standing-instruction">
      <summary>
        {pageSay(language, "instruction", {
          limit: instruction ? formatLimit(instruction) : undefined,
        })}
      </summary>
      {instruction ? (
        <p>
          {pageSay(language, "instructionOn", {
            limit: formatLimit(instruction),
          })}{" "}
          <button
            type="button"
            className="text-button"
            onClick={() => onChange(null)}
          >
            {pageSay(language, "remove")}
          </button>
        </p>
      ) : (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            const next = parseLimit(value, currency);
            setInvalid(!next);
            if (next) {
              onChange(next);
              setValue("");
            }
          }}
        >
          <label htmlFor="standing-limit">
            {pageSay(language, "instructionLimit", { currency })}
          </label>
          <input
            id="standing-limit"
            inputMode="decimal"
            value={value}
            aria-invalid={invalid}
            onChange={(event) => setValue(event.target.value)}
            placeholder="20"
          />
          <button type="submit" className="text-button">
            {pageSay(language, "save")}
          </button>
          {invalid && (
            <span role="alert">{pageSay(language, "instructionInvalid")}</span>
          )}
        </form>
      )}
      {!!ledger.length && (
        <ol
          className="instruction-ledger"
          aria-label={pageSay(language, "instructionLedger")}
        >
          {ledger.map(({ op, why }) => (
            <li key={`${op.operation_id}:${op.revision}`}>
              <span>{op.summary ?? op.operation_id}</span>
              <small>
                {op.approvedBy?.approver === "agent"
                  ? `${pageSay(language, "approvedByAgentShort")}${op.approvedBy.rule ? ` · ${op.approvedBy.rule}` : ""}${op.approvedBy.reference ? ` · ${op.approvedBy.reference}` : ""}`
                  : why
                    ? `${pageSay(language, "leftToYou", { why })}${saysReason(language, op.agentDeclined?.reason)}`
                    : pageSay(language, "declinedLeftToYou")}
              </small>
            </li>
          ))}
        </ol>
      )}
    </details>
  );
}
