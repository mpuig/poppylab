import { it, expect, vi } from "vitest";
import { ChannelSession } from "./lifecycle.ts";
import { PrivateInbox } from "./private-inbox.ts";
function sample(name = "x") {
  const row = {
    questionId: "id",
    conversationId: "conv",
    question: "Test",
    options: ["A", "B"],
    status: "pending",
    answer: null,
    answeredAtIso: null,
    confirmation: false,
    createdAtIso: "2030-01-01T00:00:00Z",
  };
  const p = {
    current: vi.fn(() => true),
    read: vi.fn(async () => row),
    answer: vi.fn(async () => "accepted" as const),
  };
  const s = {
    binding: name,
    current: vi.fn(() => true),
    pending: vi.fn(async () => [p]),
  };
  return { row, p, s };
}
it.each([true, false])(
  "refresh during commit, lost acknowledgement: %s",
  async (lost) => {
    const { row, s, p } = sample();
    const inbox = new PrivateInbox(new ChannelSession().session);
    const item = (await inbox.pull([s]))![0]!.items[0]!;
    p.answer.mockImplementationOnce(async () => {
      Object.assign(row, {
        status: "answered",
        answer: "A",
        answeredAtIso: "2030-01-01T02:00:00Z",
      });
      await inbox.pull([s]);
      if (lost) throw Error("lost");
      return "accepted" as const;
    });
    const result = await item.choose(0);
    const proof = await item.readback();
    expect(result).toBe(lost ? "unknown" : "accepted");
    expect(proof).toBe(lost ? "matching" : "unresolved");
    expect(p.answer).toHaveBeenCalledTimes(1);
  },
);
it("CR15: one service loses its authorization store during final publish", async () => {
  const { s, p } = sample();
  const other = sample("good");
  const inbox = new PrivateInbox(new ChannelSession().session);
  p.current
    .mockReturnValueOnce(true)
    .mockReturnValueOnce(true)
    .mockImplementation(() => {
      throw Error("offline");
    });
  const batches = await inbox.pull([s, other.s]);
  expect(batches?.[1]?.items.length).toBe(1);
});
it.each(["preflight", "answer", "readback"])(
  "CR15: stalled %s settles on account reset",
  async (phase) => {
    const { s, p } = sample();
    const session = new ChannelSession();
    const inbox = new PrivateInbox(session.session);
    const item = (await inbox.pull([s]))![0]!.items[0]!;
    const hang = () => new Promise<never>(() => {});
    if (phase === "preflight") p.read.mockImplementationOnce(hang);
    if (phase === "answer") p.answer.mockImplementationOnce(hang);
    if (phase === "readback") {
      p.answer.mockRejectedValueOnce(Error("lost"));
      await item.choose(0);
      p.read.mockImplementationOnce(hang);
    }
    const attempt = phase === "readback" ? item.readback() : item.choose(0);
    await new Promise((r) => setTimeout(r, 0));
    session.resetSession();
    const result = await Promise.race([
      attempt,
      new Promise((r) => setTimeout(() => r("hung"), 50)),
    ]);
    expect(result).toBe(
      phase === "preflight"
        ? "stale"
        : phase === "answer"
          ? "unknown"
          : "unresolved",
    );
  },
);
it("CR15: transport errors are not proof that a question is stale", async () => {
  const { s, p } = sample();
  const inbox = new PrivateInbox(new ChannelSession().session);
  const item = (await inbox.pull([s]))![0]!.items[0]!;
  p.read.mockRejectedValueOnce(Error("offline"));
  expect(await item.choose(0)).toBe("unavailable");
});
it("CR15: duplicate-looking choices", async () => {
  const { s, row } = sample();
  row.options = ["My notes", "My notes "];
  const inbox = new PrivateInbox(new ChannelSession().session);
  const items = (await inbox.pull([s]))![0]!.items;
  expect(items.length).toBe(0);
});
