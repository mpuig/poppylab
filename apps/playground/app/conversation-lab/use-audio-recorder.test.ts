import { createElement, type EffectCallback } from "react";
import { renderToString } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";
import { useAudioRecorder } from "./use-audio-recorder";

let mountEffect: EffectCallback | undefined;
vi.mock("react", async (importOriginal) => {
  const react = await importOriginal<typeof import("react")>();
  return {
    ...react,
    useEffect: (effect: EffectCallback, dependencies?: readonly unknown[]) => {
      mountEffect = effect;
      react.useEffect(effect, dependencies);
    },
  };
});

afterEach(() => {
  mountEffect = undefined;
  vi.unstubAllGlobals();
});

function pendingCapture() {
  let grant!: (stream: MediaStream) => void;
  let deny!: (reason: DOMException) => void;
  const permission = new Promise<MediaStream>((resolve, reject) => {
    grant = resolve;
    deny = reject;
  });
  const getUserMedia = vi.fn(() => permission);
  const mediaRecorder = vi.fn();
  vi.stubGlobal("navigator", { mediaDevices: { getUserMedia } });
  vi.stubGlobal("MediaRecorder", mediaRecorder);
  let capture!: ReturnType<typeof useAudioRecorder>;
  function Harness() {
    capture = useAudioRecorder();
    return null;
  }
  renderToString(createElement(Harness));
  const unmount = mountEffect!();
  expect(typeof unmount).toBe("function");
  return {
    capture,
    unmount: unmount as () => void,
    grant,
    deny,
    getUserMedia,
    mediaRecorder,
  };
}

it("stops a stream granted after unmount without creating a recorder or delivering a clip", async () => {
  const { capture, unmount, grant, getUserMedia, mediaRecorder } =
    pendingCapture();
  const onClip = vi.fn();
  const start = capture.start(onClip);
  expect(getUserMedia).toHaveBeenCalledOnce();
  unmount();
  const tracks = [{ stop: vi.fn() }, { stop: vi.fn() }];
  grant({ getTracks: () => tracks } as unknown as MediaStream);
  await start;
  for (const track of tracks) expect(track.stop).toHaveBeenCalledOnce();
  expect(mediaRecorder).not.toHaveBeenCalled();
  expect(onClip).not.toHaveBeenCalled();
});

it("handles a permission rejection after unmount without a recorder or clip", async () => {
  const { capture, unmount, deny, mediaRecorder } = pendingCapture();
  const onClip = vi.fn();
  const start = capture.start(onClip);
  unmount();
  deny(new DOMException("Permission denied", "NotAllowedError"));
  await expect(start).resolves.toBeUndefined();
  expect(mediaRecorder).not.toHaveBeenCalled();
  expect(onClip).not.toHaveBeenCalled();
});
