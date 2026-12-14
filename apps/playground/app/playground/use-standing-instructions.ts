/**
 * The User's standing instructions and the approvals the agent makes on
 * them: reading them as the agent keeps them, importing a browser's old
 * copy once, setting a limit, and the fixed check that approves what one
 * covers or leaves it to the User with the reason. Its three effects are
 * the page's last.
 */
import { useEffect } from "react";
import { applyingLine } from "@poppy-lab/pap-agent/inspector-log";
import {
  usesAllowance,
  type Allowance,
} from "@poppy-lab/pap-agent/auto-approval";
import { pageSay } from "@/lib/page-lines";
import {
  browserInstructions,
  forgetBrowserInstructions,
  loadApprovals,
  recordApproval,
  type Instruction,
} from "@poppy-lab/pap-agent/standing-instructions";
import type { Operation } from "./company-state";
import { instructionsFrom, pickAutoApproval } from "./playground-state";
import type { AccountActions } from "./use-account-actions";
import type { ConversationLifecycle } from "./use-conversation-lifecycle";
import type { PlaygroundStore } from "./use-playground-store";

export function useStandingInstructions(
  s: PlaygroundStore,
  {
    conversationWork,
    conversationChange,
    canMutate,
    scope,
  }: ConversationLifecycle,
  { accountRequest, showOperations, accountAction }: AccountActions,
) {
  const {
    conversation,
    current,
    ended,
    missing,
    companies,
    language,
    addTrace,
    setAccountBusy,
    setInstructionsShown,
    instructions,
    setInstructionError,
    decided,
    setHeldBack,
    busy,
    phase,
    refOf,
  } = s;
  const decidedAt = (origin: string) => {
    let set = decided.current.get(origin);
    if (!set) decided.current.set(origin, (set = new Set()));
    return set;
  };

  /**
   * The User's standing instructions at this conversation's Companies, as
   * the agent keeps them. Read again whenever a Company joins or leaves,
   * or a sign-in there starts or ends: whether one applies depends on the
   * account signed in.
   */
  async function readInstructions(id: string) {
    if (id !== current.current || !canMutate()) return;
    const { isCurrent, signal } = conversationWork();
    try {
      const response = await fetch(
        `/api/v1/conversations/${id}/standing-instructions`,
        { headers: { Accept: "application/json" }, signal },
      );
      if (!response.ok || !isCurrent()) return;
      const data = await response.json();
      if (isCurrent())
        setInstructionsShown(instructionsFrom(data.instructions));
    } catch {
      // Read again with the next change; none applies meanwhile.
    }
  }
  const signIns = companies
    .map((c) => `${c.origin} ${c.signedIn} ${c.consentVersion}`)
    .join();
  useEffect(() => {
    if (!conversation || missing) {
      setInstructionsShown({});
      return;
    }
    void readInstructions(conversation);
    // readInstructions reads the conversation from a ref and only sets state.
  }, [conversation, missing, signIns, scope, phase]);
  // An instruction this browser kept before the agent kept them goes to the
  // agent once, unconfirmed, and the browser's copy goes.
  useEffect(() => {
    if (!canMutate()) return;
    const kept = browserInstructions();
    if (!Object.keys(kept).length) {
      forgetBrowserInstructions();
      return;
    }
    const work = conversationChange();
    if (!work) return;
    const { isCurrent, signal } = work;
    void fetch("/api/conversations", {
      method: "POST",
      signal,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "import-instructions",
        instructions: kept,
      }),
    })
      .then((response) => {
        if (!response.ok || !isCurrent()) return;
        forgetBrowserInstructions();
        if (isCurrent() && current.current)
          void readInstructions(current.current);
      })
      .catch(() => {});
    // After the page has a complete view.
  }, [phase]);
  /**
   * Sets the instruction at a Company for the account signed in there, or
   * removes it (null). The same limit again confirms one that is off.
   */
  async function setLimit(origin: string, next: Instruction | null) {
    const id = current.current;
    if (!id || busy || ended || missing) return;
    const work = conversationChange();
    if (!work) return;
    const { isCurrent, signal } = work;
    setAccountBusy(true);
    setInstructionError(undefined);
    try {
      const response = await fetch(
        `/api/v1/conversations/${id}/standing-instructions`,
        {
          method: "PUT",
          signal,
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ company: origin, instruction: next }),
        },
      );
      const data = await response.json();
      if (!isCurrent()) return;
      if (!response.ok) {
        setInstructionError({
          origin,
          text:
            typeof data.error === "string" && data.error
              ? data.error
              : pageSay(language, "instructionNotSaved"),
        });
        return;
      }
      setInstructionsShown(instructionsFrom(data.instructions));
    } catch {
      if (!isCurrent()) return;
      setInstructionError({
        origin,
        text: pageSay(language, "instructionNotSaved"),
      });
    } finally {
      if (isCurrent()) setAccountBusy(false);
    }
  }

  /**
   * The Inspector's line for terms the standing instruction leaves to the
   * User. The server makes the check again and keeps the line with the
   * conversation, once, so a reload and History list it as it was; the page
   * lists what the server answers. A request that fails lists nothing: the
   * card still says why.
   */
  async function noteLeftToUser(
    origin: string,
    op: Operation,
    allowance?: Allowance,
  ) {
    const work = conversationChange();
    if (!work) return;
    const { isCurrent, signal } = work;
    setAccountBusy(true);
    try {
      const response = await fetch(
        "/api/account",
        accountRequest(
          origin,
          {
            action: "not_applied",
            id: op.operation_id,
            revision: op.revision,
            instruction: instructions[origin],
            ...(allowance ? { allowance } : {}),
          },
          signal,
        ),
      );
      const data = await response.json();
      if (!isCurrent()) return;
      addTrace(data.trace, refOf(origin));
      if (response.ok) showOperations(origin, data.operation);
    } catch {
      // Nothing to say: no approval was asked for.
    } finally {
      if (isCurrent()) setAccountBusy(false);
    }
  }
  // A fixed check against the exact terms; each revision is tried once, at
  // each Company with its own instruction. Anything it does not cover stays
  // for the User on its card in the transcript, which says why
  // (`leftToUser`), and the Inspector says it too.
  useEffect(() => {
    if (!canMutate() || ended || missing) return;
    const { heldBack: held, action } = pickAutoApproval(
      companies,
      instructions,
      busy,
      decidedAt,
      loadApprovals,
    );
    if (held.length)
      setHeldBack((old) => ({
        ...old,
        ...Object.fromEntries(held.map((h) => [h.key, h.reason])),
      }));
    if (!action) return;
    if (action.kind === "left") {
      void noteLeftToUser(action.company.origin, action.op, action.allowance);
      return;
    }
    // The next line of the log says how the Company answered. The server
    // keeps this one in the same words when its own check agrees.
    addTrace([applyingLine(action.covered)], refOf(action.company.origin));
    const { cents, instruction } = action;
    const origin = action.company.origin;
    void accountAction(
      "approve",
      origin,
      action.op,
      "read",
      instruction,
      (answer) => {
        // Only an approval that was performed, or may have been, uses up
        // the hour's allowance: a refusal or a decline costs nothing.
        if (usesAllowance(answer))
          recordApproval(origin, { at: Date.now(), cents });
      },
    );
    // accountAction is recreated each render and reads current state, so it
    // is deliberately not a dependency.
  }, [companies, instructions, busy, ended, missing]);

  return { setLimit };
}
