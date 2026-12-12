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

  it("evaluates Jev calibrated approval verification", async () => {
    const fetchMock = vi.fn(async () =>
      Response.json({
        model: "jev-1.14.0",
        answers: { explicit_approval: { type: "noul", noul: 0.35 } },
      }),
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
});
