import { describe, expect, it, vi } from "vitest";
import { createApp } from "./app.ts";

describe("voice-demo server", () => {
  it("reports config without leaking ElevenLabs key", async () => {
    const app = createApp({
      defaultTarget: "http://localhost:3000",
      elevenLabsApiKey: "sk_test_secret",
    });

    const res = await app.request("/api/config");
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      defaultTarget: string;
      allowedTargets: string[];
      hasServerElevenLabsKey: boolean;
    };
    expect(body.defaultTarget).toBe("http://localhost:3000");
    expect(body.allowedTargets).toContain("https://poppylab.dev");
    expect(body.hasServerElevenLabsKey).toBe(true);
    expect(JSON.stringify(body)).not.toContain("sk_test_secret");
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

  it("validates ElevenLabs TTS input and proxies audio stream", async () => {
    const fetchMock = vi.fn(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        expect(String(input)).toContain(
          "/text-to-speech/gD1IexrzCvsXPHUuT0s3/stream",
        );
        const headers = new Headers(init?.headers);
        expect(headers.get("xi-api-key")).toBe("sk_header_key");
        return new Response(new Uint8Array([1, 2, 3]), {
          status: 200,
          headers: { "content-type": "audio/mpeg" },
        });
      },
    );

    const app = createApp({
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    const missingKey = await app.request("/api/elevenlabs/tts", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ text: "Hola" }),
    });
    expect(missingKey.status).toBe(400);

    const okRes = await app.request("/api/elevenlabs/tts", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-elevenlabs-api-key": "sk_header_key",
      },
      body: JSON.stringify({
        text: "Hola desde Iris",
        languageCode: "es",
      }),
    });
    expect(okRes.status).toBe(200);
    expect(okRes.headers.get("content-type")).toBe("audio/mpeg");
  });

  it("supports PCM 24kHz streaming TTS and mints single-use Realtime STT tokens", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/single-use-token/realtime_scribe")) {
        return Response.json({ token: "sut_test_123" }, { status: 200 });
      }
      expect(url).toContain("output_format=pcm_24000");
      expect(url).toContain("optimize_streaming_latency=3");
      return new Response(new Uint8Array([0, 0, 1, 0]), { status: 200 });
    });

    const app = createApp({
      elevenLabsApiKey: "sk_server_key",
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    const pcmRes = await app.request("/api/elevenlabs/tts", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ text: "Hola", format: "pcm", languageCode: "es" }),
    });
    expect(pcmRes.status).toBe(200);
    expect(pcmRes.headers.get("content-type")).toBe("audio/pcm; rate=24000");

    const tokRes = await app.request("/api/elevenlabs/stt-token", {
      method: "POST",
    });
    expect(tokRes.status).toBe(200);
    expect(await tokRes.json()).toEqual({ token: "sut_test_123" });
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

  it("evaluates Jev semantic end-of-turn and calibrated approval verification", async () => {
    const fetchMock = vi.fn(
      async (_input: RequestInfo | URL, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body)) as {
          questions: Record<string, unknown>;
        };
        if ("complete" in body.questions) {
          return Response.json({
            model: "jev-1.14.0",
            answers: { complete: { type: "noul", noul: 0.91 } },
          });
        }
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

    const turnEnd = await app.request("/api/jev/turn-end", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ text: "El de las 9:45", language: "es" }),
    });
    expect(turnEnd.status).toBe(200);
    expect(await turnEnd.json()).toEqual({ enabled: true, complete: 0.91 });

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
