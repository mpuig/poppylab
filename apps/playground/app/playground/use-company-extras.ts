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
  { adopt, takeConversation }: ConversationLifecycle,
  { accountRequest, lostAt }: AccountActions,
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
    setAccountBusy(true);
    setError("");
    try {
      const response = await fetch(
        "/api/account",
        accountRequest(origin, { action: key, enabled }),
      );
      adopt(response);
      const data = await response.json();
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
      setError(
        caught instanceof Error && caught.message
          ? caught.message
          : pageSay(language, "couldNotChangeUse", { label }),
      );
    } finally {
      setAccountBusy(false);
    }
  }

  /** A grant action of the User's at one Company: read or revoke it. */
  const grantCall = async (origin: string, action: string) => {
    const response = await fetch(
      "/api/account",
      accountRequest(origin, { action }),
    );
    adopt(response);
    return { response, data: await response.json() };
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
    grantRead.current.set(c.origin, id);
    setAccountBusy(true);
    void grantCall(c.origin, grants.read)
      .then(({ response, data }) => {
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
      .catch(() =>
        setCompanies((all) =>
          patchCompany(all, c.origin, {
            grantRecord: { id, unavailable: true },
          }),
        ),
      )
      .finally(() => setAccountBusy(false));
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
    setAccountBusy(true);
    setError("");
    try {
      const { response, data } = await grantCall(origin, grants.revoke);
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
      setError(
        caught instanceof Error && caught.message
          ? caught.message
          : pageSay(language, "couldNotRevoke", { grant: extension.key }),
      );
    } finally {
      setAccountBusy(false);
    }
  }

  /** Lists the shared accounts' statements (poppylab.dev/fdx v1). */
  async function listFdxStatements(origin: string) {
    const company = companies.find((c) => c.origin === origin);
    if (busy || ended || missing || !company || !statementsShown(company))
      return;
    setAccountBusy(true);
    setError("");
    try {
      const response = await fetch(
        "/api/account",
        accountRequest(origin, { action: "fdx_statements" }),
      );
      adopt(response);
      const data = await response.json();
      addTrace(data.trace, refOf(origin));
      if (!response.ok || !Array.isArray(data.accounts))
        throw new Error(data.error);
      setCompanies((all) =>
        patchCompany(all, origin, { statements: data.accounts }),
      );
    } catch (caught) {
      setError(
        caught instanceof Error && caught.message
          ? caught.message
          : pageSay(language, "couldNotList"),
      );
    } finally {
      setAccountBusy(false);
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
    setAccountBusy(true);
    setError("");
    try {
      const response = await fetch(
        "/api/account",
        accountRequest(origin, {
          action: "fdx_statement",
          accountId,
          statementId,
        }),
      );
      adopt(response);
      if (
        !response.ok ||
        response.headers.get("content-type") !== "application/pdf"
      ) {
        const data = await response.json().catch(() => ({}));
        addTrace(data.trace, refOf(origin));
        throw new Error(data.error);
      }
      const file = await response.blob();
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
      setError(
        caught instanceof Error && caught.message
          ? caught.message
          : pageSay(language, "couldNotDownload"),
      );
    } finally {
      setAccountBusy(false);
    }
  }

  return {
    chooseExtension,
    revokeGrant,
    listFdxStatements,
    downloadFdxStatement,
  };
}
