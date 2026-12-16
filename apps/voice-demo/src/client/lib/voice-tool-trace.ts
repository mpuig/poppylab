import type { ToolTraceStep } from "../../shared/types.ts";
import type { VoiceTurnState } from "./voice-coordinator-types.ts";

export function beginToolTrace(
  name: string,
  args: Record<string, unknown>,
  {
    pendingTraceRef,
    setLiveTrace,
  }: Pick<VoiceTurnState, "pendingTraceRef" | "setLiveTrace">,
  current: () => boolean,
  interrupted: Record<string, unknown>,
) {
  const startedAt = performance.now();
  const stepId = `${name}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  const makeLabel = () => {
    if (name === "web_search") {
      const q = typeof args.query === "string" ? args.query.slice(0, 60) : "";
      return q ? `Web search: "${q}"` : "Web search";
    }
    if (name === "read_webpage") {
      const u = typeof args.url === "string" ? args.url : "";
      try {
        return `Read page: ${new URL(u).hostname}`;
      } catch {
        return "Read webpage";
      }
    }
    if (name === "search_poppy_directory") {
      const probe =
        typeof args.probe_url === "string" ? args.probe_url.trim() : "";
      const q = typeof args.query === "string" ? args.query.trim() : "";
      return probe
        ? `Probe poppy.json: ${probe}`
        : q
          ? `Poppy Directory: "${q}"`
          : "Poppy Directory";
    }
    if (name === "ask_poppy_agent") {
      const comp = typeof args.company === "string" ? args.company : "";
      const req =
        typeof args.request === "string" ? args.request.slice(0, 55) : "";
      return comp
        ? `Poppy → ${comp}`
        : req
          ? `Poppy: "${req}"`
          : "Calling Poppy";
    }
    if (name === "decide_proposal") {
      return args.decision === "approve"
        ? "Approve proposal (Operations v3)"
        : "Decline proposal";
    }
    if (name === "open_company_signin") {
      const comp = typeof args.company === "string" ? args.company : "";
      return `Open sign-in: ${comp || "company"}`;
    }
    if (name === "list_connected_companies") return "Check current connections";
    if (name === "list_offered_services") {
      return "Check offered services";
    }
    if (name === "get_inbox_and_receipts") {
      return "Check pending inbox & receipts";
    }
    return name;
  };

  const initialStep: ToolTraceStep = {
    id: stepId,
    tool: name,
    label: makeLabel(),
    status: "running",
    input: args,
  };
  pendingTraceRef.current = [...pendingTraceRef.current, initialStep];
  setLiveTrace([...pendingTraceRef.current]);

  const updateStepProgress = (note: string) => {
    const clean = note.trim();
    if (!current() || !clean) return;
    pendingTraceRef.current = pendingTraceRef.current.map((s) =>
      s.id === stepId
        ? {
            ...s,
            nestedSteps: [
              ...(s.nestedSteps ?? []).slice(-5),
              clean.slice(0, 140),
            ],
          }
        : s,
    );
    setLiveTrace([...pendingTraceRef.current]);
  };

  const finishStep = (
    status: "done" | "error",
    output: Record<string, unknown>,
    extra?: {
      sources?: Array<{ title: string; url: string }>;
      nestedSteps?: string[];
    },
  ): Record<string, unknown> => {
    if (!current()) return interrupted;
    const durationMs = Math.round(performance.now() - startedAt);
    pendingTraceRef.current = pendingTraceRef.current.map((s) =>
      s.id === stepId
        ? {
            ...s,
            status,
            durationMs,
            output,
            ...(extra?.sources?.length ? { sources: extra.sources } : {}),
            ...(extra?.nestedSteps?.length
              ? { nestedSteps: extra.nestedSteps }
              : {}),
          }
        : s,
    );
    setLiveTrace([...pendingTraceRef.current]);
    return output;
  };

  return { updateStepProgress, finishStep };
}
