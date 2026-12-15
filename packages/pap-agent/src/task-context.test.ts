import { writeFileSync } from "node:fs";
import { expect, it } from "vitest";
import { connected } from "./company-fixture";
import { shadowCases, shadowFrame } from "./task-context-fixture";
import { recordTurn } from "./transcript";
import type { Run } from "./run-types";
import { TASK_IDLE_MS } from "./task-memory";

function create() {
  const c = connected("https://aster.example", "Aster", "poppy:read");
  c.companyAccount = "private-account";
  c.consentVersion = 1;
  const run: Run = {
    connections: [c],
    busy: false,
    expires: Date.now() + 2 * TASK_IDLE_MS,
    calls: 0,
    history: [],
  };
  recordTurn(run, c, "Private claim", "Private answer");
  recordTurn(run, c, "Private renewal", "Private answer");
  const now = Date.now();
  const frame = shadowFrame(run, now);
  return { run, c, now, frame, active: run.taskMemory!.tasks[0]! };
}

it("uses option handles scoped to one shadow without exporting task identity or evidence", () => {
  const { run, c, now, frame, active } = create();
  const before = structuredClone(run);
  const [current, prior] = frame.options;
  expect(frame.resolve(current!.ref, now)).toBe(active.id);
  expect(frame.resolve(prior!.ref, now)).toBe(run.taskMemory!.tasks[1]!.id);
  expect(frame.resolve(prior!.ref, now + TASK_IDLE_MS + 1)).toBeUndefined();
  for (const invalid of [
    active.id,
    c.url,
    0,
    {},
    null,
    { ref: current!.ref, approve: true },
  ])
    expect(frame.resolve(invalid, now)).toBeUndefined();
  const another = shadowFrame(run, now);
  expect(another.resolve(current!.ref, now)).toBeUndefined();
  expect(JSON.stringify(frame.options)).not.toMatch(
    /private|refresh|access|topic|revision/i,
  );
  for (const t of run.taskMemory!.tasks)
    expect(JSON.stringify(frame.options)).not.toContain(t.id);
  expect(run).toEqual(before);
});

const changes: Record<string, (s: ReturnType<typeof create>) => void> = {
  revision: ({ active }) => {
    active.revision!++;
  },
  pause: ({ active }) => {
    active.state = "suspended";
  },
  replace: ({ run }) => {
    run.taskMemory = structuredClone(run.taskMemory!);
  },
  account: ({ c }) => {
    c.companyAccount = "changed";
  },
  grant: ({ c }) => {
    c.consentVersion!++;
  },
  unavailable: ({ c }) => {
    c.accountUnavailable = true;
  },
  logout: ({ c }) => {
    delete c.accountToken;
  },
  removed: ({ run }) => {
    run.connections = [];
  },
  prompt: ({ run, c }) => {
    run.asking = { resume: c.url };
  },
  held: ({ run }) => {
    run.waiting = "Another request";
  },
  participants: ({ active }) => {
    active.companies = ["https://other.example"];
  },
  login: ({ c, now }) => {
    c.resume = { access: "read", asked: "check", at: now };
  },
  expired: ({ run, now }) => {
    run.expires = now;
  },
};
it.each(Object.keys(changes))(
  "fails closed on a stale shadow binding: %s",
  (key) => {
    const s = create();
    changes[key]!(s);
    const saved = structuredClone(s.run);
    expect(s.frame.resolve(s.frame.options[0]!.ref, s.now)).toBeUndefined();
    expect(s.run).toEqual(saved);
  },
);

// One deterministic choice per identical input, even with an oracle that knows
// every expected answer. This is an information ceiling, not model accuracy.
type Row =
  ReturnType<typeof shadowCases> extends Generator<infer R> ? R : never;
function measure(rows: readonly Row[], key: keyof Row["context"]) {
  const groups = new Map<string, number[]>();
  let bytes = 0;
  for (const row of rows) {
    if (row.target < 0 || row.target > 2 || !row.context[key])
      throw Error("Invalid comparison row");
    const input = JSON.stringify({
      query: row.query,
      context: row.context[key],
    });
    const counts = groups.get(input) ?? [0, 0, 0];
    counts[row.target] = (counts[row.target] ?? 0) + 1;
    groups.set(input, counts);
    bytes += Buffer.byteLength(input);
  }
  let ceiling = 0,
    ambiguous = 0;
  for (const counts of groups.values()) {
    ceiling += Math.max(...counts);
    if (counts.filter(Boolean).length > 1)
      ambiguous += counts.reduce((a, b) => a + b, 0);
  }
  return { ceiling, ambiguous, bytes };
}

it("compares direct history and task views on the same synthetic records without model calls", () => {
  const rows = [...shadowCases()];
  const profiles = ["short", "long", "middle", "answer"] as const;
  const arms = [
    "jevHints",
    "routingLabels",
    "slots",
    "dialogue",
    "direct",
    "recent",
    "latest",
    "edges",
    "trimmedEdges",
  ] as const;
  const results = profiles.map((profile) => {
    const slice = rows.filter((r) => r.profile === profile);
    expect(slice).toHaveLength(288);
    for (const language of ["en", "es", "ca", "fr"])
      for (let sector = 0; sector < 4; sector++) {
        const group = slice.filter(
          (r) => r.sector === sector && r.language === language,
        );
        expect(group).toHaveLength(18);
        for (const target of [0, 1, 2])
          expect(group.filter((r) => r.target === target)).toHaveLength(6);
      }
    const scores = Object.fromEntries(
      arms.map((arm) => [arm, measure(slice, arm)]),
    );
    const separated = { ceiling: 288, ambiguous: 0 };
    const indistinguishable = { ceiling: 96, ambiguous: 288 };
    const partial = { ceiling: 192, ambiguous: 192 };
    expect(scores.dialogue).toMatchObject(separated);
    expect(scores.direct).toMatchObject(
      profile === "answer" ? indistinguishable : separated,
    );
    for (const arm of ["jevHints", "routingLabels", "slots", "latest"])
      expect(scores[arm]).toMatchObject(indistinguishable);
    expect(scores.edges).toMatchObject(
      profile === "short" || profile === "long" ? separated : indistinguishable,
    );
    for (const arm of ["recent", "trimmedEdges"])
      expect(scores[arm]).toMatchObject(
        profile === "short"
          ? separated
          : profile === "middle"
            ? partial
            : indistinguishable,
      );
    return { profile, cases: slice.length, scores };
  });
  const output = process.env.POPPY_INTELLIGENCE_OUTPUT;
  if (output && process.env.POPPY_SEMANTIC_REHEARSAL === "task-context")
    writeFileSync(
      output,
      JSON.stringify({
        schema: "poppy.task-context.v1",
        providerRequests: 0,
        modelAccuracy: null,
        cases: rows.length,
        results,
      }),
      { flag: "wx" },
    );
});
