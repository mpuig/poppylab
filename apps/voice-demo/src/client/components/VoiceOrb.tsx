import React from "react";

export type VoicePhase =
  | "idle"
  | "listening"
  | "capturing"
  | "transcribing"
  | "thinking"
  | "speaking"
  | "muted";

type VoiceOrbProps = {
  phase: VoicePhase;
  level: number;
  statusLabel: string;
  onClick: () => void;
};

export function VoiceOrb({
  phase,
  level,
  statusLabel,
  onClick,
}: VoiceOrbProps): React.JSX.Element {
  // Normalize RMS (roughly 0..0.25) to 0..1 for subtle visual scale
  const norm = Math.min(1, level * 5.5);
  const scale =
    phase === "capturing"
      ? 1 + norm * 0.24
      : phase === "listening"
        ? 1 + norm * 0.1
        : 1;

  return (
    <div className="voice-orb-wrap">
      <button
        type="button"
        className={`voice-orb phase-${phase}`}
        onClick={onClick}
        aria-label={statusLabel}
        style={{ "--orb-scale": scale.toFixed(3) } as React.CSSProperties}
      >
        <span className="voice-orb-ring ring-outer" aria-hidden="true" />
        <span className="voice-orb-ring ring-inner" aria-hidden="true" />
        <span className="voice-orb-core" aria-hidden="true">
          <span className="voice-bars">
            {[0.45, 0.8, 1, 0.75, 0.45].map((weight, idx) => {
              const barHeight =
                phase === "capturing"
                  ? 12 + Math.round(norm * 30 * weight)
                  : phase === "speaking"
                    ? 14 + Math.round(18 * weight)
                    : phase === "listening"
                      ? 8 + Math.round(norm * 14 * weight)
                      : 8;
              return (
                <span
                  key={idx}
                  className="voice-bar"
                  style={{ height: `${barHeight}px` }}
                />
              );
            })}
          </span>
        </span>
      </button>
      <div className={`voice-status-badge phase-${phase}`}>{statusLabel}</div>
    </div>
  );
}
