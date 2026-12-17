// Local-only Voice regression test. Run build first; requires agent-browser.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import console from "node:console";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import process from "node:process";
import { setTimeout } from "node:timers/promises";
import { URL } from "node:url";
import { promisify } from "node:util";

const app = await readFile(new URL("../dist/client/app.js", import.meta.url));
const fixture = await readFile(
  new URL("./fixtures/voice-browser.html", import.meta.url),
);
const server = createServer((req, res) => {
  if (new URL(req.url, "http://localhost").pathname === "/app.js") {
    res.writeHead(200, { "content-type": "text/javascript" }).end(app);
  } else {
    res.writeHead(200, { "content-type": "text/html" }).end(fixture);
  }
});
await new Promise((ready) => server.listen(0, "127.0.0.1", ready));
const url = `http://127.0.0.1:${server.address().port}`;
const exec = promisify(execFile);
const browser = async (...args) => {
  const { stdout } = await exec(
    "agent-browser",
    ["--session", `voice-test-${process.pid}`, "--json", ...args],
    { timeout: 15_000 },
  );
  return JSON.parse(stdout).data;
};
const evaluate = async (script) => (await browser("eval", script)).result;
const snapshot = () => evaluate("fixture.snapshot()");
const click = (label) =>
  evaluate(`fixture.button(${JSON.stringify(label)}).click()`);
const wait = async (condition, label, attempts = 50) => {
  for (let i = 0; i < attempts; i++) {
    const data = await snapshot();
    if (data && condition(data)) return data;
    await setTimeout(30);
  }
  assert.fail(`${label}: ${JSON.stringify(await snapshot())}`);
};
const open = async (scenario, voice = true) => {
  await browser("open", `${url}/?case=${scenario}`);
  await wait(
    (s) =>
      s.streams.includes("conv1") &&
      s.buttons.includes("Start continuous conversation"),
    "Voice authenticated",
  );
  if (voice) {
    await click("Start continuous conversation");
    await wait((s) => s.buttons.includes("Pause voice"), "Realtime started");
  }
};

const scenarios = {
  async "settings-provider-keys"() {
    await open("settings-provider-keys", false);
    await click("Settings");
    await browser("fill", "#set-model-key", "fixture-openai-model");
    await browser("select", "#set-provider", "anthropic");
    const switchedKey = await evaluate(
      'document.querySelector("#set-model-key").value',
    );
    await browser("fill", "#set-realtime-key", "fixture-realtime");
    await browser("check", "#set-realtime-key-remember");
    await click("Save & apply");
    await evaluate(`(() => {
      const fetchFixture = window.fetch;
      window.settingsRequests = {};
      window.fetch = (path, options) => {
        if (path === "/api/realtime/session") {
          settingsRequests.realtime = new Headers(options.headers).get("x-openai-api-key");
        } else if (path.endsWith("/messages")) {
          settingsRequests.model = JSON.parse(options.body).model;
        }
        return fetchFixture(path, options);
      };
    })()`);
    await click("Start continuous conversation");
    await wait(
      (s) => s.buttons.includes("Pause voice"),
      "Mock Realtime started",
    );
    await evaluate('fixture.tool("read")');
    await wait((s) => s.messages.length === 1, "Mock Poppy turn received");
    const requests = await evaluate("settingsRequests");
    assert.deepEqual(
      requests.model,
      { provider: "demo" },
      "The former provider's key must not be sent with the Anthropic turn",
    );
    assert.equal(
      switchedKey,
      "",
      "Switching to Anthropic must not carry the OpenAI model key",
    );
    assert.equal(requests.realtime, "fixture-realtime");

    const field = (selector, property) =>
      evaluate(
        `document.querySelector(${JSON.stringify(selector)}).${property}`,
      );
    const remembered = () =>
      evaluate('JSON.parse(localStorage.getItem("poppy_voice_keys_v2"))');
    assert.deepEqual(await remembered(), { realtime: "fixture-realtime" });
    await click("Settings");
    await browser("fill", "#set-model-key", "fixture-anthropic");
    await browser("check", "#set-model-key-remember");
    await browser("select", "#set-provider", "openai-compatible");
    assert.equal(
      await field("#set-model-key", "value"),
      "fixture-openai-model",
    );
    assert.equal(await field("#set-model-key-remember", "checked"), false);
    await browser("select", "#set-provider", "demo");
    assert.equal(
      await evaluate('!!document.querySelector("#set-model-key")'),
      false,
    );
    await browser("select", "#set-provider", "anthropic");
    assert.equal(await field("#set-model-key", "value"), "fixture-anthropic");
    assert.equal(await field("#set-model-key-remember", "checked"), true);
    await click("Save & apply");
    assert.deepEqual(await remembered(), {
      realtime: "fixture-realtime",
      anthropic: "fixture-anthropic",
    });
    await evaluate('fixture.tool("read-anthropic")');
    await wait(
      (s) => s.messages.length === 2,
      "Mock Poppy turn with its own key received",
    );
    assert.deepEqual((await evaluate("settingsRequests")).model, {
      provider: "anthropic",
      apiKey: "fixture-anthropic",
    });

    await click("Settings");
    await browser("fill", "#set-model-key", "fixture-anthropic-replacement");
    assert.equal(await field("#set-model-key-remember", "checked"), false);
    await click("Save & apply");
    assert.deepEqual(await remembered(), { realtime: "fixture-realtime" });
  },
  async revision() {
    await open("revision");
    await evaluate('fixture.seed("declined")');
    await wait(
      (s) => s.body.includes("Previous decision"),
      "SSE predecessor received",
    );
    await evaluate(
      'fixture.tool("read", "ask_poppy_agent", {request:"Read"}, 2)',
    );
    const s = await wait(
      (s) => s.outputs.length === 2,
      "Both tool calls settled",
    );
    assert.deepEqual(s.messages, ["conv1"]);
    assert.equal(s.outputs[1].requires_tap, true);
    assert.match(s.body, /Terms for r2/);
  },
  async malformed() {
    await open("malformed");
    await click("New conversation");
    await wait(
      (s) => s.sequence === 2 && !s.buttons.includes("Cancel voice startup"),
      "Malformed creation response released the startup state",
    );
    await click("New conversation");
    await wait(
      (s) => s.sequence === 3 && s.body.includes("SampleSigned out"),
      "Can create a conversation after malformed startup",
    );
  },
  async "withdrawn-overlay"() {
    await open("withdrawn-overlay");
    await wait(
      (s) => s.body.includes("Initial state"),
      "Opening snapshot received",
    );
    await evaluate('fixture.tool("read")');
    await wait((s) => s.buttons.includes("Approve"), "Mutation gate displayed");
    await evaluate("fixture.observeSignOut()");
    const signedOut = await wait(
      (s) => s.body.includes("OtherSigned out"),
      "Other company signed out",
    );
    assert(signedOut.buttons.includes("Approve"));
    await evaluate("fixture.reconnectWithoutProposal()");
    const reconnected = await wait(
      (s) => s.body.includes("Other (reconnected)"),
      "SSE reconnected",
    );
    assert(!reconnected.buttons.includes("Approve"));
    assert.equal(reconnected.actionButtons, 0);
  },
  async "manual-receipt"() {
    await open("manual-receipt");
    await click("Receipts");
    await evaluate('fixture.observeReceipt("succeeded", 100)');
    const reported = await wait(
      (s) => s.body.includes("User-reported done"),
      "Manual receipt displayed",
    );
    assert.match(reported.body, /not company-confirmed/);
    await evaluate('fixture.tool("receipts", "get_inbox_and_receipts", {})');
    const result = await wait(
      (s) => s.outputs.length === 1,
      "Receipt tool returned",
    );
    assert.deepEqual(result.outputs[0].receipts[0].userSaid, {
      outcome: "done",
      at: 100,
    });
    assert.match(
      result.outputs[0].receipts[0].outcomeNote,
      /not company-confirmed/,
    );
    await evaluate('fixture.observeReceipt("refused", 200)');
    await wait(
      (s) => s.body.includes("No receipts yet"),
      "Contradicted receipt hidden",
    );
  },
  async queue() {
    await open("queue");
    await evaluate('fixture.tool("old")');
    await wait(
      (s) => s.messages.includes("conv1"),
      "First stream is in flight",
    );
    await click("New conversation");
    await wait(
      (s) =>
        s.oldAborted &&
        s.streams.includes("conv2") &&
        s.buttons.includes("Pause voice"),
      "Replacement restarted voice and aborted first stream",
    );
    await evaluate('fixture.tool("new")');
    const s = await wait(
      (s) => s.outputs.length === 1 && s.terminalCanceled === 1,
      "New turn returned before EOF",
    );
    assert.deepEqual(s.messages, ["conv1", "conv2"]);
    assert.equal(s.outputs[0].ok, true);
  },
  async "replace-interrupt"() {
    await open("replace-interrupt");
    await evaluate(
      'fixture.tool("try", "ask_poppy_agent", {request:"Read", company:"Sample"})',
    );
    await wait((s) => s.creating, "Tool replacement is in flight");
    await evaluate('fixture.speech("interrupt")');
    await evaluate("fixture.finishCreate()");
    await evaluate('fixture.tool("after")');
    const s = await wait(
      (s) => s.messages.includes("conv1"),
      "Original conversation remains usable",
    );
    assert.equal(s.creationAborted, true);
    assert.equal(s.streams.includes("conv2"), false);
  },
  async "replace-failure"() {
    await open("replace-failure");
    await evaluate(
      'fixture.tool("try", "ask_poppy_agent", {request:"Read", company:"Sample"})',
    );
    await wait((s) => s.creating, "Tool replacement is in flight");
    await evaluate("fixture.finishCreate()");
    const failed = await wait(
      (s) => s.outputs.length === 1,
      "Tool failure is reported",
    );
    assert.equal(failed.outputs[0].error, "Create failed");
    await evaluate('fixture.tool("after")');
    await wait(
      (s) => s.messages.includes("conv1"),
      "Failure preserved original conversation",
    );
  },
  async "replace-newer"() {
    await open("replace-newer");
    await evaluate(
      'fixture.tool("try", "ask_poppy_agent", {request:"Read", company:"Sample"})',
    );
    await wait((s) => s.creating, "Tool replacement is in flight");
    await click("New conversation");
    await wait(
      (s) => s.streams.includes("conv3") && s.buttons.includes("Pause voice"),
      "Explicit switch won",
    );
    await evaluate("fixture.finishCreate()");
    await evaluate('fixture.tool("after")');
    const s = await wait(
      (s) => s.messages.includes("conv3"),
      "The later switch remains active",
    );
    assert.equal(s.streams.includes("conv2"), false);
    assert.equal(s.creationAborted, true);
  },
  async former() {
    await open("former", false);
    await evaluate('fixture.seed("former")');
    const s = await wait(
      (s) => s.body.includes("What happened at Sample is unknown"),
      "Former uncertainty is still visible after reconnect",
    );
    assert.equal(s.actionButtons, 0);
    assert.deepEqual(s.mutations, []);
  },
  async other() {
    await open("other");
    await wait((s) => s.body.includes("Local transcript"), "Local snapshot");
    await evaluate("fixture.reconnectWithForeignState()");
    const s = await wait(
      (s) => s.streams.includes("conv1"),
      "Reconnected after foreign terminal snapshot",
      180,
    );
    assert(s.body.includes("Local transcript"));
    assert(!s.body.includes("Foreign transcript"));
    assert(s.buttons.includes("Pause voice"));
  },
  async "malformed-delta"() {
    await open("malformed-delta");
    await wait((s) => s.body.includes("Original transcript"), "Opening state");
    await evaluate("fixture.malformedDelta()");
    const s = await wait(
      (s) => s.body.includes("Recovered transcript"),
      "Reconnected with a fresh state after a malformed delta",
      180,
    );
    assert.equal(s.streamOpens, 2);
    assert(!s.body.includes("Must not display"));
    assert(s.buttons.includes("Pause voice"));
    assert.equal(s.microphoneStarts, 1);
  },
  async archived() {
    await open("archived");
    await wait((s) => s.body.includes("Previous thread"), "Pending inbox");
    await evaluate(
      "document.querySelector('.inbox-text').closest('button').click()",
    );
    const s = await wait(
      (s) =>
        s.body.includes("Archived transcript") &&
        !s.buttons.includes("Cancel voice startup"),
      "Archived snapshot shown without restarting voice",
    );
    assert.equal(s.stopped, 1);
    assert.equal(s.microphoneStarts, 1);
    assert(!s.buttons.includes("Pause voice"));
  },
  async gone() {
    await open("gone");
    await evaluate("fixture.removeConversation()");
    const s = await wait(
      (s) => s.body.includes("This conversation is no longer available."),
      "Missing thread announced",
      120,
    );
    assert(!s.buttons.includes("Pause voice"));
    assert(s.buttons.includes("Start continuous conversation"));
    assert.equal(s.stopped, 1);
    assert(s.saved);
  },
  async ended() {
    await open("ended");
    const hadLogin = (await snapshot()).buttons.includes("Sign in");
    assert.equal(hadLogin, true);
    await evaluate('fixture.seed("ended")');
    await evaluate(
      'fixture.tool("login", "open_company_signin", {company:"Sample"})',
    );
    const s = await wait(
      (s) => s.outputs.length === 1,
      "Ended sign-in tool settled",
    );
    assert.equal(s.outputs[0].ok, false);
    assert.equal(s.buttons.includes("Sign in"), false);
    assert.deepEqual(s.mutations, []);
  },
  async sdp() {
    await open("sdp", false);
    await click("Start continuous conversation");
    await wait(
      (s) => s.sdpStarted && s.buttons.includes("Cancel voice startup"),
      "Startup can be canceled during SDP",
    );
    await click("Cancel voice startup");
    await wait(
      (s) =>
        s.sdpAborted &&
        s.stopped === 1 &&
        s.buttons.includes("Start continuous conversation"),
      "Startup released track and UI",
    );
  },
  async logout() {
    await open("logout");
    await evaluate("fixture.holdRefreshLock()");
    await evaluate('fixture.expire(); fixture.tool("refresh")');
    assert.equal(
      await evaluate(
        'new Promise((resolve) => { const timer = setInterval(async () => { if ((await navigator.locks.query()).pending.some((lock) => lock.name === "poppy_voice_tokens_v2")) { clearInterval(timer); resolve(true); } }, 25); })',
      ),
      true,
    );
    await click("Sign out");
    await wait(
      (s) => !s.saved && s.buttons.includes("Sign in with Passkey"),
      "Logout cleared the binding before Web Lock release",
    );
    await evaluate("fixture.releaseLock()");
    assert.equal((await snapshot()).refreshes, 0);
  },
};
try {
  for (const [name, run] of Object.entries(scenarios)) {
    if (process.argv[2] && name !== process.argv[2]) continue;
    await run();
    assert.deepEqual((await snapshot()).errors, []);
    console.log(`PASS ${name}`);
  }
} finally {
  await browser("close").catch(() => {});
  server.close();
}
