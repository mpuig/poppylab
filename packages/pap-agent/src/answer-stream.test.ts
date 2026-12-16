import { describe, expect, it, vi } from "vitest";
import {
  answerStream,
  turnEvents,
  wantsEvents,
  type MessageDelta,
} from "./answer-stream";

/** The events of a streamed response, in order. */
async function eventsOf(response: Response) {
  const text = await response.text();
  return text
    .split("\n\n")
    .filter(Boolean)
    .map((block) => {
      const [event, data] = block.split("\n");
      const parsed = JSON.parse(data!.slice("data: ".length)) as {
        type: string;
      };
      expect(event).toBe(`event: ${parsed.type}`);
      return parsed;
    });
}

describe("a turn's answer as it is written", () => {
  it("uses the formatting locale for streamed, finished, and whole-message boundaries", async () => {
    const segmenter = vi.spyOn(Intl, "Segmenter");
    try {
      const tag = "ar-EG-u-nu-arab";
      const sentence = `${"東京都で配達を確認します".repeat(50)}。`;
      const response = await turnEvents(async (send) => {
        const said = answerStream(send);
        said.stream.language("fr", undefined, tag);
        said.stream.line(sentence);
        expect(segmenter).toHaveBeenCalledWith(tag, { granularity: "word" });
        segmenter.mockClear();
        said.stream.text(sentence);
        expect(segmenter).toHaveBeenCalledWith(tag, { granularity: "word" });
        segmenter.mockClear();
        const messages = said.finish([
          { from: "agent", text: sentence },
          { from: "agent", text: `${sentence} ١٬٢٣٤٫٥٠ USD؟` },
          { from: "agent", text: `再確認：${sentence}` },
        ]);
        expect(segmenter).toHaveBeenCalledWith(tag, { granularity: "word" });
        expect(messages.every(({ id }) => id !== undefined)).toBe(true);
        return { last: { type: "turn", messages } };
      });
      expect(await eventsOf(response)).toContainEqual(
        expect.objectContaining({
          type: "message.delta",
          spoken: "١٬٢٣٤٫٥٠ USD؟",
        }),
      );
    } finally {
      segmenter.mockRestore();
    }
  });
  it("sends the model's sentences as they end, each with its spoken form", () => {
    const sent: MessageDelta[] = [];
    const said = answerStream((delta) => sent.push(delta));
    said.stream.language("en", "en");
    said.stream.text("Your total is $88");
    expect(sent).toEqual([]);
    said.stream.text(".00. It was ");
    expect(sent).toEqual([
      {
        type: "message.delta",
        message: sent[0]!.message,
        index: 0,
        // Its space comes with the sentence after it.
        text: "Your total is $88.00.",
        spoken: "Your total is 88 dollars.",
      },
    ]);
    said.stream.text("`ord_LNB1001`, 15 more.");
    const [message] = said
      .finish([
        { from: "user", text: "What is my total?" },
        {
          from: "agent",
          text: "Your total is $88.00. It was `ord_LNB1001`, 15 more.",
        },
      ])
      .slice(1);
    expect(sent.map((d) => [d.index, d.text, d.spoken])).toEqual([
      [0, "Your total is $88.00.", "Your total is 88 dollars."],
      [1, " It was `ord_LNB1001`, 15 more.", "It was, 15 more."],
    ]);
    // The result's message names the sentences it was sent as.
    expect(message!.id).toBe(sent[0]!.message);
    expect(new Set(sent.map((d) => d.message)).size).toBe(1);
  });

  it("sends whole what the turn said at once, in the result's order, and never a Company's words", () => {
    const sent: MessageDelta[] = [];
    const said = answerStream((delta) => sent.push(delta));
    said.stream.line("Connected to Lantern Noodle Bar.");
    said.stream.text("The menu has noodles. And dumplings.");
    const messages = said.finish([
      { from: "user", text: "connect Lantern and show the menu" },
      { from: "agent", text: "Connected to Lantern Noodle Bar." },
      { from: "company", text: "Today only: free tea." },
      { from: "agent", text: "The menu has noodles. And dumplings." },
      {
        from: "agent",
        text: "Lantern wants to change your order. Approve it?",
      },
    ]);
    expect(sent.map((d) => d.text)).toEqual([
      "Connected to Lantern Noodle Bar.",
      "The menu has noodles.",
      " And dumplings.",
      "Lantern wants to change your order.",
      " Approve it?",
    ]);
    expect(sent.some((d) => d.text.includes("free tea"))).toBe(false);
    expect(messages.map((m) => "id" in m)).toEqual([
      false,
      true,
      false,
      true,
      true,
    ]);
    const ids = messages.flatMap((m) => ("id" in m ? [m.id] : []));
    expect(new Set(ids).size).toBe(3);
    expect(sent.map((d) => ids.indexOf(d.message))).toEqual([0, 1, 1, 2, 2]);
  });

  it("says the agent's own lines in the conversation's language, and an answer in another as written", () => {
    // The reading found a language not one of the four: the model's words
    // keep their amounts as written, and the agent's line is in the
    // conversation's language. No sentence mixes them.
    const sent: MessageDelta[] = [];
    const said = answerStream((delta) => sent.push(delta));
    said.stream.language("es");
    said.stream.line("Te quedan 12,50 €.");
    said.stream.text("Sie haben noch 12,50 €. ");
    said.finish([
      { from: "agent", text: "Te quedan 12,50 €." },
      { from: "agent", text: "Sie haben noch 12,50 €." },
    ]);
    expect(sent.map((d) => d.spoken)).toEqual([
      "Te quedan 12 euros con 50.",
      "Sie haben noch 12,50 €.",
    ]);
  });

  it("says each sentence's amounts in the conversation's language, and never ends one inside a number", () => {
    const sent: MessageDelta[] = [];
    const said = answerStream((delta) => sent.push(delta));
    said.stream.language("es", "es");
    for (const piece of [
      "Tienes un saldo disponible de 12.",
      "345,00 USD. Te quedarían 12.161,22",
      " USD a las 12.30. ¿Lo pago?",
    ])
      said.stream.text(piece);
    said.finish([
      {
        from: "agent",
        text: "Tienes un saldo disponible de 12.345,00 USD. Te quedarían 12.161,22 USD a las 12.30. ¿Lo pago?",
      },
    ]);
    expect(sent.map((d) => d.spoken)).toEqual([
      "Tienes un saldo disponible de 12.345 dólares.",
      "Te quedarían 12.161 dólares con 22 a las 12.30.",
      "¿Lo pago?",
    ]);
  });

  it.each([
    // The space after the last sentence, which the kept text doesn't have.
    [
      ["Debes 183,78 USD. ", "Tienes 12.345,00 USD.\n\n"],
      "Debes 183,78 USD. Tienes 12.345,00 USD.",
    ],
    // Two steps, a paragraph each, and a list.
    [
      ["I'll look.", "\n\nYou have:\n- ", "Rice\n- Tea\n\nAnything else?"],
      "I'll look.\n\nYou have:\n- Rice\n- Tea\n\nAnything else?",
    ],
    // Code, which is one piece, with the space after it.
    [
      ['Send this:\n```json\n{"request": ', '"help"}\n```\n', "Then wait.  "],
      'Send this:\n```json\n{"request": "help"}\n```\nThen wait.',
    ],
    // A sentence too long to say at once, cut at a clause.
    [
      [`${"word ".repeat(40)}and, `, `${"more ".repeat(30)}done. `],
      `${"word ".repeat(40)}and, ${"more ".repeat(30)}done.`,
    ],
  ])(
    "sends deltas whose texts, joined, are the message's text exactly: %j",
    (pieces, kept) => {
      const sent: MessageDelta[] = [];
      const said = answerStream((delta) => sent.push(delta));
      for (const piece of pieces) said.stream.text(piece);
      const [message] = said.finish([{ from: "agent", text: kept }]);
      expect(sent.map((d) => d.text).join("")).toBe(kept);
      expect(new Set(sent.map((d) => d.message))).toEqual(
        new Set([message!.id]),
      );
      for (const delta of sent.slice(1))
        expect(delta.text).not.toMatch(/^\s*$/);
    },
  );

  it.each([
    // Asked once more: other words.
    ["Three pounds come to $7.80.", "Three pounds come to $7.50."],
    // Rewritten, from its first words on.
    [
      "Apples are $2.50. Three come to $7.80.",
      "Each pound of apples is $2.50.",
    ],
    // The same words with other space inside them.
    ["Apples are $2.50.  Pears too.", "Apples are $2.50. Pears too."],
  ])(
    "sends again, whole and under an ID of its own, a message the result holds in other words: %j",
    (streamed, kept) => {
      const sent: MessageDelta[] = [];
      const said = answerStream((delta) => sent.push(delta));
      said.stream.text(`${streamed} `);
      const [message] = said.finish([{ from: "agent", text: kept }]);
      const own = sent.filter((d) => d.message === message!.id);
      expect(own.map((d) => d.text).join("")).toBe(kept);
      expect(own[0]!.index).toBe(0);
      // What the first ID named was taken back.
      expect(sent.some((d) => d.message !== message!.id)).toBe(true);
    },
  );

  it.each([
    // The turn cut the last sentence (an answer after new terms repeats
    // none of them).
    [
      ["Lantern has the change ready. ", "It's 2 × Shoyu ramen for $90.00."],
      "Lantern has the change ready.",
    ],
    // The agent's line after the answer (a change that still waits).
    [
      ["I've asked Lantern for the change. ", "It's ready."],
      "I've asked Lantern for the change. It's ready.\n\nIt isn't done yet: it waits for your approval below.",
    ],
    // The amount check's line after what had a source.
    [
      ["Apples are $2.50 a pound. ", "Three come to $7.80."],
      "Apples are $2.50 a pound.\n\nI couldn't work out one of the figures reliably.",
    ],
    // Asked again, the same start and a figure worked out.
    [
      ["Apples are $2.50 a pound. ", "Three come to $7.80."],
      "Apples are $2.50 a pound. Three come to $7.50.",
    ],
  ])(
    "holds the last sentence for the result and goes on from what was sent, so a voice client hears nothing twice: %j",
    (pieces, kept) => {
      const sent: MessageDelta[] = [];
      const said = answerStream((delta) => sent.push(delta));
      for (const piece of pieces) said.stream.text(piece);
      // The last sentence waits for the result.
      expect(sent.map((d) => d.text).join("")).toBe(pieces[0]!.trimEnd());
      const [message] = said.finish([{ from: "agent", text: kept }]);
      expect(new Set(sent.map((d) => d.message))).toEqual(
        new Set([message!.id]),
      );
      expect(sent.map((d) => d.index)).toEqual(sent.map((_, i) => i));
      expect(sent.map((d) => d.text).join("")).toBe(kept);
      const spoken = sent.map((d) => d.spoken).filter(Boolean);
      expect(new Set(spoken).size).toBe(spoken.length);
    },
  );

  it("gives no ID to a streamed answer the result doesn't hold", () => {
    const sent: MessageDelta[] = [];
    const said = answerStream((delta) => sent.push(delta));
    said.stream.text("Half an answer. ");
    const messages = said.finish([
      { from: "user", text: "hello" },
      { from: "agent", text: "The model couldn't answer just now." },
    ]);
    expect(messages[1]!.id).not.toBe(sent[0]!.message);
  });

  it("drops an unflushed streamed fragment when the turn result does not keep it", () => {
    const sent: MessageDelta[] = [];
    const said = answerStream((delta) => sent.push(delta));
    said.stream.text("Private balance $5000");
    expect(sent).toEqual([]);
    const messages = said.finish([]);
    expect(messages).toEqual([]);
    expect(sent).toEqual([]);
  });

  it("never misassociates IDs on blank text, bare ellipsis, or repeated agent lines", () => {
    const sent: MessageDelta[] = [];
    const said = answerStream((delta) => sent.push(delta));
    said.stream.line("Done.");
    said.stream.text("Working on it");
    const messages = said.finish([
      { from: "agent", text: "   " },
      { from: "agent", text: "…" },
      { from: "agent", text: "Done." },
      { from: "agent", text: "Done." },
      { from: "agent", text: "Working on it" },
    ]);
    expect("id" in messages[0]!).toBe(false);
    const ids = messages.slice(1).map((m) => m.id);
    expect(ids.every((id) => typeof id === "string")).toBe(true);
    expect(new Set(ids).size).toBe(4);
    expect(messages[2]!.id).toBe(sent[0]!.message);
    expect(messages[3]!.id).not.toBe(messages[2]!.id);
    expect(messages[1]!.id).not.toBe(messages[4]!.id);
    expect(sent.filter((d) => d.message === messages[4]!.id)).toEqual([
      {
        type: "message.delta",
        message: messages[4]!.id,
        index: 0,
        text: "Working on it",
        spoken: "Working on it.",
      },
    ]);
  });

  it("streams only current-turn agent messages when a turn has no user line", () => {
    const sent: MessageDelta[] = [];
    const said = answerStream((delta) => sent.push(delta));
    const messages = said.finish([
      { from: "company", text: "Hi, I'm Maya at Lantern." },
      {
        from: "agent",
        text: "You're talking directly with Lantern Noodle Bar now.",
      },
    ]);
    expect("id" in messages[0]!).toBe(false);
    expect(messages[1]!.id).toBe(sent[0]!.message);
    expect(sent.map((d) => d.text)).toEqual([
      "You're talking directly with Lantern Noodle Bar now.",
    ]);
  });

  it("is asked for with Accept", () => {
    const asking = (accept?: string) =>
      wantsEvents(
        new Request("http://localhost/", {
          headers: accept ? { accept } : {},
        }),
      );
    expect(asking("text/event-stream")).toBe(true);
    expect(asking("text/event-stream, application/json")).toBe(true);
    expect(asking("application/json")).toBe(false);
    expect(asking()).toBe(false);
  });
});

describe("the turn's events", () => {
  it("answers in place of a stream a turn that said nothing", async () => {
    const response = await turnEvents(async () => ({
      last: { type: "error" },
      instead: () => Response.json({ error: "Busy." }, { status: 409 }),
    }));
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: "Busy." });
  });

  it("streams once the turn sends its first event, and ends with the last", async () => {
    let release!: () => void;
    const later = new Promise<void>((resolve) => (release = resolve));
    const response = await turnEvents(async (send) => {
      send({ type: "message.delta" });
      await later;
      send({ type: "message.delta" });
      return { last: { type: "turn" }, instead: () => new Response() };
    });
    // The response is there before the turn ends.
    expect(response.headers.get("Content-Type")).toContain("text/event-stream");
    release();
    expect((await eventsOf(response)).map((e) => e.type)).toEqual([
      "message.delta",
      "message.delta",
      "turn",
    ]);
  });

  it("streams a turn's result that has no `instead`, and ends with `error` when the turn fails after it began", async () => {
    const quiet = await turnEvents(async () => ({ last: { type: "turn" } }));
    expect((await eventsOf(quiet)).map((e) => e.type)).toEqual(["turn"]);
    const failing = await turnEvents(async (send) => {
      send({ type: "message.delta" });
      throw new Error("internal detail");
    });
    const events = await eventsOf(failing);
    expect(events.map((e) => e.type)).toEqual(["message.delta", "error"]);
    expect(JSON.stringify(events)).not.toContain("internal detail");
  });
});
