"use client";
import { leftToUser } from "@poppy-lab/pap-agent/auto-approval";
import { StandingInstruction } from "./standing-instruction";
import { FdxConsent, type FdxConsentRecord } from "./fdx-consent";
import { FdxStatements } from "./fdx-statements";
import {
  EspiAuthorization,
  type EspiAuthorizationRecord,
} from "./espi-authorization";
import { FromCompany } from "./company-mark";
import type { CompanyState, Operation } from "./company-state";
import { openQuestion, signInOf } from "./typed";
import { extensionOf, type Playground } from "./use-playground";
import { pageSay } from "@/lib/page-lines";
import type { Language } from "@poppy-lab/pap-agent/language";
import { say } from "@poppy-lab/pap-agent/lines";

/** What the page says of a domain extension's grant that ended. */
export const grantEndedWords = (
  language: Language,
  grant: "fdx" | "espi",
  c: Pick<CompanyState, "name" | "grantRevoked">,
) =>
  pageSay(
    language,
    c.grantRevoked === "revoked" ? "grantRevoked" : "grantEnded",
    {
      name: c.name,
      grant,
    },
  );

/** The currency the Company's own proposals use; USD until it has made one. */
function currencyOf(operations: Array<{ terms?: Record<string, unknown> }>) {
  const found = operations
    .map((op) => op.terms?.currency)
    .find((c) => typeof c === "string" && /^[A-Z]{3}$/.test(c));
  return typeof found === "string" ? found : "USD";
}

/** Why the User's standing instruction left a waiting operation to them. */
export const leftOutAt =
  (p: Playground, c: CompanyState, now: number) => (op: Operation) =>
    leftToUser(
      op,
      p.instructions[c.origin],
      c.name,
      p.heldBack[`${c.origin} ${op.operation_id}:${op.revision}`],
      now,
    );

/**
 * One Company's account controls, in its panel in the Companies bar: its
 * access, Use FDX or Use ESPI and the grant, change permission, sign-in
 * and sign-out, and the standing instruction. Each acts at this Company
 * only. What waits for the person there (a sign-in to finish, the change
 * permission to ask for) is also an ask in the transcript, where it arose
 * (`asks.ts`). `named` heads the row with the Company.
 */
export function AccountRow({
  p,
  c,
  named,
  now,
}: {
  p: Playground;
  c: CompanyState;
  named: boolean;
  now: number;
}) {
  const { busy } = p;
  const language = p.language ?? "en";
  const signedIn = c.signedIn;
  const waiting = !!c.signingIn;
  const extension = extensionOf(c);
  const canWrite = p.canWrite(c);
  const moreAccess = p.moreAccess(c);
  const grant = p.grantShown(c) ? c.grantId : undefined;
  // Iris asks about this sign-in in the conversation: it can be answered
  // there as well as here.
  const asked = !!openQuestion(p.messages)?.some(
    (choice) => signInOf(choice)?.company === c.origin,
  );
  return (
    <div className="account-row">
      {named && (
        <h3 className="account-company">
          <FromCompany from={c} />
        </h3>
      )}
      <span>
        {signedIn
          ? pageSay(language, "accessNow", {
              write: canWrite,
              scopes: c.scopes.split(" ").join(", "),
            })
          : waiting
            ? pageSay(language, "finishInTab", { name: c.name })
            : asked
              ? pageSay(language, "askedInChat")
              : pageSay(language, "accessOptional")}
      </span>
      {extension && (
        // Use FDX or Use ESPI, per Company: the domain extension is
        // declared from the next Session on (§3.4), with its native tools.
        <label className="extension-toggle">
          <input
            type="checkbox"
            checked={c.extensionOn}
            disabled={busy || waiting}
            onChange={(event) =>
              void p.chooseExtension(c.origin, event.target.checked)
            }
          />
          <span>
            {pageSay(language, "useExtension", { label: extension.label })}
            <small>
              {pageSay(language, "extensionTools", {
                shape: extension.shape,
                name: extension.name,
              })}
            </small>
          </span>
        </label>
      )}
      {signedIn && grant && extension?.key === "fdx" && (
        <FdxConsent
          key={grant}
          consentId={grant}
          company={c.name}
          record={c.grantRecord as FdxConsentRecord | undefined}
          disabled={busy || waiting}
          onRevoke={() => void p.revokeGrant(c.origin)}
        />
      )}
      {signedIn && grant && extension?.key === "espi" && (
        <EspiAuthorization
          key={grant}
          authorizationId={grant}
          company={c.name}
          record={c.grantRecord as EspiAuthorizationRecord | undefined}
          disabled={busy || waiting}
          onRevoke={() => void p.revokeGrant(c.origin)}
        />
      )}
      {signedIn && p.statementsShown(c) && (
        <FdxStatements
          accounts={c.statements}
          disabled={busy || waiting}
          onList={() => void p.listFdxStatements(c.origin)}
          onDownload={(accountId, statementId) =>
            void p.downloadFdxStatement(c.origin, accountId, statementId)
          }
        />
      )}
      {!signedIn && !waiting && c.grantRevoked && extension && (
        <p className="permission-note" role="status">
          {grantEndedWords(language, extension.key, c)}{" "}
          {pageSay(language, "grantAgain", { grant: extension.key })}.
        </p>
      )}
      {p.extensionSignIn(c) && extension && (
        <button
          type="button"
          className="ghost-button"
          disabled={busy || waiting}
          onClick={() =>
            void p.accountAction(
              "signin",
              c.origin,
              undefined,
              canWrite ? "write" : "read",
            )
          }
        >
          {pageSay(language, "grantAgain", { grant: extension.key })}
        </button>
      )}
      {signedIn && moreAccess && (
        <button
          type="button"
          className="ghost-button"
          disabled={busy || waiting}
          onClick={() =>
            void p.accountAction("signin", c.origin, undefined, "write")
          }
        >
          {say(language, "requestChangeButton")}
        </button>
      )}
      <button
        type="button"
        className={signedIn ? "text-button" : "connect-button"}
        disabled={busy}
        onClick={() =>
          void p.accountAction(signedIn ? "signout" : "signin", c.origin)
        }
      >
        {signedIn
          ? named
            ? say(language, "signOutButton", { name: c.name })
            : pageSay(language, "signOut")
          : waiting
            ? pageSay(language, "retrySignIn")
            : say(language, "signInButton", { name: c.name })}
      </button>
      {signedIn && canWrite && (
        <StandingInstruction
          instruction={p.instructionsShown[c.origin]}
          currency={
            p.instructionsShown[c.origin]?.currency ?? currencyOf(c.operations)
          }
          onChange={(next) => void p.setLimit(c.origin, next)}
          error={
            p.instructionError?.origin === c.origin
              ? p.instructionError.text
              : undefined
          }
          busy={busy}
          operations={c.operations}
          leftToUser={leftOutAt(p, c, now)}
          language={language}
        />
      )}
      {signedIn && moreAccess && (
        <p className="permission-note">{pageSay(language, "permissionNote")}</p>
      )}
    </div>
  );
}
