/** Optional offline compatibility probe. Run from a trusted Loop checkout as
 * documented in docs/service-participants.md. Never loads a project or CLI. */
import assert from "node:assert/strict";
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
const permissions = {
  project: (project, user) => project === projectId && grants.has(user),
  room: () => false,
};
const binding = defineDoc({
  kind: "fixture.personal-origin",
  scope: "session",
  version: 1,
  initial: () => ({ conversationId: "" }),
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
function inbox(host, user, id, task, beforeCommit = () => {}) {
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
    async answer(expected, choice, signal) {
      await beforeCommit();
      // Validate inside the same mutation as Loop's status check and signal.
      // A read followed by the normal answer HTTP route would not suffice.
      const guarded = {
        commit: (apply, context) =>
          host.commit(async (tx) => {
            signal.throwIfAborted();
            const doc = await tx.doc(PendingQuestionsDoc);
            const item = view(doc);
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
        if (error === stale) return "stale";
        throw error;
      }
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
  await host.close(ctx);
  host = undefined;
  host = await open(db, false);
  host.resume();
  assert.equal((await parked(host)).taskId, row.taskId);
  // Discover through the authorized view, never by passing the fixture's
  // known question ID or task data into Poppy.
  const show = async (who = owner, hook) => {
    const client = new PrivateInbox(new ChannelSession().session);
    const [batch] = await client.pull([
      {
        binding: "loop:fixture",
        current: () => grants.has(who),
        async pending() {
          const snapshot = await host.snapshot(PendingQuestionsDoc, ctx);
          return projectQuestionView({ ...auth(who), snapshot })
            .filter((item) => item.status === "pending")
            .map((item) =>
              inbox(
                host,
                who,
                item.questionId,
                snapshot.byId[item.questionId].taskId,
                hook,
              ),
            );
        },
      },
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
      Object.assign((await tx.doc(PendingQuestionsDoc)).byId[id], patch);
    }, ctx);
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
  // Both channels must pass their final read before either commits.
  let arrivals = 0;
  const barrier = Promise.withResolvers();
  const meet = () => {
    if (++arrivals === 2) barrier.resolve();
    return barrier.promise;
  };
  const [a, b] = await Promise.all([show(owner, meet), show(owner, meet)]);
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
  assert.equal(await show(), undefined);
  process.stdout.write(
    JSON.stringify({
      provider: "faux",
      restarts: 2,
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
  await host?.close(ctx);
  await rm(dir, { recursive: true, force: true });
}
