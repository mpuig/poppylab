import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { signedOutLocally } from "./account-sign-in";
import { finishSignInWait, keepRequest } from "./chat-questions";
import { currentResume, matchesResumeAnswer } from "./chat-resume";
import { connected } from "./company-fixture";
import type { Connection, Run } from "./run-types";
import { changeTask, RESUME_MS } from "./task-memory";
import { recordTurn, shownTranscript } from "./transcript";

const a = "https://aster.example";
const b = "https://birch.example";
const now = Date.UTC(2031, 0, 1);
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(now);
});
afterEach(() => {
  vi.useRealTimers();
});

function login(kind: "read" | "change", primary: boolean) {
  const at = connected(a, "Aster");
  const other = connected(b, "Birch", "poppy:read");
  const run: Run = {
    busy: false,
    expires: now + 3600000,
    calls: 0,
    history: [],
    connections: [at, other],
  };
  const turn = primary ? [other, at] : [at, other];
  const text = "Compare the two accounts";
  recordTurn(run, turn.at(-1)!, text, "Sign in first", { turn });
  const access: "read" | "write" = kind === "read" ? "read" : "write";
  keepRequest(
    run,
    at,
    text,
    { access, scopes: ["poppy:read"] },
    kind === "read",
  );
  const pending: NonNullable<Connection["auth"]> = {
    state: "test",
    issuer: a,
    scopes: "poppy:read poppy:write",
    expires: now + 300000,
    verifier: "fixture",
    resumeId: at.resume!.resumeId!,
  };
  at.accountToken = "synthetic-grant";
  at.scopes = pending.scopes;
  return { run, at, other, pending, access };
}

// Independent cross-product: matching grant × matching wait × available
// conversational slot. A successful sign-in is not itself a go-on decision.
it.each([false, true])(
  "checks read and change offers after a two-Company grant (primary: %s)",
  (primary) => {
    const counts = { auto: 0, manual: 0, none: 0 };
    for (const kind of ["read", "change"] as const)
      for (const grant of [
        "full",
        "read-only",
        "missing-scope",
        "unavailable",
        "signed-out",
      ])
        for (const binding of ["same", "none", "replaced"])
          for (const prompt of [
            "clear",
            "matching",
            "unrelated",
            "removal",
            "held",
          ]) {
            const { run, at, pending, access } = login(kind, primary);
            if (grant === "read-only") at.scopes = "poppy:read";
            if (grant === "missing-scope") at.scopes = "poppy:write";
            if (grant === "unavailable") at.accountUnavailable = true;
            if (grant === "signed-out") delete at.accountToken;
            if (binding === "none") pending.resumeId = null;
            if (binding === "replaced") pending.resumeId = crypto.randomUUID();
            if (prompt === "matching")
              run.asking = { signin: { company: a, access } };
            if (prompt === "unrelated")
              run.asking = { signin: { company: b, access } };
            if (prompt === "removal") run.removing = { remove: [b] };
            if (prompt === "held") run.waiting = "Another input";
            const before = structuredClone(run);
            const allowed =
              (grant === "full" ||
                (kind === "read" && grant === "read-only")) &&
              binding === "same" &&
              (prompt === "clear" || prompt === "matching");
            const expected = allowed
              ? kind === "read"
                ? "auto"
                : "manual"
              : "none";
            finishSignInWait(run, at, pending);
            const saved = structuredClone(run);
            const visible = shownTranscript(saved).at(-1)?.goOn;
            const actual = visible?.auto ? "auto" : visible ? "manual" : "none";
            expect(actual, [kind, grant, binding, prompt].join("/")).toBe(
              expected,
            );
            counts[actual]++;
            expect(!!currentResume(saved, saved.asking)).toBe(allowed);
            if (!allowed) expect(saved.asking).toEqual(before.asking);
            if (binding !== "same")
              expect(saved.connections[0]?.resume).toEqual(
                before.connections[0]?.resume,
              );
            expect(saved.waiting).toBe(before.waiting);
            expect(saved.removing).toEqual(before.removing);
            expect(saved.history).toEqual(before.history);
            expect(saved).toEqual(run);
          }
    expect(counts).toEqual({ auto: 4, manual: 2, none: 144 });
  },
);

it("keeps only the uniquely anchored legacy participant across reload", () => {
  const { run, at, pending } = login("read", false);
  const wait = at.resume!;
  delete wait.companies;
  run.history = [
    { role: "user", content: wait.asked, company: a, taskId: wait.taskId! },
    { role: "assistant", content: "Sign in first", company: a },
  ];
  run.transcript = [];
  finishSignInWait(run, at, pending);
  const saved = structuredClone(run);
  expect(
    currentResume(saved, saved.asking)?.connection.resume?.companies,
  ).toEqual([a]);
  expect(shownTranscript(saved).at(-1)?.goOn?.auto).toBe(true);
  saved.history.push(...structuredClone(saved.history));
  expect(currentResume(saved, saved.asking)).toBeUndefined();
  expect(shownTranscript(saved).some((e) => e.goOn)).toBe(false);
});

const invalidations: Record<string, (s: ReturnType<typeof login>) => void> = {
  "grant revoked": ({ at }) => {
    delete at.accountToken;
  },
  "scope removed": ({ at }) => {
    at.scopes = "poppy:write";
  },
  "secondary unavailable": ({ other }) => {
    other.accountUnavailable = true;
  },
  "participant signed out": ({ other }) => {
    delete other.accountToken;
  },
  "origin removed": ({ run }) => {
    run.connections.pop();
  },
  "same origins, different primary": ({ at }) => {
    at.resume!.companies = [...at.resume!.companies!].reverse();
  },
  "missing group without a historical anchor": ({ at, run }) => {
    delete at.resume!.companies;
    run.history = [];
  },
  "missing participant in wait": ({ at }) => {
    at.resume!.companies = [a];
  },
  "different revision": ({ at }) => {
    at.resume!.taskRevision = 20;
  },
  "different task": ({ at }) => {
    at.resume!.taskId = crypto.randomUUID();
  },
  "different nonce": ({ at }) => {
    at.resume!.resumeId = crypto.randomUUID();
  },
  "different start": ({ at }) => {
    at.resume!.at++;
  },
  paused: ({ run }) => {
    changeTask(run, "suspended");
  },
  cancelled: ({ run }) => {
    changeTask(run, "cancelled");
  },
  "signed out locally": ({ run, at }) => {
    signedOutLocally(run, at);
  },
  expired: () => {
    vi.setSystemTime(now + RESUME_MS);
  },
};
it.each(Object.keys(invalidations))(
  "withdraws a previously valid offer on reload: %s",
  (reason) => {
    const s = login("read", false);
    finishSignInWait(s.run, s.at, s.pending);
    const answer = { resume: a, resumeId: s.pending.resumeId! };
    expect(matchesResumeAnswer(s.run.asking, answer)).toBe(true);
    expect(currentResume(s.run, s.run.asking, now + RESUME_MS - 1)?.until).toBe(
      now + RESUME_MS,
    );
    invalidations[reason]!(s);
    const saved = structuredClone(s.run);
    expect(currentResume(saved, saved.asking)).toBeUndefined();
    expect(shownTranscript(saved).some((e) => e.goOn)).toBe(false);
    expect(saved).toEqual(s.run);
  },
);
