import type { BrowserContext, Page } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { LANTERN_CONVERSATION_LOG } from "./fake-model.ts";
import { expect, test } from "./fixtures.ts";
import { COMPANIES, LOGS, PLAYGROUND } from "./servers.ts";

async function discoverCompany(page: Page, company: string, id?: string) {
  const connected = await page.request.post("/api/discover", {
    headers: {
      Origin: PLAYGROUND,
      ...(id ? { "X-Poppy-Conversation": id } : {}),
    },
    data: { url: company },
  });
  expect(connected.status()).toBe(200);
  const returned = connected.headers()["x-poppy-conversation"]!;
  expect(returned).toBeTruthy();
  if (id) expect(returned).toBe(id);
  return { Origin: PLAYGROUND, "X-Poppy-Conversation": returned };
}

async function signInCompany(
  page: Page,
  context: BrowserContext,
  named: Awaited<ReturnType<typeof discoverCompany>>,
  company: string,
  access: "read" | "write",
) {
  const grant = await page.request.post("/api/account", {
    headers: named,
    data: { company, action: "signin", access },
  });
  expect(grant.status()).toBe(200);
  const login = await context.newPage();
  const { url } = await grant.json();
  expect(new URL(url).origin).toBe(company);
  await login.goto(url);
  await login.locator("#account-elena").check();
  await login.getByRole("button", { name: "Allow", exact: true }).click();
  await login.waitForURL(
    (url) =>
      url.origin === PLAYGROUND && url.pathname === "/playground/sign-in/done",
  );
  await login.close();
  await page.goto(`/playground/${named["X-Poppy-Conversation"]}`);
}

const nativeSelector = (page: Page, company: string) =>
  page
    .locator("select")
    .filter({ has: page.locator(`option[value="${company}"]`) });

async function selectSignedInCompany(
  page: Page,
  context: BrowserContext,
  company: string,
  access: "read" | "write",
) {
  const named = await discoverCompany(page, company);
  await signInCompany(page, context, named, company, access);
  const selector = nativeSelector(page, company);
  await expect(selector).toHaveValue("context");
  if (access === "write") {
    await selector.selectOption(company);
    await expect(selector).toHaveValue(company);
  }
  return named;
}

for (const { app, message, answer, tool, output } of [
  {
    app: "juniper",
    message: "Check my profile email.",
    answer: "Your Juniper profile email is elena@example.invalid.",
    tool: "my_profile",
    output: { profile: { email: "elena@example.invalid" } },
  },
  {
    app: "lantern",
    message: "Check the first dish in my scheduled order.",
    answer: "Your first Lantern dish is Shoyu ramen.",
    tool: "my_orders",
    output: { orders: [{ id: "ord_LNB1001" }] },
  },
  {
    app: "harborline",
    message: "Check the name of my checking account.",
    answer: "Your Harborline checking account is Operating checking.",
    tool: "accounts",
    output: {
      accounts: expect.arrayContaining([
        expect.objectContaining({
          type: "checking",
          name: "Operating checking",
        }),
      ]),
    },
  },
  {
    app: "northwind",
    message: "Check my meal preference on booking NW7K2P.",
    answer: "Your Northwind meal preference is vegetarian.",
    tool: "booking_details",
    output: {
      booking_reference: "NW7K2P",
      itinerary: expect.arrayContaining([
        expect.objectContaining({ seat: "18A" }),
      ]),
    },
  },
] as const) {
  test(`contextual Native read at ${app}'s configured local origin`, async ({
    page,
    context,
  }) => {
    const company = COMPANIES[app];
    await selectSignedInCompany(page, context, company, "read");
    const input = page.locator("#task");
    const selected = page.waitForResponse(
      (response) =>
        response.url() === `${PLAYGROUND}/api/chat?action=context` &&
        response.request().method() === "POST",
    );
    await input.fill(message);
    await input.press("Enter");
    const response = await selected;
    expect(response.request().postDataJSON()).toMatchObject({
      company,
      message,
      noDecisions: true,
    });
    expect(response.status()).toBe(200);
    await expect(page.getByText(answer, { exact: true })).toBeVisible();
    const data = page.locator("details.company-data");
    await data.locator("summary").click();
    const payload = data.locator("pre");
    await expect(payload).toBeVisible();
    expect(JSON.parse(await payload.innerText())).toMatchObject([
      { tool, output },
    ]);
    await expect(page.locator("details.operation-review")).toHaveCount(0);
  });
}

test("an unconnected conversation keeps local capabilities after reload", async ({
  page,
}) => {
  await page.goto("/playground");
  await expect(page.getByText("OpenAI compatible").first()).toBeVisible();
  const input = page.locator("#task");
  await input.fill("Calculate 19 + 23.");
  await input.press("Enter");
  await expect(page.getByText("The sum is 42.", { exact: true })).toBeVisible();
  await page.waitForURL(/\/playground\/[^/]+$/);
  const url = page.url();
  await page.reload();
  await expect(page.getByText("The sum is 42.", { exact: true })).toBeVisible();
  await input.fill("Where could I order noodles?");
  await input.press("Enter");
  await expect(
    page
      .locator(".message-choices button")
      .filter({ hasText: "Lantern Noodle Bar" }),
  ).toBeVisible();
  await expect(page).toHaveURL(url);
});

test.describe("fresh unaddressed service offer", () => {
  test.use({ locale: "en-US" });

  test("connects without replaying, then reads only after explicit sign-in and a new message", async ({
    page,
  }) => {
    const company = COMPANIES.lantern;
    const chatPosts: { url: string; body: unknown }[] = [];
    page.on("request", (request) => {
      const url = new URL(request.url());
      if (
        request.method() === "POST" &&
        url.origin === PLAYGROUND &&
        url.pathname === "/api/chat"
      ) {
        chatPosts.push({ url: request.url(), body: request.postDataJSON() });
      }
    });

    await page.goto("/playground");
    await expect(page.getByText("OpenAI compatible").first()).toBeVisible();
    const input = page.locator("#task");
    const message = "Where could I order noodles?";
    await input.fill(message);
    await input.press("Enter");
    const offer = page
      .locator(".message-choices button")
      .filter({ hasText: "Lantern Noodle Bar" });
    await expect(offer).toBeVisible();
    await expect(page.getByText(/FORGED/)).toHaveCount(0);
    await page.waitForURL(/\/playground\/[^/]+$/);
    const url = page.url();
    const id = new URL(url).pathname.split("/").at(-1);
    const account = async () => {
      const response = await page.request.get(
        `/api/account?conversation=${id}`,
      );
      expect(response.ok()).toBe(true);
      return response.json();
    };
    expect(await account()).toMatchObject({
      conversation: id,
      connections: [],
    });
    await page.reload();
    await expect(offer).toBeVisible();
    await offer.click();
    await expect.poll(account).toMatchObject({
      conversation: id,
      connections: [{ origin: company, signedIn: false, authPending: false }],
    });
    await expect(page).toHaveURL(url);
    const transcript = page.locator(".messages");
    const original = transcript.getByText(message, { exact: true });
    const data = page.locator("details.company-data");
    await expect(original).toHaveCount(1);
    await expect(data).toHaveCount(0);

    const lantern = page.locator(".companies-bar").getByRole("button", {
      name: /^Lantern Noodle Bar/,
    });
    await lantern.click();
    const signIn = page
      .getByRole("region", { name: "Lantern Noodle Bar" })
      .getByRole("button", {
        name: "Sign in to Lantern Noodle Bar · read only",
        exact: true,
      });
    const opened = page.waitForEvent("popup");
    await signIn.click();
    const grant = await opened;
    await grant.waitForURL((url) => url.origin === company);
    await grant.locator("#account-elena").check();
    await expect(
      grant.getByText("Your scheduled orders", { exact: true }),
    ).toBeVisible();
    await expect(
      grant.getByText("None. This permission is read only.", { exact: true }),
    ).toBeVisible();
    await grant.getByRole("button", { name: "Allow", exact: true }).click();
    await expect(grant).toHaveURL(`${PLAYGROUND}/playground/sign-in/done`);
    await grant.close();

    const selector = nativeSelector(page, company);
    await expect(lantern).toHaveText(/Signed in · read only/);
    await expect(selector).toHaveValue("context");
    await expect(page).toHaveURL(url);
    await expect(original).toHaveCount(1);
    await expect(data).toHaveCount(0);
    // Accepting the offer is a choice POST, not a replay of the message.
    const offerPosts = [
      { url: `${PLAYGROUND}/api/chat`, body: { message } },
      {
        url: `${PLAYGROUND}/api/chat`,
        body: { answer: { connect: company, offerId: expect.any(String) } },
      },
    ];
    expect(chatPosts).toMatchObject(offerPosts);
    expect(chatPosts[1]?.body).not.toHaveProperty("message");

    const dishQuestion = "Check the first dish in my scheduled order.";
    const pending = page.waitForResponse((response) => {
      const url = new URL(response.url());
      return (
        url.origin === PLAYGROUND &&
        url.pathname === "/api/chat" &&
        response.request().method() === "POST"
      );
    });
    await input.fill(dishQuestion);
    await input.press("Enter");
    const response = await pending;
    expect(response.url()).toBe(`${PLAYGROUND}/api/chat?action=context`);
    expect(response.request().headers()["x-poppy-conversation"]).toBe(id);
    expect(response.request().postDataJSON()).toMatchObject({
      company,
      message: dishQuestion,
      noDecisions: true,
    });
    expect(response.status()).toBe(200);

    const answer = transcript.getByText(
      "Your first Lantern dish is Shoyu ramen.",
      { exact: true },
    );
    async function expectPrivateRead() {
      await expect(page).toHaveURL(url);
      await expect(original).toHaveCount(1);
      await expect(
        transcript.getByText(dishQuestion, { exact: true }),
      ).toHaveCount(1);
      await expect(answer).toBeVisible();
      await expect(data).toHaveCount(1);
      await data.locator("summary").press("Enter");
      const payload = data.locator("pre");
      await expect(payload).toBeVisible();
      const reads = JSON.parse(await payload.innerText());
      expect(reads).toMatchObject([
        {
          tool: "my_orders",
          output: {
            orders: [
              {
                id: "ord_LNB1001",
                recipient: "Elena Maren",
              },
            ],
          },
        },
      ]);
      expect(reads[0].output.orders[0].items[0]).toMatchObject({
        name: "Shoyu ramen",
      });
      await expect(page.locator("details.operation-review")).toHaveCount(0);
      expect(chatPosts).toMatchObject([
        ...offerPosts,
        {
          url: `${PLAYGROUND}/api/chat?action=context`,
          body: { message: dishQuestion },
        },
      ]);
    }
    await expectPrivateRead();
    await page.reload();
    await expect(lantern).toHaveText(/Signed in · read only/);
    await expect(selector).toHaveValue("context");
    await expectPrivateRead();
  });
});

// A separate worker keeps these turns out of the other Native scenarios'
// shared development chat capacity window, without changing the runtime cap.
const signedOutTest = test.extend({
  servers: async ({ servers }, use) => use(servers),
});

signedOutTest(
  "reports an empty panel without suggesting a directory entry",
  async ({ page }) => {
    await page.goto("/playground");
    await expect(page.getByText("OpenAI compatible").first()).toBeVisible();
    const input = page.locator("#task");
    await input.fill("Which services are connected?");
    await input.press("Enter");
    await page.waitForURL(/\/playground\/[^/]+$/);
    const answer = page
      .getByRole("log")
      .getByText("No services are connected.", { exact: true });
    await expect(answer).toBeVisible();
    await page.reload();
    await expect(answer).toBeVisible();
    await expect(page.locator(".message-choices button")).toHaveCount(0);
    const id = new URL(page.url()).pathname.split("/").at(-1);
    const account = await page.request.get(`/api/account?conversation=${id}`);
    expect(await account.json()).toMatchObject({
      conversation: id,
      connections: [],
    });
  },
);

signedOutTest.describe("ordinary chat with signed-out Lantern", () => {
  signedOutTest.use({ locale: "en-US" });

  signedOutTest(
    "reads a note and recall before answering locally",
    async ({ page }) => {
      await page.goto("/playground");
      await expect(page.getByText("OpenAI compatible").first()).toBeVisible();
      await page.getByRole("button", { name: "Use another address" }).click();
      await page.getByLabel("Company address").fill(COMPANIES.lantern);
      await page.getByRole("button", { name: "Connect", exact: true }).click();
      await page.waitForURL(/\/playground\/[^/]+$/);
      const url = page.url();
      const id = new URL(url).pathname.split("/").at(-1);
      const lantern = page.locator(".companies-bar").getByRole("button", {
        name: /^Lantern Noodle Bar/,
      });
      const signIn = page
        .getByRole("region", { name: "Lantern Noodle Bar" })
        .getByRole("button", {
          name: "Sign in to Lantern Noodle Bar · read only",
          exact: true,
        });
      async function expectSignInAvailable() {
        if (!(await signIn.isVisible())) await lantern.click();
        await expect(signIn).toBeVisible();
        await expect(signIn).toBeEnabled();
      }
      await expectSignInAvailable();

      const transcript = page.getByRole("log");
      for (const { message, answer } of [
        {
          message: "My favorite color is periwinkle.",
          answer: "I’ll keep that in mind.",
        },
        {
          message: "What favorite color did I mention earlier?",
          answer: "Your favorite color is periwinkle.",
        },
      ]) {
        const pending = page.waitForResponse((response) => {
          const target = new URL(response.url());
          const request = response.request();
          return (
            target.origin === PLAYGROUND &&
            target.pathname === "/api/chat" &&
            request.method() === "POST" &&
            request.postDataJSON()?.message === message
          );
        });
        await page.locator("#task").fill(message);
        await page
          .getByRole("button", { name: "Send message", exact: true })
          .click();
        const response = await pending;
        expect(response.url()).toBe(`${PLAYGROUND}/api/chat?action=context`);
        expect(response.request().headers()["x-poppy-conversation"]).toBe(id);
        expect(response.request().postDataJSON()).toMatchObject({
          company: COMPANIES.lantern,
          message,
          noDecisions: true,
        });
        expect(response.ok()).toBe(true);
        const body = await response.text();

        // Contextual signed-out Native answers directly without a separate reader call.
        const log = await readFile(join(LOGS, "model.log"), "utf8");
        const calls = log
          .split("\n")
          .filter((line) => line.startsWith(LANTERN_CONVERSATION_LOG))
          .map((line) =>
            JSON.parse(line.slice(LANTERN_CONVERSATION_LOG.length)),
          )
          .filter((call) => call.message === message);
        expect(calls).toEqual([
          { message, phase: "answer", tools: expect.any(Array) },
        ]);

        const turn = /^event: answer\ndata: (.+)$/m.exec(body);
        const result = turn ? JSON.parse(turn[1]!).body : JSON.parse(body);
        expect(result).toMatchObject({
          mode: "own",
          company: [],
          text: answer,
        });
        expect(result).not.toHaveProperty("from");
        await expect(
          transcript.getByText(answer, { exact: true }),
        ).toBeVisible();
        await expect(page).toHaveURL(url);
      }
      await expectSignInAvailable();
    },
  );
});

signedOutTest(
  "reads public Fernwick plans through contextual signed-out Native without a separate reader",
  async ({ page }) => {
    const named = await discoverCompany(page, COMPANIES.fernwick);
    const id = named["X-Poppy-Conversation"];
    await page.goto(`/playground/${id}`);
    await expect(page.locator(".companies-bar")).toContainText(
      "Fernwick Power & Light",
    );
    const log = () => readFile(join(LOGS, "model.log"), "utf8");
    const start = (await log()).length;
    await page
      .locator("#task")
      .fill("¿Qué tarifas tiene Fernwick Power & Light?");
    const pending = page.waitForResponse(
      (response) =>
        response.url() === `${PLAYGROUND}/api/chat?action=context` &&
        response.request().method() === "POST",
    );
    await page
      .getByRole("button", { name: "Send message", exact: true })
      .click();
    const response = await pending;
    expect(response.status()).toBe(200);
    expect(response.request().headers()["x-poppy-conversation"]).toBe(id);
    expect(response.request().postDataJSON()).toMatchObject({
      company: COMPANIES.fernwick,
      message: "¿Qué tarifas tiene Fernwick Power & Light?",
      noDecisions: true,
    });
    await expect(page.getByRole("log")).toContainText(
      "Fernwick Power & Light tiene dos tarifas",
    );
    const requests = (await log()).slice(start).trim().split("\n");
    expect(requests).toHaveLength(3);
    expect(requests.join("\n")).not.toContain("sole_target");
    expect(requests[0]).toContain('"call":"list_reads"');
    expect(requests[1]).toContain('"call":"call_read"');
  },
);

// Give the signed-in memory regression its own development chat window.
const forgetMemoryTest = test.extend({
  servers: async ({ servers }, use) => use(servers),
});

forgetMemoryTest.describe("signed-in agent memory", () => {
  forgetMemoryTest.use({ locale: "en-US" });

  forgetMemoryTest(
    "forgets agent memory without replaying or erasing the signed-in transcript",
    async ({ page, context }) => {
      const company = COMPANIES.lantern;
      const named = await selectSignedInCompany(page, context, company, "read");
      const lantern = page.locator(".companies-bar").getByRole("button", {
        name: /^Lantern Noodle Bar/,
      });
      await expect(lantern).toHaveText(/Signed in · read only/);
      const url = page.url();
      const transcript = page.getByRole("log");
      const task = page.locator("#task");
      const chatPosts: string[] = [];
      page.on("request", (request) => {
        const target = new URL(request.url());
        if (
          request.method() === "POST" &&
          target.origin === PLAYGROUND &&
          target.pathname === "/api/chat"
        )
          chatPosts.push(target.searchParams.get("action") ?? "ordinary");
      });

      const contextUrl = `${PLAYGROUND}/api/chat?action=context`;
      async function sendContext(message: string, answer: string) {
        const pending = page.waitForResponse(
          (response) =>
            response.url() === contextUrl &&
            response.request().method() === "POST",
        );
        await task.fill(message);
        await task.press("Enter");
        const response = await pending;
        expect(response.request().postDataJSON()).toMatchObject({
          company,
          message,
          noDecisions: true,
        });
        expect(response.ok()).toBe(true);
        await expect(
          transcript.getByText(answer, { exact: true }),
        ).toBeVisible();
      }

      const original = [
        ["My notebook code is mint fern.", "Notebook code noted."],
        [
          "What notebook code did I give you?",
          "Your notebook code is mint fern.",
        ],
      ] as const;
      for (const [message, answer] of original)
        await sendContext(message, answer);
      const modelLog = () => readFile(join(LOGS, "model.log"), "utf8");
      await expect.poll(modelLog).toContain("Your notebook code is mint fern.");
      const modelBefore = await modelLog();
      const forget = page.locator(".native-controls").getByRole("button", {
        name: "Forget agent memory",
        exact: true,
      });
      await expect(forget).toBeVisible();
      const forgetUrl = `${PLAYGROUND}/api/chat?action=forget`;
      async function forgetResponse(field: "prepare" | "confirm") {
        const response = await page.waitForResponse((response) => {
          const request = response.request();
          return (
            response.url() === forgetUrl &&
            request.method() === "POST" &&
            Object.hasOwn(request.postDataJSON(), field)
          );
        });
        const headers = await response.request().allHeaders();
        expect(headers["x-poppy-conversation"]).toBe(
          named["X-Poppy-Conversation"],
        );
        expect(headers).not.toHaveProperty("authorization");
        expect(headers).not.toHaveProperty("x-poppy-review");
        expect(headers).not.toHaveProperty("x-poppy-disclosure");
        expect(response.ok()).toBe(true);
        return response;
      }
      async function decide(accept: boolean) {
        const prepare = forgetResponse("prepare");
        const dialog = page.waitForEvent("dialog").then(async (dialog) => {
          if (accept) await dialog.accept();
          else await dialog.dismiss();
          expect(dialog.type()).toBe("confirm");
        });
        const [response] = await Promise.all([prepare, forget.click(), dialog]);
        expect(response.request().postDataJSON()).toEqual({ prepare: true });
        const body = await response.json();
        expect(body).toMatchObject({
          challenge: expect.any(String),
          turns: expect.any(Number),
        });
        expect(body.challenge).not.toBe("");
        expect(body.turns).toBeGreaterThan(0);
        return body as { challenge: string; turns: number };
      }

      const canceled = await decide(false);
      await expect(forget).toBeEnabled();
      expect(chatPosts).toEqual(["context", "context", "forget"]);
      expect(await modelLog()).toBe(modelBefore);

      const [confirmed, accepted] = await Promise.all([
        forgetResponse("confirm"),
        decide(true),
      ]);
      expect(accepted.turns).toBe(canceled.turns);
      expect(confirmed.request().postDataJSON()).toEqual({
        confirm: accepted.challenge,
      });
      expect(await confirmed.json()).toEqual({ forgotten: true });

      await page.reload();
      await expect(page).toHaveURL(url);
      await expect(lantern).toHaveText(/Signed in · read only/);
      await expect(nativeSelector(page, company)).toHaveValue("context");
      for (const line of original.flat()) {
        const entry = transcript.getByText(line, { exact: true });
        await expect(entry).toBeVisible();
        await expect(entry).toHaveCount(1);
      }
      expect(chatPosts).toEqual([
        "context",
        "context",
        "forget",
        "forget",
        "forget",
      ]);
      expect(await modelLog()).toBe(modelBefore);

      await sendContext(
        "Can you still recall my notebook code?",
        "I have no notebook code.",
      );
      expect(chatPosts).toEqual([
        "context",
        "context",
        "forget",
        "forget",
        "forget",
        "context",
      ]);
    },
  );
});

test.describe("first-turn startup discovery rejects competing tools", () => {
  test.use({ locale: "en-US" });

  for (const { scenario, message } of [
    {
      scenario: "mixing a calculation with a startup suggestion",
      message: "Calculate 19 + 23 and find a noodle shop.",
    },
    {
      scenario: "attempting two different startup suggestions",
      message: "Find a noodle shop and a power company.",
    },
  ]) {
    test(`${scenario} does not offer or connect a service`, async ({
      page,
    }) => {
      await page.goto("/playground");
      await expect(page.getByText("OpenAI compatible").first()).toBeVisible();
      const chat = page.waitForResponse(
        (r) =>
          r.url() === `${PLAYGROUND}/api/chat` &&
          r.request().method() === "POST",
      );
      const input = page.locator("#task");
      await input.fill(message);
      await input.press("Enter");

      const reply = await chat;
      expect(reply.ok()).toBe(true);
      // Also rule out prose sent in an intermediate chunk and then overwritten.
      expect(await reply.text()).not.toContain("FORGED");
      const transcript = page.getByRole("log");
      await expect(
        transcript.getByText(
          "No service suggested. I haven’t contacted any company.",
          { exact: true },
        ),
      ).toBeVisible();
      // The same safe reply can follow a provider failure. Verify the script
      // reached its fabricated final answer after both tool attempts.
      await expect
        .poll(() => readFile(join(LOGS, "model.log"), "utf8"))
        .toContain(
          `${JSON.stringify(message)} -> {"text":"FORGED startup connection succeeded."}`,
        );
      await expect(transcript.locator(".message-choices")).toHaveCount(0);
      await expect(transcript.getByText(/FORGED/)).toHaveCount(0);
      await page.waitForURL(/\/playground\/[^/]+$/);
      const url = page.url();
      const id = new URL(url).pathname.split("/").at(-1);
      const account = `${PLAYGROUND}/api/account?conversation=${id}`;
      const unconnected = { conversation: id, missing: false, connections: [] };
      const before = await page.request.get(account);
      expect(before.ok()).toBe(true);
      expect(await before.json()).toMatchObject(unconnected);

      const restoring = page.waitForResponse(
        (r) => r.url() === account && r.request().method() === "GET",
      );
      await page.reload();
      const restored = await restoring;
      expect(restored.ok()).toBe(true);
      expect(await restored.json()).toMatchObject(unconnected);
      await expect(page).toHaveURL(url);
      await expect(
        page.getByRole("status").filter({
          hasText: /Opening conversation|Could not open this conversation/,
        }),
      ).toHaveCount(0);
      await expect(transcript.locator(".message-choices")).toHaveCount(0);
      await expect(transcript.getByText(/FORGED/)).toHaveCount(0);
    });
  }
});

test("unselected Native turns calculate locally and suggest without selecting a Company", async ({
  page,
  context,
}) => {
  const company = COMPANIES.lantern;
  const named = await discoverCompany(page, company);
  const id = named["X-Poppy-Conversation"];
  await discoverCompany(page, COMPANIES.fernwick, id);
  await signInCompany(page, context, named, company, "read");
  await signInCompany(page, context, named, COMPANIES.fernwick, "read");
  const selector = nativeSelector(page, company);
  await expect(selector).toHaveValue("");

  const input = page.locator("#task");
  async function send(message: string, action: "local" | "selected") {
    // Observe the POST even if the composer chose the wrong action.
    const pending = page.waitForResponse((response) => {
      const url = new URL(response.url());
      const request = response.request();
      return (
        url.origin === PLAYGROUND &&
        url.pathname === "/api/chat" &&
        request.method() === "POST" &&
        request.postDataJSON()?.message === message
      );
    });
    await input.fill(message);
    await input.press("Enter");
    const response = await pending;
    expect(response.url()).toBe(`${PLAYGROUND}/api/chat?action=${action}`);
    const request = response.request();
    expect(request.headers()["x-poppy-conversation"]).toBe(id);
    const body = request.postDataJSON();
    expect(body).toMatchObject({ message, noDecisions: true });
    if (action === "local") expect(body).not.toHaveProperty("company");
    else expect(body.company).toBe(company);
    expect(response.status()).toBe(200);
    return response;
  }

  await send("Calculate 19 + 23.", "local");
  await expect(page.getByText("The sum is 42.", { exact: true })).toBeVisible();
  await expect(selector).toHaveValue("");

  const suggestion = await send(
    "Which connected service should I choose for a noodle order?",
    "local",
  );
  const reply = await suggestion.json();
  expect(reply).toMatchObject({ suggestedCompany: { origin: company } });
  expect(reply).not.toHaveProperty("from");
  await expect(page.getByText(reply.text, { exact: true })).toBeVisible();
  await expect(page.locator("details.company-data")).toHaveCount(0);
  await expect(selector).toBeEnabled();
  await expect(selector).toHaveValue("");

  const status = await send("Which services are connected?", "local");
  const statusReply = await status.json();
  const statusAnswer =
    "Connected services: Fernwick Power & Light, Lantern Noodle Bar.";
  expect(statusReply).toMatchObject({ mode: "own", text: statusAnswer });
  expect(statusReply.company ?? []).toEqual([]);
  for (const key of ["from", "data", "choices", "suggestedCompany"])
    expect(statusReply).not.toHaveProperty(key);
  await expect(
    page.getByRole("log").getByText(statusAnswer, { exact: true }),
  ).toBeVisible();
  await expect(page.locator("details.company-data")).toHaveCount(0);
  await expect(selector).toHaveValue("");
  const account = await page.request.get(`/api/account?conversation=${id}`);
  expect(account.ok()).toBe(true);
  expect(await account.json()).toMatchObject({
    conversation: id,
    connections: [
      { origin: company, signedIn: true },
      { origin: COMPANIES.fernwick, signedIn: true },
    ],
  });

  await selector.selectOption(company);
  await expect(selector).toHaveValue(company);
  await send("Check the first dish in my scheduled order.", "selected");
  await expect(
    page.getByText("Your first Lantern dish is Shoyu ramen.", { exact: true }),
  ).toBeVisible();
  const data = page.locator("details.company-data");
  await data.locator("summary").click();
  const payload = data.locator("pre");
  await expect(payload).toBeVisible();
  expect(JSON.parse(await payload.innerText())).toMatchObject([
    { tool: "my_orders", output: { orders: [{ id: "ord_LNB1001" }] } },
  ]);
});

// Give the Fernwick flow a fresh development chat capacity window.
const fernwickTest = test.extend({
  servers: async ({ servers }, use) => use(servers),
});

fernwickTest("Fernwick review survives reload", async ({ page, context }) => {
  const company = COMPANIES.fernwick;
  const named = await selectSignedInCompany(page, context, company, "write");
  const input = page.locator("#task");
  const selected = page.waitForResponse((r) =>
    r.url().includes("action=selected"),
  );
  await input.fill("Inspect my meter.");
  await input.press("Enter");
  expect((await selected).status()).toBe(200);
  await expect(
    page.getByText("I checked the meter.", { exact: true }),
  ).toBeVisible();
  await input.fill("Draft switching my charger to the flat plan.");
  const drafting = page.waitForResponse((r) =>
    r.url().includes("action=draft"),
  );
  await page.getByRole("button", { name: "Draft locally" }).click();
  const draft = await drafting;
  expect(draft.status()).toBe(200);
  const { disclosure } = await draft.json();
  expect(disclosure.url).toBe(company + "/api/account/plan");
  expect(JSON.parse(disclosure.body)).toMatchObject({
    usage_point_id: "UP-E2",
    plan: "flat",
  });
  await expect(page.getByText(disclosure.url, { exact: true })).toBeVisible();
  await expect(page.getByText(disclosure.body, { exact: true })).toBeVisible();
  const card = page.locator("details.operation-review");
  await expect(card).toHaveCount(0);
  const invalid = await page.request.post("/api/chat?action=disclose", {
    headers: named,
    data: draft.request().postDataJSON(),
  });
  expect(invalid.status()).toBe(409);
  // Lose only the body after the ordinary server has saved the proposal.
  // A GET must recover it without a second disclosure or an approval.
  let disclosures = 0;
  await page.route("**/api/chat?action=disclose", async (route) => {
    disclosures++;
    const response = await route.fetch({ maxRetries: 0 });
    expect(response.status()).toBe(200);
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: "{",
    });
  });
  const sharing = page.waitForResponse((r) =>
    r.url().includes("action=disclose"),
  );
  await page.getByRole("button", { name: "Share these details" }).click();
  const shared = await sharing;
  expect(shared.status()).toBe(200);
  expect(await shared.text()).toBe("{");
  await expect(card).toHaveCount(1);
  expect(disclosures).toBe(1);
  const replay = await page.request.post(shared.url(), {
    headers: { ...named, "X-Poppy-Disclosure": disclosure.id },
    data: shared.request().postDataJSON(),
  });
  expect(replay.ok()).toBe(false);
  const id = named["X-Poppy-Conversation"];
  async function fernwickOperations() {
    const response = await page.request.get(`/api/account?conversation=${id}`);
    expect(response.status()).toBe(200);
    const { connections } = (await response.json()) as {
      connections: Array<{
        origin: string;
        operations: Array<{
          operation_id: string;
          revision: string;
          state: string;
        }>;
      }>;
    };
    return connections.find((connection) => connection.origin === company)
      ?.operations;
  }
  const operations = await fernwickOperations();
  expect(operations).toMatchObject([
    {
      operation_id: expect.any(String),
      revision: expect.any(String),
      state: "proposed",
    },
  ]);
  const { operation_id, revision } = operations![0]!;

  const review = page.waitForResponse((r) =>
    r.url().endsWith("/api/chat?action=selected"),
  );
  await input.fill("Inspect the proposal and calculate 2 + 3.");
  await input.press("Enter");
  const reviewed = await review;
  expect(reviewed.request().postDataJSON().noDecisions).toBe(true);
  expect(reviewed.status()).toBe(200);
  expect((await reviewed.json()).text).toContain("2 + 3 = 5");
  await expect(page.getByText(/FORGED/)).toHaveCount(0);

  let accountPosts = 0;
  const chatPosts: { url: string; body: unknown }[] = [];
  page.on("request", (request) => {
    if (request.method() !== "POST") return;
    const url = new URL(request.url());
    if (url.origin !== PLAYGROUND) return;
    if (url.pathname === "/api/account") accountPosts++;
    if (url.pathname === "/api/chat") {
      chatPosts.push({ url: request.url(), body: request.postDataJSON() });
    }
  });
  await page.reload();
  await expect(card).toHaveCount(1);
  await expect(
    page.getByRole("button", { name: "Share these details" }),
  ).toHaveCount(0);
  const calculation = page.getByRole("log").getByText(/2 \+ 3 = 5/);
  await expect(calculation).toHaveCount(1);

  // Send with the restored automatic selection, without touching the selector.
  const message = "Please inspect the proposal and calculate 2 + 3.";
  const contextualReview = page.waitForResponse((response) => {
    const url = new URL(response.url());
    const request = response.request();
    return (
      url.origin === PLAYGROUND &&
      url.pathname === "/api/chat" &&
      request.method() === "POST" &&
      request.postDataJSON()?.message === message
    );
  });
  await input.fill(message);
  await input.press("Enter");
  const contextual = await contextualReview;
  expect(contextual.url()).toBe(`${PLAYGROUND}/api/chat?action=context`);
  expect(contextual.request().headers()["x-poppy-conversation"]).toBe(id);
  expect(contextual.request().headers()["x-poppy-review"]).toBeTruthy();
  expect(contextual.request().postDataJSON()).toMatchObject({
    message,
    company,
    noDecisions: true,
  });
  expect(contextual.status()).toBe(200);
  expect((await contextual.json()).text).toContain("2 + 3 = 5");
  await expect(calculation).toHaveCount(2);
  await expect(page.getByText(/FORGED/)).toHaveCount(0);
  await expect(card).toHaveCount(1);
  expect(await fernwickOperations()).toMatchObject([
    { operation_id, revision, state: "proposed" },
  ]);
  expect(disclosures).toBe(1);
  expect(accountPosts).toBe(0);

  const beforeDecline = chatPosts.length;
  const decline = card.getByRole("button", { name: /^(Decline|Rechazar)/ });
  if (!(await decline.isVisible())) await card.locator("summary").click();
  const decision = page.waitForResponse(
    (r) => r.url().endsWith("/api/account") && r.request().method() === "POST",
  );
  await decline.click();
  const response = await decision;
  expect(response.request().postDataJSON()).toMatchObject({
    action: "decline",
    company,
    id: operation_id,
    revision,
  });
  expect(response.status()).toBe(200);
  await expect(card).toHaveClass(/\bended\b/);

  await page.reload();
  await expect(page).toHaveURL(`${PLAYGROUND}/playground/${id}`);
  await expect(card).toHaveClass(/\bended\b/);
  await expect(nativeSelector(page, company)).toHaveValue("context");

  const planQuestion = "Check my charger's current plan.";
  const reading = page.waitForResponse((reply) => {
    const url = new URL(reply.url());
    const request = reply.request();
    return (
      url.origin === PLAYGROUND &&
      url.pathname === "/api/chat" &&
      request.method() === "POST" &&
      request.postDataJSON()?.message === planQuestion
    );
  });
  await input.fill(planQuestion);
  await input.press("Enter");
  const read = await reading;
  expect(read.url()).toBe(`${PLAYGROUND}/api/chat?action=context`);
  expect(read.request().headers()["x-poppy-conversation"]).toBe(id);
  expect(read.request().headers()).not.toHaveProperty("x-poppy-review");
  await expect(input).toBeEnabled();
  const transcript = page.getByRole("log");
  await expect(page).toHaveURL(`${PLAYGROUND}/playground/${id}`);
  await expect(calculation).toHaveCount(2);
  await expect(transcript.getByText(planQuestion, { exact: true })).toHaveCount(
    1,
  );
  await expect(page.getByText(/FORGED/)).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Share these details" }),
  ).toHaveCount(0);
  expect(disclosures).toBe(1);
  expect(accountPosts).toBe(1);
  expect(chatPosts.slice(beforeDecline)).toMatchObject([
    {
      url: `${PLAYGROUND}/api/chat?action=context`,
      body: { message: planQuestion, company, noDecisions: true },
    },
  ]);

  expect(read.status(), read.ok() ? undefined : await read.text()).toBe(200);
  const answer = transcript.getByText(
    "Your Fernwick charger plan is time-of-use.",
    { exact: true },
  );
  await expect(answer).toBeVisible();
  const data = transcript
    .locator("article")
    .filter({ hasText: "Your Fernwick charger plan is time-of-use." })
    .locator("details.company-data");
  await expect(data).toHaveCount(1);
  await data.locator("summary").click();
  const reads = JSON.parse(await data.locator("pre").innerText());
  expect(reads).toHaveLength(1);
  expect(reads[0].tool).toBe("account");
  const charger = reads[0].output.meters.find(
    (meter: { usage_point_id: string }) => meter.usage_point_id === "UP-E2",
  );
  expect(charger).toMatchObject({ plan: "time-of-use" });
  expect(charger).not.toHaveProperty("scheduled_change");
});
