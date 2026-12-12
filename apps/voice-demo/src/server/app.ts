import { Hono } from "hono";
import { readFile } from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";

const DEFAULT_ALLOWED_TARGETS = [
  "http://localhost:3000",
  "http://127.0.0.1:3000",
  "https://poppylab.dev",
];

const ELEVENLABS_BASE = "https://api.elevenlabs.io/v1";
const OPENAI_REALTIME_SECRETS_URL =
  "https://api.openai.com/v1/realtime/client_secrets";
const OPENAI_RESPONSES_URL = "https://api.openai.com/v1/responses";
const JEV_SYSTEM_ONE_URL = "https://api.typesafe.ai/v1/systemone";

export type AppOptions = {
  clientDir?: string;
  defaultTarget?: string;
  allowedTargets?: string[];
  elevenLabsApiKey?: string;
  openAiApiKey?: string;
  typeSafeApiKey?: string;
  fetchImpl?: typeof fetch;
};

export function normalizeOrigin(raw: string): string | null {
  try {
    const parsed = new URL(raw.trim());
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return null;
    }
    return parsed.origin;
  } catch {
    return null;
  }
}

export function isLocalTarget(origin: string): boolean {
  try {
    const { hostname, protocol } = new URL(origin);
    return (
      protocol === "http:" &&
      (hostname === "localhost" || hostname === "127.0.0.1")
    );
  } catch {
    return false;
  }
}

function isPasskeyRoute(subPath: string): boolean {
  return (
    subPath.startsWith("/accounts") ||
    subPath.startsWith("/sessions") ||
    subPath.startsWith("/account/step-up") ||
    subPath.startsWith("/account/passkeys")
  );
}

/**
 * Proxies a request to a local HTTP server while forwarding the browser's
 * `Host` header so WebAuthn `relyingParty(request.url)` in local development
 * matches the browser's origin (`http://localhost:4600`).
 */
function proxyLocalWithHost(
  targetUrl: URL,
  method: string,
  headers: Record<string, string>,
  body: Buffer | null,
  signal: AbortSignal,
): Promise<Response> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: targetUrl.hostname,
        port: targetUrl.port || 80,
        path: `${targetUrl.pathname}${targetUrl.search}`,
        method,
        headers,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => chunks.push(chunk));
        res.on("end", () => {
          const outHeaders = new Headers();
          for (const [k, v] of Object.entries(res.headers)) {
            if (v === undefined) continue;
            if (
              k.toLowerCase() === "transfer-encoding" ||
              k.toLowerCase() === "connection" ||
              k.toLowerCase() === "content-length"
            ) {
              continue;
            }
            if (Array.isArray(v)) {
              for (const item of v) outHeaders.append(k, item);
            } else {
              outHeaders.set(k, v);
            }
          }
          resolve(
            new Response(Buffer.concat(chunks), {
              status: res.statusCode ?? 502,
              headers: outHeaders,
            }),
          );
        });
        res.on("error", reject);
      },
    );

    const onAbort = () => {
      req.destroy();
      reject(new Error("Request aborted"));
    };
    signal.addEventListener("abort", onAbort, { once: true });
    req.on("error", (err) => {
      signal.removeEventListener("abort", onAbort);
      reject(err);
    });
    req.on("close", () => {
      signal.removeEventListener("abort", onAbort);
    });

    if (body && body.length > 0) {
      req.write(body);
    }
    req.end();
  });
}

function indexHtml(): string {
  return `<!doctype html>
<html lang="es">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>Poppy Voice — Iris External Client</title>
    <link rel="preconnect" href="https://fonts.googleapis.com" />
    <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
    <link
      href="https://fonts.googleapis.com/css2?family=Hanken+Grotesk:wght@400;500;600;700&family=STIX+Two+Text:wght@400;500;600&display=swap"
      rel="stylesheet"
    />
    <link rel="stylesheet" href="/assets/app.css" />
  </head>
  <body>
    <div id="root"></div>
    <script type="module" src="/assets/app.js"></script>
  </body>
</html>`;
}

export function createApp(options: AppOptions = {}): Hono {
  const app = new Hono();
  const rootDir = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    "../..",
  );
  const clientDir = options.clientDir ?? path.join(rootDir, "dist", "client");
  const fetchFn = options.fetchImpl ?? fetch;

  const envAllowed = (process.env.POPPY_ALLOWED_TARGETS ?? "")
    .split(",")
    .map(normalizeOrigin)
    .filter((v): v is string => v !== null);

  const allowedTargets = Array.from(
    new Set(
      (options.allowedTargets ?? [...DEFAULT_ALLOWED_TARGETS, ...envAllowed])
        .map(normalizeOrigin)
        .filter((v): v is string => v !== null),
    ),
  );

  const configuredDefault = normalizeOrigin(
    options.defaultTarget ??
      process.env.POPPY_TARGET ??
      "http://localhost:3000",
  );
  const defaultTarget =
    configuredDefault && allowedTargets.includes(configuredDefault)
      ? configuredDefault
      : (allowedTargets[0] ?? "http://localhost:3000");

  const getElevenLabsKey = (headerKey: string | undefined): string | null => {
    const fromHeader = headerKey?.trim();
    if (fromHeader) return fromHeader;
    const fromEnv = (
      options.elevenLabsApiKey ??
      process.env.ELEVENLABS_API_KEY ??
      ""
    ).trim();
    return fromEnv || null;
  };

  const getOpenAiKey = (headerKey: string | undefined): string | null => {
    const fromHeader = headerKey?.trim();
    if (fromHeader) return fromHeader;
    const fromEnv = (
      options.openAiApiKey ??
      process.env.OPENAI_API_KEY ??
      ""
    ).trim();
    return fromEnv || null;
  };

  const getTypeSafeKey = (): string | null => {
    const fromEnv = (
      options.typeSafeApiKey ??
      process.env.TYPESAFE_API_KEY ??
      ""
    ).trim();
    return fromEnv || null;
  };

  app.get("/api/config", (c) => {
    const elKey = (
      options.elevenLabsApiKey ??
      process.env.ELEVENLABS_API_KEY ??
      ""
    ).trim();
    const oaiKey = (
      options.openAiApiKey ??
      process.env.OPENAI_API_KEY ??
      ""
    ).trim();
    const jevKey = getTypeSafeKey();
    return c.json({
      defaultTarget,
      allowedTargets,
      hasServerElevenLabsKey: elKey.length > 0,
      hasServerOpenAiKey: oaiKey.length > 0,
      hasServerJevKey: jevKey !== null,
    });
  });

  // External-client proxy to Poppy Lab /api/v1/* (strips Origin/Cookie so Poppy
  // treats this web demo strictly as an external client app).
  app.all("/api/poppy/*", async (c) => {
    const rawTarget = c.req.header("x-poppy-target") ?? defaultTarget;
    const targetOrigin = normalizeOrigin(rawTarget);
    if (!targetOrigin || !allowedTargets.includes(targetOrigin)) {
      return c.json(
        {
          code: "invalid_target",
          error: "Target Poppy server is not in the allowed list.",
        },
        400,
      );
    }

    const reqUrl = new URL(c.req.url);
    const subPath = reqUrl.pathname.replace(/^\/api\/poppy/, "") || "/";
    const upstreamUrl = new URL(
      `/api/v1${subPath}${reqUrl.search}`,
      targetOrigin,
    );

    const forwardHeaders: Record<string, string> = {};
    for (const name of [
      "authorization",
      "accept",
      "content-type",
      "poppy-step-up",
      "poppy-voice",
    ]) {
      const value = c.req.header(name);
      if (value) forwardHeaders[name] = value;
    }

    const method = c.req.method.toUpperCase();
    const hasBody = method !== "GET" && method !== "HEAD";
    let bodyBuffer = hasBody ? Buffer.from(await c.req.arrayBuffer()) : null;

    // If the browser omitted `model.apiKey` for openai-compatible turns, inject
    // the server's OPENAI_API_KEY here so secrets never need to reach the browser.
    if (
      bodyBuffer &&
      method === "POST" &&
      (subPath.endsWith("/messages") || subPath.endsWith("/answers")) &&
      (forwardHeaders["content-type"] ?? "").includes("application/json")
    ) {
      const serverOpenAiKey = getOpenAiKey(undefined);
      if (serverOpenAiKey) {
        try {
          const parsed = JSON.parse(bodyBuffer.toString("utf8")) as {
            model?: { provider?: string; apiKey?: string };
          };
          if (
            parsed.model?.provider === "openai-compatible" &&
            !parsed.model.apiKey?.trim()
          ) {
            parsed.model.apiKey = serverOpenAiKey;
            bodyBuffer = Buffer.from(JSON.stringify(parsed), "utf8");
          }
        } catch {
          // Leave body untouched if not valid JSON
        }
      }
    }

    try {
      // For local dev passkey ceremonies, forward the browser's Host header so
      // relyingParty(request.url) matches http://localhost:<port>.
      if (
        isLocalTarget(targetOrigin) &&
        isPasskeyRoute(subPath) &&
        !options.fetchImpl
      ) {
        const browserHost = c.req.header("host");
        if (browserHost) {
          forwardHeaders["host"] = browserHost;
        }
        return await proxyLocalWithHost(
          upstreamUrl,
          method,
          forwardHeaders,
          bodyBuffer,
          c.req.raw.signal,
        );
      }

      const upstreamInit: RequestInit = {
        method,
        headers: forwardHeaders,
        signal: c.req.raw.signal,
      };
      if (bodyBuffer && bodyBuffer.length > 0) {
        upstreamInit.body = new Uint8Array(bodyBuffer);
      }
      const upstream = await fetchFn(upstreamUrl, upstreamInit);

      const outHeaders = new Headers();
      upstream.headers.forEach((value, key) => {
        const lower = key.toLowerCase();
        if (
          lower === "transfer-encoding" ||
          lower === "connection" ||
          lower === "content-encoding" ||
          lower === "set-cookie"
        ) {
          return;
        }
        outHeaders.append(key, value);
      });
      if (outHeaders.get("content-type")?.includes("text/event-stream")) {
        outHeaders.set("cache-control", "no-cache, no-transform");
      }

      return new Response(upstream.body, {
        status: upstream.status,
        headers: outHeaders,
      });
    } catch (err) {
      if (c.req.raw.signal.aborted) {
        return new Response(null, { status: 499 });
      }
      const message =
        err instanceof Error ? err.message : "Could not reach Poppy server.";
      return c.json(
        {
          code: "upstream_unreachable",
          error: `Could not reach ${targetOrigin}: ${message}`,
        },
        502,
      );
    }
  });

  // ElevenLabs Voices list
  app.get("/api/elevenlabs/voices", async (c) => {
    const apiKey = getElevenLabsKey(c.req.header("x-elevenlabs-api-key"));
    if (!apiKey) {
      return c.json(
        {
          code: "missing_elevenlabs_key",
          error: "ElevenLabs API key is not configured.",
        },
        400,
      );
    }

    try {
      const upstream = await fetchFn(`${ELEVENLABS_BASE}/voices`, {
        headers: { "xi-api-key": apiKey },
        signal: c.req.raw.signal,
      });
      if (!upstream.ok) {
        const detail = await upstream.text().catch(() => "");
        return c.json(
          {
            code: "elevenlabs_error",
            error: `ElevenLabs voices failed (${upstream.status})${detail ? `: ${detail.slice(0, 200)}` : ""}`,
          },
          upstream.status === 401 ? 401 : 502,
        );
      }
      const data = (await upstream.json()) as {
        voices?: Array<{
          voice_id: string;
          name: string;
          category?: string;
          labels?: Record<string, string>;
          preview_url?: string;
        }>;
      };
      const voices = (data.voices ?? []).map((v) => ({
        voice_id: v.voice_id,
        name: v.name,
        category: v.category,
        labels: v.labels,
        preview_url: v.preview_url,
      }));
      return c.json({ voices });
    } catch (err) {
      const message =
        err instanceof Error ? err.message : "ElevenLabs request failed.";
      return c.json({ code: "elevenlabs_unreachable", error: message }, 502);
    }
  });

  // ElevenLabs Text-to-Speech (streaming audio/mpeg)
  app.post("/api/elevenlabs/tts", async (c) => {
    const apiKey = getElevenLabsKey(c.req.header("x-elevenlabs-api-key"));
    if (!apiKey) {
      return c.json(
        {
          code: "missing_elevenlabs_key",
          error: "ElevenLabs API key is not configured.",
        },
        400,
      );
    }

    let payload: {
      text?: unknown;
      voiceId?: unknown;
      modelId?: unknown;
      languageCode?: unknown;
      format?: unknown;
    };
    try {
      payload = await c.req.json();
    } catch {
      return c.json(
        { code: "invalid_request", error: "Invalid JSON body." },
        400,
      );
    }

    const text = typeof payload.text === "string" ? payload.text.trim() : "";
    const voiceId =
      typeof payload.voiceId === "string" &&
      /^[A-Za-z0-9_-]{8,64}$/.test(payload.voiceId)
        ? payload.voiceId
        : "gD1IexrzCvsXPHUuT0s3"; // Sara Martin (Spanish default)
    const modelId =
      typeof payload.modelId === "string" && payload.modelId.trim()
        ? payload.modelId.trim()
        : "eleven_flash_v2_5";
    const languageCode =
      typeof payload.languageCode === "string" &&
      /^[a-z]{2}$/.test(payload.languageCode)
        ? payload.languageCode
        : undefined;
    const isPcm = payload.format === "pcm";

    if (!text) {
      return c.json(
        { code: "invalid_request", error: "text must be a non-empty string." },
        400,
      );
    }

    const body: Record<string, unknown> = {
      text: text.slice(0, 2500),
      model_id: modelId,
      voice_settings: {
        stability: 0.45,
        similarity_boost: 0.78,
      },
    };
    // eleven_flash_v2_5 supports language_code enforcement
    if (languageCode && modelId === "eleven_flash_v2_5") {
      body.language_code = languageCode;
    }

    const outputFormat = isPcm ? "pcm_24000" : "mp3_44100_128";
    const acceptHeader = isPcm ? "application/octet-stream" : "audio/mpeg";

    try {
      const upstream = await fetchFn(
        `${ELEVENLABS_BASE}/text-to-speech/${encodeURIComponent(voiceId)}/stream?output_format=${outputFormat}&optimize_streaming_latency=3`,
        {
          method: "POST",
          headers: {
            "xi-api-key": apiKey,
            "content-type": "application/json",
            accept: acceptHeader,
          },
          body: JSON.stringify(body),
          signal: c.req.raw.signal,
        },
      );

      if (!upstream.ok) {
        const detail = await upstream.text().catch(() => "");
        return c.json(
          {
            code: "elevenlabs_tts_error",
            error: `ElevenLabs TTS failed (${upstream.status})${detail ? `: ${detail.slice(0, 200)}` : ""}`,
          },
          upstream.status === 401 ? 401 : 502,
        );
      }

      return new Response(upstream.body, {
        status: 200,
        headers: {
          "content-type": isPcm
            ? "audio/pcm; rate=24000"
            : (upstream.headers.get("content-type") ?? "audio/mpeg"),
          "cache-control": "no-store",
        },
      });
    } catch (err) {
      const message =
        err instanceof Error ? err.message : "ElevenLabs TTS failed.";
      return c.json({ code: "elevenlabs_unreachable", error: message }, 502);
    }
  });

  // ElevenLabs single-use token for Realtime Scribe WebSocket STT
  app.post("/api/elevenlabs/stt-token", async (c) => {
    const apiKey = getElevenLabsKey(c.req.header("x-elevenlabs-api-key"));
    if (!apiKey) {
      return c.json(
        {
          code: "missing_elevenlabs_key",
          error: "ElevenLabs API key is not configured.",
        },
        400,
      );
    }

    try {
      const upstream = await fetchFn(
        `${ELEVENLABS_BASE}/single-use-token/realtime_scribe`,
        {
          method: "POST",
          headers: { "xi-api-key": apiKey },
          signal: c.req.raw.signal,
        },
      );
      if (!upstream.ok) {
        const detail = await upstream.text().catch(() => "");
        return c.json(
          {
            code: "elevenlabs_token_error",
            error: `ElevenLabs realtime token failed (${upstream.status})${detail ? `: ${detail.slice(0, 200)}` : ""}`,
          },
          upstream.status === 401 ? 401 : 502,
        );
      }
      const data = (await upstream.json()) as { token?: string };
      if (!data.token) {
        return c.json(
          {
            code: "elevenlabs_token_error",
            error: "ElevenLabs did not return a realtime token.",
          },
          502,
        );
      }
      return c.json({ token: data.token }, 200, {
        "cache-control": "no-store",
      });
    } catch (err) {
      const message =
        err instanceof Error ? err.message : "ElevenLabs token request failed.";
      return c.json({ code: "elevenlabs_unreachable", error: message }, 502);
    }
  });

  // ElevenLabs Speech-to-Text (Scribe)
  app.post("/api/elevenlabs/stt", async (c) => {
    const apiKey = getElevenLabsKey(c.req.header("x-elevenlabs-api-key"));
    if (!apiKey) {
      return c.json(
        {
          code: "missing_elevenlabs_key",
          error: "ElevenLabs API key is not configured.",
        },
        400,
      );
    }

    let formData: FormData;
    try {
      formData = await c.req.formData();
    } catch {
      return c.json(
        { code: "invalid_request", error: "Expected multipart/form-data." },
        400,
      );
    }

    const file = formData.get("file");
    if (!(file instanceof File) || file.size === 0) {
      return c.json(
        { code: "invalid_request", error: "Audio file is required." },
        400,
      );
    }

    const modelIdRaw = formData.get("model_id");
    const modelId =
      typeof modelIdRaw === "string" && modelIdRaw.trim()
        ? modelIdRaw.trim()
        : "scribe_v1";

    const langRaw = formData.get("language_code");
    const languageCode =
      typeof langRaw === "string" && /^[a-z]{2,3}$/.test(langRaw.trim())
        ? langRaw.trim()
        : undefined;

    const outbound = new FormData();
    outbound.append("file", file, file.name || "audio.webm");
    outbound.append("model_id", modelId);
    if (languageCode) {
      outbound.append("language_code", languageCode);
    }

    try {
      const upstream = await fetchFn(`${ELEVENLABS_BASE}/speech-to-text`, {
        method: "POST",
        headers: {
          "xi-api-key": apiKey,
        },
        body: outbound,
        signal: c.req.raw.signal,
      });

      if (!upstream.ok) {
        const detail = await upstream.text().catch(() => "");
        return c.json(
          {
            code: "elevenlabs_stt_error",
            error: `ElevenLabs STT failed (${upstream.status})${detail ? `: ${detail.slice(0, 200)}` : ""}`,
          },
          upstream.status === 401 ? 401 : 502,
        );
      }

      const data = (await upstream.json()) as {
        text?: string;
        language_code?: string;
      };
      return c.json({
        text: (data.text ?? "").trim(),
        language_code: data.language_code,
      });
    } catch (err) {
      const message =
        err instanceof Error ? err.message : "ElevenLabs STT failed.";
      return c.json({ code: "elevenlabs_unreachable", error: message }, 502);
    }
  });

  // OpenAI Realtime WebRTC ephemeral session token (full-duplex native voice)
  app.post("/api/realtime/session", async (c) => {
    const apiKey = getOpenAiKey(c.req.header("x-openai-api-key"));
    if (!apiKey) {
      return c.json(
        {
          code: "missing_openai_key",
          error:
            "OpenAI API key is not configured (set OPENAI_API_KEY in .env.local or Settings).",
        },
        400,
      );
    }

    let payload: { language?: unknown; voice?: unknown } = {};
    try {
      payload = (await c.req.json()) as {
        language?: unknown;
        voice?: unknown;
      };
    } catch {
      // Optional JSON body
    }

    const lang =
      payload.language === "en" ||
      payload.language === "ca" ||
      payload.language === "fr"
        ? payload.language
        : "es";
    const voice =
      typeof payload.voice === "string" && /^[a-z]{3,20}$/.test(payload.voice)
        ? payload.voice
        : "marin";

    const langDirective =
      lang === "es"
        ? "Speak in natural Peninsular Spanish (español de España): use Spain's accent, phrasing, and vocabulary (e.g. 'ya te he abierto', 'he mirado', 'vale', 'genial', 'perfecto', 'venga'; avoid Latin American forms like 'ya abrí', 'checar', 'acá', 'platicar', 'ustedes')."
        : lang === "ca"
          ? "Speak in natural Catalan (català central), concise and conversational."
          : lang === "fr"
            ? "Speak in natural Metropolitan French, concise and conversational."
            : "Speak in natural, concise, conversational English.";

    const instructions = [
      `You are Iris, a warm, sharp personal voice assistant connected to Poppy (Personal Agent Protocol 1.0).`,
      langDirective,
      `You are in a live full-duplex voice conversation: be direct, concise, and never redundant. Use 1 short sentence whenever possible (at most 2). Do not repeat back what the user just said, do not use filler clichés, and never read lists or markdown.`,
      `Guide the user cleanly to the next concrete step (e.g., after sharing flight options, ask which one they want or if they want to book it).`,
      `You can connect to five demo Companies through Poppy: Juniper Market (groceries), Lantern Noodle Bar (food delivery), Harborline Bank (banking), Northwind Air (airline: airports, flights on any date in the next year, cheapest dates, bookings, seats, bags, upgrades), and Fernwick Power & Light (electricity bills).`,
      `CRITICAL: Whenever the user asks for real information or actions at any Company (what products/items they sell, what else can be added, airports, flights, dates, bookings, orders, balances, bills, changes), ALWAYS call ask_poppy_agent first. NEVER guess or invent products, categories, prices, schedules, or booking references from memory.`,
      `For live real-world general information outside the Poppy Companies (current weather, exchange rates, news, public facts, real places), call web_search and summarize the result in 1–2 spoken sentences without reading raw URLs.`,
      `Before calling a slow tool, say a very brief natural cue (e.g. "Un segundo, lo miro" / "One sec, checking") without over-explaining.`,
      `When ask_poppy_agent reports that a Company sign-in is needed, ask briefly if they want you to open it; when they say yes, call open_company_signin (use access="write" when they want to book, pay, transfer, or change something) and simply say the consent page is open and you will continue automatically once they finish — do not ask them to notify you.`,
      `When ask_poppy_agent returns a pending Operations v3 proposal awaiting approval, state the key terms and total cost in one short sentence and ask for explicit confirmation. Only call decide_proposal after the user clearly approves or declines.`,
    ].join(" ");

    const sessionPayload = {
      session: {
        type: "realtime",
        model: "gpt-realtime",
        instructions,
        audio: {
          input: {
            transcription: {
              model: "gpt-4o-mini-transcribe",
              language: lang,
            },
            turn_detection: {
              type: "semantic_vad",
              eagerness: "medium",
              interrupt_response: true,
              create_response: true,
            },
          },
          output: {
            voice,
          },
        },
        tools: [
          {
            type: "function",
            name: "ask_poppy_agent",
            description:
              "Send a request to Poppy (Iris) to connect to a Company, list airports, search flights, check cheapest dates, create a booking, check orders/balances/bills, or prepare changes.",
            parameters: {
              type: "object",
              properties: {
                request: {
                  type: "string",
                  description:
                    "Clear natural-language request with all relevant details (company, origin, destination, date, flight, fare, seat, bags, amount, etc.).",
                },
                company: {
                  type: "string",
                  description:
                    "Optional Company name if clearly known (e.g. 'Northwind Air', 'Harborline Bank', 'Juniper Market', 'Lantern Noodle Bar', 'Fernwick Power & Light').",
                },
              },
              required: ["request"],
            },
          },
          {
            type: "function",
            name: "decide_proposal",
            description:
              "Approve or decline the currently pending Operations v3 proposal ONLY after the user explicitly confirms or declines.",
            parameters: {
              type: "object",
              properties: {
                decision: {
                  type: "string",
                  enum: ["approve", "decline"],
                },
              },
              required: ["decision"],
            },
          },
          {
            type: "function",
            name: "web_search",
            description:
              "Search the live web for current real-world information (weather, exchange rates, news, general facts, real businesses) outside the Poppy demo Companies.",
            parameters: {
              type: "object",
              properties: {
                query: {
                  type: "string",
                  description: "Clear search query for the live web.",
                },
              },
              required: ["query"],
            },
          },
          {
            type: "function",
            name: "get_inbox_and_receipts",
            description:
              "Read the user's pending inbox (approvals, sign-ins, open questions across conversations) and saved receipts of completed actions (bookings, orders, payments, plan changes).",
            parameters: {
              type: "object",
              properties: {},
            },
          },
          {
            type: "function",
            name: "open_company_signin",
            description:
              "Open the one-time Company sign-in consent page in a browser tab when the user agrees to sign in.",
            parameters: {
              type: "object",
              properties: {
                company: {
                  type: "string",
                  description: "Company name or origin URL.",
                },
                access: {
                  type: "string",
                  enum: ["read", "write"],
                  description:
                    "Use 'write' if the user wants to book, pay, transfer, or make changes; 'read' otherwise.",
                },
              },
              required: ["company"],
            },
          },
        ],
      },
    };

    try {
      const upstream = await fetchFn(OPENAI_REALTIME_SECRETS_URL, {
        method: "POST",
        headers: {
          authorization: `Bearer ${apiKey}`,
          "content-type": "application/json",
        },
        body: JSON.stringify(sessionPayload),
        signal: c.req.raw.signal,
      });

      if (!upstream.ok) {
        const detail = await upstream.text().catch(() => "");
        return c.json(
          {
            code: "openai_realtime_error",
            error: `OpenAI Realtime session failed (${upstream.status})${detail ? `: ${detail.slice(0, 220)}` : ""}`,
          },
          upstream.status === 401 ? 401 : 502,
        );
      }

      const data = (await upstream.json()) as {
        value?: string;
        expires_at?: number;
      };
      if (!data.value) {
        return c.json(
          {
            code: "openai_realtime_error",
            error: "OpenAI did not return a realtime client secret.",
          },
          502,
        );
      }
      return c.json({ token: data.value, expiresAt: data.expires_at }, 200, {
        "cache-control": "no-store",
      });
    } catch (err) {
      const message =
        err instanceof Error ? err.message : "OpenAI Realtime request failed.";
      return c.json({ code: "openai_unreachable", error: message }, 502);
    }
  });

  // TypeSafe AI Jev: semantic end-of-turn detector (~100ms) for voice input
  app.post("/api/jev/turn-end", async (c) => {
    const apiKey = getTypeSafeKey();
    if (!apiKey) {
      return c.json({ enabled: false });
    }
    let payload: { text?: unknown; language?: unknown };
    try {
      payload = (await c.req.json()) as { text?: unknown; language?: unknown };
    } catch {
      return c.json({ enabled: false });
    }
    const text = typeof payload.text === "string" ? payload.text.trim() : "";
    if (!text) return c.json({ enabled: true, complete: 0 });

    const model = process.env.TYPESAFE_MODEL?.trim() || "jev-latest";
    try {
      const upstream = await fetchFn(JEV_SYSTEM_ONE_URL, {
        method: "POST",
        headers: {
          authorization: `Bearer ${apiKey}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          model,
          state: {
            transcript: text.slice(0, 500),
            language:
              typeof payload.language === "string" ? payload.language : "es",
          },
          questions: {
            complete: {
              type: "noul",
              instructions:
                "The user's spoken transcript is a complete thought, answer, or request ready for the assistant to reply now, rather than pausing mid-sentence while thinking.",
            },
          },
        }),
        signal: c.req.raw.signal,
      });
      if (!upstream.ok) return c.json({ enabled: false });
      const data = (await upstream.json()) as {
        answers?: { complete?: { noul?: number } };
      };
      const complete = data.answers?.complete?.noul;
      if (typeof complete !== "number") return c.json({ enabled: false });
      return c.json({ enabled: true, complete });
    } catch {
      return c.json({ enabled: false });
    }
  });

  // TypeSafe AI Jev: calibrated voice approval guardrail before Operations v3 approval
  app.post("/api/jev/verify-approval", async (c) => {
    const apiKey = getTypeSafeKey();
    if (!apiKey) {
      return c.json({ enabled: false, approved: true });
    }
    let payload: { userText?: unknown; proposalSummary?: unknown };
    try {
      payload = (await c.req.json()) as {
        userText?: unknown;
        proposalSummary?: unknown;
      };
    } catch {
      return c.json({ enabled: false, approved: true });
    }
    const userText =
      typeof payload.userText === "string" ? payload.userText.trim() : "";
    const proposalSummary =
      typeof payload.proposalSummary === "string"
        ? payload.proposalSummary.trim()
        : "";
    if (!userText) {
      return c.json({ enabled: true, approved: false, probability: 0 });
    }

    const model = process.env.TYPESAFE_MODEL?.trim() || "jev-latest";
    try {
      const upstream = await fetchFn(JEV_SYSTEM_ONE_URL, {
        method: "POST",
        headers: {
          authorization: `Bearer ${apiKey}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          model,
          state: {
            proposal: proposalSummary.slice(0, 500),
            user_latest_words: userText.slice(0, 500),
          },
          questions: {
            explicit_approval: {
              type: "noul",
              instructions:
                "The user's latest spoken words clearly and unambiguously confirm or approve executing this exact proposed action (not hesitation, a question, a change request, or filler noise).",
            },
          },
        }),
        signal: c.req.raw.signal,
      });
      if (!upstream.ok) return c.json({ enabled: false, approved: true });
      const data = (await upstream.json()) as {
        answers?: { explicit_approval?: { noul?: number } };
      };
      const probability = data.answers?.explicit_approval?.noul;
      if (typeof probability !== "number") {
        return c.json({ enabled: false, approved: true });
      }
      return c.json({
        enabled: true,
        approved: probability >= 0.82,
        probability,
      });
    } catch {
      return c.json({ enabled: false, approved: true });
    }
  });

  // Live web search via OpenAI Responses API (`web_search_preview`)
  app.post("/api/web-search", async (c) => {
    const apiKey = getOpenAiKey(c.req.header("x-openai-api-key"));
    if (!apiKey) {
      return c.json(
        {
          code: "missing_openai_key",
          error:
            "OpenAI API key is not configured (set OPENAI_API_KEY in .env.local or Settings).",
        },
        400,
      );
    }

    let payload: { query?: unknown; language?: unknown };
    try {
      payload = (await c.req.json()) as {
        query?: unknown;
        language?: unknown;
      };
    } catch {
      return c.json(
        { code: "invalid_request", error: "Invalid JSON body." },
        400,
      );
    }

    const query = typeof payload.query === "string" ? payload.query.trim() : "";
    if (!query) {
      return c.json(
        { code: "invalid_request", error: "query must be a non-empty string." },
        400,
      );
    }

    const lang =
      payload.language === "en" ||
      payload.language === "ca" ||
      payload.language === "fr"
        ? payload.language
        : "es";

    try {
      const upstream = await fetchFn(OPENAI_RESPONSES_URL, {
        method: "POST",
        headers: {
          authorization: `Bearer ${apiKey}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          model: "gpt-4.1-mini",
          tools: [{ type: "web_search_preview" }],
          instructions: `Answer concisely in ${lang === "es" ? "Peninsular Spanish" : lang === "ca" ? "Catalan" : lang === "fr" ? "French" : "English"} in 1 to 2 plain spoken sentences with exact current facts and no markdown links.`,
          input: query.slice(0, 500),
        }),
        signal: c.req.raw.signal,
      });

      if (!upstream.ok) {
        const detail = await upstream.text().catch(() => "");
        return c.json(
          {
            code: "web_search_error",
            error: `Web search failed (${upstream.status})${detail ? `: ${detail.slice(0, 200)}` : ""}`,
          },
          upstream.status === 401 ? 401 : 502,
        );
      }

      const data = (await upstream.json()) as {
        output?: Array<{
          type?: string;
          content?: Array<{
            type?: string;
            text?: string;
            annotations?: Array<{ title?: string; url?: string }>;
          }>;
        }>;
      };
      const msg = (data.output ?? []).find((o) => o.type === "message");
      const textPart = msg?.content?.find(
        (part) => part.type === "output_text",
      );
      const answer = (textPart?.text ?? "").trim();
      const sources = (textPart?.annotations ?? [])
        .filter((a) => typeof a.url === "string")
        .slice(0, 3)
        .map((a) => ({
          title: a.title ?? a.url ?? "",
          url: a.url ?? "",
        }));

      return c.json({ answer, sources });
    } catch (err) {
      const message =
        err instanceof Error ? err.message : "Web search request failed.";
      return c.json({ code: "web_search_unreachable", error: message }, 502);
    }
  });

  // Static client bundle assets
  app.get("/assets/:file", async (c) => {
    const file = c.req.param("file");
    if (!/^[a-zA-Z0-9._-]+$/.test(file)) {
      return c.notFound();
    }
    const contentType = file.endsWith(".js")
      ? "application/javascript; charset=utf-8"
      : file.endsWith(".css")
        ? "text/css; charset=utf-8"
        : file.endsWith(".map")
          ? "application/json; charset=utf-8"
          : "application/octet-stream";

    try {
      const content = await readFile(path.join(clientDir, file));
      return new Response(content, {
        status: 200,
        headers: {
          "content-type": contentType,
          "cache-control": "no-cache",
        },
      });
    } catch {
      return c.notFound();
    }
  });

  app.get("/", (c) => c.html(indexHtml()));

  return app;
}
