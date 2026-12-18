/**
 * The playground's state and its server calls: discovery, chat and account
 * actions (sign-in, sign-out, remove, approve, decline, retry). Each
 * conversation has its own address, `/playground/<id>`, and works with up
 * to three Companies: connecting the first starts one (so does a message
 * with none), the bar or the User's words add and remove the others, and
 * loading the address restores it (read-only once it has ended). The state
 * of each Company is its own (`company-state.ts`), and every account action
 * names the Company it is for. Rendering lives in the components; nothing
 * here touches the DOM except the sign-in popups, the `?company=` query and
 * the address.
 *
 * The work is split into hooks that each own one part of the page, and all
 * take the same state, from `use-playground-store.ts`:
 * - `use-conversation-lifecycle.ts`: the conversation's address, restore,
 *   end and reload;
 * - `use-account-actions.ts`: account actions at one Company, and the wait
 *   for a consent tab;
 * - `use-companies.ts`: connecting, adding and removing Companies;
 * - `use-company-extras.ts`: Use FDX or Use ESPI, grants and statements;
 * - `use-standing-instructions.ts`: standing instructions and the agent's
 *   approvals on them;
 * - `use-chat.ts`: the chat and its buttons.
 * They are called in this order, which is the order their effects run in.
 * The pure pieces are in `playground-state.ts`.
 */
import { companyProfile } from "@poppy-lab/pap-core";
import {
  canRequestChanges,
  missingExtensionScopes,
} from "@poppy-lab/pap-agent/account-permissions";
import { mayChange, type CompanyState } from "./company-state";
import { extensionOf, grantShown, statementsShown } from "./playground-state";
import { usePlaygroundStore } from "./use-playground-store";
import { useConversationLifecycle } from "./use-conversation-lifecycle";
import { useAccountActions } from "./use-account-actions";
import { useCompanies } from "./use-companies";
import { useCompanyExtras } from "./use-company-extras";
import { useStandingInstructions } from "./use-standing-instructions";
import { useChat } from "./use-chat";

export { extensionOf } from "./playground-state";

export function usePlayground(
  options: { onConnected?: () => void; localNative?: boolean | undefined } = {},
) {
  const s = usePlaygroundStore();
  // Lifecycle effects reach hooks called later in this render.
  const lifecycle = useConversationLifecycle(s, {
    connectTo: (url) => companyActions.connectTo(url),
    post: (request, said, model) => chat.post(request, said, model),
  });
  const account = useAccountActions(s, lifecycle);
  const companyActions = useCompanies(s, lifecycle, account, options);
  const extras = useCompanyExtras(s, lifecycle, account);
  const { setLimit } = useStandingInstructions(s, lifecycle, account);
  const chat = useChat(s, lifecycle, account, options.localNative);

  return {
    conversation: s.conversation,
    /** The conversation's language, for the page's own lines in it. */
    language: s.language,
    readOnly: !!s.ended,
    keptUntil: s.ended?.keptUntil,
    missing: s.missing,
    restoring: s.phase === "opening" || s.phase === "restore-failed",
    restoreFailed: s.phase === "restore-failed",
    retryRestore: lifecycle.retryRestore,
    reloadConversation: lifecycle.reloadConversation,
    /**
     * The demo was reset under this page: its conversation has ended, and
     * the standing instructions go with the old test customers' accounts
     * they were given for.
     */
    demoReset: lifecycle.demoReset,
    companyUrl: s.companyUrl,
    setCompanyUrl: s.setCompanyUrl,
    addressOpen: s.addressOpen,
    setAddressOpen: s.setAddressOpen,
    panel: s.panel,
    setPanel: s.setPanel,
    configureModel: s.configureModel,
    companies: s.companies,
    former: s.former,
    lastTurn: s.lastTurn,
    discovering: s.discovering,
    error: s.error,
    addError: s.addError,
    setAddError: s.setAddError,
    removeError: s.removeError,
    barNote: s.barNote,
    failedTrace: s.failedTrace,
    task: s.task,
    setTask: s.setTask,
    suggest: chat.suggest,
    messages: s.messages,
    cardError: s.cardError,
    chatLog: s.chatLog,
    summary: s.summary,
    sending: s.sending,
    busy: s.busy,
    /** The grant lets Iris propose changes there, not only read. */
    canWrite: mayChange,
    /** Change permission can still be asked for there. */
    moreAccess: (c: CompanyState) =>
      canRequestChanges(
        c.company ? companyProfile(c.company) : undefined,
        c.scopes,
      ),
    /** Use FDX or Use ESPI is on but this sign-in lacks its scopes. */
    extensionSignIn: (c: CompanyState) => {
      const extension = extensionOf(c);
      return (
        c.extensionOn &&
        !!extension &&
        c.signedIn &&
        missingExtensionScopes(
          c.company ? companyProfile(c.company) : undefined,
          c.scopes,
          extension,
        ).length > 0
      );
    },
    chooseExtension: extras.chooseExtension,
    /** The FDX consent or ESPI authorization to show and offer to revoke. */
    grantShown,
    revokeGrant: extras.revokeGrant,
    /** Statements to list and download, with Use FDX on and fdx:STATEMENTS. */
    statementsShown,
    listFdxStatements: extras.listFdxStatements,
    downloadFdxStatement: extras.downloadFdxStatement,
    accountAction: account.accountAction,
    removeCompany: companyActions.removeCompany,
    discover: companyActions.discover,
    connectTo: companyActions.connectTo,
    /** No model: the demo's keyword rules answer. */
    demo: s.modelConfig.provider === "demo",
    send: chat.send,
    choose: chat.choose,
    directWith: chat.directWith,
    startingDirect: s.startingDirect,
    setStartingDirect: (origin: string | undefined) => {
      if (origin) s.setNativeDisclosure(undefined);
      s.setStartingDirect(origin);
    },
    directAction: chat.directAction,
    native: chat.native,
    forgetMemory: chat.forgetMemory,
    forgetMemoryStatus: s.forgetMemoryStatus,
    retryMessage: chat.retryMessage,
    removeMessage: chat.removeMessage,
    /** The standing instructions that apply now, by Company. */
    instructions: s.instructions,
    /** Every standing instruction, with whether it applies now. */
    instructionsShown: s.instructionsShown,
    instructionError: s.instructionError,
    setLimit,
    heldBack: s.heldBack,
  };
}
export type Playground = ReturnType<typeof usePlayground>;
