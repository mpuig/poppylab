import { describe, expect, it } from "vitest";
import { askOfChoices, pendingItems, proposalText } from "./pending";
import { openAsk, pendingOf } from "./pending-runs";
import { askToResume, keepRequest, RESUME_MS } from "./chat-questions";
import { performCommand } from "./company-commands";
import { offerChoices, recordOwn, shownTranscript } from "./transcript";
import { connected } from "./company-fixture";
import type { ReviewOperation } from "./operation-presentation";
import type { Operation, Run } from "./runtime";

const now = Date.parse("2026-11-27T12:00:00Z");
const food = { origin: "https://food.example", name: "Lantern Noodle Bar" };
const bank = { origin: "https://bank.example", name: "Harborline Bank" };
const op = (
  id: string,
  more: Partial<ReviewOperation> = {},
): ReviewOperation => ({
  operation_id: id,
  revision: `${id}-r1`,
  state: "proposed",
  expires_at: new Date(now + 600000).toISOString(),
  summary: "Reply YES to approve.",
  terms: {
    order_id: "ord_1",
    order_version: 1,
    from_slot: "fri-1830",
    to_slot: "sat-1830",
    before_total_cents: 7300,
    new_total_cents: 8800,
    currency: "USD",
  },
  ...more,
});

it("only lists the current, authorized login continuation, without mutating the run", () => {
  const c = connected(food.origin, food.name, "poppy:read");
  const run: Run = {
    expires: Date.now() + RESUME_MS * 2,
    busy: false,
    calls: 0,
    connections: [c],
    history: [],
  };
  keepRequest(run, c, "my deliveries", { access: "read" });
  const question = askToResume(run, c)!;
  const waitingAt = c.resume!.at;
  const open = run.asking!;
  const check = (wanted: boolean, at = waitingAt) => {
    const before = structuredClone(run);
    expect(
      pendingOf("c1", run, at).some((item) => item.kind === "question"),
    ).toBe(wanted);
    expect(shownTranscript(run, at).at(-1)?.choices).toEqual(
      wanted ? question.choices : undefined,
    );
    expect(run).toEqual(before);
  };
  check(true);
  check(false, waitingAt + RESUME_MS);
  c.resume!.scopes = ["orders:read"];
  check(false);
  delete c.resume!.scopes;
  c.accountUnavailable = true;
  check(false);
  delete c.accountUnavailable;
  delete run.asking;
  check(false);
  run.asking = open;
  const task = run.taskMemory!.tasks[0]!;
  task.state = "suspended";
  check(false);
  task.state = "waiting-login";
  keepRequest(run, c, "my statement", { access: "read" });
  check(false, c.resume!.at);
});

describe("what waits for the User", () => {
  it("lists each waiting proposal in the agent's words, with its Company and expiry", () => {
    const items = pendingItems(
      "c1",
      [
        {
          company: food,
          operations: [
            op("op_1"),
            op("op_2", { state: "succeeded" }),
            op("op_3", { expires_at: new Date(now - 1).toISOString() }),
          ],
        },
      ],
      undefined,
      now,
    );
    expect(items).toEqual([
      {
        conversation: "c1",
        kind: "proposal",
        company: food,
        text: "Approve or decline the $88.00 change",
        expiresAt: new Date(now + 600000).toISOString(),
        proposal: { id: "op_1", revision: "op_1-r1" },
      },
    ]);
    // Never the Company's words.
    expect(JSON.stringify(items)).not.toContain("Reply YES");
  });

  it("says what a change with no amount changes, in the terms' words", () => {
    const plan = op("op_plan", {
      terms: {
        usage_point_id: "up_fpl_1001",
        from_plan: "time_of_use",
        to_plan: "flat",
        from_plan_name: "Time of use",
        to_plan_name: "Flat rate",
        estimated_monthly_difference_cents: 3254,
        currency: "USD",
      },
    });
    expect(proposalText(plan)).toBe(
      "Approve or decline the change of plan from Time of use to Flat rate",
    );
  });

  it("keeps an approval with an unknown outcome, with no expiry", () => {
    expect(proposalText(op("op_1", { state: "uncertain" }))).toBe(
      "Check the $88.00 change you approved: its outcome is unknown",
    );
    const [item] = pendingItems(
      "c1",
      [{ company: food, operations: [op("op_1", { state: "uncertain" })] }],
      undefined,
      now,
    );
    expect(item?.expiresAt).toBeUndefined();
  });

  it("lists a sign-in under way once, not again as the question about it", () => {
    const items = pendingItems(
      "c1",
      [
        { company: food, operations: [], signingIn: now + 60000 },
        { company: bank, operations: [], accessLost: true },
      ],
      { signin: { company: food.origin, access: "read" } },
      now,
    );
    expect(items.map((i) => [i.kind, i.company?.name, i.text])).toEqual([
      [
        "signin",
        "Lantern Noodle Bar",
        "Finish signing in on the company’s own page",
      ],
      [
        "signin",
        "Harborline Bank",
        "Sign in again: the company no longer takes your sign-in",
      ],
    ]);
  });

  it("lists the agent's open question, until it runs out", () => {
    const company = [{ company: food, operations: [] }];
    expect(
      pendingItems(
        "c1",
        company,
        { signin: { company: food.origin, access: "write" } },
        now,
      )[0]?.text,
    ).toBe("Give change permission, if you want the change");
    expect(
      pendingItems(
        "c1",
        company,
        { resume: food.origin, until: now + 1000 },
        now,
      )[0],
    ).toMatchObject({ kind: "question", company: food });
    expect(
      pendingItems("c1", company, { resume: food.origin, until: now }, now),
    ).toEqual([]);
    expect(
      pendingItems("c1", company, { invitation: food.origin }, now)[0]?.text,
    ).toBe("Answer the invitation to talk with it directly");
    expect(pendingItems("c1", [], { which: true }, now)[0]).toEqual({
      conversation: "c1",
      kind: "question",
      text: "Say which company your request is for",
    });
    // Whether to remove one to make room for another, at a full
    // conversation: the one Iris would remove, when it named one.
    expect(
      pendingItems("c1", company, { swapping: [food.origin] }, now)[0],
    ).toEqual({
      conversation: "c1",
      kind: "question",
      company: food,
      text: "Say whether to remove a company to make room for another",
    });
  });

  it("reads a stored conversation, and nothing of one that ended", () => {
    const connection = {
      ...connected(food.origin, food.name, "poppy:read"),
      operations: { op_1: op("op_1") as Operation },
      auth: {
        state: "secret-state",
        verifier: "secret-verifier",
        expires: now + 60000,
        issuer: food.origin,
        scopes: "poppy:read",
      },
    };
    const run: Run = {
      expires: now + 60000,
      busy: false,
      calls: 0,
      connections: [connection],
      history: [],
      asking: { signin: { company: food.origin, access: "read" } },
    };
    const items = pendingOf("c1", run, now);
    expect(items.map((i) => i.kind)).toEqual(["proposal", "signin"]);
    expect(JSON.stringify(items)).not.toMatch(/secret/);
    expect(pendingOf("c1", { ...run, archived: true }, now)).toEqual([]);
    expect(pendingOf("c1", { ...run, expires: now }, now)).toEqual([]);
    expect(openAsk({ ...run, asking: { resume: food.origin } }, now)).toBe(
      undefined,
    );
    // Whether to connect a Company Iris offered, which isn't connected yet:
    // listed with its name, as the question named it.
    const juniper = {
      origin: "https://juniper.example",
      name: "Juniper Market",
    };
    const offer = {
      ...run,
      asking: {
        connect: { company: juniper.origin, name: juniper.name, asked: "x" },
      },
    };
    expect(pendingOf("c1", offer, now).at(-1)).toEqual({
      conversation: "c1",
      kind: "question",
      company: juniper,
      text: "Say whether to connect it and go on",
    });
    // Whether to look at another Company too.
    expect(
      pendingOf(
        "c1",
        {
          ...run,
          waiting: "my bill",
          asking: {
            together: { at: "https://x.example", also: [food.origin] },
          },
        },
        now,
      ).at(-1),
    ).toMatchObject({
      kind: "question",
      company: food,
      text: "Say whether to look at another company too",
    });
    // Each item in its conversation's language.
    expect(
      pendingOf("c1", { ...run, language: "es" }, now).map((i) => i.text),
    ).toEqual([
      "Aprueba o rechaza el cambio de $88.00",
      "Termina de iniciar sesión en la propia página de la empresa",
    ]);
  });

  it("says each item in the conversation's language, the facts as they are", () => {
    const company = [
      { company: food, operations: [op("op_1")] },
      { company: bank, operations: [], signingIn: true as const },
    ];
    const say = (language: "es" | "ca" | "fr") =>
      pendingItems("c1", company, { which: true }, now, language).map(
        (i) => i.text,
      );
    expect(say("es")).toEqual([
      "Aprueba o rechaza el cambio de $88.00",
      "Termina de iniciar sesión en la propia página de la empresa",
      "Di para qué empresa es tu petición",
    ]);
    expect(say("ca")[0]).toBe("Aprova o rebutja el canvi de $88.00");
    expect(
      pendingItems("c1", company, { swapping: [food.origin] }, now, "es").at(-1)
        ?.text,
    ).toBe("Di si quito una empresa para hacer sitio a otra");
    expect(say("fr")[0]).toBe("Approuvez ou refusez la modification de $88.00");
    expect(
      proposalText(
        op("op_t", {
          state: "uncertain",
          terms: {
            source_account_id: "acc_checking",
            destination_account_id: "acc_savings",
            source_name: "Checking",
            destination_name: "Savings",
            amount_cents: 50000,
            currency: "USD",
          },
        }),
        "es",
      ),
    ).toBe(
      "Comprueba la transferencia de $500.00 que aprobaste: su resultado es desconocido",
    );
  });
});

it("lists a real connect offer on arrival and restore, but not a singleton directory choice", async () => {
  const company = { url: `${food.origin}/menu`, name: food.name };
  const run: Run = {
    expires: now + 60000,
    busy: false,
    calls: 0,
    connections: [],
    history: [],
    language: "fr",
  };
  const offered = await performCommand(
    run,
    {
      verb: "connect",
      sure: false,
      companies: [],
      rest: "my bill",
      offer: company,
    },
    [company],
    [],
  );
  expect(offered.offer).toBeDefined();
  run.asking = { connect: offered.offer! };
  recordOwn(run, undefined, "my bill", offered.say);
  offerChoices(run, offered.say, offered.choices!);
  const toItems = (choices: Parameters<typeof askOfChoices>[0]) =>
    pendingItems("c1", [], askOfChoices(choices), now, "fr");
  const server = pendingOf("c1", run, now);
  expect(server).toEqual([
    {
      conversation: "c1",
      kind: "question",
      company: food,
      text: expect.any(String),
    },
  ]);
  expect(toItems(offered.choices)).toEqual(server);
  expect(toItems(shownTranscript(run, now).at(-1)?.choices)).toEqual(server);

  const directory = await performCommand(
    run,
    { verb: "connect", sure: false, unknown: "unknown shop" },
    [company],
    [],
  );
  expect(directory.choices).toEqual([
    { label: company.name, answer: { connect: food.origin } },
  ]);
  expect(toItems(directory.choices)).toEqual([]);
});
