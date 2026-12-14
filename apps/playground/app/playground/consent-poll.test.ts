import { describe, expect, it, vi } from "vitest";
import {
  afterCheck,
  consentPoll,
  readConsentCheck,
  SIGN_IN_WAIT,
  type ConsentSettled,
  type SignInWait,
} from "./consent-poll";

const bank = "https://bank.example";
const started = 1_000_000;
const wait: SignInWait = { origin: bank, baseline: 1, since: started };
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
/** A reload's answer, with the bank as it stands. */
const conversation = (bankNow: Record<string, unknown>) => ({
  missing: false,
  connections: [{ origin: bank, name: "Harborline Bank", ...bankNow }],
  history: [{ role: "assistant", content: "Signed in." }],
});
const pending = conversation({
  signedIn: false,
  authPending: true,
  signInExpiresAt: started + SIGN_IN_WAIT,
  consentVersion: 1,
});
const signedIn = conversation({
  signedIn: true,
  authPending: false,
  consentVersion: 2,
});
const declined = conversation({
  signedIn: false,
  authPending: false,
  consentVersion: 1,
});

describe("reading the server's answer to a check", () => {
  it("reads the conversation only from a success whose body is one", async () => {
    expect(await readConsentCheck(json(signedIn))).toEqual({
      kind: "answered",
      data: signedIn,
    });
    expect(await readConsentCheck(json({ missing: true }))).toEqual({
      kind: "missing",
    });
  });

  it("ignores a view or missing marker naming another conversation", async () => {
    for (const data of [signedIn, { missing: true }]) {
      expect(
        await readConsentCheck(
          json({ ...data, conversation: "other" }),
          "current",
        ),
      ).toEqual({ kind: "unchecked", reason: "body" });
    }
  });

  it.each([
    ["an error status", json({ error: "Try again" }, 500), "status"],
    [
      "a refusal",
      json({ error: "Account access is disabled." }, 403),
      "status",
    ],
    ["an error body with a success status", json({ error: "Busy" }), "body"],
    ["a body that isn't JSON", new Response("<html>"), "body"],
    ["a list", json([]), "body"],
    ["a Company with no origin", json({ connections: [{}] }), "body"],
  ])("reads %s as no answer", async (_, response, reason) => {
    expect(await readConsentCheck(response)).toEqual({
      kind: "unchecked",
      reason,
    });
  });
});

describe("where a sign-in stands after a check", () => {
  it("completes or declines one only on the server's answer", () => {
    const at = started + 4000;
    const phase = (data: typeof signedIn) =>
      afterCheck([wait], { kind: "answered", data }, at).get(bank);
    expect(phase(signedIn)).toBe("completed");
    expect(phase(declined)).toBe("declined");
    expect(
      phase(
        conversation({ signedIn: true, authPending: true, consentVersion: 1 }),
      ),
    ).toBe("declined");
    expect(phase(pending)).toBe("waiting");
    // A Company the conversation no longer has can't finish signing in.
    expect(phase({ ...signedIn, connections: [] })).toBe("declined");
    expect(
      afterCheck([wait], { kind: "unchecked", reason: "status" }, at).get(bank),
    ).toBe("retrying");
  });

  it("waits for a replacement deadline even after the old deadline has passed", () => {
    const first = { ...wait, expiresAt: started + 100 };
    const replacement = conversation({
      signedIn: true,
      consentVersion: 1,
      signInExpiresAt: started + 300,
    });
    expect(
      afterCheck(
        [first],
        { kind: "answered", data: replacement },
        started + 151,
      ).get(bank),
    ).toBe("waiting");
  });

  it("stops waiting after five minutes, answered or not, without calling it declined", () => {
    const at = started + SIGN_IN_WAIT + 1;
    expect(
      afterCheck([wait], { kind: "answered", data: pending }, at).get(bank),
    ).toBe("late");
    expect(
      afterCheck([wait], { kind: "unchecked", reason: "network" }, at).get(
        bank,
      ),
    ).toBe("late");
  });
});

describe("the poll", () => {
  const poll = (
    answers: Array<() => Promise<Response>>,
    now: number | (() => number) = started,
    timeout?: number,
  ) => {
    const fetcher = vi.fn(async () => answers.shift()!());
    const settled: ConsentSettled[] = [];
    const missing = vi.fn();
    const p = consentPoll({
      conversation: () => "run_consent_poll_01",
      waits: () => [{ ...wait, expiresAt: started + SIGN_IN_WAIT }],
      onMissing: missing,
      onSettled: (s) => settled.push(s),
      fetcher: fetcher as unknown as typeof fetch,
      now: typeof now === "number" ? () => now : now,
      ...(timeout ? { timeout } : {}),
    });
    return { p, fetcher, settled, missing };
  };

  it("keeps waiting through a check that fails, then shows the server's answer", async () => {
    const { p, settled, fetcher } = poll([
      async () => json({ error: "Upstream unavailable" }, 503),
      async () => json({ error: "Busy" }),
      async () => {
        throw new TypeError("Failed to fetch");
      },
      async () => json(pending),
      async () => json(signedIn),
    ]);
    expect(p.phases().get(bank)).toBe("waiting");
    for (let i = 0; i < 3; i++) {
      await p.check();
      expect(p.phases().get(bank)).toBe("retrying");
    }
    // None of those ended the sign-in, or took the Company away.
    expect(settled).toEqual([]);
    await p.check();
    expect(p.phases().get(bank)).toBe("waiting");
    expect(settled).toEqual([]);
    await p.check();
    expect(p.phases().get(bank)).toBe("completed");
    expect(settled).toEqual([
      { completed: [bank], declined: [], late: [], data: signedIn },
    ]);
    expect(fetcher).toHaveBeenCalledTimes(5);
    expect(fetcher).toHaveBeenCalledWith(
      "/api/account?conversation=run_consent_poll_01",
      { signal: expect.any(AbortSignal) },
    );
  });

  it("gives up on a check that never answers, and goes on asking until the wait ends", async () => {
    // A request that never settles, and never heeds its signal either.
    const never = () => new Promise<Response>(() => {});
    let at = started;
    const { p, settled, fetcher } = poll(
      [never, never, async () => json(pending), never],
      () => at,
      20,
    );
    await p.check();
    expect(p.phases().get(bank)).toBe("retrying");
    await p.check();
    expect(p.phases().get(bank)).toBe("retrying");
    await p.check();
    expect(p.phases().get(bank)).toBe("waiting");
    expect(settled).toEqual([]);
    // Five minutes on, a check that never answers still ends the wait.
    at = started + SIGN_IN_WAIT + 1;
    await p.check();
    expect(settled).toEqual([{ completed: [], declined: [], late: [bank] }]);
    expect(fetcher).toHaveBeenCalledTimes(4);
  });

  it("says consent wasn't completed only when the server says so, after a failed check", async () => {
    const { p, settled } = poll([
      async () => json({ error: "Try again" }, 500),
      async () => json(declined),
    ]);
    await p.check();
    expect(settled).toEqual([]);
    await p.check();
    expect(settled).toEqual([
      { completed: [], declined: [bank], late: [], data: declined },
    ]);
  });

  it("stops after five minutes of failed checks, as waited too long and not as declined", async () => {
    const { p, settled } = poll(
      [async () => json({ error: "Try again" }, 500)],
      started + SIGN_IN_WAIT + 1,
    );
    await p.check();
    expect(settled).toEqual([{ completed: [], declined: [], late: [bank] }]);
  });

  it("says the conversation is gone when the server says so, and asks once at a time", async () => {
    let answer!: (r: Response) => void;
    const { p, fetcher, missing, settled } = poll([
      () => new Promise<Response>((resolve) => (answer = resolve)),
    ]);
    const first = p.check();
    expect(p.phases().get(bank)).toBe("checking");
    await p.check();
    expect(fetcher).toHaveBeenCalledTimes(1);
    answer(json({ missing: true }));
    await first;
    expect(missing).toHaveBeenCalledTimes(1);
    expect(settled).toEqual([]);
  });

  it("times each check with one timer of its own, gone once it answers, and stops the one out when the poll stops", async () => {
    vi.useFakeTimers();
    try {
      const never = () => new Promise<Response>(() => {});
      const { p, fetcher } = poll(
        [async () => json(pending), never, never],
        started,
        10_000,
      );
      await p.check();
      expect(vi.getTimerCount()).toBe(0);
      // A check that never answers is given up on when its time is up.
      const late = p.check();
      expect(vi.getTimerCount()).toBe(1);
      await vi.advanceTimersByTimeAsync(10_000);
      await late;
      expect(p.phases().get(bank)).toBe("retrying");
      expect(vi.getTimerCount()).toBe(0);
      // Stopping the poll stops the request out, and its timer.
      const out = p.check();
      const signal = (
        fetcher.mock.calls[2] as unknown as [string, RequestInit]
      )[1].signal!;
      expect(signal.aborted).toBe(false);
      p.stop();
      expect(signal.aborted).toBe(true);
      await out;
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([signedIn, { missing: true }])(
    "ignores a check from before an account change at the same conversation address (%j)",
    async (data) => {
      let answer!: (response: Response) => void;
      const fetcher = vi.fn(
        () => new Promise<Response>((resolve) => (answer = resolve)),
      );
      const onMissing = vi.fn();
      const onSettled = vi.fn();
      let current = true;
      const poll = consentPoll({
        conversation: () => "run_consent_poll_01",
        isCurrent: () => current,
        waits: () => [wait],
        onMissing,
        onSettled,
        fetcher,
      });
      const old = poll.check();
      current = false;
      answer(json(data));
      await old;
      await poll.check();
      expect(fetcher).toHaveBeenCalledTimes(1);
      expect(onMissing).not.toHaveBeenCalled();
      expect(onSettled).not.toHaveBeenCalled();
    },
  );

  it("tells nothing once stopped", async () => {
    let answer!: (r: Response) => void;
    const { p, settled } = poll([
      () => new Promise<Response>((resolve) => (answer = resolve)),
    ]);
    const first = p.check();
    p.stop();
    answer(json(signedIn));
    await first;
    expect(settled).toEqual([]);
  });
});
