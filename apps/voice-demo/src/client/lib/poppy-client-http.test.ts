import { PendingReader } from "@poppy-lab/pap-channel";
import { afterEach, expect, it, vi } from "vitest";
import type {
  ConversationState,
  PendingItem,
  Proposal,
} from "../../shared/types.ts";
import { PoppyExternalClient, withDecisionReadback } from "./poppy-client.ts";

const company = {
  origin: "https://company.example",
  name: "Company",
  url: "https://company.example",
  signedIn: true,
  signingIn: false,
  accessLost: false,
  consentVersion: 1,
  direct: { open: false, invitation: null },
};
const proposal: Proposal = {
  company,
  id: "operation_1",
  revision: "r1",
  state: "proposed",
  terms: { note: "Account terms" },
  spoken: "Review the change",
  expiresAt: "2099-01-01T00:00:00Z",
};
const view: ConversationState = {
  id: "conversation_001",
  active: true,
  companies: [company],
  removed: [],
  messages: [],
  proposals: [proposal],
};
const input = { company: company.origin, revision: proposal.revision };
const pendingItem: PendingItem = {
  conversation: view.id,
  kind: "proposal",
  company,
  text: "A change awaits",
  proposal: { id: proposal.id, revision: proposal.revision },
};

function signedInClient() {
  const client = new PoppyExternalClient("https://agent.example");
  client.setTokens({
    session: "session",
    accessToken: "access",
    accessTokenExpiresAt: Date.now() + 600_000,
    refreshToken: "refresh",
    refreshTokenExpiresAt: Date.now() + 600_000,
  });
  return client;
}

const truncated = () => new Response("{", { status: 200 });

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it.each([
  ["truncated JSON", truncated],
  ["missing link", () => Response.json({})],
  ["non-web link", () => Response.json({ url: "javascript:void(0)" })],
  [
    "foreign identity",
    () => Response.json({ url: "/consent", company: "https://other.example" }),
  ],
])(
  "rejects a sign-in response with %s rather than opening a page",
  async (_, body) => {
    const client = signedInClient();
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockImplementationOnce(body)
        .mockResolvedValueOnce(Response.json({ url: "/consent" })),
    );
    await expect(
      client.startSignIn(view.id, company.origin),
    ).rejects.toMatchObject({ status: 502 });
    const link = await client.startSignIn(view.id, company.origin);
    expect(client.resolveSignInUrl(link.url)).toBe(
      "https://agent.example/consent",
    );
  },
);

it.each([
  ["truncated JSON", truncated],
  ["a missing item array", () => Response.json({})],
  [
    "an unusable proposal identity",
    () =>
      Response.json({
        items: [{ ...pendingItem, proposal: { id: proposal.id } }],
      }),
  ],
])(
  "rejects %s in the inbox without publishing a false empty result",
  async (_, body) => {
    const client = signedInClient();
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockImplementationOnce(body)
        .mockResolvedValueOnce(Response.json({ items: [] })),
    );
    const inbox = new PendingReader<PendingItem[]>(10);
    const read = {
      load: (signal: AbortSignal) => client.listPending(signal),
      publish: vi.fn(),
      onError: vi.fn(),
    };
    await expect(inbox.refresh(read)).resolves.toBeUndefined();
    expect(read.publish).toHaveBeenLastCalledWith(undefined);
    expect(read.onError).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ status: 502 }),
    );
    await expect(inbox.refresh(read)).resolves.toEqual([]);
    expect(read.publish).toHaveBeenLastCalledWith([]);
  },
);

it.each(["account", "companies"])(
  "bounds a stalled %s read including the response body",
  async (route) => {
    vi.useFakeTimers();
    const client = signedInClient();
    vi.stubGlobal("fetch", () =>
      route === "account"
        ? new Promise(() => {})
        : new Response(new ReadableStream()),
    );
    const read =
      route === "account" ? client.getAccount() : client.listCompanies("en");
    const failure = expect(read).rejects.toMatchObject({ status: 504 });
    await vi.advanceTimersByTimeAsync(10_000);
    await failure;
  },
);

it.each(["headers", "body"])(
  "times out a pending read stalled at the %s and releases the coalesced readers",
  async (stalledAt) => {
    vi.useFakeTimers();
    const client = signedInClient();
    let signal: AbortSignal | undefined;
    const fetcher = vi
      .fn()
      .mockImplementationOnce((_url, options: RequestInit) => {
        signal = options.signal ?? undefined;
        return stalledAt === "headers"
          ? new Promise(() => {})
          : new Response(new ReadableStream());
      })
      .mockResolvedValueOnce(Response.json({ items: [pendingItem] }));
    vi.stubGlobal("fetch", fetcher);
    const inbox = new PendingReader<PendingItem[]>(10);
    const read = {
      load: (signal: AbortSignal) => client.listPending(signal),
      publish: vi.fn(),
      onError: vi.fn(),
    };
    const first = inbox.refresh(read);
    expect(inbox.refresh(read)).toBe(first);
    await vi.advanceTimersByTimeAsync(10_000);
    await expect(first).resolves.toBeUndefined();
    expect(signal?.aborted).toBe(true);
    expect(read.onError).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ status: 504 }),
    );
    await expect(inbox.refresh(read)).resolves.toEqual([pendingItem]);
    expect(read.publish.mock.calls).toEqual([[undefined], [[pendingItem]]]);
    expect(fetcher).toHaveBeenCalledTimes(2);
  },
);

it.each([
  ["truncated", truncated],
  [
    "foreign conversation",
    () =>
      Response.json({
        proposal: { ...proposal, state: "declined" },
        state: { ...view, id: "other" },
      }),
  ],
  [
    "foreign proposal",
    () =>
      Response.json({
        proposal: { ...proposal, state: "declined", revision: "unseen" },
        state: view,
      }),
  ],
  ["unconfirmed decision", () => Response.json({ proposal, state: view })],
])(
  "reconciles a %s decision with a read, without reporting success or resending",
  async (_, body) => {
    const client = signedInClient();
    const declined = { ...proposal, state: "declined" };
    const actual = { ...view, proposals: [declined] };
    const fetcher = vi
      .fn()
      .mockImplementationOnce(body)
      .mockResolvedValueOnce(Response.json(actual));
    vi.stubGlobal("fetch", fetcher);
    const decide = () =>
      client.decideProposal(view.id, proposal.id, {
        ...input,
        decision: "decline",
      });
    await expect(withDecisionReadback(decide)).resolves.toEqual({
      state: actual,
      error: expect.objectContaining({ status: 502 }),
    });
    await expect(decide()).rejects.toMatchObject({
      code: "decision_unconfirmed",
    });
    expect(fetcher.mock.calls.map(([, init]) => init.method)).toEqual([
      "POST",
      "GET",
    ]);
  },
);

it("surfaces a succeeded persistence hint without fabricating a receipt or sending another decision", async () => {
  const client = signedInClient();
  const fetcher = vi
    .fn()
    .mockResolvedValueOnce(
      Response.json(
        {
          code: "conversation_not_saved",
          operationState: "succeeded",
          error: "unsaved",
        },
        { status: 503 },
      ),
    )
    .mockResolvedValueOnce(Response.json(view));
  vi.stubGlobal("fetch", fetcher);
  const decide = (decision: "approve" | "decline" | "retry") =>
    client.decideProposal(view.id, proposal.id, { ...input, decision });
  await expect(withDecisionReadback(() => decide("approve"))).resolves.toEqual({
    state: view,
    error: expect.objectContaining({
      code: "conversation_not_saved",
      operationState: "succeeded",
      message: expect.stringContaining("Do not approve it again"),
    }),
  });
  await expect(decide("decline")).rejects.toMatchObject({
    code: "decision_unconfirmed",
  });
  await expect(decide("retry")).rejects.toMatchObject({
    code: "decision_unconfirmed",
  });
  expect(fetcher).toHaveBeenCalledTimes(2);
});

it("allows explicit settlement only after verifying the same uncertain proposal, without treating it as company confirmation", async () => {
  const client = signedInClient();
  const uncertain = {
    ...view,
    proposals: [{ ...proposal, state: "uncertain" }],
  };
  const settled = {
    ...proposal,
    state: "succeeded",
    userSaid: { outcome: "done", at: 1 },
  };
  const fetcher = vi
    .fn()
    .mockResolvedValueOnce(
      Response.json(
        { operationState: "uncertain", error: "Wait before trying again" },
        { status: 429, headers: { "Retry-After": "60" } },
      ),
    )
    .mockResolvedValueOnce(Response.json(uncertain))
    .mockResolvedValueOnce(Response.json(uncertain))
    .mockResolvedValueOnce(
      Response.json({
        proposal: settled,
        state: { ...view, proposals: [settled] },
      }),
    );
  vi.stubGlobal("fetch", fetcher);
  await expect(
    client.decideProposal(view.id, proposal.id, {
      ...input,
      decision: "approve",
    }),
  ).rejects.toMatchObject({
    status: 429,
    retryAfterMs: 60_000,
    operationState: "uncertain",
  });
  await expect(
    client.decideProposal(view.id, proposal.id, {
      ...input,
      decision: "retry",
    }),
  ).rejects.toMatchObject({ status: 429 });
  await expect(
    client.decideProposal(view.id, proposal.id, {
      ...input,
      decision: "settle",
      outcome: "done",
    }),
  ).resolves.toMatchObject({ proposal: { userSaid: settled.userSaid } });
  expect(fetcher.mock.calls.map(([, init]) => init.method)).toEqual([
    "POST",
    "GET",
    "GET",
    "POST",
  ]);
});

it("does not publish reconciliation after the account changes", async () => {
  const client = signedInClient();
  let resolve!: (response: Response) => void;
  const reply = new Promise<Response>((done) => {
    resolve = done;
  });
  const fetcher = vi
    .fn()
    .mockImplementationOnce(truncated)
    .mockReturnValueOnce(reply);
  vi.stubGlobal("fetch", fetcher);
  const sent = withDecisionReadback(() =>
    client.decideProposal(view.id, proposal.id, {
      ...input,
      decision: "approve",
    }),
  );
  await vi.waitFor(() => expect(fetcher).toHaveBeenCalledTimes(2));
  client.setTokens(null);
  resolve(Response.json(view));
  await expect(sent).rejects.toMatchObject({ code: "session_changed" });
});

it("preserves the sign-out no-content response", async () => {
  const client = signedInClient();
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue(new Response(null, { status: 204 })),
  );
  await expect(client.signOut()).resolves.toBeUndefined();
  expect(client.getTokens()).toBeNull();
});

it("validates the server's account session and passkey metadata", async () => {
  const client = signedInClient();
  const account = {
    id: "account",
    session: "session",
    passkeys: [{ id: "key", name: "Browser", created: 123, synced: true }],
  };
  vi.stubGlobal(
    "fetch",
    vi
      .fn()
      .mockResolvedValueOnce(Response.json({ ...account, session: "other" }))
      .mockResolvedValueOnce(Response.json(account)),
  );
  await expect(client.getAccount()).rejects.toMatchObject({ status: 502 });
  await expect(client.getAccount()).resolves.toEqual(account);
});

it("accepts a status-only decision acknowledgment without creating a visible receipt", async () => {
  const client = signedInClient();
  const redacted = {
    ...view,
    proposals: [],
    companies: [],
    removed: [company],
  };
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValueOnce(
      Response.json({
        state: redacted,
        proposal: {
          ...proposal,
          state: "succeeded",
          terms: {},
          informational: true,
          spoken: "Operation status",
        },
      }),
    ),
  );
  await expect(
    client.decideProposal(view.id, proposal.id, {
      ...input,
      decision: "approve",
    }),
  ).resolves.toMatchObject({
    state: redacted,
    proposal: {
      state: "succeeded",
      terms: {},
      informational: true,
      spoken: "",
    },
  });
});

it("waits out a pre-dispatch limit without replaying the decision", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const client = signedInClient();
  const declined = { ...proposal, state: "declined" };
  const fetcher = vi
    .fn()
    .mockResolvedValueOnce(
      Response.json(
        { code: "account_rate_limited", error: "Wait and try again." },
        { status: 429, headers: { "Retry-After": "60" } },
      ),
    )
    .mockResolvedValueOnce(
      Response.json({
        proposal: declined,
        state: { ...view, proposals: [declined] },
      }),
    );
  vi.stubGlobal("fetch", fetcher);
  const decide = () =>
    client.decideProposal(view.id, proposal.id, {
      ...input,
      decision: "decline",
    });
  await expect(decide()).rejects.toMatchObject({
    code: "account_rate_limited",
  });
  await expect(decide()).rejects.toMatchObject({ status: 429 });
  expect(fetcher).toHaveBeenCalledTimes(1);
  vi.setSystemTime(Date.now() + 60_000);
  expect(fetcher).toHaveBeenCalledTimes(1);
  await expect(decide()).resolves.toMatchObject({ proposal: declined });
});

it("keeps the Company's uncertainty and longer Retry-After after a pre-dispatch refusal", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const client = signedInClient();
  const uncertain = {
    ...view,
    proposals: [{ ...proposal, state: "uncertain" }],
  };
  const fetcher = vi
    .fn()
    .mockResolvedValueOnce(
      Response.json(
        { operationState: "uncertain", error: "Company rate limited" },
        { status: 429, headers: { "Retry-After": "120" } },
      ),
    )
    .mockResolvedValueOnce(Response.json(uncertain))
    .mockResolvedValueOnce(Response.json(uncertain))
    .mockResolvedValueOnce(
      Response.json(
        { code: "account_rate_limited", error: "Wait and try again." },
        { status: 429, headers: { "Retry-After": "60" } },
      ),
    );
  vi.stubGlobal("fetch", fetcher);
  const decide = (decision: "approve" | "retry" | "settle") =>
    client.decideProposal(view.id, proposal.id, {
      ...input,
      decision,
      ...(decision === "settle" ? { outcome: "not_done" } : {}),
    });
  await expect(decide("approve")).rejects.toMatchObject({
    operationState: "uncertain",
  });
  await expect(decide("settle")).rejects.toMatchObject({
    code: "account_rate_limited",
  });
  vi.setSystemTime(Date.now() + 60_000);
  await expect(decide("approve")).rejects.toMatchObject({
    code: "decision_unconfirmed",
  });
  await expect(decide("retry")).rejects.toMatchObject({
    status: 429,
    retryAfterMs: 60_000,
  });
  expect(fetcher).toHaveBeenCalledTimes(4);
});

it.each(["approve", "decline"] as const)(
  "allows explicit %s after a refused Retry and exact manual readback",
  async (decision) => {
    const client = signedInClient();
    const manual = { ...view, proposals: [proposal] };
    const final = {
      ...proposal,
      state: decision === "approve" ? "succeeded" : "declined",
    };
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(
        Response.json(
          {
            code: "approval_not_accepted",
            error: "Same terms",
            ...(decision === "approve" && { operationState: "uncertain" }),
          },
          { status: 409 },
        ),
      )
      .mockResolvedValueOnce(Response.json(manual))
      .mockResolvedValueOnce(
        Response.json({
          ...view,
          proposals: [{ ...proposal, revision: "other" }],
        }),
      )
      .mockResolvedValueOnce(Response.json(manual))
      .mockResolvedValueOnce(
        Response.json({
          proposal: final,
          state: { ...view, proposals: [final] },
        }),
      );
    vi.stubGlobal("fetch", fetcher);
    const decide = (action: "approve" | "decline" | "retry") =>
      client.decideProposal(view.id, proposal.id, {
        ...input,
        decision: action,
      });
    await expect(
      withDecisionReadback(() => decide("retry")),
    ).resolves.toMatchObject({
      state: manual,
      error: { code: "approval_not_accepted" },
    });
    await expect(decide("retry")).rejects.toMatchObject({
      code: "decision_unconfirmed",
    });
    await expect(decide(decision)).rejects.toMatchObject({
      code: "decision_unconfirmed",
    });
    await expect(decide(decision)).resolves.toMatchObject({ proposal: final });
    expect(fetcher.mock.calls.map((c) => c[1]?.method ?? "GET")).toEqual([
      "POST",
      "GET",
      "GET",
      "GET",
      "POST",
    ]);
  },
);

it("recovers a durable uncertain approval despite an unsaved refusal hint", async () => {
  const client = signedInClient();
  const uncertain = {
    ...view,
    proposals: [{ ...proposal, state: "uncertain" }],
  };
  const manual = { ...proposal };
  const declined = { ...proposal, state: "declined" };
  const fetcher = vi
    .fn()
    .mockResolvedValueOnce(
      Response.json(
        { operationState: "refused", code: "conversation_not_saved" },
        { status: 503 },
      ),
    )
    .mockResolvedValueOnce(Response.json(uncertain))
    .mockResolvedValueOnce(Response.json(uncertain))
    .mockResolvedValueOnce(
      Response.json({
        code: "agent_approval_declined",
        proposal: manual,
        state: { ...view, proposals: [manual] },
      }),
    )
    .mockResolvedValueOnce(
      Response.json({
        proposal: declined,
        state: { ...view, proposals: [declined] },
      }),
    );
  vi.stubGlobal("fetch", fetcher);
  const decide = (decision: "approve" | "retry" | "decline") =>
    client.decideProposal(view.id, proposal.id, { ...input, decision });
  await expect(
    withDecisionReadback(() => decide("approve")),
  ).resolves.toMatchObject({
    state: uncertain,
    error: { operationState: "refused" },
  });
  await expect(decide("approve")).rejects.toMatchObject({
    code: "decision_unconfirmed",
  });
  await expect(decide("retry")).resolves.toMatchObject({
    code: "agent_approval_declined",
    proposal: manual,
  });
  expect(fetcher).toHaveBeenCalledTimes(4);
  await expect(decide("decline")).resolves.toMatchObject({
    proposal: declined,
  });
});

it.each(["succeeded", "forged"])(
  "validates a streamed turn error's operationState (%s)",
  async (operationState) => {
    const client = signedInClient();
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValueOnce(
          new Response(
            `event: error\ndata: ${JSON.stringify({ type: "error", status: 503, code: "conversation_not_saved", error: "unsaved", operationState })}\n\n`,
            { headers: { "Content-Type": "text/event-stream" } },
          ),
        ),
    );
    const onEvent = vi.fn();
    await expect(
      client.answerChoiceStream(
        view.id,
        { answer: { approve: { ...input, proposal: proposal.id } } },
        onEvent,
      ),
    ).rejects.toMatchObject({
      code: "conversation_not_saved",
      operationState:
        operationState === "succeeded" ? operationState : undefined,
    });
    expect(onEvent).toHaveBeenCalledOnce();
    if (operationState === "succeeded")
      expect(onEvent.mock.calls[0]?.[0]).toHaveProperty(
        "operationState",
        "succeeded",
      );
    else
      expect(onEvent.mock.calls[0]?.[0]).not.toHaveProperty("operationState");
  },
);

it("allows a verified local settlement after reported success was not saved", async () => {
  const client = signedInClient();
  const uncertain = {
    ...view,
    proposals: [{ ...proposal, state: "uncertain" }],
  };
  const settled = {
    ...proposal,
    state: "succeeded",
    userSaid: { outcome: "done", at: 1 },
  };
  const fetcher = vi
    .fn()
    .mockResolvedValueOnce(
      Response.json(
        { code: "conversation_not_saved", operationState: "succeeded" },
        { status: 503 },
      ),
    )
    .mockResolvedValueOnce(Response.json(uncertain))
    .mockResolvedValueOnce(Response.json(uncertain))
    .mockResolvedValueOnce(
      Response.json({
        proposal: settled,
        state: { ...view, proposals: [settled] },
      }),
    );
  vi.stubGlobal("fetch", fetcher);
  const decide = (decision: "approve" | "decline" | "retry" | "settle") =>
    client.decideProposal(view.id, proposal.id, {
      ...input,
      decision,
      ...(decision === "settle" ? { outcome: "done" } : {}),
    });
  await expect(decide("approve")).rejects.toMatchObject({
    operationState: "succeeded",
  });
  await expect(decide("retry")).rejects.toMatchObject({
    code: "decision_unconfirmed",
  });
  await expect(decide("settle")).resolves.toMatchObject({ proposal: settled });
  await expect(decide("approve")).rejects.toMatchObject({
    code: "decision_unconfirmed",
  });
  await expect(decide("decline")).rejects.toMatchObject({
    code: "decision_unconfirmed",
  });
  expect(fetcher.mock.calls.map(([, init]) => init.method)).toEqual([
    "POST",
    "GET",
    "GET",
    "POST",
  ]);
});

it.each([
  { ...proposal, state: "uncertain", revision: "replacement" },
  { ...proposal, state: "uncertain", informational: true },
  proposal,
])(
  "rejects settlement after success when readback lacks the exact authoritative uncertain card: %j",
  async (current) => {
    const client = signedInClient();
    const currentView = { ...view, proposals: [current] };
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(
        Response.json(
          { code: "conversation_not_saved", operationState: "succeeded" },
          { status: 503 },
        ),
      )
      .mockResolvedValueOnce(Response.json(view))
      .mockResolvedValueOnce(Response.json(currentView));
    vi.stubGlobal("fetch", fetcher);
    await expect(
      client.decideProposal(view.id, proposal.id, {
        ...input,
        decision: "approve",
      }),
    ).rejects.toMatchObject({ operationState: "succeeded" });
    await expect(
      withDecisionReadback(() =>
        client.decideProposal(view.id, proposal.id, {
          ...input,
          decision: "settle",
          outcome: "done",
        }),
      ),
    ).resolves.toMatchObject({
      state: currentView,
      error: { code: "decision_unconfirmed" },
    });
    expect(fetcher.mock.calls.map(([, init]) => init.method)).toEqual([
      "POST",
      "GET",
      "GET",
    ]);
  },
);

it.each([
  () => Promise.reject(new TypeError("Connection lost")),
  () => Response.json({ code: "conversation_not_saved" }, { status: 503 }),
])(
  "does not infer pre-dispatch safety from a proposed reread after an ambiguous write",
  async (failure) => {
    const client = signedInClient();
    const fetcher = vi
      .fn()
      .mockImplementationOnce(failure)
      .mockResolvedValueOnce(Response.json(view));
    vi.stubGlobal("fetch", fetcher);
    const decide = (decision: "approve" | "decline" | "retry") =>
      client.decideProposal(view.id, proposal.id, { ...input, decision });
    await expect(
      withDecisionReadback(() => decide("approve")),
    ).resolves.toMatchObject({ state: view });
    for (const decision of ["approve", "decline", "retry"] as const)
      await expect(decide(decision)).rejects.toMatchObject({
        code: "decision_unconfirmed",
      });
    expect(fetcher.mock.calls.map(([, init]) => init.method)).toEqual([
      "POST",
      "GET",
    ]);
  },
);

it("restores manual control after a proven pre-dispatch failure only on an exact proposed reread and after cooldown", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const client = signedInClient();
  const replaced = { ...view, proposals: [{ ...proposal, revision: "r2" }] };
  const declined = { ...proposal, state: "declined" };
  const fetcher = vi
    .fn()
    .mockResolvedValueOnce(
      Response.json(
        {
          code: "conversation_not_saved",
          dispatchState: "not_dispatched",
          error: "Storage unavailable",
        },
        { status: 503, headers: { "Retry-After": "60" } },
      ),
    )
    .mockResolvedValueOnce(Response.json(view))
    .mockResolvedValueOnce(Response.json(replaced))
    .mockResolvedValueOnce(Response.json(view))
    .mockResolvedValueOnce(
      Response.json({
        proposal: declined,
        state: { ...view, proposals: [declined] },
      }),
    );
  vi.stubGlobal("fetch", fetcher);
  const decide = (decision: "approve" | "decline" | "retry") =>
    client.decideProposal(view.id, proposal.id, { ...input, decision });
  await expect(
    withDecisionReadback(() => decide("approve")),
  ).resolves.toMatchObject({
    state: view,
    error: { dispatchState: "not_dispatched", message: "Storage unavailable" },
  });
  await expect(decide("decline")).rejects.toMatchObject({
    status: 429,
    retryAfterMs: 60_000,
  });
  vi.setSystemTime(Date.now() + 60_000);
  expect(fetcher).toHaveBeenCalledTimes(2);
  await expect(decide("retry")).rejects.toMatchObject({
    code: "decision_unconfirmed",
  });
  await expect(
    withDecisionReadback(() => decide("decline")),
  ).resolves.toMatchObject({
    state: replaced,
    error: { code: "decision_unconfirmed" },
  });
  await expect(decide("decline")).resolves.toMatchObject({
    proposal: declined,
  });
  expect(fetcher.mock.calls.map(([, init]) => init.method)).toEqual([
    "POST",
    "GET",
    "GET",
    "GET",
    "POST",
  ]);
});

it("does not start an uncertainty hold for an auth failure before the decision fetch", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const client = signedInClient();
  vi.setSystemTime(Date.now() + 550_000);
  const declined = { ...proposal, state: "declined" };
  const fetcher = vi
    .fn()
    .mockResolvedValueOnce(
      Response.json({ code: "storage_unavailable" }, { status: 503 }),
    )
    .mockResolvedValueOnce(
      Response.json({
        ...client.getTokens(),
        accessToken: "next",
        accessTokenExpiresAt: Date.now() + 600_000,
        refreshToken: "next-refresh",
        refreshTokenExpiresAt: Date.now() + 600_000,
      }),
    )
    .mockResolvedValueOnce(
      Response.json({
        proposal: declined,
        state: { ...view, proposals: [declined] },
      }),
    );
  vi.stubGlobal("fetch", fetcher);
  const decide = () =>
    client.decideProposal(view.id, proposal.id, {
      ...input,
      decision: "decline",
    });
  await expect(decide()).rejects.toMatchObject({ code: "storage_unavailable" });
  expect(fetcher.mock.calls.map(([url]) => url)).toEqual([
    "/api/poppy/sessions/refresh",
  ]);
  await expect(decide()).resolves.toMatchObject({ proposal: declined });
  expect(fetcher).toHaveBeenCalledTimes(3);
});
