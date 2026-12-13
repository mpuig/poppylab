import type { Turn } from "./run-types";
import {
  taskHint,
  taskRoutingContext,
  type TaskRoutingContext,
} from "./task-routing-context";

type RoutingTaskHint = ReturnType<typeof taskHint>;

export type JevRoutingContext = {
  active_task: RoutingTaskHint;
  recent_tasks: RoutingTaskHint[];
};

// Keep Jev's existing schema; full ordered Company sets stay with ordinary routing.
export function jevTaskHints(
  context: TaskRoutingContext,
): JevRoutingContext | undefined {
  return context.active
    ? {
        active_task: taskHint(context.active),
        recent_tasks: context.suspended.map(taskHint),
      }
    : undefined;
}

export function jevRoutingContext(
  history: readonly Turn[],
  connected: ReadonlySet<string>,
): JevRoutingContext | undefined {
  return jevTaskHints(taskRoutingContext(history, connected));
}
