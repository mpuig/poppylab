import type { ConversationLanguage } from "../../shared/conversation-language.ts";
import type { AppSettings } from "../components/SettingsDrawer.tsx";
import type { useVoiceTurnState } from "../hooks/use-voice-turn-state.ts";
import type { PoppyExternalClient } from "./poppy-client.ts";
import type { VoiceToolContext } from "./realtime-voice.ts";

export type VoiceTurnState = ReturnType<typeof useVoiceTurnState>;
export type VoiceClientRef = { current: PoppyExternalClient | null };
export type VoiceLanguageRef = { current: ConversationLanguage };
export type VoiceSettingsRef = { current: AppSettings };
export type HandleSessionError = (
  error: unknown,
  client: PoppyExternalClient,
) => void;
export type VoiceToolHandler = (
  name: string,
  args: Record<string, unknown>,
  context: VoiceToolContext,
) => Promise<Record<string, unknown>>;
export type VoiceErrorSink = (error: string | null) => void;
