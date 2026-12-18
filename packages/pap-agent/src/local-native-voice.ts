/** Local-dev Voice `/api/v1` Native host (`buffered-voice` channel).
 * Never accepts workspace capabilities or server keys, and never fakes localDev. */
import type { TurnStream } from "./answer-stream";
import type { ModelChoiceInput } from "./api-contract";
import type { ProposalRef } from "./approval-question";
import type { ChatTurn } from "./chat-engine";
import { canContinueRead, reviewCard } from "./chat-model-policy";
import { originOf } from "./connections";
import { allowedLocalOrigins, publicMode } from "./deployment";
import {
  localNativeOrigin,
  withLocalNativeTransport,
} from "./local-native-transport";
import { captureNative, type NativeInput } from "./native-admission";
import { runNative } from "./native-entry";
import { NativeWorkspace, type NativeSelection } from "./native-workspace";
import { soleApproval } from "./operation-policy";
import { noPendingReadWork } from "./read-continuity";
import type { Run } from "./run-types";
import { activeAgentRuntime } from "./runtime-snapshot";
import { json, type Caller } from "./web";

export type LocalVoiceBody = {
  text: string;
  noDecisions?: true;
  company?: string;
  model?: ModelChoiceInput;
  language?: string;
};

export type LocalVoiceOptions = {
  signal?: AbortSignal | undefined;
  stream?: TurnStream | undefined;
  voice?: boolean | undefined;
};

type Shape =
  | { kind: "local" }
  | { kind: "read"; company: string }
  | { kind: "review"; company: string; review: ProposalRef };

const sameShape = (a: Shape, b: Shape | null) =>
  b !== null &&
  a.kind === b.kind &&
  (a.kind === "local" ||
    (b.kind !== "local" &&
      a.company === b.company &&
      (a.kind === "read" ||
        (b.kind === "review" &&
          a.review.company === b.review.company &&
          a.review.proposal === b.review.proposal &&
          a.review.revision === b.review.revision))));

function classifyShape(run: Run, company: string | undefined): Shape | null {
  if (company === undefined) {
    return run.connections.length === 0 &&
      !run.asking &&
      !run.archived &&
      noPendingReadWork(run, false)
      ? { kind: "local" }
      : null;
  }
  if (typeof company !== "string" || !localNativeOrigin(company)) return null;
  const matches = run.connections.filter((c) => originOf(c) === company);
  const c = matches[0];
  if (
    matches.length !== 1 ||
    !c?.incarnation ||
    !c.company ||
    !run.visitor ||
    !c.accountToken ||
    !c.companyAccount ||
    c.accountUnavailable ||
    c.auth ||
    run.archived ||
    !(Date.now() < run.expires)
  )
    return null;
  const ref = soleApproval(run.asking);
  if (
    ref?.company === company &&
    reviewCard(run, ref) &&
    noPendingReadWork(run, false, true)
  )
    return { kind: "review", company, review: Object.freeze({ ...ref }) };
  return canContinueRead(run) ? { kind: "read", company } : null;
}

function resolveShape(
  caller: Caller,
  run: Run,
  body: LocalVoiceBody,
  options: LocalVoiceOptions,
): Shape | null {
  const runtime = activeAgentRuntime();
  if (
    (runtime?.nodeEnv ?? process.env.NODE_ENV) !== "development" ||
    process.env.PAP_ALLOW_PRIVATE_NETWORK !== "true" ||
    publicMode() ||
    process.env.POPPY_PUBLIC === "true" ||
    runtime?.publicFlag ||
    allowedLocalOrigins().length === 0 ||
    !caller.authentic ||
    caller.localDev ||
    caller.account?.via !== "bearer" ||
    options.voice !== true ||
    body.noDecisions !== true ||
    body.model?.provider !== "openai-compatible" ||
    typeof body.model.apiKey !== "string" ||
    body.model.apiKey.trim().length === 0
  )
    return null;
  return classifyShape(run, body.company);
}

export const canUseLocalVoiceNative = (
  caller: Caller,
  run: Run,
  body: LocalVoiceBody,
  options: LocalVoiceOptions = {},
): boolean => resolveShape(caller, run, body, options) !== null;

export async function localVoiceNativeTurn(
  caller: Caller,
  id: string,
  run: Run,
  body: LocalVoiceBody,
  options: LocalVoiceOptions = {},
): Promise<ChatTurn> {
  const visitor = caller.user(false);
  const shape = resolveShape(caller, run, body, options);
  if (!visitor || !shape)
    return json(
      {
        code: "unsupported_native_turn",
        error: "Expected an ordinary local text turn without pending work.",
      },
      { status: 400, headers: { "Cache-Control": "no-store" } },
    );

  const { provider, apiKey, model } = body.model!;
  const message: NativeInput = {
    read: async () => ({
      message: body.text,
      noDecisions: true,
      companies: true,
      provider,
      apiKey,
      ...(body.company !== undefined ? { company: body.company } : {}),
      ...(model !== undefined ? { model } : {}),
      ...(body.language !== undefined ? { language: body.language } : {}),
    }),
    conversation: id,
    requireConversation: true,
    voice: true,
    ...(options.signal ? { signal: options.signal } : {}),
  };

  let workspace: NativeWorkspace | undefined;
  let selection: NativeSelection | undefined;

  const execute = () =>
    runNative(message, caller, {
      channel: "buffered-voice",
      resolve(checked, held) {
        if (
          held?.id !== id ||
          held.run.visitor !== visitor ||
          checked.body.noDecisions !== true ||
          !sameShape(shape, classifyShape(held.run, checked.body.company))
        )
          return null;
        if (shape.kind === "local")
          return captureNative(message)(checked, held);
        try {
          workspace = new NativeWorkspace("list");
          selection = workspace.select(held, shape.company);
          return captureNative({
            ...message,
            nativeRead: selection,
            ...(shape.kind === "review" ? { nativeReview: shape.review } : {}),
          })(checked, held);
        } catch {
          return null;
        }
      },
      allows: (plan, held) =>
        held.id === id &&
        held.run.visitor === visitor &&
        (plan.kind === "local"
          ? shape.kind === "local" && !plan.discovery && !plan.navigation
          : (plan.kind === "read" || plan.kind === "review") &&
            plan.target === selection &&
            sameShape(
              shape,
              plan.kind === "read"
                ? { kind: "read", company: plan.target.company }
                : {
                    kind: "review",
                    company: plan.target.company,
                    review: plan.review,
                  },
            )),
    });

  let done: ChatTurn;
  try {
    done =
      shape.kind === "read"
        ? await withLocalNativeTransport(shape.company, execute)
        : await execute();
  } finally {
    workspace?.clear();
  }
  if (done.status === 200)
    options.stream?.language?.(
      done.language ?? "en",
      done.language,
      done.locale,
    );
  return done;
}
