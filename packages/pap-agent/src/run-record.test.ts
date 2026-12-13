import { expect, it } from "vitest";
import { readRun } from "./run-record";

it("drops legacy model outcomes at load without deleting the user's transcript", () => {
  const legacy = { role: "assistant", content: "old account", outcome: true };
  const checked = { ...legacy, content: "current", disclosureChecked: true };
  const user = { role: "user", content: "hello" };
  const history = [legacy, user, checked];
  const run = readRun({
    history,
    connections: [{ publicHistory: history }],
    transcript: [legacy],
  });
  expect(run?.history).toEqual([user, checked]);
  expect(run?.connections[0]?.publicHistory).toEqual([user, checked]);
  expect(run?.transcript).toEqual([legacy]);
  expect(readRun({ url: "https://example.org", history })?.history).toEqual([
    { ...user, company: "https://example.org" },
    { ...checked, company: "https://example.org" },
  ]);
});
