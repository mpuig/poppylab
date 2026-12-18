import { localNative } from "@/lib/local-native";
import { Workspace } from "./workspace";

/** A new conversation: connecting gives it an address of its own. */
export default function PlaygroundPage() {
  return <Workspace localNative={localNative} />;
}
