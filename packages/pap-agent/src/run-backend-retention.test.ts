import { afterEach, expect, it, vi } from "vitest";
import {
  configureBackend,
  createRun,
  memoryBackend,
  nodeBackend,
  readConversation,
  releaseRun,
  snapshotRows,
} from "./runs";

const visitor = "visitor";
const company = "https://bank.example";
const activeMs = 30 * 60_000;
const keepMs = 7 * 86_400_000;

const snapshot = (value: ReturnType<typeof snapshotRows> = []) => ({
  value: structuredClone(value),
  save() {},
});

afterEach(() => {
  vi.useRealTimers();
  configureBackend(memoryBackend());
});

it.each(["live archive", "restart", "unrelated write then restart"])(
  "keeps only the read-only evidence through expiry and %s, until the original deadline",
  async (path) => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const started = Date.now();
    const file = snapshot();
    const live = nodeBackend(file);
    configureBackend(live);
    const held = await createRun(visitor, company);
    const connection = held.run.connections[0]!;
    const approval = { reference: "apr_uncertain", approved_at: started };
    Object.assign(connection, {
      accountToken: "refresh-token",
      token: "access-token",
      sessionId: "session-id",
      auth: {
        state: "oauth-state",
        expires: started + activeMs,
        verifier: "oauth-verifier",
      },
      operations: {
        order: {
          state: "uncertain",
          operation_id: "order",
          revision: "r1",
          approval,
          expires_at: new Date(started + 60_000).toISOString(),
          request: { url: `${company}/order`, body: { item: "private" } },
        },
      },
    });
    expect(await releaseRun(visitor, held)).toBe(true);
    const key = `run:${held.id}`;
    const active = await nodeBackend(snapshot(file.value)).get(visitor, key);
    expect(active?.value).toMatchObject({
      busy: false,
      connections: [{ accountToken: "refresh-token", auth: undefined }],
    });

    vi.setSystemTime(started + activeMs);
    if (path === "live archive")
      expect((await readConversation(visitor, held.id))?.archived).toBe(true);
    if (path === "unrelated write then restart") {
      await live.put("another-visitor", "demo", { epoch: "next" }, null);
      const persisted = file.value.find(
        ([who, name]) => who === visitor && name === key,
      )?.[2];
      expect(persisted).toMatchObject({ archived: true });
      expect(JSON.stringify(persisted)).not.toMatch(
        /refresh-token|access-token|session-id|oauth-verifier|private/,
      );
      expect((await live.get(visitor, key))?.value).not.toHaveProperty(
        "archived",
      );
    }

    vi.setSystemTime(started + keepMs - 1);
    const restarted = nodeBackend(snapshot(file.value));
    configureBackend(restarted);
    const result = await readConversation(visitor, held.id);
    expect(result).toMatchObject({
      archived: true,
      busy: false,
      created: started,
      keepUntil: started + keepMs,
      connections: [
        {
          url: company,
          user: "",
          operations: { order: { state: "uncertain", approval } },
        },
      ],
    });
    expect(result?.connections[0]).not.toHaveProperty("accountToken");
    expect(result?.connections[0]).not.toHaveProperty("token");
    expect(result?.connections[0]).not.toHaveProperty("sessionId");
    expect(result?.connections[0]?.operations?.order).not.toHaveProperty(
      "request",
    );
    expect(result?.connections[0]?.auth).toBeUndefined();

    vi.setSystemTime(started + keepMs);
    expect(await readConversation(visitor, held.id)).toBeUndefined();
    expect(
      await nodeBackend(snapshot(file.value)).get(visitor, key),
    ).toBeUndefined();
    await restarted.put(
      "another-visitor",
      "demo",
      { epoch: "new" },
      (await restarted.get("another-visitor", "demo"))?.version ?? null,
    );
    expect(snapshotRows(restarted.data)).not.toContainEqual([
      visitor,
      key,
      expect.anything(),
    ]);
  },
);

it.each(["incoming", "outgoing"])(
  "applies normal retention to a stranded %s payload",
  async (handoff) => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const now = Date.now();
    const file = snapshot();
    const live = nodeBackend(file);
    configureBackend(live);
    const held = await createRun(visitor, company);
    held.run.title = "Private title";
    held.run.connections[0]!.accountToken = "secret-token";
    const key = `run:${held.id}`;
    const current = (await live.get(visitor, key))!;
    await live.put(
      visitor,
      key,
      {
        handoff,
        peer: "other",
        run: held.run,
        place: {
          id: held.id,
          ticket: "ticket",
          until: now + 60000,
          active: true,
        },
      },
      current.version,
    );
    expect(JSON.stringify(file.value)).toContain("secret-token");
    vi.setSystemTime(now + activeMs + 1);
    const restored = nodeBackend(snapshot(file.value));
    for (const rows of [snapshotRows(live.data), snapshotRows(restored.data)]) {
      expect(JSON.stringify(rows)).not.toContain("secret-token");
      expect(JSON.stringify(rows)).toContain("Private title");
    }
    vi.setSystemTime(now + keepMs + activeMs + 1);
    expect(
      await nodeBackend(snapshot(file.value)).get(visitor, key),
    ).toBeUndefined();
    expect(JSON.stringify(snapshotRows(live.data))).not.toContain(
      "Private title",
    );
  },
);

it("drops empty expired conversations, but preserves words through a restart", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const file = snapshot();
  configureBackend(nodeBackend(file));
  const empty = await createRun(visitor);
  expect(await releaseRun(visitor, empty)).toBe(true);
  const withWords = await createRun(visitor);
  withWords.run.title = "A conversation to keep";
  expect(await releaseRun(visitor, withWords)).toBe(true);

  vi.advanceTimersByTime(activeMs);
  const restarted = nodeBackend(snapshot(file.value));
  configureBackend(restarted);
  expect(await restarted.get(visitor, `run:${empty.id}`)).toBeUndefined();
  expect(await readConversation(visitor, withWords.id)).toMatchObject({
    archived: true,
    title: "A conversation to keep",
  });
});
