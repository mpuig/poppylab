/**
 * The request IDs a Company keeps for a conversation (§8.3) are bounded,
 * whatever the route, and a recent one is still replayed.
 */
import { expect, it } from "vitest";
import { setup } from "./test-company.ts";

const BASE = "/poppy/conversations";
let n = 0;
const fresh = () => `req_${++n}`;
const message = (id = fresh()) => ({
  id,
  message: { author: { type: "agent" }, text: "hello" },
});

async function lab() {
  const x = await setup();
  const post = async (path: string, body: Record<string, unknown>) => {
    const r = await x.post(path, body);
    return {
      status: r.status,
      ...(r.headers.has("Retry-After")
        ? { retryAfter: r.headers.get("Retry-After") }
        : {}),
      body: (await r.json()) as { conversation_id?: string; error?: string },
    };
  };
  const tenant = () => x.store.value.tenants.shared!;
  const start = message();
  const started = await post(BASE, start);
  expect(started.status).toBe(201);
  const id = started.body.conversation_id!;
  return {
    post,
    start,
    id,
    /** A message that only sets context fields. */
    send: async (context: Record<string, unknown>) =>
      expect(
        (
          await post(`${BASE}/${id}/messages`, {
            id: fresh(),
            message: { author: { type: "agent" }, context },
          })
        ).status,
      ).toBe(202),
    conversation: () => tenant().conversations![id]!,
    /** Request IDs stored, and the conversation's last event number. */
    stored: () => Object.keys(tenant().requests!).length,
    events: () => tenant().conversations![id]!.seq,
    /** The merged context the Company Agent gets on its next turn. */
    context: () => tenant().conversations![id]!.context,
  };
}

it("refuses excess requests before acting instead of losing accepted IDs", async () => {
  const x = await lab();
  const path = `${BASE}/${x.id}`;
  const first = fresh();
  expect((await x.post(`${path}/handoff`, { id: first })).status).toBe(202);
  const original = message();
  expect((await x.post(`${path}/messages`, original)).status).toBe(202);
  for (let i = 0; i < 60; i++) {
    const route = i % 2 ? "handoff/cancel" : "handoff";
    expect((await x.post(`${path}/${route}`, { id: fresh() })).status).toBe(
      202,
    );
  }
  expect(x.stored()).toBe(63);

  // A recent ID: the same request changes nothing, another one conflicts.
  const recent = fresh();
  expect((await x.post(`${path}/handoff`, { id: recent })).status).toBe(202);
  const before = x.events();
  expect((await x.post(`${path}/handoff`, { id: recent })).status).toBe(202);
  expect(x.events()).toBe(before);
  expect((await x.post(`${path}/handoff/cancel`, { id: recent })).body).toEqual(
    { error: "request_id_conflict" },
  );

  for (const route of ["handoff", "handoff/cancel", "messages"]) {
    const full = await x.post(`${path}/${route}`, message());
    expect(full.status).toBe(409);
    expect(full.body).toMatchObject({ error: "conversation_capacity" });
    expect(full.retryAfter).toBeUndefined();
  }
  expect((await x.post(`${path}/handoff`, { id: first })).status).toBe(202);
  expect((await x.post(`${path}/messages`, original)).status).toBe(202);
  expect((await x.post(BASE, x.start)).body.conversation_id).toBe(x.id);
  expect(
    (await x.post(`${path}/messages`, { ...original, other: true })).status,
  ).toBe(409);
  expect(x.events()).toBe(before);
  expect(x.conversation().closed).toBe(false);
  // A final slot is reserved to close the conversation.
  expect(x.stored()).toBe(64);
  const closing = fresh();
  expect((await x.post(`${path}/close`, { id: closing })).status).toBe(202);
  expect((await x.post(`${path}/close`, { id: closing })).status).toBe(202);
  expect((await x.post(`${path}/handoff`, { id: closing })).body).toEqual({
    error: "request_id_conflict",
  });
  expect((await x.post(`${path}/close`, { id: fresh() })).status).toBe(409);
  expect((await x.post(`${path}/messages`, original)).status).toBe(202);
  expect((await x.post(BASE, x.start)).body.conversation_id).toBe(x.id);
  expect(x.stored()).toBe(65);
});

it("keeps an accepted message when its wait response loses the cursor to eviction", async () => {
  const x = await lab();
  const path = `${BASE}/${x.id}/messages`;
  const longMessage = () => ({
    ...message(),
    message: { author: { type: "agent" }, text: "x".repeat(4000) },
  });
  const eventIds = x.conversation().events.map((event) => event.id);
  for (let i = 0; i < 20; i++) {
    expect((await x.post(path, longMessage())).status).toBe(202);
    eventIds.push(
      ...x
        .conversation()
        .events.slice(-2)
        .map((event) => event.id),
    );
  }
  const oldestIndex = eventIds.indexOf(x.conversation().events[0]!.id);
  expect(oldestIndex).toBeGreaterThan(0);
  const cursor = eventIds[oldestIndex - 1];
  const waiting = `${path}?wait=0&cursor=${cursor}`;
  const pending = longMessage();
  const before = x.events();
  expect(await x.post(waiting, pending)).toEqual({
    status: 410,
    body: { error: "cursor_expired" },
  });
  expect(x.events()).toBe(before + 2);
  expect(x.conversation().events.at(-1)).toMatchObject({
    type: "message",
    message: { role: "company", as_of_request: pending.id },
  });
});

it("keeps the ID of every message a conversation can take", async () => {
  const x = await lab();
  const path = `${BASE}/${x.id}/messages`;
  const second = message();
  expect((await x.post(path, second)).status).toBe(202);
  while ((await x.post(path, message())).status === 202);
  // The length limit closed it: 40 messages, each with its request ID.
  expect(x.stored()).toBe(40);
  const before = x.events();
  // The first two requests are still replayed, not refused as closed.
  expect(await x.post(BASE, x.start)).toEqual({
    status: 201,
    body: { conversation_id: x.id },
  });
  expect((await x.post(path, second)).status).toBe(202);
  expect(x.events()).toBe(before);
  expect(x.stored()).toBe(40);
});

it("keeps the newest context fields, and the older ones that fit, when the merged context is too large", async () => {
  const x = await lab();
  const notes = "n".repeat(1900),
    more = "m".repeat(1500),
    extra = "e".repeat(1000);
  await x.send({ locale: "en-US", notes });
  await x.send({ more });
  expect(x.context()).toEqual({ locale: "en-US", notes, more });
  // Over 4096 now: the oldest large field goes, not the one just sent.
  await x.send({ extra });
  expect(x.context()).toEqual({ locale: "en-US", more, extra });
  // A field set again is new again, and null still clears one.
  await x.send({ more, locale: null });
  await x.send({ notes });
  expect(x.context()).toEqual({ more, notes });
});

it("keeps a context field just sent whose key is a number", async () => {
  const x = await lab();
  const first = "a".repeat(1900),
    second = "b".repeat(1900),
    year = "y".repeat(400);
  await x.send({ first });
  await x.send({ second });
  // An object lists "2027" before the other keys: it is still the newest.
  await x.send({ "2027": year });
  expect(x.context()).toEqual({ second, "2027": year });
});

it("drops the oldest context fields first, whatever their keys look like", async () => {
  const x = await lab();
  const [a, b, c, d] = ["a", "b", "c", "d"].map((v) => v.repeat(1500));
  await x.send({ "1": a });
  await x.send({ name: b });
  await x.send({ "0": c });
  expect(x.context()).toEqual({ name: b, "0": c });
  // Set again, "1" is the newest: "name" is now the oldest.
  await x.send({ "1": a });
  expect(x.context()).toEqual({ "0": c, "1": a });
  await x.send({ locale: "en-US" });
  await x.send({ name: d });
  expect(x.context()).toEqual({ "1": a, locale: "en-US", name: d });
});

it("orders the context of a conversation stored without its fields' age as the object does", async () => {
  const x = await lab();
  const [a, b, c] = ["a", "b", "c"].map((v) => v.repeat(1500));
  await x.send({ early: a });
  await x.send({ late: b });
  delete x.conversation().contextOrder;
  await x.send({ "7": c });
  expect(x.context()).toEqual({ late: b, "7": c });
});

it("keeps the 20 newest context fields", async () => {
  const x = await lab();
  const fields = Object.fromEntries(
    Array.from({ length: 20 }, (_, i) => [`field_${i}`, i]),
  );
  const sent = await x.post(`${BASE}/${x.id}/messages`, {
    id: fresh(),
    message: { author: { type: "agent" }, context: { first: 1 } },
  });
  expect(sent.status).toBe(202);
  const next = await x.post(`${BASE}/${x.id}/messages`, {
    id: fresh(),
    message: { author: { type: "agent" }, context: fields },
  });
  expect(next.status).toBe(202);
  expect(x.context()).toEqual(fields);

  // Keys that are numbers are as new as the message that sent them.
  const numbered = Object.fromEntries(
    Array.from({ length: 12 }, (_, i) => [String(i), i]),
  );
  await x.send(numbered);
  expect(x.context()).toEqual({
    ...numbered,
    ...Object.fromEntries(Object.entries(fields).slice(-8)),
  });
  // A message with more fields than fit keeps 20 of its own.
  await x.send({ ...fields, one_more: 1 });
  expect(Object.keys(x.context())).toHaveLength(20);
  expect(x.context()).toMatchObject({ field_19: 19, one_more: 1 });
  expect(x.context()).not.toHaveProperty("0");
});

it("validates cursor before accepting a POST message with wait", async () => {
  const seenTexts: string[] = [];
  const x = await setup(
    {},
    {
      mount: (_app, ctx) =>
        ctx.converse((turn) => {
          if (turn.message.text) seenTexts.push(turn.message.text);
          return { replies: [{ text: "ok" }] };
        }),
    },
  );
  const started = await x.post(BASE, {
    id: fresh(),
    message: { author: { type: "agent" }, text: "start" },
  });
  expect(started.status).toBe(201);
  const { conversation_id: id } = (await started.json()) as {
    conversation_id: string;
  };
  const conv = () => x.store.value.tenants.shared!.conversations![id]!;
  expect(seenTexts).toEqual(["start"]);
  const firstEventId = conv().events[0]!.id;
  const lastEventId = conv().events.at(-1)!.id;
  const seqBefore = conv().seq;
  const messagesBefore = conv().messages;

  // Invalid cursor with wait=0: rejected before executing the agent or storing the request ID.
  const reqId = fresh();
  const invalid = await x.post(
    `${BASE}/${id}/messages?wait=0&cursor=evt_999_bogus`,
    {
      id: reqId,
      message: { author: { type: "agent" }, text: "should-not-run" },
    },
  );
  expect(invalid.status).toBe(400);
  expect(await invalid.json()).toEqual({ error: "invalid_cursor" });
  expect(seenTexts).toEqual(["start"]);
  expect(conv().seq).toBe(seqBefore);
  expect(conv().messages).toBe(messagesBefore);

  // Retrying the same request ID with a valid cursor succeeds and executes once.
  const valid = await x.post(
    `${BASE}/${id}/messages?wait=0&cursor=${lastEventId}`,
    {
      id: reqId,
      message: { author: { type: "agent" }, text: "runs-now" },
    },
  );
  expect(valid.status).toBe(202);
  expect(seenTexts).toEqual(["start", "runs-now"]);

  // Expired cursor with wait=0: push enough large messages to evict the first event.
  for (let i = 0; i < 20; i++) {
    const r = await x.post(`${BASE}/${id}/messages`, {
      id: fresh(),
      message: { author: { type: "agent" }, text: "x".repeat(4000) },
    });
    expect(r.status).toBe(202);
  }
  const countBeforeExpired = seenTexts.length;
  const seqBeforeExpired = conv().seq;
  const expired = await x.post(
    `${BASE}/${id}/messages?wait=0&cursor=${firstEventId}`,
    {
      id: fresh(),
      message: { author: { type: "agent" }, text: "expired-should-not-run" },
    },
  );
  expect(expired.status).toBe(410);
  expect(await expired.json()).toEqual({ error: "cursor_expired" });
  expect(seenTexts).toHaveLength(countBeforeExpired);
  expect(conv().seq).toBe(seqBeforeExpired);

  // Close with wait=0 and invalid cursor does not close the conversation.
  const badClose = await x.post(
    `${BASE}/${id}/close?wait=0&cursor=evt_999_bogus`,
    { id: fresh() },
  );
  expect(badClose.status).toBe(400);
  expect(await badClose.json()).toEqual({ error: "invalid_cursor" });
  expect(conv().closed).toBe(false);

  // Starting a brand-new conversation with wait=0 and a cursor does not create it or run the agent.
  const convCountBefore = Object.keys(
    x.store.value.tenants.shared!.conversations!,
  ).length;
  const badStart = await x.post(`${BASE}?wait=0&cursor=evt_1_bogus`, {
    id: fresh(),
    message: { author: { type: "agent" }, text: "new-should-not-run" },
  });
  expect(badStart.status).toBe(400);
  expect(await badStart.json()).toEqual({ error: "invalid_cursor" });
  expect(seenTexts).toHaveLength(countBeforeExpired);
  expect(
    Object.keys(x.store.value.tenants.shared!.conversations!),
  ).toHaveLength(convCountBefore);
});
