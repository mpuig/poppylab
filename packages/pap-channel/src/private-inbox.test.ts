import { expect, it, vi } from "vitest";
import { ChannelSession } from "./lifecycle.ts";
import { PrivateInbox } from "./private-inbox.ts";

function service(binding: string) {
  const row = {
    questionId: "same",
    conversationId: "same",
    question: "Where?",
    options: ["Here", "There"],
    status: "pending",
    confirmation: false,
    answer: null,
    answeredAtIso: null,
    createdAtIso: "2030-01-01T00:00:00Z",
    binding: "untrusted",
  };
  const port = {
    current: () => true,
    read: vi.fn(async () => row),
    answer: vi.fn(async () => "accepted" as const),
  };
  return {
    binding,
    port,
    current: vi.fn(() => true),
    pending: vi.fn(async () => [port]),
  };
}

it("keeps identical questions at two services distinct and routes only to the selected service", async () => {
  const a = service("tasks"),
    b = service("notes");
  const inbox = new PrivateInbox(new ChannelSession().session);
  const batches = (await inbox.pull([a, b]))!;
  expect(batches.map((x) => x.binding)).toEqual(["tasks", "notes"]);
  expect(batches[0]!.items[0]!.card).toEqual(batches[1]!.items[0]!.card);
  expect(batches[1]!.items[0]!.card).not.toHaveProperty("binding");
  expect(await batches[1]!.items[0]!.choose(1)).toBe("accepted");
  expect(a.port.answer).not.toHaveBeenCalled();
  expect(b.port.answer).toHaveBeenCalledOnce();
});

it("does not confuse unavailable services, empty inboxes or duplicate IDs", async () => {
  const offline = service("offline"),
    empty = service("empty"),
    duplicate = service("ambiguous"),
    ok = service("ok");
  offline.pending.mockRejectedValueOnce(Error("offline"));
  empty.pending.mockResolvedValueOnce([]);
  duplicate.pending.mockResolvedValueOnce([duplicate.port, duplicate.port]);
  const inbox = new PrivateInbox(new ChannelSession().session);
  const result = await inbox.pull([offline, empty, duplicate, ok]);
  expect(result?.map((b) => [b.available, b.items.length])).toEqual([
    [false, 0],
    [true, 0],
    [false, 0],
    [true, 1],
  ]);
});

it("refuses duplicate or excessive bindings before contact and oversized batches before reading", async () => {
  const inbox = new PrivateInbox(new ChannelSession().session);
  const a = service("tasks");
  await expect(inbox.pull([a, a])).rejects.toThrow();
  await expect(
    inbox.pull([a, ...Array.from({ length: 8 }, (_, i) => service(String(i)))]),
  ).rejects.toThrow();
  expect(a.pending).not.toHaveBeenCalled();
  a.pending.mockResolvedValueOnce(Array(21).fill(a.port));
  expect((await inbox.pull([a]))?.[0]?.available).toBe(false);
  expect(a.port.read).not.toHaveBeenCalled();
});

it("bounds stalled discovery without expiring a healthy reply handle", async () => {
  const delayed = service("stalled"),
    ok = service("healthy");
  const deadline = new AbortController();
  delayed.pending.mockImplementationOnce(() => new Promise(() => {}));
  const inbox = new PrivateInbox(new ChannelSession().session);
  const loading = inbox.pull([delayed, ok], deadline.signal);
  await vi.waitFor(() => expect(ok.port.read).toHaveBeenCalledOnce());
  deadline.abort();
  const result = (await loading)!;
  expect(result[0]?.available).toBe(false);
  expect(await result[1]!.items[0]!.choose(0)).toBe("accepted");
});

it("retires stale handles and drops out-of-order results", async () => {
  const a = service("tasks");
  const inbox = new PrivateInbox(new ChannelSession().session);
  const card = (await inbox.pull([a]))![0]!.items[0]!;
  const older = inbox.pull([a]);
  const newer = inbox.pull([]);
  expect(await newer).toEqual([]);
  expect(await older).toBeUndefined();
  expect(await card.choose(0)).toBe("stale");
  expect(a.port.answer).not.toHaveBeenCalled();
});

it("checks the account and binding again before publishing or sending", async () => {
  const session = new ChannelSession();
  const a = service("tasks");
  const inbox = new PrivateInbox(session.session);
  const item = (await inbox.pull([a]))![0]!.items[0]!;
  a.current.mockReturnValue(false);
  expect(await item.choose(0)).toBe("stale");
  expect((await inbox.pull([a]))?.[0]?.available).toBe(false);
  a.current.mockReturnValue(true);
  const loading = inbox.pull([a]);
  session.resetSession();
  expect(await loading).toBeUndefined();
  expect(a.port.answer).not.toHaveBeenCalled();
});
