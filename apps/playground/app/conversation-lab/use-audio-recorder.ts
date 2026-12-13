import { useEffect, useRef, useState } from "react";

export const recordingLimitSeconds = 60;

type Capture = { dispose: () => void; stop?: () => void };

export function useAudioRecorder() {
  const capture = useRef<Capture | null>(null);
  const [phase, setPhase] = useState<
    "idle" | "requesting" | "recording" | "stopping"
  >("idle");
  const [error, setError] = useState("");

  useEffect(
    () => () => {
      capture.current?.dispose();
      capture.current = null;
    },
    [],
  );

  async function start(onClip: (blob: Blob) => void) {
    if (capture.current) return;
    setError("");
    if (
      !navigator.mediaDevices?.getUserMedia ||
      typeof MediaRecorder === "undefined"
    ) {
      setError(
        "Recording is unavailable here. Use HTTPS or localhost, or import an audio file instead.",
      );
      return;
    }

    let stream: MediaStream | undefined;
    let recorder: MediaRecorder | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const pending: Capture = {
      dispose: () => {
        clearTimeout(timer);
        if (recorder) {
          recorder.onstop = recorder.onerror = recorder.ondataavailable = null;
          if (recorder.state !== "inactive") recorder.stop();
        }
        stream?.getTracks().forEach((track) => track.stop());
      },
    };
    capture.current = pending;
    setPhase("requesting");

    function finish() {
      pending.dispose();
      capture.current = null;
      setPhase("idle");
    }

    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (capture.current !== pending) {
        pending.dispose();
        return;
      }
      const media = new MediaRecorder(stream);
      recorder = media;
      const chunks: Blob[] = [];
      media.ondataavailable = ({ data }) => {
        if (data.size) chunks.push(data);
      };
      media.onstop = () => {
        const blob = new Blob(chunks, {
          type: media.mimeType || chunks[0]?.type || "",
        });
        finish();
        if (blob.size) onClip(blob);
        else setError("No audio was captured. Try again or import a file.");
      };
      media.onerror = () => {
        finish();
        setError("Recording failed. Try again or import a file.");
      };
      pending.stop = () => {
        if (media.state === "inactive") return;
        setPhase("stopping");
        media.stop();
        stream?.getTracks().forEach((track) => track.stop());
      };
      media.start();
      setPhase("recording");
      timer = setTimeout(pending.stop, recordingLimitSeconds * 1000);
    } catch (cause) {
      if (capture.current !== pending) return;
      finish();
      setError(
        cause instanceof DOMException && cause.name === "NotAllowedError"
          ? "Microphone permission was denied. Enable it in your browser or import a file."
          : "Could not start the microphone. Check your input device or import a file.",
      );
    }
  }

  return {
    start,
    stop: () => capture.current?.stop?.(),
    phase,
    error,
    clearError: () => setError(""),
  };
}
