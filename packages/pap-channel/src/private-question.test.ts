import { expect, it, vi } from "vitest";
import { ChannelSession } from "./lifecycle.ts";
import { privateQuestion } from "./private-question.ts";

// Synthetic private question projected from a parked ask_user task. No model,
// Company API, credentials, background process or shared conversation involved.
function fixture() {
  const channel = new ChannelSession();
  const row = {
    questionId: "q1",
    conversationId: "task1",
    createdAtIso: "2030-01-01T00:00:00Z",
    question: "Where should I put the checklist?",
    options: ["My notes", "Keep it here"],
    confirmation: false,
    status: "pending",
    answer: null,
    answeredAtIso: null,
  };
  const port = {
    current: vi.fn(() => true),
    read: vi.fn(async (): Promise<unknown> => row),
    answer: vi.fn<import("./private-question.ts").QuestionPort["answer"]>(
      async () => "accepted",
    ),
  };
  return {
    channel,
    port,
    row,
    open: () => privateQuestion(channel.session, port),
  };
}

it("does not speak for the owner; only the selected option crosses the bound port once", async () => {
  const { channel, port, open } = fixture();
  const item = (await open())!;
  expect(port.answer).not.toHaveBeenCalled();
  channel.switchConversation("unrelated-chat");
  expect(await item.choose(-1)).toBe("stale");
  expect(await Promise.all([item.choose(1), item.choose(0)])).toEqual([
    "accepted",
    "stale",
  ]);
  expect(port.answer).toHaveBeenCalledExactlyOnceWith(
    item.card,
    "Keep it here",
    expect.any(AbortSignal),
  );
  const signal = port.answer.mock.calls[0]![2];
  channel.resetSession();
  expect(signal.aborted).toBe(true);
});

it.each([
  { status: "expired" },
  { status: "answered" },
  { confirmation: true },
  { sharedSessionId: "room" },
  { answer: "prior" },
  { options: [] },
  { options: ["Yes", "Yes"] },
  { options: [null, "b"] },
])("withholds unsupported items: %j", async (patch) => {
  const { row, port, open } = fixture();
  port.read.mockResolvedValueOnce({ ...row, ...patch });
  expect(await open()).toBeUndefined();
  expect(port.answer).not.toHaveBeenCalled();
});

it.each([
  { questionId: "q2" },
  { conversationId: "task2" },
  { question: "Changed" },
  { options: ["Keep it here", "My notes"] },
  { createdAtIso: "2031-01-01T00:00:00Z" },
  { status: "answered" },
  { sharedSessionId: "room" },
])("does not answer a replaced question: %j", async (patch) => {
  const { row, port, open } = fixture();
  const item = (await open())!;
  Object.assign(row, patch);
  expect(await item.choose(0)).toBe("stale");
  expect(port.answer).not.toHaveBeenCalled();
});

it("drops delivery across account changes and checks revocation before responding", async () => {
  const { channel, port, open } = fixture();
  const pending = open();
  channel.resetSession();
  expect(await pending).toBeUndefined();
  const item = (await open())!;
  const reply = item.choose(0);
  port.current.mockReturnValue(false);
  expect(await reply).toBe("stale");
  expect(port.answer).not.toHaveBeenCalled();
  expect(await open()).toBeUndefined();
});

it("does not retry a lost acknowledgement or promote it to success", async () => {
  const { port, open } = fixture();
  const item = (await open())!;
  port.answer.mockRejectedValueOnce(Error("lost"));
  expect(await item.choose(0)).toBe("unknown");
  expect(await item.choose(0)).toBe("stale");
  expect(port.answer).toHaveBeenCalledOnce();
});

it.each([
  [{}, "matching"],
  [{ answer: "Keep it here" }, "different"],
  [{ answer: "unrelated" }, "unresolved"],
  [{ questionId: "other" }, "unresolved"],
  [{ conversationId: "other" }, "unresolved"],
  [{ question: "Revised" }, "unresolved"],
  [{ options: ["Keep it here", "My notes"] }, "unresolved"],
  [{ sharedSessionId: "room" }, "unresolved"],
  [{ confirmation: true }, "unresolved"],
  [{ answeredAtIso: null }, "unresolved"],
] as const)(
  "reads back a lost acknowledgement without replay: %j",
  async (patch, expected) => {
    const { channel, row, port, open } = fixture();
    const item = (await open())!;
    expect(await item.readback()).toBe("unresolved");
    expect(port.read).toHaveBeenCalledOnce();
    port.answer.mockRejectedValueOnce(Error("lost"));
    expect(await item.choose(0)).toBe("unknown");
    expect(await item.readback()).toBe("unresolved");
    port.read.mockRejectedValueOnce(Error("offline"));
    expect(await item.readback()).toBe("unresolved");
    port.read.mockResolvedValue({
      ...row,
      status: "answered",
      answer: "My notes",
      answeredAtIso: "2030-01-01T00:10:00Z",
      ...patch,
    });
    expect(await item.readback()).toBe(expected);
    const afterReset = item.readback();
    channel.resetSession();
    expect(await afterReset).toBe("unresolved");
    expect(await item.choose(1)).toBe("stale");
    expect(port.answer).toHaveBeenCalledOnce();
  },
);

it("does not turn a failed preflight into an uncertain submission", async () => {
  const { port, open } = fixture();
  const item = (await open())!;
  port.read.mockRejectedValueOnce(Error("offline"));
  expect(await item.choose(0)).toBe("unavailable");
  expect(await item.readback()).toBe("unresolved");
  expect(port.answer).not.toHaveBeenCalled();
});

it("honors a host-side conflict after the last read", async () => {
  const { port, open } = fixture();
  const item = (await open())!;
  port.answer.mockResolvedValueOnce("stale");
  expect(await item.choose(1)).toBe("stale");
});
