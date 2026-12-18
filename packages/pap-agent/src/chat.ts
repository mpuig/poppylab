/** Channel entry point. The development host is never selected by a client flag. */
import { chat as ordinaryChat } from "./chat-engine";
import { publicMode } from "./deployment";
export { chatTurn, type ChatInput, type ChatTurn } from "./chat-engine";

export const chat: typeof ordinaryChat = async (request, cookies) => {
  const control =
    new URL(request.url).searchParams.has("action") ||
    request.headers.has("x-poppy-disclosure") ||
    request.headers.has("x-poppy-review");
  if (process.env.NODE_ENV === "development" && !publicMode()) {
    const { startupChat, localBrowserChat } =
      await import("./local-native-chat");
    return (control ? localBrowserChat : startupChat)(request, cookies);
  }
  if (!control) return ordinaryChat(request, cookies);
  // Never reinterpret an unavailable local consent control as a normal turn.
  return Response.json(
    { error: "Local action unavailable." },
    { status: 400, headers: { "Cache-Control": "no-store" } },
  );
};
