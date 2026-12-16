import { describe, expect, it } from "vitest";
import {
  answerLines,
  keptLines,
  linesFor,
  shownCompanies,
  turnMessages,
} from "./answers";

const lantern = { origin: "https://lantern.example", name: "Lantern" };
const harborline = { origin: "https://harbor.example", name: "Harborline" };

describe("what a chat answer adds to the conversation", () => {
  it("shows no empty message of a Company's, and keeps one with the page's note of what it asked", () => {
    for (const empty of [
      { author: "Lantern Noodle Bar" },
      { author: "Lantern Noodle Bar", text: "" },
      { author: "Lantern Noodle Bar", text: "  \n" },
    ]) {
      const messages = turnMessages({
        text: "Lantern quiere hablar contigo directamente.",
        mode: "openai",
        from: lantern,
        company: [
          { author: "Lantern · automated agent", text: "Refunds need a word." },
          empty,
        ],
      });
      expect(messages.map((m) => [m.role, m.text])).toEqual([
        ["Agent", "Lantern quiere hablar contigo directamente."],
        ["Company", "Refunds need a word."],
      ]);
    }
    const invited = turnMessages({
      text: "Lantern quiere hablar contigo directamente.",
      mode: "openai",
      from: lantern,
      company: [
        {
          author: "Lantern Noodle Bar",
          note: "Asks to talk with you directly.",
        },
      ],
    });
    expect(invited.map((m) => [m.role, m.note])).toEqual([
      ["Agent", undefined],
      ["Company", "Asks to talk with you directly."],
    ]);
  });

  it("keeps a demo answer after the Company's words it says are shown above it", () => {
    const messages = turnMessages({
      text: "Protocol demo (no LLM). Dishes.",
      mode: "demo",
      from: lantern,
      before: "Connected to Lantern.",
      trace: ["GET /api/menu · Poppy Session"],
      company: [
        { author: "Lantern · automated agent", text: "Hi", from: lantern },
      ],
    });
    expect(
      messages.map((m) => [m.role, m.from?.name, m.original ?? false]),
    ).toEqual([
      ["Own", undefined, false],
      ["Company", "Lantern", false],
      ["Demo", "Lantern", false],
    ]);
    expect(messages[2]!.steps).toHaveLength(1);
  });

  it("puts a model's answer before the two messages of the Company's agent it read, still the Company's", () => {
    // As a playground report had it: Lantern's agent introduced itself and
    // answered in English, and Iris's answer came last.
    const messages = turnMessages({
      text: "El domingo, Lantern Noodle Bar está abierto hasta las 21:30.",
      mode: "anthropic",
      from: lantern,
      company: [
        {
          author: "Lantern · automated agent",
          text: "Hi, I'm Lantern's automated agent.",
        },
        {
          author: "Lantern · automated agent",
          text: "Sunday: 12:00–21:30.",
        },
      ],
    });
    expect(messages.map((m) => [m.role, m.text, m.original ?? false])).toEqual([
      [
        "Agent",
        "El domingo, Lantern Noodle Bar está abierto hasta las 21:30.",
        false,
      ],
      ["Company", "Hi, I'm Lantern's automated agent.", true],
      ["Company", "Sunday: 12:00–21:30.", true],
    ]);
    // Each keeps its author: Company content, never Iris's.
    expect(messages[1]).toMatchObject({
      author: "Lantern · automated agent",
      from: lantern,
    });
  });

  it("keeps a Direct Conversation's lines where they came, open", () => {
    const messages = turnMessages({
      text: "",
      mode: "direct",
      from: lantern,
      company: [{ author: "Lantern · Mai", text: "Hello!", direct: true }],
    });
    expect(messages.map((m) => [m.role, m.original ?? false])).toEqual([
      ["Company", false],
    ]);
  });

  it("keeps Iris's own answer apart from any Company, with its buttons", () => {
    const choices = [
      { label: "Lantern", answer: { company: lantern.origin } },
      { label: "Harborline", answer: { company: harborline.origin } },
    ];
    const [message] = turnMessages({
      text: "Which company is this for?",
      mode: "own",
      choices,
      trace: ["Discovery"],
    });
    expect(message).toEqual({
      role: "Own",
      text: "Which company is this for?",
      choices,
    });
  });

  it("reads the agent's own answer the same under its old name, from a server before the rename", () => {
    const answer = {
      text: "Connected to Harborline Bank.",
      before: "This is one for Harborline Bank.",
      choices: [{ label: "Lantern", answer: { company: lantern.origin } }],
      trace: ["Discovery"],
    };
    expect(turnMessages({ ...answer, mode: "iris" })).toEqual(
      turnMessages({ ...answer, mode: "own" }),
    );
    expect(
      turnMessages({ ...answer, mode: "iris" }).map((m) => m.role),
    ).toEqual(["Own", "Own"]);
  });

  it("names every Company a turn with several used, with the steps the server made at each", () => {
    const steps = [
      {
        text: "Read /api/bills",
        how: "API" as const,
        access: "view" as const,
        state: "done" as const,
        company: lantern.origin,
      },
      {
        text: "Sent a request to /api/pay",
        how: "API" as const,
        access: "view and change" as const,
        state: "done" as const,
        company: harborline.origin,
        args: '{"amount_cents":1200}',
      },
    ];
    const [answer] = turnMessages({
      text: "Paid.",
      mode: "demo",
      from: harborline,
      using: [lantern, harborline],
      trace: [
        "GET /api/bills · Poppy Session",
        "POST /api/pay · Poppy Session",
      ],
      steps,
    });
    expect(answer).toMatchObject({
      role: "Demo",
      from: harborline,
      using: [lantern, harborline],
      steps,
    });
  });

  it("says nothing of its own in a Direct Conversation, unless something changed", () => {
    expect(
      turnMessages({
        text: "",
        mode: "direct",
        from: lantern,
        company: [{ author: "Lantern · Ana", text: "Hello", direct: true }],
      }),
    ).toEqual([
      {
        role: "Company",
        author: "Lantern · Ana",
        text: "Hello",
        direct: true,
        from: lantern,
      },
    ]);
  });
});

describe("the Inspector's lines", () => {
  it("names the Company each line was written for", () => {
    const [line] = linesFor(["GET /api/menu?x=1 · Poppy Session"], lantern, 5);
    expect(line).toMatchObject({ at: 5, url: "/api/menu", from: lantern });
    expect(
      keptLines([
        { at: 1, text: "Connected", from: harborline },
        { at: 2, text: "Old line" },
      ]).map((l) => l.from?.name),
    ).toEqual(["Harborline", undefined]);
    expect(keptLines(undefined)).toEqual([]);
  });

  it("names each line of a turn with several Companies with its own", () => {
    const lines = answerLines(
      {
        trace: [
          "GET /api/bills · Poppy Session",
          "POST /api/pay · Poppy Session",
        ],
        traces: [
          { from: lantern, trace: ["GET /api/bills · Poppy Session"] },
          { from: harborline, trace: ["POST /api/pay · Poppy Session"] },
        ],
      },
      harborline,
    );
    expect(lines.map((l) => [l.url, l.from?.name])).toEqual([
      ["/api/bills", "Lantern"],
      ["/api/pay", "Harborline"],
    ]);
    // Any other answer's lines are its Company's.
    expect(
      answerLines({ trace: ["GET /api/menu · Poppy Session"] }, lantern).map(
        (l) => l.from?.name,
      ),
    ).toEqual(["Lantern"]);
  });

  it("counts a Company once, connected or removed", () => {
    expect(shownCompanies([lantern], [lantern])).toBe(1);
    expect(shownCompanies([lantern], [harborline])).toBe(2);
  });
});

it("uses per-Company trace metadata for the Inspector and single-turn steps", () => {
  const text = "The tool was held back";
  const event = {
    kind: "not-sent",
    reason: "permission",
    target: "/orders",
  } as const;
  const answer = {
    text: "An answer",
    trace: [text],
    traceEvents: [{ index: 0, text, event }],
  };
  expect(turnMessages(answer)[0]?.steps?.[0]).toMatchObject({
    text: "Did not send a request to /orders (permission not granted)",
    event,
  });
  expect(
    answerLines(
      {
        traces: [
          { from: lantern, ...answer },
          { from: harborline, trace: ["GET /legacy"] },
        ],
      },
      undefined,
      4,
    ),
  ).toMatchObject([
    { at: 4, from: lantern, text, event },
    { at: 4, from: harborline, method: "GET", url: "/legacy" },
  ]);
  expect(keptLines([{ at: 5, from: lantern, text, event }])[0]).toMatchObject({
    at: 5,
    event,
    from: lantern,
  });
});
