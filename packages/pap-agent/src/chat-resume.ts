import { companyProfile } from "@poppy-lab/pap-core";
import { canChange } from "./account-permissions";
import { connectionAt, originOf } from "./connections";
import type { ResumeAnswer } from "./resume-answer";
import type { Connection, Run } from "./run-types";
import { isCurrentWaitingRequest, RESUME_MS } from "./task-memory";

export function canResume(
  connection: Connection,
  resume: NonNullable<Connection["resume"]>,
) {
  const profile = connection.company
    ? companyProfile(connection.company)
    : undefined;
  const granted = (connection.scopes ?? "").split(" ");
  return (
    !!connection.accountToken &&
    !connection.accountUnavailable &&
    (resume.access !== "write" ||
      canChange(profile, connection.scopes ?? "")) &&
    !resume.scopes?.some((scope) => !granted.includes(scope))
  );
}

/** The open question, focused task, and grant must all still name this wait. */
export function currentResume(
  run: Pick<Run, "connections" | "history" | "transcript" | "taskMemory">,
  open: Run["asking"],
  now = Date.now(),
) {
  if (!open || !("resume" in open)) return undefined;
  const connection = connectionAt(run, open.resume);
  const waited = connection?.resume;
  if (
    !connection ||
    !waited ||
    originOf(connection) !== open.resume ||
    open.resumeId !== waited.resumeId ||
    ((open.resumeId !== undefined || open.taskId !== undefined) &&
      (open.taskId !== waited.taskId || open.waitingSince !== waited.at)) ||
    !canResume(connection, waited)
  )
    return undefined;
  if (!isCurrentWaitingRequest(run, connection, now)) return undefined;
  return { connection, until: waited.at + RESUME_MS };
}

/** A nonce-less answer is valid only for an already-open legacy wait. */
export function matchesResumeAnswer(open: Run["asking"], answer: ResumeAnswer) {
  return (
    !!open &&
    "resume" in open &&
    originOf({ url: answer.resume }) === open.resume &&
    answer.resumeId === open.resumeId
  );
}
