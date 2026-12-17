/** Local, one request for terms. Never expose approval, retry, login or a
 * generic Company executor. The caller renders only core-owned state. */
import { forgetNeed, hasNeed } from "./account-needs";
import { notAddressed } from "./addressed";
import { freshProposals } from "./chat-decisions";
import { turnAddressed, turnInstructions, type HeldTurn } from "./chat-turn";
import { accountsIn } from "./history-provenance";
import { languageOf } from "./language";
import { say } from "./lines";
import { answerConversation } from "./model-conversation";
import {
  currentSelection,
  currentDraft,
  pinSelectionAccount,
  rememberRevision,
  type NativeSelection,
  type Preparation,
} from "./native-workspace";
import { noteOperationAccounts, revisionUnavailable } from "./operation-store";
import { connect, type Connection } from "./runtime";
import { beginRoutedTask } from "./task-memory";

/** Defer discovery and the single unsigned POST until the model has finished.
 * No first-call-wins race: multiple draft calls invalidate the entire draft. */
export function proposalDraft(
  turn: HeldTurn,
  at: Connection,
  selection: NativeSelection,
  request: Preparation,
  check: () => void,
  consulted: () => boolean,
) {
  const revision = request.revision;
  const schema = revision?.schema ?? request.optionalSchema;
  if (!schema) throw Error("Missing proposal schema");
  const ref = revision?.ref;
  const prior = ref && at.operations?.[ref.proposal];
  const url = prior?.request?.url;
  if (ref && !url) throw Error("Missing original request");
  let calls = 0,
    closed = false;
  let draft: Record<string, unknown> | undefined;
  const tool = {
    schema: structuredClone(schema),
    description: !revision
      ? `Stage ${request.operation} only for an explicit, complete request for a new proposal at the selected Company. Never for a question, a hypothetical or a lookup. No approval or execution.`
      : `Stage a complete replacement for ${request.operation} only if the user explicitly requests changing this pending proposal. Inspect operation_terms first. Not for hypothetical questions, cancellation, approval or unclear requests. Never executes or approves.`,
    execute: async (input?: Record<string, unknown>) => {
      if (closed) throw Error("Review ended");
      check();
      calls++;
      if (calls === 1 && consulted()) draft = structuredClone(input);
      return { staged: calls === 1 && !!draft, sent: false };
    },
  };
  return {
    tool,
    // A timeout after tool use can still return fallback prose. That is not
    // a completed plan, unlike a successful tool-only turn without prose.
    discard() {
      closed = true;
      calls = 0;
      draft = undefined;
    },
    close: () => {
      closed = true;
    },
    localPayload() {
      if (!request.localDraft || !closed || calls > 1)
        throw Error("Invalid local draft");
      if (!calls) return;
      check();
      if (!draft || Array.isArray(draft) || typeof draft !== "object")
        throw Error("Invalid local arguments");
      const payload = JSON.stringify(draft);
      if (payload.length > 16000) throw Error("Local draft too large");
      return payload;
    },
    async submit(conflict: boolean) {
      if (request.localDraft)
        throw Error("Local drafts cannot contact a Company");
      if (request.authorizedPayload !== undefined) {
        if (calls || !closed) throw Error("Unexpected draft changes");
        draft = JSON.parse(request.authorizedPayload);
        calls = 1;
      }
      if (!calls) return "abstained" as const;
      if (!closed || calls !== 1 || !draft || conflict)
        throw Error("Expected one isolated proposal draft");
      check();
      const { scope, conversation: run } = turn;
      scope.stage = "pap";
      scope.proposals = new Set(Object.values(at.operations ?? {}));
      let sent = false;
      const held = { id: turn.id!, run };
      const sameAccount = ref && pinSelectionAccount(selection, held);
      const question = run.asking;
      const available = await connect(
        at,
        scope.trace,
        [],
        turnAddressed(turn, [at]),
        undefined,
        {
          operation: request.operation,
          contract: request.contract,
          ...(request.authorizedPayload !== undefined
            ? {
                authorizedPayload:
                  request.authorizedPost?.body ?? request.authorizedPayload,
                ...(request.authorizedPost
                  ? { authorizedUrl: request.authorizedPost.url }
                  : {}),
              }
            : {}),
          ...(ref && url && prior && sameAccount
            ? {
                replacement: {
                  ...ref,
                  url,
                  reconcile() {
                    if (
                      !sent ||
                      !sameAccount() ||
                      !currentDraft(request, held) ||
                      !run.connections.includes(at) ||
                      at.operations?.[ref.proposal] !== prior ||
                      prior.revision !== ref.revision ||
                      prior.request?.url !== url
                    )
                      throw Error("Replacement account or proposal changed");
                    if (
                      !request.current() ||
                      !currentSelection(selection, held)
                    )
                      return prior;
                    check();
                    return undefined;
                  },
                },
              }
            : {}),
          beforeSend() {
            check();
            if (sent) throw Error("Already sent");
            sent = true;
          },
        },
      );
      run.calls++;
      check();
      const live = available[request.operation];
      if (!live || JSON.stringify(live.schema) !== JSON.stringify(schema))
        throw Error("Unexpected proposal schema");
      try {
        await live.execute(draft);
      } finally {
        if (
          ref &&
          sent &&
          question === run.asking &&
          !at.operations?.[ref.proposal] &&
          revisionUnavailable(at, ref.proposal, ref.revision)
        )
          delete run.asking;
        noteOperationAccounts(at, scope.proposals, [
          ...accountsIn(run, at, scope.context),
          ...(request.sources?.keys() ?? []),
        ]);
      }
      const [op] = freshProposals(run, scope.before!);
      if (!op && !ref && hasNeed(at)) return "permission" as const;
      if (!op) throw Error("No new proposal returned");
      rememberRevision(
        selection,
        request,
        {
          company: selection.company,
          proposal: op.operation_id,
          revision: op.revision,
        },
        schema,
      );
      return "prepared" as const;
    },
  };
}

export async function prepareTerms(
  turn: HeldTurn,
  at: Connection,
  selection: NativeSelection,
  request: Preparation,
  window?: "extended",
) {
  const { conversation: run, scope, id } = turn;
  if (!id || !scope.before || request.message !== turn.asked)
    throw Error("Invalid preparation");
  scope.connection = at;
  scope.fallback = true;
  scope.knewLost = !!at.accountUnavailable;
  scope.proposals = new Set(Object.values(at.operations ?? {}));
  forgetNeed(at);
  const addressed = turnAddressed(turn, [at]);
  const current = () =>
    request.current() &&
    currentSelection(selection, { id, run }) &&
    !notAddressed(at, addressed);
  let closed = false;
  let sent = false;
  const beforeSend = () => {
    if (closed || sent || !current())
      throw Error("Preparation no longer available");
    sent = true;
  };
  if (!current()) throw Error("Not addressed to this selection");
  scope.stage = "pap";
  const tools = await connect(at, scope.trace, [], addressed, undefined, {
    operation: request.operation,
    contract: request.contract,
    beforeSend,
  });
  run.calls++;
  const tool = tools[request.operation];
  if (!tool || !current()) throw Error("Preparation unavailable");
  beginRoutedTask(run, turn.asked, [selection.company], { selection });
  let pending: Promise<unknown> | undefined;
  let settling = false;
  const execute = async (input?: Record<string, unknown>) => {
    if (settling || pending || !current()) return { sent: false };
    pending = Promise.resolve().then(() => tool.execute(input));
    // The SDK may turn thrown errors into model output. Settle locally.
    return pending.catch(() => ({ error: "preparation_failed" }));
  };
  const nothing = () => say(languageOf(run), "noTerms");
  await answerConversation(turn, {
    window,
    steps: 1,
    prepare: () => ({
      instructions: turnInstructions(
        turn,
        "Only prepare terms for the explicit request if all details are clear. Otherwise do not call the tool. Nothing can be approved or executed here.",
      ),
      tools: {
        prepare_terms: {
          ...tool,
          description: `${request.operation}: ${tool.description}`,
          execute,
        },
      },
    }),
    unanswered: nothing,
    finish: async () => {
      settling = true;
      try {
        await pending;
      } finally {
        closed = true;
        noteOperationAccounts(
          at,
          scope.proposals!,
          accountsIn(run, at, scope.context),
        );
      }
    },
  });
  // Never accept a model's assertion that something happened, or reuse the
  // draft as the authoritative description of the Company's terms.
  const [op] = freshProposals(run, scope.before);
  if (!op) return nothing();
  rememberRevision(
    selection,
    request,
    {
      company: selection.company,
      proposal: op.operation_id,
      revision: op.revision,
    },
    tool.schema,
  );
  return say(languageOf(run), "termsReady");
}
