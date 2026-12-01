import { afterEach, expect, it, vi } from "vitest";
import { agentName, DEFAULT_AGENT_NAME } from "./agent";
import { notSentReply } from "./demo-text";
import { labCatalogFixture } from "./catalog-fixture";
import { readingInput, readingQuestion } from "./message-reading";
import { outcome } from "./operation-presentation";
import { clearAgentRuntime, runWithAgentRuntime } from "./runtime-config";

afterEach(() => {
  clearAgentRuntime();
  vi.unstubAllEnvs();
});

it("says what the channel calls its agent, in the agent's own sentences", () => {
  runWithAgentRuntime({ agentName: "Mira" }, () => {
    expect(agentName()).toBe("Mira");
    expect(
      notSentReply(
        { sent: false, error: "sign_in_required" },
        "Lantern",
        () => true,
      ),
    ).toBe(
      "This needs your account at Lantern, and you are not signed in. Mira didn't send this request to the Company, and asks you next to sign in; it can then go on with it.",
    );
    // The reading of the User's message, which finds the agent's commands,
    // and the routing question are told the agent by its configured name,
    // never another's.
    const lab = labCatalogFixture("http://localhost:3000");
    const { input } = readingInput({ connections: [] }, undefined, lab);
    const reading = readingQuestion(input, "placeholder words").system;
    expect(reading).toContain("to Mira, their personal agent");
    expect(reading).not.toContain("Iris");
  });
});

it("takes the name a build gives when no channel configured one, and a plain one otherwise", () => {
  vi.stubEnv("AGENT_NAME", "Iris");
  expect(agentName()).toBe("Iris");
  expect(
    outcome(
      {
        operation_id: "op_1",
        revision: "r1",
        terms: {},
        expires_at: new Date(0).toISOString(),
        state: "succeeded",
        approvedBy: { approver: "agent" },
      } as Parameters<typeof outcome>[0],
      "succeeded",
      "Harborline Bank",
    ),
  ).toMatchObject({ note: expect.stringContaining("Approved by Iris") });
  vi.stubEnv("AGENT_NAME", undefined);
  expect(agentName()).toBe(DEFAULT_AGENT_NAME);
});
