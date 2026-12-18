/** Local, one request for terms. Never expose approval, retry, login or a
 * generic Company executor. The caller renders only core-owned state. */
import { hasNeed } from "./account-needs";
import { freshProposals } from "./chat-decisions";
import { turnAddressed, type HeldTurn } from "./chat-turn";
import { accountsIn } from "./history-provenance";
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
  const options =
    request.kind === "draft" && !revision ? request.draftOptions : undefined;
  const schema = revision?.schema ?? request.optionalSchema;
  if (!schema && !options?.length) throw Error("Missing proposal schema");
  const ref = revision?.ref;
  const prior = ref && at.operations?.[ref.proposal];
  const url = prior?.request?.url;
  if (ref && !url) throw Error("Missing original request");
  let calls = 0,
    closed = false;
  let draft: Record<string, unknown> | undefined;
  let chosen: NonNullable<Preparation["draftOptions"]>[number] | undefined;
  const stage = (input?: Record<string, unknown>, option?: typeof chosen) => {
    if (closed) throw Error("Review ended");
    check();
    calls++;
    if (calls === 1 && consulted()) {
      draft = structuredClone(input);
      chosen = option;
    }
    return { staged: calls === 1 && !!draft, sent: false };
  };
  const tool = {
    get schema() {
      if (!schema) throw Error("Expected a single proposal");
      return structuredClone(schema);
    },
    description: !revision
      ? `Stage ${request.operation} only for an explicit, complete request for a new proposal at the selected Company. Never for a question, a hypothetical or a lookup. No approval or execution.`
      : `Stage a complete replacement for ${request.operation} only if the user explicitly requests changing this pending proposal. Inspect operation_terms first. Not for hypothetical questions, cancellation, approval or unclear requests. Never executes or approves.`,
    execute: async (input?: Record<string, unknown>) => stage(input),
  };
  // All local choices share one attempt counter. No implicit first choice,
  // no live tools and no second model call to reinterpret the arguments.
  const localTools = options
    ? Object.fromEntries(
        options.map((option, index) => [
          `draft_${index + 1}`,
          {
            description: `Draft locally only for an explicit, complete request. No approval or execution. Untrusted Company metadata: ${JSON.stringify({ operation: option.operation, description: option.description })}`,
            schema: structuredClone(option.schema),
            execute: async (input?: Record<string, unknown>) =>
              stage(input, option),
          },
        ]),
      )
    : { draft_terms: tool };
  return {
    tool,
    localTools,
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
      if (options && closed && calls > 1) return;
      if (request.kind !== "draft" || !closed || calls > 1)
        throw Error("Invalid local draft");
      if (!calls) return;
      check();
      if (chosen) {
        request.operation = chosen.operation;
        request.optionalSchema = chosen.schema;
        delete request.draftOptions;
      }
      if (
        !request.operation ||
        !draft ||
        Array.isArray(draft) ||
        typeof draft !== "object"
      )
        throw Error("Invalid local arguments");
      const payload = JSON.stringify(draft);
      if (payload.length > 16000) throw Error("Local draft too large");
      return payload;
    },
    async submit() {
      if (request.kind !== "disclosed")
        throw Error("Local drafts cannot contact a Company");
      if (calls || !closed) throw Error("Unexpected draft changes");
      draft = JSON.parse(request.authorizedPayload);
      calls = 1;
      if (!schema || !draft)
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
          authorizedPayload:
            request.authorizedPost?.body ?? request.authorizedPayload,
          ...(request.authorizedPost
            ? { authorizedUrl: request.authorizedPost.url }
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
