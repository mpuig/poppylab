import { expect, test } from "@playwright/test";
import { startServers } from "./servers.ts";

let stop: () => Promise<void>;
test.beforeAll(async () => {
  stop = await startServers({ playgroundOnly: true });
});
test.afterAll(async () => {
  await stop?.();
});

const id = "conversation_0001";
const restored = {
  conversation: id,
  language: "en",
  connections: [],
  history: [{ role: "assistant", content: "Restored conversation" }],
};

test("latest pending read wins when focus overtakes the initial read", async ({
  page,
}) => {
  let reads = 0;
  let finishInitial!: () => void;
  const initial = new Promise<void>((resolve) => {
    finishInitial = resolve;
  });
  await page.addInitScript(() => {
    // Background/headless pages can otherwise be hidden before the test focuses them.
    Object.defineProperty(document, "visibilityState", {
      get: () => "visible",
    });
  });
  await page.route(`**/api/account?conversation=${id}`, (route) =>
    route.fulfill({ json: restored }),
  );
  await page.route("**/api/v1/pending", async (route) => {
    if (++reads === 1) {
      await initial;
      await route
        .fulfill({
          json: {
            items: [
              {
                kind: "proposal",
                conversation: "conversation_0002",
                text: "Stale pending item",
              },
            ],
          },
        })
        .catch(() => {});
    } else {
      await route.fulfill({
        json: {
          items: [
            {
              kind: "proposal",
              conversation: "conversation_0002",
              text: "Latest pending item",
            },
            {
              kind: "proposal",
              conversation: "conversation_0003",
              text: "Another pending item",
            },
          ],
        },
      });
    }
  });
  try {
    await page.goto(`/playground/${id}`);
    await expect.poll(() => reads).toBeGreaterThan(0);
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await expect(page.getByText("2 waiting", { exact: true })).toBeVisible();
    finishInitial();
    await page.getByText("2 waiting", { exact: true }).click();
    await expect(
      page.getByText("Latest pending item", { exact: true }),
    ).toBeVisible();
    await expect(
      page.getByText("Stale pending item", { exact: true }),
    ).toHaveCount(0);
  } finally {
    finishInitial();
  }
});

test("malformed chat stream restores instead of rendering a corrupt delta or final", async ({
  page,
}) => {
  let reads = 0;
  await page.route(`**/api/account?conversation=${id}`, (route) => {
    reads++;
    return route.fulfill({ json: restored });
  });
  await page.route("**/api/chat", (route) =>
    route.fulfill({
      contentType: "text/event-stream",
      body:
        'event: message.delta\ndata: {"text":"Corrupt delta"}\n\n' +
        'event: answer\ndata: {"status":200,"headers":{},"body":{"text":"Untrusted final"}}\n\n',
    }),
  );
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(`/playground/${id}`);
  await expect(
    page.getByText("Restored conversation", { exact: true }),
  ).toBeVisible();
  const composer = page.locator("textarea");
  await composer.fill("My question");
  await composer.press("Enter");
  await expect.poll(() => reads).toBeGreaterThan(1);
  await expect(composer).toBeEnabled();
  await expect(page.getByText(/Corrupt delta|Untrusted final/)).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("a decision hold still allows questions without authorizing a typed decision", async ({
  page,
}) => {
  const origin = "https://bank.example";
  const ref = { company: origin, proposal: "operation_1", revision: "r1" };
  const posts: unknown[] = [];
  let reads = 0;
  await page.route(`**/api/account?conversation=${id}`, (route) => {
    reads++;
    return route.fulfill({
      json: {
        ...restored,
        connections: [
          {
            origin,
            name: "Bank",
            signedIn: true,
            operations: [
              {
                operation_id: ref.proposal,
                revision: ref.revision,
                state: "proposed",
                expires_at: "2099-01-01T00:00:00Z",
                terms: { note: "Bank terms" },
              },
            ],
          },
        ],
        history: [
          {
            role: "assistant",
            content: "Review this change.",
            proposals: [ref],
            choices: [{ label: "Approve", answer: { approve: ref } }],
          },
        ],
      },
    });
  });
  await page.route("**/api/chat", (route) => {
    posts.push(route.request().postDataJSON());
    return route.fulfill({
      status: 503,
      json: { code: "conversation_not_saved", error: "Conversation not saved" },
    });
  });
  await page.goto(`/playground/${id}`);
  await expect(page.getByText("Review this change.")).toBeVisible();
  const composer = page.locator("textarea");
  await composer.fill("Show my balance");
  await composer.press("Enter");
  await expect.poll(() => reads).toBeGreaterThan(1);
  await expect(page.getByText("Review this change.")).toBeVisible();
  await composer.fill("What are the delivery options?");
  await composer.press("Enter");
  await expect.poll(() => posts.length).toBe(2);
  expect(posts[1]).toMatchObject({
    message: "What are the delivery options?",
    noDecisions: true,
  });
});

test("refused Retry restores manual review only after the matching proposal is read back", async ({
  page,
}) => {
  const origin = "https://bank.example";
  const ref = { company: origin, proposal: "operation_1", revision: "r1" };
  const terms = {
    operation_id: ref.proposal,
    revision: ref.revision,
    expires_at: "2099-01-01T00:00:00Z",
    terms: { note: "Bank terms" },
  };
  const posts: string[] = [];
  let reads = 0;
  await page.route(`**/api/account?conversation=${id}`, (route) => {
    reads++;
    return route.fulfill({
      json: {
        ...restored,
        connections: [
          {
            origin,
            name: "Bank",
            signedIn: true,
            operations: [
              { ...terms, state: posts.length ? "proposed" : "uncertain" },
            ],
          },
        ],
        history: [
          {
            role: "assistant",
            content: "Review this change.",
            proposals: [ref],
          },
        ],
      },
    });
  });
  await page.route("**/api/account", (route) => {
    posts.push(route.request().postDataJSON().action);
    return posts.length === 1
      ? route.fulfill({
          status: 409,
          json: {
            operationState: "uncertain",
            code: "approval_not_accepted",
            operation: { ...terms, state: "proposed" },
            error: "Review again",
          },
        })
      : route.fulfill({ json: { operation: { ...terms, state: "declined" } } });
  });
  await page.goto(`/playground/${id}`);
  await page.getByRole("button", { name: "Retry the same approval" }).click();
  await page.getByRole("button", { name: "Decline", exact: true }).click();
  await expect.poll(() => posts).toEqual(["retry", "decline"]);
  expect(reads).toBeGreaterThan(1);
});

test("typed chat decision reads back an unsaved success and permits only explicit local settlement", async ({
  page,
}) => {
  const origin = "https://bank.example";
  const ref = { company: origin, proposal: "operation_1", revision: "r1" };
  const terms = {
    operation_id: ref.proposal,
    revision: ref.revision,
    expires_at: "2099-01-01T00:00:00Z",
    terms: { note: "Bank terms" },
  };
  let chatPosts = 0;
  let reads = 0;
  const cardPosts: unknown[] = [];
  await page.route(`**/api/account?conversation=${id}`, (route) => {
    reads++;
    return route.fulfill({
      json: {
        ...restored,
        connections: [
          {
            origin,
            name: "Bank",
            signedIn: true,
            operations: [
              { ...terms, state: chatPosts ? "uncertain" : "proposed" },
            ],
          },
        ],
        history: [
          {
            role: "assistant",
            content: "Review this change.",
            proposals: [ref],
            ...(chatPosts
              ? {}
              : { choices: [{ label: "Approve", answer: { approve: ref } }] }),
          },
        ],
      },
    });
  });
  await page.route("**/api/chat", (route) => {
    chatPosts++;
    return route.fulfill({
      status: 503,
      json: {
        code: "conversation_not_saved",
        operationState: "succeeded",
        error: "Conversation not saved",
      },
    });
  });
  await page.route("**/api/account", (route) => {
    cardPosts.push(route.request().postDataJSON());
    return route.fulfill({
      json: {
        operation: {
          ...terms,
          state: "succeeded",
          userSaid: { outcome: "done", at: 123 },
        },
      },
    });
  });
  await page.goto(`/playground/${id}`);
  await expect(page.getByText("Review this change.")).toBeVisible();
  const composer = page.locator("textarea");
  await composer.fill("Yes");
  await composer.press("Enter");
  await expect(page.getByText(/reported success/)).toBeVisible();
  expect(reads).toBeGreaterThan(1);
  expect(chatPosts).toBe(1);
  await composer.fill("My next draft");
  await page.getByRole("button", { name: "Retry the same approval" }).click();
  expect(cardPosts).toEqual([]);
  await page.getByRole("button", { name: "It was done", exact: true }).click();
  await expect(page.getByText("Done, as you said")).toBeVisible();
  expect(cardPosts).toEqual([
    expect.objectContaining({
      action: "settle",
      outcome: "done",
      id: ref.proposal,
      revision: ref.revision,
    }),
  ]);
  await expect(composer).toHaveValue("My next draft");
});
