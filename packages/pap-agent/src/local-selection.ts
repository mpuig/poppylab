/** Host-only controls. No chat field, automatic resume or service contact. */
import { acquireRun, loadRun, saveRun } from "./runs";
import type { Caller } from "./web";
import {
  NativeWorkspace,
  currentSelection,
  selectionFingerprint,
  type NativeSelection,
} from "./native-workspace";

type Command =
  { remember: NativeSelection } | { restore: string } | { clear: true };

/** Return a cold workspace only after readback. Rotation fences older local
 * selections (including their tickets), even across A -> B -> A changes. */
export async function localSelection(
  caller: Caller,
  id: string,
  command: Command,
): Promise<
  NativeWorkspace | "cleared" | "busy" | "unavailable" | "unconfirmed"
> {
  if (!caller.authentic || !caller.localDev) return "unavailable";
  const visitor = caller.user(false);
  if (!visitor) return "unavailable";
  const selection = "remember" in command ? command.remember : undefined;
  const restore = "restore" in command ? command.restore : undefined;
  const clear = "clear" in command && command.clear === true;
  const origin = selection?.company ?? restore;
  if (!clear && !origin) return "unavailable";
  try {
    const held = await acquireRun(visitor, id);
    if (!held) return "unavailable";
    if (held === "busy") return "busy";
    const { run } = held;
    const prior = run.selectedService;
    const generation = crypto.randomUUID();
    const next = { id, run: { ...run, selectionGeneration: generation } };
    // A failed restore for another origin must not erase a valid preference.
    // But once a broken binding is observed, never revive it on a later match.
    const invalid =
      prior &&
      (!prior.fingerprint ||
        prior.fingerprint !== selectionFingerprint(held, prior.origin));
    // An explicit, independently bound selection may replace a stale
    // preference. Restore alone must never cross a consent change.
    const fingerprint = origin && selectionFingerprint(next, origin);
    if (clear) delete run.selectedService;
    else if (
      origin &&
      fingerprint &&
      (selection
        ? currentSelection(selection, held)
        : !invalid && prior?.origin === origin)
    ) {
      run.selectedService = { origin, fingerprint };
    } else {
      if (invalid) {
        delete run.selectedService;
        run.selectionGeneration = generation;
      }
      await saveRun(visitor, held);
      return "unavailable";
    }
    run.selectionGeneration = generation;
    await saveRun(visitor, held);
    const saved = await loadRun(visitor, id);
    if (!saved || saved.run.selectionGeneration !== generation)
      return "unconfirmed";
    const target = saved.run.selectedService;
    if (clear) return target ? "unconfirmed" : "cleared";
    if (
      !target ||
      target.origin !== origin ||
      target.fingerprint !== fingerprint ||
      selectionFingerprint(saved, origin) !== fingerprint
    )
      return "unconfirmed";
    const workspace = new NativeWorkspace("direct");
    workspace.select(saved, origin);
    return workspace;
  } catch {
    return "unconfirmed";
  }
}
