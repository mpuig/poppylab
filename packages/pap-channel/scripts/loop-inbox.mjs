/** Optional offline compatibility probe. Run from a trusted Loop checkout as
 * documented in docs/service-participants.md. Never loads a project or CLI. */
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { openJournal } from "./reply-journal.mjs";
import { serviceInbox } from "../src/service-inbox.ts";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { ChannelSession } from "../src/lifecycle.ts";
import { PrivateInbox } from "../src/private-inbox.ts";

const loseAck = process.argv[2] === "--lose-ack";
assert.equal(process.argv.length, loseAck ? 3 : 2);
let commits = 0;
const parent = pathToFileURL(join(process.cwd(), "package.json")).href;
const load = (name) => import(import.meta.resolve(name, parent));
const { BACKGROUND_CONTEXT: ctx } = await load("@earendil-works/chord/context");
const { createModels } = await load("@earendil-works/pi-ai/models");
const { fauxAssistantMessage, fauxProvider, fauxToolCall } = await load(
  "@earendil-works/pi-ai/providers/faux",
);
const { Harness, createRegistry, defineDoc } = await load(
  "@earendil-works/pi-durable",
);
const { openNodeSqliteStorage } = await load(
  "@earendil-works/pi-durable/storage/sqlite/node",
);
const { createAskUserExtension, PendingQuestionsDoc, answerPendingQuestion } =
  await load("./src/extensions/ask-user.ts");
const { projectQuestionView } = await load("./src/runtime/question-view.ts");

// A synthetic host binds the owner to the actual durable root. Both users
// have project access: project membership must not expose personal questions.
const projectId = "fixture";
const owner = "alice";
const grants = new Set([owner, "bob"]);
let grantVersion = 1;
const permissions = {
  project: (project, user) => project === projectId && grants.has(user),
  room: () => false,
};
const binding = defineDoc({
  kind: "fixture.personal-origin",
  scope: "session",
  version: 1,
  initial: () => ({
    conversationId: "",
    revision: 1,
    expiresAt: Date.now() + 600000,
    receipt: null,
  }),
  checkpointWhen: () => true,
});
const personal = (ownerUserId) => ({ kind: "personal", ownerUserId });
const origin = async (tx, location) => {
  const bound = await tx.doc(binding);
  if (
    location.projectId === projectId &&
    bound.conversationId === location.conversationId
  )
    return { ...location, audience: personal(owner) };
};
const auth = (user) => ({
  projectId,
  origin,
  permissions,
  access: {
    projectId,
    verifiedUserId: user,
    delivery: { kind: "audience-bound", audience: personal(user) },
  },
});
const input = {
  type: "input",
  requestId: "request-1",
  content: "Check where to keep my checklist.",
};
const prompt = {
  question: "Where should I keep the checklist?",
  options: ["In the task", "In private notes"],
};
const provider = "poppy-offline";
const observed = [];
async function open(path, first) {
  const models = createModels();
  const faux = fauxProvider({ provider, models: [{ id: "fixture" }] });
  faux.setResponses([
    first
      ? fauxAssistantMessage([fauxToolCall("ask_user", prompt)], {
          stopReason: "toolUse",
        })
      : (context) => {
          observed.push(context.messages.at(-1));
          return fauxAssistantMessage("Reply received.");
        },
  ]);
  models.setProvider(faux.provider);
  const registry = createRegistry();
  registry.install(
    createAskUserExtension({
      projectId,
      verifiedUserId: () => owner,
      origin,
      permissions,
    }),
  );
  return Harness.open(
    await openNodeSqliteStorage(path),
    { models, registry },
    ctx,
  );
}

const stale = new Error("Stale delivery");
function inbox(host, user, id, task, beforeCommit) {
  const authorization = auth(user);
  const view = (snapshot) =>
    projectQuestionView({ ...authorization, snapshot }).find(
      (item) => item.questionId === id,
    );
  return {
    current: () => grants.has(user),
    async read(signal) {
      signal.throwIfAborted();
      const snapshot = await host.snapshot(PendingQuestionsDoc, ctx);
      const item = view(snapshot);
      if (item && task !== snapshot.byId[id].taskId) return;
      return item;
    },
    async answer(expected, choice, signal, reply) {
      const replay = Error("Already accepted");
      await beforeCommit();
      // Validate inside the same mutation as Loop's status check and signal.
      // A read followed by the normal answer HTTP route would not suffice.
      const guarded = {
        commit: (apply, context) =>
          host.commit(async (tx) => {
            signal.throwIfAborted();
            const doc = await tx.doc(PendingQuestionsDoc);
            const item = view(doc);
            const meta = await tx.doc(binding);
            if (
              !item ||
              !grants.has(user) ||
              meta.task !== doc.byId[id].taskId ||
              String(meta.revision) !== reply.revision ||
              meta.expiresAt <= Date.now()
            )
              throw stale;
            const receipt = JSON.stringify([
              user,
              id,
              reply.revision,
              reply.option,
              reply.attempt,
            ]);
            if (
              meta.receipt === receipt &&
              item.status === "answered" &&
              item.answer === choice
            )
              throw replay;
            if (
              !item ||
              doc.byId[id].taskId !== task ||
              item.status !== "pending" ||
              item.confirmation ||
              item.answer !== null ||
              item.answeredAtIso !== null ||
              !item.options.includes(choice) ||
              item.conversationId !== expected.conversationId ||
              item.questionId !== expected.questionId ||
              item.createdAtIso !== expected.createdAtIso ||
              item.question !== expected.question ||
              JSON.stringify(item.options) !== JSON.stringify(expected.options)
            )
              throw stale;
            const result = await apply(tx);
            meta.receipt = receipt;
            signal.throwIfAborted();
            return result;
          }, context),
      };
      try {
        const result = await answerPendingQuestion(
          guarded,
          id,
          choice,
          authorization,
        );
        assert.equal(result.status, "answered");
        commits++;
        if (loseAck) throw Error("Simulated lost acknowledgement after commit");
        return "accepted";
      } catch (error) {
        if (error === replay) return "accepted";
        if (error === stale) return "stale";
        throw error;
      }
    },
  };
}

// Fixture-only sidecar. Every controlled task edit advances the revision in
// the same transaction. This is not a guarantee of Loop's HTTP route.
function service(host, user, beforeCommit = () => {}) {
  const incarnation = grantVersion;
  const metadata = () => host.snapshot(binding, ctx);
  return {
    binding: "loop:fixture",
    generation: `${user}:fixture-${incarnation}`,
    current: () => incarnation === grantVersion && grants.has(user),
    async list(_, signal) {
      const revision = String((await metadata()).revision);
      const snapshot = await host.snapshot(PendingQuestionsDoc, ctx);
      signal.throwIfAborted();
      const items = projectQuestionView({ ...auth(user), snapshot });
      return {
        snapshot: revision,
        refs: items
          .filter((item) => item.status === "pending")
          .map((item) => ({ id: item.questionId, revision })),
      };
    },
    async read(ref, signal) {
      const meta = await metadata();
      if (String(meta.revision) !== ref.revision) return;
      const item = await inbox(
        host,
        user,
        ref.id,
        meta.task,
        beforeCommit,
      ).read(signal);
      if (!item || (await metadata()).revision !== meta.revision) return;
      return {
        kind: "clarification",
        revision: ref.revision,
        expiresAt: meta.expiresAt,
        optionIds: item.options.map((_, i) => `choice-${i}`),
        view: item,
      };
    },
    async commit(reply, signal) {
      const item = await this.read(reply, signal);
      if (!item) return "stale";
      const choice = item.view.options[item.optionIds.indexOf(reply.option)];
      if (!choice) return "stale";
      return inbox(
        host,
        user,
        reply.id,
        (await metadata()).task,
        beforeCommit,
      ).answer(item.view, choice, signal, reply);
    },
  };
}

async function parked(host) {
  for (let i = 0; i < 150; i++) {
    const snapshot = await host.snapshot(PendingQuestionsDoc, ctx);
    const row = Object.values(snapshot?.byId ?? {})[0];
    if (
      row?.status === "pending" &&
      (await host.getTask(row.taskId, ctx))?.state.status === "sleeping"
    )
      return row;
    await delay(20);
  }
  throw Error("No parked task");
}

const dir = await mkdtemp(join(tmpdir(), "poppy-loop-"));
const db = join(dir, "fixture.sqlite");
const key = randomBytes(32);
const store = join(dir, "replies.sqlite");
const secondPath = join(dir, "other.sqlite");
let journal = openJournal(store, key);
let other;
let host;
try {
  host = await open(db, true);
  const root = await host.root(ctx, {
    agent: { model: { provider, modelId: "fixture" } },
  });
  await host.commit(async (tx) => {
    (await tx.doc(binding)).conversationId = String(root.id);
  }, ctx);
  await root.submit(input, ctx);
  const row = await parked(host);
  const id = row.questionId;
  await host.commit(async (tx) => {
    (await tx.doc(binding)).task = row.taskId;
  }, ctx);
  await host.close(ctx);
  host = undefined;
  host = await open(db, false);
  host.resume();
  assert.equal((await parked(host)).taskId, row.taskId);
  // Discover through the authorized view, never by passing the fixture's
  // known question ID or task data into Poppy.
  const show = async (who = owner, hook, local = journal) => {
    const session = new ChannelSession().session;
    const client = new PrivateInbox(session);
    const [batch] = await client.pull([
      serviceInbox(session, service(host, who, hook), local),
    ]);
    assert.equal(batch.available, true);
    return batch.items[0];
  };
  assert.equal(await show("bob"), undefined);
  const revoked = await show(owner, () => grants.delete(owner));
  // The client lost its binding while answering; it cannot claim a known
  // outcome. Independently verify at the host that no signal was delivered.
  const revokedResult = await revoked.choose(0);
  assert.equal(revokedResult, "unknown");
  assert.equal((await parked(host)).taskId, row.taskId);
  grants.add(owner);
  const change = (patch) =>
    host.commit(async (tx) => {
      (await tx.doc(binding)).revision++;
      Object.assign((await tx.doc(PendingQuestionsDoc)).byId[id], patch);
    }, ctx);
  // Simulate a new grant; never inherit the old device's unresolved attempt.
  await change({});
  grantVersion++;
  // Each change lands AFTER the last channel read. Only the transaction
  // can catch an identical-looking card pointing at a different task.
  for (const patch of [
    { question: "Revised question" },
    { taskId: row.taskId + 1 },
    { policy: { ...row.policy, audience: { kind: "project" } } },
  ]) {
    const replaced = await show(owner, () => change(patch));
    assert.equal(await replaced.choose(0), "stale");
    if (patch.policy) assert.equal(await show(), undefined);
    await change({
      question: row.question,
      taskId: row.taskId,
      policy: row.policy,
    });
    assert.equal((await parked(host)).taskId, row.taskId);
  }
  const aba = await show(owner, async () => {
    await change({ question: "Temporary" });
    await change({ question: row.question });
  });
  assert.equal(await aba.choose(0), "stale");
  // Advance the host expiry after the last read, without relying on a
  // client clock or the timer used to bound the network wait.
  const expiring = await show(owner, () =>
    host.commit(async (tx) => {
      (await tx.doc(binding)).expiresAt = 0;
    }, ctx),
  );
  assert.equal(await expiring.choose(0), "stale");
  await host.commit(async (tx) => {
    const meta = await tx.doc(binding);
    meta.expiresAt = Date.now() + 600000;
    meta.revision++;
  }, ctx);
  assert.equal(commits, 0);
  // Both channels must pass their final read before either commits.
  let arrivals = 0;
  const barrier = Promise.withResolvers();
  const meet = () => {
    if (++arrivals === 2) barrier.resolve();
    return barrier.promise;
  };
  other = openJournal(secondPath, key);
  const [a, b] = await Promise.all([
    show(owner, meet),
    show(owner, meet, other),
  ]);
  assert.deepEqual(a.card.options, prompt.options);
  const results = await Promise.all([a.choose(0), b.choose(1)]);
  assert.equal(arrivals, 2);
  const response = loseAck ? "unknown" : "accepted";
  assert.deepEqual([...results].sort(), [response, "stale"].sort());
  const winner = results.indexOf(response);
  const choice = prompt.options[winner];
  const card = [a, b][winner];
  if (loseAck) {
    assert.equal(await card.readback(), "matching");
    assert.equal(await card.choose(winner), "stale");
  }
  assert.equal(commits, 1);
  const resumed = await host.root(ctx);
  const submission = await resumed.submit(input, ctx);
  assert.equal((await submission.wait(ctx)).status, "done");
  assert.equal(observed.length, 1);
  const signal = JSON.parse(observed[0].content[0].text);
  assert.deepEqual(signal, {
    questionId: id,
    answer: choice,
    answeredBy: owner,
  });
  await host.close(ctx);
  host = undefined;
  host = await open(db, false);
  const saved = (await host.snapshot(PendingQuestionsDoc, ctx)).byId[id];
  assert.equal(saved.taskId, row.taskId);
  assert.equal(saved.status, "answered");
  assert.equal(saved.answer, choice);
  assert.equal(saved.answeredBy, owner);
  journal.close();
  other.close();
  other = undefined;
  journal = openJournal(winner === 0 ? store : secondPath, key);
  const recover = (who) =>
    serviceInbox(
      new ChannelSession().session,
      service(host, who),
      journal,
    ).recover();
  assert.deepEqual(await recover("bob"), []);
  const recovered = await recover(owner);
  assert.deepEqual(
    recovered.map((r) => r.evidence),
    loseAck ? ["matching"] : [],
  );
  assert.deepEqual(await recover(owner), []);
  assert.equal(commits, 1);
  assert.equal(await show(), undefined);
  process.stdout.write(
    JSON.stringify({
      provider: "faux",
      restarts: 2,
      journalReopened: true,
      restartReadback: recovered[0]?.evidence ?? null,
      aba: "stale",
      expired: "stale",
      otherRecipientVisible: false,
      revoked: revokedResult,
      changed: "stale",
      competingReplies: arrivals,
      commits,
      response,
      readback: loseAck ? "matching" : null,
      resumed: observed.length,
      pendingAfterRestart: 0,
    }) + "\n",
  );
} finally {
  journal.close();
  other?.close();
  await host?.close(ctx);
  await rm(dir, { recursive: true, force: true });
}
