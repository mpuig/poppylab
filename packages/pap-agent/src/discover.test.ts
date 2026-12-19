/**
 * Discovery's single-process limits hold for requests that arrive together:
 * a request takes its place before the first `await`, and gives it back when
 * the budget refuses it.
 */
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const budget = vi.hoisted(() => ({
  asked: 0,
  refuse: false,
  held: undefined as Promise<void> | undefined,
}));
vi.mock("./limits", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./limits")>()),
  overBudget: async () => {
    budget.asked += 1;
    await budget.held;
    return budget.refuse
      ? { status: 429, body: { error: "Too many requests." }, headers: {} }
      : undefined;
  },
}));
vi.mock("./transport", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./transport")>()),
  outgoingDiscoverCompany: async (url: string) => ({ requestedUrl: url }),
}));
import { discover } from "./discover";
import { configureBackend, memoryBackend } from "./runs";

const origin = "https://agent.example";
// Public mode: 40 requests at once, 300 a minute.
const AT_ONCE = 40;

beforeEach(() => {
  vi.stubEnv("POPPY_PUBLIC", "true");
  vi.stubEnv("AGENT_PUBLIC_ORIGIN", origin);
  budget.asked = 0;
  budget.refuse = false;
  budget.held = undefined;
});
afterEach(() => {
  vi.unstubAllEnvs();
  configureBackend(memoryBackend());
});

const request = () =>
  discover(
    new Request(`${origin}/api/discover`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: origin },
      body: JSON.stringify({ url: "company.example" }),
    }),
    async () => ({ get: () => undefined, set: () => undefined }),
  );
const busy = (responses: Response[]) =>
  responses.filter((response) => response.headers.get("retry-after") === "60");

it("lets in no more requests at once than the limit, however many arrive together", async () => {
  let release!: () => void;
  budget.held = new Promise<void>((done) => (release = done));
  const all = Array.from({ length: AT_ONCE + 5 }, request);
  await new Promise((done) => setTimeout(done, 0));
  // Only the requests let in get as far as the budget.
  expect(budget.asked).toBe(AT_ONCE);
  release();
  const responses = await Promise.all(all);
  expect(busy(responses)).toHaveLength(5);
  expect(responses.filter((r) => r.status === 200)).toHaveLength(AT_ONCE);
});

it("gives a request's place back when the budget refuses it", async () => {
  budget.refuse = true;
  // More refusals than a minute's window holds, a full house at a time.
  for (let round = 0; round < 8; round++) {
    const refused = await Promise.all(Array.from({ length: AT_ONCE }, request));
    expect(refused.every((r) => r.status === 429)).toBe(true);
    expect(busy(refused)).toHaveLength(0);
  }
  budget.refuse = false;
  const admitted = await Promise.all(Array.from({ length: AT_ONCE }, request));
  expect(busy(admitted)).toHaveLength(0);
  expect(admitted.every((r) => r.status === 200)).toBe(true);
});
