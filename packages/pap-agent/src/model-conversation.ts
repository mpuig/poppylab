/** One model conversation, independent of routing, PAP and user decisions.
 * The caller supplies capabilities for the actual context, not a plan. */
import type { ApiTool } from "@poppy-lab/pap-client";
import { agentName } from "./agent";
import { amountCheck } from "./amount-check";
import type { HeldTurn } from "./chat-turn";
import { modelProvider } from "./free-model";
import { languageOf } from "./language";
import { runModel } from "./observed-model";
import { scopeLossSignal } from "./scope-loss";
import type { Turn } from "./runtime";
import { withMemory, type MemoryWindow } from "./session-memory";

type Tools = Record<string, ApiTool>;
type Context = {
  instructions: string;
  tools: Tools;
  /** Discovery and navigation metadata are not sources for amounts. */
  metadata?: Tools | undefined;
  waiting?: string | undefined;
};

// No approval handle, router, catalog, reader or pending question input.
type ModelTurn = Pick<
  HeldTurn,
  | "conversation"
  | "provider"
  | "modelConfig"
  | "message"
  | "asked"
  | "typed"
  | "modelSignal"
  | "stream"
> & {
  scope: Pick<HeldTurn["scope"], "stage" | "trace" | "context" | "did">;
};

export async function answerConversation(
  turn: ModelTurn,
  options: {
    prepare: (history: Turn[]) => Context;
    unanswered: (reason?: "tool_timeout") => string;
    window?: MemoryWindow | "none" | undefined;
    /** No memory or model-authored answer; only the local tool proposal matters. */
    proposalOnly?: true;
    /** A local tool may replace the answer with host state after seeing history. */
    discardProse?: () => boolean;
    steps?: number;
    sentence?: (sentence: string) => void;
    /** Includes metadata and failed calls. An attempt is not a receipt. */
    onTool?: (name: string) => void;
    /** Settle capabilities and honor tool failures before flushing text. */
    finish?: (() => void | Promise<void>) | undefined;
    /** Only after the final attempt and successful tool cleanup. */
    onSuccess?: () => Promise<void>;
  },
): Promise<string> {
  const { conversation: run, scope } = turn;
  const stream =
    options.proposalOnly || options.discardProse ? undefined : turn.stream;
  const discard = () => options.proposalOnly || options.discardProse?.();
  const scopeSignal = scopeLossSignal(run);
  const signal = turn.modelSignal
    ? AbortSignal.any([scopeSignal, turn.modelSignal])
    : scopeSignal;
  scope.stage = "provider";
  if (!signal.aborted && scope.did.before) stream?.line(scope.did.before);
  let ran = false;
  let wrote = false;
  const executing = new Set<Promise<unknown>>();

  async function attempt(history: Turn[]) {
    signal.throwIfAborted();
    // Compaction can remove the only source of an amount or quotation.
    // Rebuild both validators from the context of this attempt alone.
    scope.context = history;
    const check = amountCheck(
      run,
      scope.trace,
      [turn.message, turn.asked, turn.typed ?? ""],
      turn.asked,
    );
    const checked = stream
      ? check.streamed(options.sentence ?? ((s) => stream.text(s)))
      : undefined;
    const onText = checked
      ? (piece: string) => {
          signal.throwIfAborted();
          wrote = true;
          checked.push(piece);
        }
      : undefined;

    const { instructions, tools, metadata, waiting } = options.prepare(history);
    check.sources.push(
      scope.did.before ?? "",
      instructions,
      waiting ?? "",
      ...history.map((t) => t.content),
    );
    const available = Object.fromEntries(
      Object.entries({ ...metadata, ...check.tools(tools) }).map(
        ([name, tool]) => [
          name,
          {
            ...tool,
            execute: (input?: Record<string, unknown>) => {
              // Never replay a turn after an attempted call, even if it throws.
              ran = true;
              signal.throwIfAborted();
              options.onTool?.(name);
              const pending = tool
                .execute(input)
                .finally(() => executing.delete(pending));
              executing.add(pending);
              return pending;
            },
          },
        ],
      ),
    );
    // Account tags stay local; only role and content go out.
    const answer = await runModel(
      modelProvider(turn.provider),
      [
        ...history.map(({ role, content }) => ({ role, content })),
        ...(waiting ? [{ role: "user" as const, content: waiting }] : []),
        { role: "user", content: turn.asked },
      ],
      available,
      {
        ...turn.modelConfig,
        signal,
        ...(options.steps !== undefined ? { steps: options.steps } : {}),
        name: agentName(),
        context: instructions,
        onText,
        unanswered: options.unanswered,
        recheck: (text) => (discard() ? undefined : check.recheck(text)),
      },
    );
    signal.throwIfAborted();
    return { answer, checked, check };
  }
  const { answer, checked, check } = await withMemory(
    turn,
    scope.trace,
    attempt,
    () => !signal.aborted && !ran && !wrote,
    options.proposalOnly ? "none" : options.window,
    async () => {
      // Provider cancellation must not race the cleanup of calls already made.
      if (signal.aborted) await Promise.allSettled(executing);
      await options.finish?.();
    },
    async () => {
      signal.throwIfAborted();
      await options.onSuccess?.();
      signal.throwIfAborted();
    },
  );
  signal.throwIfAborted();
  checked?.end();
  return discard() ? "" : check.final(answer, languageOf(run));
}

export type ToolResult = { tool: string; output: unknown };

/** Record the full Company output locally before adapter truncation. */
export function recordedTools(
  tools: Tools,
  results: ToolResult[],
  failed?: (error: unknown) => void,
): Tools {
  return Object.fromEntries(
    Object.entries(tools).map(([name, tool]) => [
      name,
      {
        ...tool,
        execute: async (input?: Record<string, unknown>) => {
          try {
            const output = await tool.execute(input);
            results.push({ tool: name, output });
            return output;
          } catch (error) {
            failed?.(error);
            throw error;
          }
        },
      },
    ]),
  );
}
