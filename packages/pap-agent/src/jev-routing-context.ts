import type { Turn } from "./run-types";

type RoutingTask = {
  company: string;
  topic: "bill" | "balance" | "other";
};

export type JevRoutingContext = {
  active_task: RoutingTask;
  recent_tasks: RoutingTask[];
};

// Only fixed labels leave the agent. These coarse hints are not a reading
// of intent, and never include an account, an amount or the words themselves.
function topicOf(content: string): RoutingTask["topic"] {
  const words = content.slice(0, 512).toLowerCase();
  const bill = /\b(?:bills?|invoices?|facturas?|recibos?)\b/.test(words);
  const balance = /\b(?:balances?|saldos?)\b/.test(words);
  return bill === balance ? "other" : bill ? "bill" : "balance";
}

export function jevRoutingContext(
  history: readonly Turn[],
  connected: ReadonlySet<string>,
): JevRoutingContext | undefined {
  const tasks: RoutingTask[] = [];
  // Use the resettable model history, not the user-visible transcript or
  // summary. Neither Company responses nor assistant turns supply hints.
  for (const turn of history.slice(-12).reverse()) {
    if (
      turn.role !== "user" ||
      turn.direct ||
      turn.outcome ||
      turn.summary ||
      !turn.company ||
      !connected.has(turn.company)
    )
      continue;
    const topic = topicOf(turn.content);
    if (
      tasks.some(
        (task) => task.company === turn.company && task.topic === topic,
      )
    )
      continue;
    tasks.push({ company: turn.company, topic });
    if (tasks.length === 3) break;
  }
  const [active_task, ...recent_tasks] = tasks;
  return active_task ? { active_task, recent_tasks } : undefined;
}
