export const CONVERSATION_LANGUAGES = {
  en: { name: "English", label: "English" },
  es: { name: "Spanish", label: "Español" },
  ca: { name: "Catalan", label: "Català" },
  fr: { name: "French", label: "Français" },
} as const;

export type ConversationLanguage = keyof typeof CONVERSATION_LANGUAGES;

export function conversationLanguage(
  value: unknown,
  fallback: ConversationLanguage = "en",
): ConversationLanguage {
  return typeof value === "string" &&
    Object.hasOwn(CONVERSATION_LANGUAGES, value)
    ? (value as ConversationLanguage)
    : fallback;
}
