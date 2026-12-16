import { conversationLanguage } from "../../shared/conversation-language.ts";
import type {
  VoiceSettingsRef,
  VoiceLanguageRef,
  VoiceTurnState,
} from "./voice-coordinator-types.ts";
import type { VoiceToolCall } from "./voice-tools.ts";
import { abortable, composeAbortSignals } from "@poppy-lab/pap-channel";

async function discoveryRequest(
  parent: AbortSignal,
  path: string,
  init: RequestInit,
) {
  const { signal, dispose } = composeAbortSignals([
    parent,
    AbortSignal.timeout(30_000),
  ]);
  try {
    return await abortable(signal, async () => {
      const response = await fetch(path, { ...init, signal });
      signal.throwIfAborted();
      const data: unknown = await response.json().catch(() => ({}));
      return { ok: response.ok, data };
    });
  } finally {
    dispose();
  }
}

export async function runDiscoveryTool(
  name: string,
  call: VoiceToolCall,
  {
    settingsRef,
    languageRef,
    turn: { setTurnBusy, setDirectoryOrigins },
  }: {
    settingsRef: VoiceSettingsRef;
    languageRef: VoiceLanguageRef;
    turn: Pick<VoiceTurnState, "setTurnBusy" | "setDirectoryOrigins">;
  },
) {
  const {
    client,
    args,
    current,
    currentConversation,
    interrupted,
    finishStep,
    handleSessionError,
  } = call;
  if (name === "web_search") {
    const query = typeof args.query === "string" ? args.query.trim() : "";
    if (!query) {
      return finishStep("error", {
        ok: false,
        error: "query is required.",
      });
    }
    setTurnBusy(true);
    try {
      const headers: Record<string, string> = {
        "content-type": "application/json",
      };
      const key =
        settingsRef.current.modelProvider === "openai-compatible"
          ? settingsRef.current.modelApiKey.trim()
          : "";
      if (key) headers["x-openai-api-key"] = key;

      const res = await discoveryRequest(
        call.context.signal,
        "/api/web-search",
        {
          method: "POST",
          headers,
          body: JSON.stringify({
            query,
            language: conversationLanguage(args.language, languageRef.current),
          }),
        },
      );
      if (!current()) return interrupted;
      const data = res.data as {
        answer?: string;
        sources?: Array<{ title: string; url: string }>;
        error?: string;
      };
      if (!res.ok) {
        return finishStep("error", {
          ok: false,
          error: data.error ?? "Web search failed.",
        });
      }
      return finishStep(
        "done",
        {
          ok: true,
          answer: data.answer ?? "",
          sources: data.sources ?? [],
        },
        { ...(data.sources ? { sources: data.sources } : {}) },
      );
    } catch (err) {
      if (!current()) return interrupted;
      handleSessionError(err, client);
      return finishStep("error", {
        ok: false,
        error: err instanceof Error ? err.message : "Web search failed.",
      });
    } finally {
      if (currentConversation()) setTurnBusy(false);
    }
  }

  if (name === "read_webpage") {
    const url = typeof args.url === "string" ? args.url.trim() : "";
    if (!url) {
      return finishStep("error", { ok: false, error: "url is required." });
    }
    setTurnBusy(true);
    try {
      const res = await discoveryRequest(call.context.signal, "/api/web-read", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ url }),
      });
      if (!current()) return interrupted;
      const data = res.data as {
        url?: string;
        title?: string;
        excerpt?: string;
        error?: string;
      };
      if (!res.ok) {
        return finishStep("error", {
          ok: false,
          error: data.error ?? "Could not read webpage.",
        });
      }
      return finishStep(
        "done",
        {
          ok: true,
          title: data.title ?? url,
          excerpt: data.excerpt ?? "",
        },
        {
          sources: [{ title: data.title ?? url, url: data.url ?? url }],
        },
      );
    } catch (err) {
      if (!current()) return interrupted;
      handleSessionError(err, client);
      return finishStep("error", {
        ok: false,
        error: err instanceof Error ? err.message : "Could not read webpage.",
      });
    } finally {
      if (currentConversation()) setTurnBusy(false);
    }
  }

  if (name === "search_poppy_directory") {
    setTurnBusy(true);
    setDirectoryOrigins([]);
    try {
      const res = await discoveryRequest(
        call.context.signal,
        "/api/directory",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            ...(typeof args.query === "string" ? { query: args.query } : {}),
            ...(typeof args.category === "string"
              ? { category: args.category }
              : {}),
            channels: args.channels,
            explicitApproval: args.explicitApproval,
            ...(typeof args.probe_url === "string"
              ? { probe_url: args.probe_url }
              : {}),
          }),
        },
      );
      const data = res.data as Record<string, unknown>;
      if (!res.ok) {
        return finishStep("error", {
          ok: false,
          error:
            typeof data.error === "string"
              ? data.error
              : "Poppy Directory lookup failed.",
        });
      }
      if (!current()) return interrupted;
      if (Array.isArray(data.services))
        setDirectoryOrigins(
          data.services.slice(0, 5).flatMap((item) => {
            const origin = item?.origin;
            if (typeof origin !== "string" || !URL.canParse(origin)) return [];
            const parsed = new URL(origin);
            return parsed.protocol === "https:" && parsed.origin === origin
              ? [origin]
              : [];
          }),
        );
      return finishStep("done", { ok: true, ...data });
    } catch (err) {
      if (!current()) return interrupted;
      handleSessionError(err, client);
      return finishStep("error", {
        ok: false,
        error:
          err instanceof Error
            ? err.message
            : "Could not reach Poppy Directory.",
      });
    } finally {
      if (currentConversation()) setTurnBusy(false);
    }
  }

  return finishStep("error", { ok: false, error: `Unknown tool: ${name}` });
}
