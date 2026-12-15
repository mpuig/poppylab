import { expect, test } from "./fixtures.ts";

declare global {
  interface Window {
    micRequests: {
      grant: () => void;
      deny: () => void;
      stopped: number;
    }[];
  }
}

test("cancels pending microphone permission without leaking late media or errors", async ({
  page,
}) => {
  await page.addInitScript(() => {
    window.micRequests = [];
    Object.defineProperty(navigator.mediaDevices, "getUserMedia", {
      value: () =>
        new Promise((resolve, reject) => {
          const request = {
            stopped: 0,
            grant: () =>
              resolve({
                getTracks: () => [{ stop: () => request.stopped++ }],
              }),
            deny: () =>
              reject(new DOMException("Permission denied", "NotAllowedError")),
          };
          window.micRequests.push(request);
        }),
    });
  });
  await page.goto("/conversation-lab");
  const record = page.getByRole("button", { name: "Record audio" });
  const cancel = page.getByRole("button", { name: "Cancel recording request" });
  const awaiting = page.getByText("Waiting for microphone permission…");
  const denial = page.getByText("Microphone permission was denied.", {
    exact: false,
  });
  for (let attempt = 0; attempt < 2; attempt++) {
    await record.click();
    await expect(awaiting).toBeVisible();
    await cancel.click();
    await expect(record).toBeEnabled();
    await expect(awaiting).toBeHidden();
  }
  await record.click();
  await expect(awaiting).toBeVisible();
  await page.evaluate(() => {
    window.micRequests[0]!.grant();
    window.micRequests[1]!.deny();
  });
  await expect
    .poll(() => page.evaluate(() => window.micRequests[0]!.stopped))
    .toBe(1);
  await expect(awaiting).toBeVisible();
  await expect(denial).toBeHidden();
  await page.evaluate(() => window.micRequests[2]!.deny());
  await expect(denial).toBeVisible();
  await expect(record).toBeEnabled();
});
