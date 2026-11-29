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
 * still waits for the User, on its card. The agent keeps it for the
 * account signed in here: after a sign-in it can't show is that account's,
 * it is off, with the limit kept, until the User confirms it again.
 */
export function StandingInstruction({
  instruction,
  currency,
  onChange,
  error,
  busy = false,
  operations = [],
  leftToUser = () => null,
  language = "en",
}: {
  /** The instruction as the agent keeps it, with whether it applies now. */
  instruction: (Instruction & { status?: string }) | undefined;
  currency: string;
  onChange: (next: Instruction | null) => void;
  /** What saving it ran into. */
  error?: string | undefined;
  busy?: boolean;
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
  // Kept, but approving nothing for the account signed in now.
  const off = !!instruction && instruction.status !== "on";
  return (
    <details className="standing-instruction">
      <summary>
        {pageSay(language, "instruction", {
          limit: instruction ? formatLimit(instruction) : undefined,
          off,
        })}
      </summary>
      {instruction && off ? (
        <p>
          {pageSay(language, "instructionOff", {
            limit: formatLimit(instruction),
            unconfirmed: instruction.status === "unconfirmed",
          })}{" "}
          <button
            type="button"
            className="text-button"
            disabled={busy}
            onClick={() =>
              onChange({
                maxCents: instruction.maxCents,
                currency: instruction.currency,
              })
            }
          >
            {pageSay(language, "instructionConfirm")}
          </button>{" "}
          <button
            type="button"
            className="text-button"
            disabled={busy}
            onClick={() => onChange(null)}
          >
            {pageSay(language, "remove")}
          </button>
        </p>
      ) : instruction ? (
        <p>
          {pageSay(language, "instructionOn", {
            limit: formatLimit(instruction),
          })}{" "}
          <button
            type="button"
            className="text-button"
            disabled={busy}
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
          <button type="submit" className="text-button" disabled={busy}>
            {pageSay(language, "save")}
          </button>
          {invalid && (
            <span role="alert">{pageSay(language, "instructionInvalid")}</span>
          )}
        </form>
      )}
      {error && <p role="alert">{error}</p>}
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
