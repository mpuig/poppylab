import { isDeepStrictEqual } from "node:util";
import type { ApiTool } from "@poppy-lab/pap-client";
import { taskNavigationIdle } from "./chat-model-policy";
import { originOf } from "./connections";
import type { Held } from "./runs";
import { modelTurns } from "./session-memory";
import { applyTaskNavigation, TASK_IDLE_MS } from "./task-memory";

type Action = "pause" | "resume";

/** One model loop, one optional proposal, never an executable Company request. */
export function taskNavigation(held: Held, allowFinished = false) {
  const { id, run, lockId, version } = held;
  const created = Date.now();
  const deadline = Math.min(run.expires, run.busyUntil ?? 0);
  const generation = run.memoryGeneration;
  const memory = run.taskMemory;
  const snapshot = structuredClone(memory);
  const connections = [...run.connections];
  const accountBindings = () =>
    run.connections.map((c) => [
      originOf(c),
      c.incarnation,
      c.companyAccount,
      c.accountToken,
      c.accountUnavailable,
      c.consentVersion,
      c.scopes,
    ]);
  const accounts = accountBindings();
  const current = (now: number) =>
    held.id === id &&
    held.run === run &&
    held.lockId === lockId &&
    held.version === version &&
    run.lockId === lockId &&
    run.busy &&
    now >= created &&
    now < deadline &&
    now < run.expires &&
    now < (run.busyUntil ?? 0) &&
    run.memoryGeneration === generation &&
    taskNavigationIdle(run, allowFinished) &&
    run.taskMemory === memory &&
    isDeepStrictEqual(memory, snapshot) &&
    run.connections.length === connections.length &&
    run.connections.every((c, i) => c === connections[i]) &&
    isDeepStrictEqual(accountBindings(), accounts);

  const candidates = new Map<
    string,
    NonNullable<typeof memory>["tasks"][number]
  >();
  // Use only a bounded subset of already-retained model context. Neither
  // summaries, transcript text, assistant output nor account-tainted turns
  // can explain a choice in this local mode.
  const retained = modelTurns(run);
  const options = (memory?.tasks ?? []).flatMap((task, index) => {
    if (
      !Number.isSafeInteger(task.revision) ||
      !task.revision ||
      task.revision < 1 ||
      (task.state !== "active" && task.state !== "suspended") ||
      task.touched + TASK_IDLE_MS <= created ||
      !task.companies.length ||
      new Set(task.companies).size !== task.companies.length ||
      memory!.tasks.filter((t) => t.id === task.id).length !== 1 ||
      [...task.companies, ...task.accounts].some((origin) => {
        const matches = connections.filter((c) => originOf(c) === origin);
        const c = matches[0];
        return (
          matches.length !== 1 ||
          !c?.incarnation ||
          c.accountUnavailable ||
          ((c.accountToken ||
            c.companyAccount ||
            task.accounts.includes(origin)) &&
            !(c.accountToken && c.companyAccount))
        );
      })
    )
      return [];
    const ref = crypto.randomUUID();
    candidates.set(ref, task);
    const context = task.accounts.length
      ? []
      : retained
          .filter(
            (t) =>
              t.taskId === task.id &&
              isDeepStrictEqual(
                t.using ?? (t.company ? [t.company] : []),
                task.companies,
              ) &&
              t.role === "user" &&
              t.accounts?.length === 0 &&
              !t.direct &&
              !t.outcome &&
              !t.summary,
          )
          .slice(-3)
          .map((t) => t.content.slice(0, 240));
    return [{ ref, state: task.state, position: index + 1, context }];
  });

  let calls = 0;
  let closed = false;
  let proposal: { action: Action; ref: string } | undefined;
  const tool: ApiTool = {
    description:
      "Propose one local topic control. Pause requires the active topic; resume requires one exactly identified suspended topic. Clarify uses null. Nothing is sent or changed by this tool.",
    schema: {
      type: "object",
      properties: {
        action: { type: "string", enum: ["pause", "resume", "clarify"] },
        ref: { type: ["string", "null"] },
      },
      required: ["action", "ref"],
      additionalProperties: false,
    },
    execute: async (input) => {
      if (
        closed ||
        ++calls !== 1 ||
        !current(Date.now()) ||
        !input ||
        Object.keys(input).length !== 2
      )
        return { staged: false };
      const { action, ref } = input;
      if (action === "clarify" && ref === null) return { staged: true };
      const task = typeof ref === "string" ? candidates.get(ref) : undefined;
      if (
        typeof ref === "string" &&
        task &&
        ((action === "pause" && task.state === "active") ||
          (action === "resume" && task.state === "suspended"))
      ) {
        proposal = { action, ref };
        return { staged: true };
      }
      return { staged: false };
    },
  };
  return {
    options,
    tool,
    attempted: () => calls > 0,
    close: () => {
      closed = true;
    },
    commit() {
      const now = Date.now();
      if (!closed || !current(now)) return;
      const selected = calls === 1 ? proposal : undefined;
      proposal = undefined;
      const task = selected && candidates.get(selected.ref);
      if (
        !task ||
        !selected ||
        !memory ||
        !memory.tasks.includes(task) ||
        task.touched + TASK_IDLE_MS <= now
      )
        return "clarify" as const;
      applyTaskNavigation(memory, task, selected.action, now);
      return selected.action === "pause" ? "suspended" : "resumed";
    },
  };
}
