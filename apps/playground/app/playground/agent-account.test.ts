import { afterEach, expect, it, vi } from "vitest";
vi.mock("@simplewebauthn/browser", () => ({
  browserSupportsWebAuthn: () => true,
  startAuthentication: vi.fn(async () => ({ id: "assertion" })),
  startRegistration: vi.fn(async () => ({ id: "registration" })),
}));
import {
  AccountError,
  addPasskey,
  broughtSentence,
  ceremonyFailure,
  deviceName,
  removePasskey,
  stepUpStale,
} from "./agent-account";

afterEach(() => vi.unstubAllGlobals());

/** The page's requests, each answered in turn with `answers`. */
function server(answers: unknown[]) {
  const sent: Array<{
    method: string;
    path: string;
    body?: unknown;
    stepUp?: string;
  }> = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (path: string, init: RequestInit) => {
      const headers = init.headers as Record<string, string>;
      sent.push({
        method: init.method!,
        path,
        ...(init.body ? { body: JSON.parse(init.body as string) } : {}),
        ...(headers["Poppy-Step-Up"]
          ? { stepUp: headers["Poppy-Step-Up"] }
          : {}),
      });
      return Response.json(answers[sent.length - 1]);
    }),
  );
  vi.stubGlobal("navigator", { userAgent: "Chrome/131 Macintosh" });
  return sent;
}

it("removes a passkey after a step-up for that passkey, sending its grant", async () => {
  const sent = server([
    { ceremony: "c1", options: { challenge: "x" } },
    { stepUp: "grant-1", operation: "removePasskey", expiresAt: 1 },
    { id: "account" },
  ]);
  await removePasskey("pk_lost");
  expect(sent).toEqual([
    {
      method: "POST",
      path: "/api/v1/account/step-up/options",
      body: { operation: "removePasskey", passkey: "pk_lost" },
    },
    {
      method: "POST",
      path: "/api/v1/account/step-up",
      body: { ceremony: "c1", credential: { id: "assertion" } },
    },
    {
      method: "DELETE",
      path: "/api/v1/account/passkeys/pk_lost",
      stepUp: "grant-1",
    },
  ]);
});

it("adds a passkey with the grant it is given", async () => {
  const sent = server([
    { ceremony: "c2", options: { challenge: "y" } },
    { account: { id: "account" } },
  ]);
  expect(await addPasskey("grant-2")).toEqual({ id: "account" });
  expect(sent[0]).toEqual({
    method: "POST",
    path: "/api/v1/account/passkeys/options",
    body: {},
    stepUp: "grant-2",
  });
  expect(sent[1]).toMatchObject({
    path: "/api/v1/account/passkeys",
    body: { ceremony: "c2", credential: { id: "registration" } },
  });
  expect(sent[1]).not.toHaveProperty("stepUp");
});

it("tells a step-up that is missing or ran out from other refusals", () => {
  expect(stepUpStale(new AccountError("x", "step_up_invalid"))).toBe(true);
  expect(stepUpStale(new AccountError("x", "step_up_required"))).toBe(true);
  expect(stepUpStale(new AccountError("x", "last_passkey"))).toBe(false);
  expect(stepUpStale(new Error("x"))).toBe(false);
});

it("names a device by its browser and system, and nothing finer", () => {
  expect(
    deviceName(
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
    ),
  ).toBe("Chrome on macOS");
  expect(
    deviceName(
      "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1",
    ),
  ).toBe("Safari on iPhone");
  expect(
    deviceName(
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0",
    ),
  ).toBe("Edge on Windows");
  expect(deviceName("curl/8")).toBe("A browser");
});

it("says what happened when a passkey prompt didn't finish", () => {
  const closed = Object.assign(new Error("x"), { name: "NotAllowedError" });
  expect(ceremonyFailure(closed, "Signing in")).toBe(
    "Signing in didn’t finish, so nothing changed. Try again when you’re ready.",
  );
  expect(
    ceremonyFailure(
      Object.assign(new Error("x"), { name: "InvalidStateError" }),
      "Adding the passkey",
    ),
  ).toBe("This device already has a passkey for this account.");
  expect(
    ceremonyFailure(new AccountError("Too many attempts."), "Signing in"),
  ).toBe("Too many attempts.");
});

it("says how many conversations were brought in, and how many stayed", () => {
  expect(broughtSentence(2, 0)).toBe(
    "2 conversations moved into your account. They open on every device you sign in on.",
  );
  expect(broughtSentence(1, 1)).toBe(
    "1 conversation moved into your account. It opens on every device you sign in on. 1 conversation was busy and stayed in this browser; try again in a moment.",
  );
  expect(broughtSentence(0, 0)).toBe("There was nothing to bring.");
});
