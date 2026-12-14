/**
 * What a Company's domain extension adds to its account row: Use FDX or
 * Use ESPI on or off, the grant of this sign-in (read once for each id,
 * the page's fourth effect, and revoked by the User), and FDX statements
 * to list and download.
 */
import { useEffect } from "react";
import { statementLine } from "@poppy-lab/pap-agent/inspector-log";
import { pageSay } from "@/lib/page-lines";
import { patchCompany, signedOut } from "./company-state";
import {
  extensionOf,
  grantShown,
  GRANTS,
  statementsShown,
} from "./playground-state";
import type { AccountActions } from "./use-account-actions";
import type { ConversationLifecycle } from "./use-conversation-lifecycle";
import type { PlaygroundStore } from "./use-playground-store";

export function useCompanyExtras(
  s: PlaygroundStore,
  { conversationChange, takeConversation }: ConversationLifecycle,
  { accountRequest, adoptAccountResponse, lostAt }: AccountActions,
) {
  const {
    ended,
    missing,
    companies,
    setCompanies,
    setError,
    language,
    addTrace,
    setAccountBusy,
    grantRead,
    busy,
    refOf,
  } = s;

  /**
   * Use FDX or Use ESPI on or off for one Company. The server starts a new
   * Session there, whose declarations then say so (§3.4).
   */
  async function chooseExtension(origin: string, enabled: boolean) {
    const company = companies.find((c) => c.origin === origin);
    const extension = company && extensionOf(company);
    if (busy || ended || missing || !extension) return;
    const { key, label } = extension;
    const work = conversationChange();
    if (!work) return;
    const { isCurrent } = work;
    setAccountBusy(true);
    setError("");
    try {
      const response = await fetch(
        "/api/account",
        accountRequest(origin, { action: key, enabled }, work.signal),
      );
      if (!isCurrent()) return;
      const data = await response.json();
      if (!isCurrent()) return;
      await adoptAccountResponse(response, work);
      if (!isCurrent()) return;
      addTrace(data.trace, refOf(origin));
      if (!response.ok) throw new Error(data.error);
      // The new Session hasn't read its tasks yet.
      setCompanies((all) =>
        patchCompany(all, origin, {
          extensionOn: !!data[key],
          excludedTasks: [],
          skills: [],
        }),
      );
    } catch (caught) {
      if (!isCurrent()) return;
      setError(
        caught instanceof Error && caught.message
          ? caught.message
          : pageSay(language, "couldNotChangeUse", { label }),
      );
    } finally {
      if (isCurrent()) setAccountBusy(false);
    }
  }

  /** A grant action of the User's at one Company: read or revoke it. */
  const grantCall = async (
    origin: string,
    action: string,
    work: ReturnType<ConversationLifecycle["conversationWork"]>,
  ) => {
    const { isCurrent } = work;
    const response = await fetch(
      "/api/account",
      accountRequest(origin, { action }, work.signal),
    );
    if (!isCurrent()) return;
    const data = await response.json();
    if (!isCurrent()) return;
    await adoptAccountResponse(response, work);
    return { response, data };
  };

  // Each grant's status and what it shares, read once for each id.
  useEffect(() => {
    if (busy || ended || missing) return;
    const c = companies.find(
      (c) => grantShown(c) && grantRead.current.get(c.origin) !== c.grantId,
    );
    const extension = c && extensionOf(c);
    if (!c || !extension) return;
    const grants = GRANTS[extension.key];
    const id = c.grantId!;
    const work = conversationChange();
    if (!work) return;
    grantRead.current.set(c.origin, id);
    const { isCurrent } = work;
    setAccountBusy(true);
    void grantCall(c.origin, grants.read, work)
      .then((reply) => {
        if (!reply || !isCurrent()) return;
        const { response, data } = reply;
        addTrace(data.trace, refOf(c.origin));
        if (data.code === "account_unavailable") {
          lostAt(c.origin, data);
          takeConversation(data);
          setError(data.error ?? "");
        }
        // A record the Company didn't return shows the id alone.
        const record = data[grants.field];
        setCompanies((all) =>
          patchCompany(all, c.origin, {
            grantRecord:
              response.ok && record?.id === id
                ? record
                : { id, unavailable: true },
          }),
        );
      })
      .catch(() => {
        if (!isCurrent()) return;
        setCompanies((all) =>
          patchCompany(all, c.origin, {
            grantRecord: { id, unavailable: true },
          }),
        );
      })
      .finally(() => {
        if (isCurrent()) setAccountBusy(false);
      });
    // grantCall is recreated each render and reads current state.
  }, [companies, busy, ended, missing]);

  /**
   * The User revokes the FDX consent or the ESPI authorization at one
   * Company. The Company ends the grant and its tokens, so the page signs
   * out there as sign-out does; Iris never does this.
   */
  async function revokeGrant(origin: string) {
    const company = companies.find((c) => c.origin === origin);
    const extension = company && extensionOf(company);
    if (
      busy ||
      ended ||
      missing ||
      !company ||
      !grantShown(company) ||
      !extension
    )
      return;
    const grants = GRANTS[extension.key];
    const work = conversationChange();
    if (!work) return;
    const { isCurrent } = work;
    setAccountBusy(true);
    setError("");
    try {
      const reply = await grantCall(origin, grants.revoke, work);
      if (!reply || !isCurrent()) return;
      const { response, data } = reply;
      if (data.code === "account_unavailable") {
        lostAt(origin, data);
        takeConversation(data);
      }
      if (!response.ok) {
        addTrace(data.trace, refOf(origin));
        throw new Error(data.error);
      }
      setCompanies((all) =>
        patchCompany(all, origin, (c) => ({
          ...signedOut(c),
          grantRevoked:
            data.revoked === "already_ended" ? "already_ended" : "revoked",
        })),
      );
      takeConversation(data);
      addTrace(data.trace, refOf(origin));
    } catch (caught) {
      if (!isCurrent()) return;
      setError(
        caught instanceof Error && caught.message
          ? caught.message
          : pageSay(language, "couldNotRevoke", { grant: extension.key }),
      );
    } finally {
      if (isCurrent()) setAccountBusy(false);
    }
  }

  /** Lists the shared accounts' statements (poppylab.dev/fdx v1). */
  async function listFdxStatements(origin: string) {
    const company = companies.find((c) => c.origin === origin);
    if (busy || ended || missing || !company || !statementsShown(company))
      return;
    const work = conversationChange();
    if (!work) return;
    const { isCurrent } = work;
    setAccountBusy(true);
    setError("");
    try {
      const response = await fetch(
        "/api/account",
        accountRequest(origin, { action: "fdx_statements" }, work.signal),
      );
      if (!isCurrent()) return;
      const data = await response.json();
      if (!isCurrent()) return;
      await adoptAccountResponse(response, work);
      if (!isCurrent()) return;
      addTrace(data.trace, refOf(origin));
      if (!response.ok || !Array.isArray(data.accounts))
        throw new Error(data.error);
      setCompanies((all) =>
        patchCompany(all, origin, { statements: data.accounts }),
      );
    } catch (caught) {
      if (!isCurrent()) return;
      setError(
        caught instanceof Error && caught.message
          ? caught.message
          : pageSay(language, "couldNotList"),
      );
    } finally {
      if (isCurrent()) setAccountBusy(false);
    }
  }
  /**
   * Downloads one statement's PDF through the server, which fetches it from
   * the bank. The file goes to the User's browser, never to Iris.
   */
  async function downloadFdxStatement(
    origin: string,
    accountId: string,
    statementId: string,
  ) {
    const company = companies.find((c) => c.origin === origin);
    if (busy || ended || missing || !company || !statementsShown(company))
      return;
    const work = conversationChange();
    if (!work) return;
    const { isCurrent } = work;
    setAccountBusy(true);
    setError("");
    try {
      const response = await fetch(
        "/api/account",
        accountRequest(
          origin,
          {
            action: "fdx_statement",
            accountId,
            statementId,
          },
          work.signal,
        ),
      );
      if (!isCurrent()) return;
      if (
        !response.ok ||
        response.headers.get("content-type") !== "application/pdf"
      ) {
        const data = await response.json().catch(() => ({}));
        if (!isCurrent()) return;
        await adoptAccountResponse(response, work);
        if (!isCurrent()) return;
        addTrace(data.trace, refOf(origin));
        throw new Error(data.error);
      }
      const file = await response.blob();
      if (!isCurrent()) return;
      await adoptAccountResponse(response, work);
      if (!isCurrent()) return;
      const name =
        /filename="([A-Za-z0-9._-]+)"/.exec(
          response.headers.get("content-disposition") ?? "",
        )?.[1] ?? "statement.pdf";
      const link = document.createElement("a");
      link.href = URL.createObjectURL(file);
      link.download = name;
      document.body.append(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(link.href), 10000);
      // The file carries no lines: the server keeps this one in the same
      // words.
      addTrace([statementLine(statementId, file.size)], refOf(origin));
    } catch (caught) {
      if (!isCurrent()) return;
      setError(
        caught instanceof Error && caught.message
          ? caught.message
          : pageSay(language, "couldNotDownload"),
      );
    } finally {
      if (isCurrent()) setAccountBusy(false);
    }
  }

  return {
    chooseExtension,
    revokeGrant,
    listFdxStatements,
    downloadFdxStatement,
  };
}
