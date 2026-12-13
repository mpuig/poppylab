import { COMPLETE } from "@poppy-lab/pap-agent/system-one";
import { describe, expect, it, vi } from "vitest";
import { createApp } from "./app.ts";

describe("voice-demo server", () => {
  it("reports config without leaking API keys", async () => {
    const app = createApp({
      defaultTarget: "http://localhost:3000",
      openAiApiKey: "sk_test_secret",
      typeSafeApiKey: "ts_test_secret",
    });

    const res = await app.request("/api/config");
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      defaultTarget: string;
      allowedTargets: string[];
      hasServerOpenAiKey: boolean;
      hasServerJevKey: boolean;
    };
    expect(body.defaultTarget).toBe("http://localhost:3000");
    expect(body.allowedTargets).toContain("https://poppylab.dev");
    expect(body.hasServerOpenAiKey).toBe(true);
    expect(body.hasServerJevKey).toBe(true);
    expect(JSON.stringify(body)).not.toContain("sk_test_secret");
    expect(JSON.stringify(body)).not.toContain("ts_test_secret");
  });

  it("rejects non-allowlisted Poppy targets", async () => {
    const app = createApp({ fetchImpl: vi.fn() });
    const res = await app.request("/api/poppy/companies", {
      headers: { "x-poppy-target": "https://evil.example" },
    });
    expect(res.status).toBe(400);
    const body = (await res.json()) as { code: string };
    expect(body.code).toBe("invalid_target");
  });

  it("proxies /api/poppy/* stripping Origin and Cookie headers", async () => {
    const fetchMock = vi.fn(
      async (_input: RequestInfo | URL, init?: RequestInit) => {
        const headers = new Headers(init?.headers);
        expect(headers.get("origin")).toBeNull();
        expect(headers.get("cookie")).toBeNull();
        expect(headers.get("authorization")).toBe("Bearer poppy_at.test");
        return Response.json({ id: "conv_123" }, { status: 201 });
      },
    );

    const app = createApp({
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    const res = await app.request("/api/poppy/conversations", {
      method: "POST",
      headers: {
        "x-poppy-target": "https://poppylab.dev",
        origin: "http://localhost:4600",
        cookie: "session=abc",
        authorization: "Bearer poppy_at.test",
        "content-type": "application/json",
      },
      body: JSON.stringify({}),
    });

    expect(res.status).toBe(201);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const calledUrl = String(fetchMock.mock.calls[0]?.[0]);
    expect(calledUrl).toBe("https://poppylab.dev/api/v1/conversations");
  });

  it("mints OpenAI Realtime WebRTC session secrets without leaking API key", async () => {
    const fetchMock = vi.fn(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        expect(String(input)).toContain("/v1/realtime/client_secrets");
        const headers = new Headers(init?.headers);
        expect(headers.get("authorization")).toBe("Bearer sk_openai_test");
        return Response.json(
          { value: "ek_test_realtime_123", expires_at: 1999999999 },
          { status: 200 },
        );
      },
    );

    const app = createApp({
      openAiApiKey: "sk_openai_test",
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    const res = await app.request("/api/realtime/session", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ language: "es", voice: "marin" }),
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      token: "ek_test_realtime_123",
      expiresAt: 1999999999,
      instructions: expect.stringContaining("<role>"),
    });
  });

  it.each([false, true])(
    "configures real response and interruption ownership (Jev turn end: %s)",
    async (jevTurnEnd) => {
      const app = createApp({
        openAiApiKey: "sk_test",
        fetchImpl: async (_url, init) => {
          const body = JSON.parse(String(init?.body));
          expect(body.session.audio.input.turn_detection).toMatchObject({
            type: "semantic_vad",
            create_response: !jevTurnEnd,
            interrupt_response: !jevTurnEnd,
          });
          return Response.json({ value: "ek_test" });
        },
      });
      const response = await app.request("/api/realtime/session", {
        method: "POST",
        body: JSON.stringify({ jevTurnEnd }),
      });
      expect(response.ok).toBe(true);
    },
  );

  it("uses COMPLETE and BYOK for the Jev turn-end endpoint", async () => {
    const app = createApp({
      typeSafeApiKey: "server",
      fetchImpl: async (_url, init) => {
        const body = JSON.parse(String(init?.body));
        expect(body.questions.complete.instructions).toBe(COMPLETE);
        expect(new Headers(init?.headers).get("authorization")).toBe(
          "Bearer byo",
        );
        return Response.json({ answers: { complete: { noul: 0.9 } } });
      },
    });
    const response = await app.request("/api/jev/turn-end", {
      method: "POST",
      headers: { "x-typesafe-api-key": "byo" },
      body: JSON.stringify({ text: "Where are my groceries?" }),
    });
    expect(await response.json()).toEqual({ enabled: true, complete: 0.9 });
  });

  it("sends the transcript tail for turn-end detection without splitting a surrogate pair", async () => {
    const tail = "I actually need to add one more thing, which is";
    const windowTail = "x".repeat(499 - tail.length) + tail;
    const fetchImpl = vi.fn<typeof fetch>(async (_url, init) => {
      const body = JSON.parse(String(init?.body));
      expect(body.state.transcript).toBe(windowTail);
      return Response.json({ answers: { complete: { noul: 0.1 } } });
    });
    const app = createApp({ typeSafeApiKey: "server", fetchImpl });
    const response = await app.request("/api/jev/turn-end", {
      method: "POST",
      body: JSON.stringify({ text: `${"Done. ".repeat(90)}🙂${windowTail}` }),
    });
    expect(await response.json()).toEqual({ enabled: true, complete: 0.1 });
    expect(fetchImpl).toHaveBeenCalledOnce();
  });

  it.each(["userText", "proposalSummary"])(
    "rejects oversized %s rather than validating a prefix",
    async (field) => {
      const fetchImpl = vi.fn<typeof fetch>(async () =>
        Response.json({ answers: { explicit_approval: { noul: 0.99 } } }),
      );
      const app = createApp({ typeSafeApiKey: "server", fetchImpl });
      const response = await app.request("/api/jev/verify-approval", {
        method: "POST",
        body: JSON.stringify({
          userText: "I approve moving my recurring delivery to Saturday.",
          proposalSummary:
            "Move the delivery from Tuesday to Saturday at no charge.",
          [field]: `${"I approve moving my recurring delivery to Saturday. ".repeat(11)}Wait, not this one.`,
        }),
      });
      expect(await response.json()).toEqual({
        enabled: true,
        approved: false,
        probability: 0,
      });
      expect(fetchImpl).not.toHaveBeenCalled();
    },
  );

  it.each([502, 200])(
    "never returns an approved verdict for a failed or malformed upstream (%s)",
    async (status) => {
      const app = createApp({
        typeSafeApiKey: "server",
        fetchImpl: async () =>
          Response.json(
            { answers: { explicit_approval: { noul: 7 } } },
            { status },
          ),
      });
      const response = await app.request("/api/jev/verify-approval", {
        method: "POST",
        body: JSON.stringify({
          userText: "yes",
          proposalSummary: "Move the delivery",
        }),
      });
      expect(await response.json()).toEqual({
        enabled: false,
        approved: false,
      });
    },
  );

  it("evaluates Jev calibrated approval verification", async () => {
    const fetchMock = vi.fn(
      async (_url: RequestInfo | URL, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body));
        expect(body.questions.explicit_approval.instructions).toContain(
          "Require an explicit instruction to execute the proposed action",
        );
        expect(body.questions.explicit_approval.instructions).not.toContain(
          "execute the payment",
        );
        return Response.json({
          model: "jev-1.14.0",
          answers: { explicit_approval: { type: "noul", noul: 0.35 } },
        });
      },
    );

    const app = createApp({
      typeSafeApiKey: "ts_test_key",
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    const verify = await app.request("/api/jev/verify-approval", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        userText: "mmm no sé",
        proposalSummary: "Book NA 601 for $244",
      }),
    });
    expect(verify.status).toBe(200);
    expect(await verify.json()).toEqual({
      enabled: true,
      approved: false,
      probability: 0.35,
    });
  });

  it("performs live web search via OpenAI Responses API", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      expect(String(input)).toContain("/v1/responses");
      return Response.json({
        output: [
          {
            type: "message",
            content: [
              {
                type: "output_text",
                text: "1 euro equivale a 1,09 dólares.",
                annotations: [
                  { title: "XRates", url: "https://xrates.example/eur-usd" },
                ],
              },
            ],
          },
        ],
      });
    });

    const app = createApp({
      openAiApiKey: "sk_openai_test",
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    const res = await app.request("/api/web-search", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ query: "cambio euro dolar hoy", language: "es" }),
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      answer: "1 euro equivale a 1,09 dólares.",
      sources: [{ title: "XRates", url: "https://xrates.example/eur-usd" }],
    });
  });

  it("reads public HTTPS webpages and blocks private URLs at /api/web-read", async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(
          "<html><head><title>News Story</title></head><body><script>bad()</script><article><p>This is a full news article paragraph with real details.</p></article></body></html>",
          { status: 200, headers: { "content-type": "text/html" } },
        ),
    );

    const app = createApp({ fetchImpl: fetchMock as unknown as typeof fetch });

    const blocked = await app.request("/api/web-read", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ url: "http://127.0.0.1:3000/secret" }),
    });
    expect(blocked.status).toBe(400);

    const ok = await app.request("/api/web-read", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ url: "https://news.example/story" }),
    });
    expect(ok.status).toBe(200);
    const body = (await ok.json()) as { title: string; excerpt: string };
    expect(body.title).toBe("News Story");
    expect(body.excerpt).toContain("full news article paragraph");
    expect(body.excerpt).not.toContain("bad()");
  });

  it("requests PAP 1.0 task discovery without forwarding credentials", async () => {
    const fetchMock = vi.fn(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        expect(String(input)).toContain("/v1/discover");
        expect(init?.method).toBe("POST");
        expect(new Headers(init?.headers).has("cookie")).toBe(false);
        expect(JSON.parse(String(init?.body))).toMatchObject({
          intent: "flights",
          requirements: {
            protocol: "1.0",
            channels: ["mcp"],
            explicitApproval: true,
          },
        });
        return Response.json({
          services: [
            { name: "Northwind Air", domain: "airline-demo.poppylab.dev" },
          ],
          total: 1,
        });
      },
    );

    const app = createApp({ fetchImpl: fetchMock as unknown as typeof fetch });
    const res = await app.request("/api/directory", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        query: "flights",
        channels: ["mcp"],
        explicitApproval: true,
      }),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { mode: string; total: number };
    expect(body.mode).toBe("search");
    expect(body.total).toBe(1);
  });

  it("keeps the directory's address and errors out of its answers", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const post = (fetchImpl: () => unknown, body: object) =>
      createApp({
        fetchImpl: fetchImpl as unknown as typeof fetch,
        directoryUrl: "https://directory.internal.example",
      }).request("/api/directory", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });

    // The directory can't be reached.
    const unreachable = await post(
      async () => {
        throw new TypeError("connect ECONNREFUSED 10.0.0.7:443");
      },
      { query: "flights" },
    );
    expect(unreachable.status).toBe(502);
    expect(await unreachable.json()).toEqual({
      code: "directory_unreachable",
      error: "Poppy Directory is not reachable.",
    });

    // A probe the directory itself fails is the directory's failure (502),
    // not a verdict on the probed site (422).
    const probeDown = await post(
      async () => new Response("down", { status: 500 }),
      { probe_url: "https://shop.example" },
    );
    expect(probeDown.status).toBe(502);
    const probeNo = await post(
      async () => Response.json({ found: false }, { status: 404 }),
      { probe_url: "https://shop.example" },
    );
    expect(probeNo.status).toBe(422);
    // The directory refusing the request is its own failure too.
    const probeLimited = await post(
      async () => Response.json({ error: "slow down" }, { status: 429 }),
      { probe_url: "https://shop.example" },
    );
    expect(probeLimited.status).toBe(502);
    expect(await probeLimited.json()).toEqual({
      code: "directory_error",
      error: "Poppy Directory request failed.",
    });

    // A site that isn't there is an answer, not an error to log.
    expect(warn.mock.calls.map(([entry]) => entry)).toEqual([
      { event: "voice_directory_error", mode: "search", error: "TypeError" },
      { event: "voice_directory_error", mode: "probe", status: 500 },
      { event: "voice_directory_error", mode: "probe", status: 429 },
    ]);
    warn.mockRestore();
  });

  it("gives a probe a timeout and follows no redirect", async () => {
    const timeout = vi.spyOn(AbortSignal, "timeout");
    let seen: RequestInit | undefined;
    const app = createApp({
      fetchImpl: (async (_input: RequestInfo | URL, init?: RequestInit) => {
        seen = init;
        return Response.json({ found: true });
      }) as unknown as typeof fetch,
    });
    const res = await app.request("/api/directory", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ probe_url: "https://shop.example" }),
    });
    expect(res.status).toBe(200);
    expect(seen?.redirect).toBe("error");
    expect(timeout).toHaveBeenCalledWith(10000);
    timeout.mockRestore();
  });
});
