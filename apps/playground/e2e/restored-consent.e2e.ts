import { expect, test } from "./fixtures.ts";

for (const observation of ["poll", "adding a company"] as const) {
  test(`continues a restored Company login once after completion observed by ${observation}`, async ({
    page,
  }) => {
    const id = "conversation_0001";
    const origin = "https://bank.example";
    const added = "https://other.example";
    const answer = {
      resume: origin,
      resumeId: "62ed0184-b46c-4e12-9b22-bb6726472662",
    };
    await page.clock.install();
    const until = await page.evaluate(() => Date.now() + 60_000);
    let completed = false;
    let pendingReads = 0;
    let completedReads = 0;
    const chat: unknown[] = [];
    await page.route(`**/api/account?conversation=${id}`, async (route) => {
      if (completed) completedReads++;
      else pendingReads++;
      await route.fulfill({
        json: {
          conversation: id,
          connections: [
            {
              origin,
              name: "Bank",
              signedIn: true,
              consentVersion: completed ? 4 : 3,
              ...(completed
                ? {}
                : { authPending: true, signInExpiresAt: until }),
            },
            ...(observation === "adding a company" && completed
              ? [{ origin: added, name: "Other company" }]
              : []),
          ],
          history: [
            {
              role: "assistant",
              content: completed
                ? "Ready to continue."
                : "Waiting for Company consent.",
              ...(completed
                ? {
                    goOn: { auto: true, until },
                    choices: [{ label: "Go on", answer }],
                  }
                : {}),
            },
          ],
        },
      });
    });
    await page.route("**/api/discover", async (route) => {
      expect(route.request().postDataJSON()).toEqual({ url: added });
      completed = true;
      await route.fulfill({
        headers: { "X-Poppy-Conversation": id },
        json: { requestedUrl: added },
      });
    });
    await page.route("**/api/chat", async (route) => {
      chat.push(route.request().postDataJSON().answer);
      await route.fulfill({
        headers: { "X-Poppy-Conversation": id },
        json: { mode: "own", text: "Your read is complete." },
      });
    });
    await page.goto(`/playground/${id}`);
    await expect(page.getByText("Waiting for Company consent.")).toBeVisible();
    // See an actual consent poll while the saved login is still pending.
    await expect.poll(() => pendingReads).toBeGreaterThan(1);
    expect(chat).toEqual([]);
    if (observation === "adding a company") {
      await page.getByRole("button", { name: "Add a company" }).click();
      await page.getByRole("button", { name: "Use another address" }).click();
      await page.getByLabel("Company address").fill(added);
      await page.getByRole("button", { name: "Connect", exact: true }).click();
      await expect(
        page.getByRole("button", { name: /Other company/ }),
      ).toBeVisible();
    } else completed = true;
    await expect(page.getByText("Ready to continue.")).toBeVisible();
    await expect(page.getByText("Your read is complete.")).toBeVisible();
    await expect(page.getByText("Sign-in under way")).toHaveCount(0);
    expect(completedReads).toBeGreaterThan(0);
    // Cross several poll intervals; the same server offer remains available.
    const afterCompletion = completedReads;
    await page.clock.runFor(8000);
    expect(completedReads).toBe(afterCompletion);
    expect(chat).toEqual([answer]);
  });
}
