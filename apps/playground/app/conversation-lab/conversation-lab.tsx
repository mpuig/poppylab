"use client";

import { FileAudio, FileJson, Mic, Square, Trash2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import {
  comparisonModes,
  modeLabels,
  modes,
  outcomeLabels,
  parseVoiceRun,
  scenarios,
  summarizePairs,
  summarizeVoiceTurns,
  timingFields,
  type ComparisonMode,
  type Language,
  type Outcome,
  type Pair,
  type ScenarioId,
  type VoiceTurn,
} from "./evaluation";
import { recordingLimitSeconds, useAudioRecorder } from "./use-audio-recorder";
import styles from "./conversation-lab.module.css";

type Clip = {
  url: string;
  name: string;
  scenarioId: ScenarioId;
  language: Language;
  pair: Pair;
};

const clipLimit = 12;
const audioLimit = 25 * 1024 * 1024;
const jsonLimit = 1024 * 1024;
const audioExtensions = /\.(wav|mp3|m4a|aac|ogg|opus|webm|mp4|flac)$/i;

export function ConversationLab() {
  const [language, setLanguage] = useState<Language>("en");
  const [scenarioId, setScenarioId] = useState<ScenarioId>("pause");
  const scenario = scenarios.find((item) => item.id === scenarioId)!;
  const [clips, setClips] = useState<Clip[]>([]);
  const [selected, setSelected] = useState("");
  const [audioError, setAudioError] = useState("");
  const urls = useRef(new Set<string>());
  const capture = useAudioRecorder();
  const busy = capture.phase !== "idle";
  const atLimit = clips.length >= clipLimit;
  const clip = clips.find((item) => item.url === selected) ?? clips[0];
  const review = summarizePairs(clips.map((item) => item.pair));

  useEffect(() => {
    const ownedUrls = urls.current;
    return () => {
      ownedUrls.forEach((url) => URL.revokeObjectURL(url));
      ownedUrls.clear();
    };
  }, []);

  function addClip(blob: Blob, name: string) {
    if (!blob.size || blob.size > audioLimit) {
      setAudioError("Choose a non-empty audio clip under 25 MiB.");
      return;
    }
    const url = URL.createObjectURL(blob);
    urls.current.add(url);
    setClips((current) => [
      ...current,
      { url, name, scenarioId, language, pair: {} },
    ]);
    setSelected(url);
    setAudioError("");
  }

  function removeClip(url: string) {
    URL.revokeObjectURL(url);
    urls.current.delete(url);
    setClips((current) => current.filter((item) => item.url !== url));
  }

  function labelClip(
    url: string,
    mode: ComparisonMode,
    outcome: Outcome | undefined,
  ) {
    setClips((current) =>
      current.map((item) =>
        item.url === url
          ? { ...item, pair: { ...item.pair, [mode]: outcome } }
          : item,
      ),
    );
  }

  return (
    <div className={styles.workspace}>
      <div className={styles.studio}>
        <section className={styles.panel} aria-labelledby="capture-heading">
          <Step number="01" id="capture-heading">
            Prepare a clip
          </Step>
          <div className={styles.fields}>
            <label>
              Language
              <select
                value={language}
                disabled={busy}
                onChange={(event) =>
                  setLanguage(event.currentTarget.value as Language)
                }
              >
                <option value="en">English</option>
                <option value="es">Español</option>
              </select>
            </label>
            <label>
              Scenario
              <select
                value={scenarioId}
                disabled={busy}
                onChange={(event) =>
                  setScenarioId(event.currentTarget.value as ScenarioId)
                }
              >
                {scenarios.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.name}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <figure className={styles.prompt}>
            <figcaption>Try saying</figcaption>
            <blockquote lang={language}>{scenario[language]}</blockquote>
            <p>{scenario.cue}</p>
          </figure>
          <div className={styles.actions}>
            {capture.phase === "recording" ? (
              <button
                type="button"
                className={styles.primary}
                onClick={capture.stop}
              >
                <Square size={16} aria-hidden="true" /> Stop recording
              </button>
            ) : capture.phase === "requesting" ? (
              <button
                type="button"
                className={styles.primary}
                onClick={capture.cancelPermission}
              >
                <Square size={16} aria-hidden="true" /> Cancel recording request
              </button>
            ) : (
              <button
                type="button"
                className={styles.primary}
                disabled={busy || atLimit}
                onClick={() => {
                  setAudioError("");
                  void capture.start((blob) =>
                    addClip(blob, `${scenario.name} · microphone`),
                  );
                }}
              >
                <Mic size={16} aria-hidden="true" /> Record audio
              </button>
            )}
            <label className={styles.fileButton}>
              <FileAudio size={16} aria-hidden="true" /> Import audio
              <input
                type="file"
                accept="audio/*,.webm,.m4a,.opus"
                disabled={busy || atLimit}
                onChange={(event) => {
                  const file = event.currentTarget.files?.[0];
                  event.currentTarget.value = "";
                  if (!file) return;
                  capture.clearError();
                  if (
                    !file.type.startsWith("audio/") &&
                    !audioExtensions.test(file.name)
                  ) {
                    setAudioError(
                      "Choose an audio file, such as WAV, MP3, or M4A.",
                    );
                    return;
                  }
                  addClip(file, file.name);
                }}
              />
            </label>
          </div>
          <p className={styles.hint} role="status">
            {capture.phase === "requesting"
              ? "Waiting for microphone permission…"
              : capture.phase === "recording"
                ? `Recording now. Stops automatically after ${recordingLimitSeconds} seconds.`
                : capture.phase === "stopping"
                  ? "Finishing your recording…"
                  : atLimit
                    ? "Clip limit reached. Remove a clip to add another."
                    : `Up to ${recordingLimitSeconds} seconds per recording or 25 MiB per file.`}
          </p>
          {(audioError || capture.error) && (
            <p role="alert" className={styles.error}>
              {audioError || capture.error}
            </p>
          )}
        </section>

        <section className={styles.panel} aria-labelledby="review-heading">
          <Step number="02" id="review-heading">
            Review the same clip twice
          </Step>
          <p className={styles.hint}>
            Replay the clip into your test microphone in Semantic VAD (A), then
            in serial Jev turn end (B). Keep the preceding conversation and
            playback setup the same. Label what you observed in each run; this
            page does not run either mode itself. Import experimental Parallel
            Jev timings separately below.
          </p>
          {clip ? (
            <>
              <div className={styles.clipBox}>
                <div className={styles.clipHead}>
                  <label>
                    Clip
                    <select
                      value={clip.url}
                      onChange={(event) =>
                        setSelected(event.currentTarget.value)
                      }
                    >
                      {clips.map((item, index) => (
                        <option key={item.url} value={item.url}>
                          {index + 1}. {item.name}
                        </option>
                      ))}
                    </select>
                  </label>
                  <button
                    type="button"
                    className={styles.iconButton}
                    onClick={() => removeClip(clip.url)}
                    aria-label="Remove selected clip and its labels"
                  >
                    <Trash2 size={17} aria-hidden="true" />
                  </button>
                </div>
                <p className={styles.hint}>
                  {scenarios.find((item) => item.id === clip.scenarioId)?.name}{" "}
                  · {clip.language === "en" ? "English" : "Español"}
                </p>
                <ClipPlayer key={clip.url} clip={clip} />
              </div>
              <div className={styles.pair}>
                {comparisonModes.map((mode, index) => (
                  <label key={mode} className={styles.mode}>
                    <span className={styles.modeKey}>
                      {index === 0 ? "A" : "B"}
                    </span>{" "}
                    {modeLabels[mode]}
                    <select
                      value={clip.pair[mode] ?? ""}
                      onChange={(event) =>
                        labelClip(
                          clip.url,
                          mode,
                          (event.currentTarget.value || undefined) as
                            Outcome | undefined,
                        )
                      }
                    >
                      <option value="">Not labeled</option>
                      {Object.entries(outcomeLabels).map(([value, label]) => (
                        <option key={value} value={value}>
                          {label}
                        </option>
                      ))}
                    </select>
                  </label>
                ))}
              </div>
            </>
          ) : (
            <div className={styles.empty}>
              <FileAudio size={22} aria-hidden="true" />
              <p>Record or import a clip to unlock both review labels.</p>
            </div>
          )}
          <div className={styles.score} role="status">
            <strong>
              {review.count} of {clips.length} paired
            </strong>
            <span>
              {review.count
                ? `Handled as expected: A ${review.vad}/${review.count} · B ${review.jev}/${review.count}`
                : "Only clips labeled in both modes count toward the comparison."}
            </span>
          </div>
        </section>
      </div>
      <VoiceMetrics />
      <aside className={styles.note}>
        <strong>What stays local</strong>
        <p>
          Audio, labels, and imported metrics stay in this tab and are lost on
          reload. This page does not upload them, run transcription, call either
          voice mode, or test spoken authorization. Any separate voice setup you
          use to run the clip has its own data handling.
        </p>
      </aside>
    </div>
  );
}

function ClipPlayer({ clip }: { clip: Clip }) {
  const [failed, setFailed] = useState(false);
  return (
    <>
      <audio
        controls
        preload="metadata"
        src={clip.url}
        aria-label={`Replay ${clip.name}`}
        onError={() => setFailed(true)}
      />
      {failed && (
        <p className={styles.error} role="alert">
          This browser could not play the clip. Remove it and try a different
          audio format.
        </p>
      )}
    </>
  );
}

function Step({
  number,
  id,
  children,
}: {
  number: string;
  id: string;
  children: string;
}) {
  return (
    <div className={styles.step}>
      <span aria-hidden="true">{number}</span>
      <h2 id={id}>{children}</h2>
    </div>
  );
}

const timingNames = {
  responseMs: "Response",
  interruptionMs: "Interruption",
  gateMs: "Gate",
};
const milliseconds = new Intl.NumberFormat("en", { maximumFractionDigits: 1 });

function VoiceMetrics() {
  const [run, setRun] = useState<{ name: string; turns: VoiceTurn[] } | null>(
    null,
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const summaries = modes.map((mode) =>
    summarizeVoiceTurns(run?.turns ?? [], mode),
  );

  async function importRun(file: File) {
    setError("");
    if (file.size > jsonLimit) {
      setError("Choose a voice metrics JSON file under 1 MiB.");
      return;
    }
    setBusy(true);
    try {
      const turns = parseVoiceRun(await file.text());
      setRun({ name: file.name, turns });
    } catch (cause) {
      setError(
        cause instanceof SyntaxError
          ? "The file is not valid JSON."
          : cause instanceof Error
            ? cause.message
            : "Could not read the metrics file.",
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className={styles.panel} aria-labelledby="metrics-heading">
      <div className={styles.metricsHead}>
        <Step number="03" id="metrics-heading">
          Compare voice timings
        </Step>
        <div className={styles.actions}>
          <label className={styles.fileButton}>
            <FileJson size={16} aria-hidden="true" /> Import voice JSON
            <input
              type="file"
              accept=".json,application/json"
              disabled={busy}
              onChange={(event) => {
                const file = event.currentTarget.files?.[0];
                event.currentTarget.value = "";
                if (file) void importRun(file);
              }}
            />
          </label>
          {run && (
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                setRun(null);
                setError("");
              }}
            >
              Clear metrics
            </button>
          )}
        </div>
      </div>
      <p className={styles.hint}>
        Optional timing data from a separate voice run. These turns are grouped
        by mode, not matched to the audio clips above. Missing timings are
        excluded from medians. In experimental Parallel Jev, gate time measures
        from when both speech stop and commit are observed until Jev checking
        finishes or times out. It is not a delay before speech.
      </p>
      <p role="status" className={styles.hint}>
        {busy
          ? "Reading metrics…"
          : run
            ? `Loaded ${run.name} · ${run.turns.length} turns`
            : "No metrics imported yet."}
      </p>
      {error && (
        <p role="alert" className={styles.error}>
          {error}
          {run ? " Previous metrics are still shown." : ""}
        </p>
      )}
      {run && (
        <table className={styles.table}>
          <caption className="sr-only">Imported voice metrics by mode</caption>
          <thead>
            <tr>
              <th scope="col">Metric</th>
              {modes.map((mode) => (
                <th scope="col" key={mode}>
                  {modeLabels[mode]}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            <tr>
              <th scope="row">Turns</th>
              {summaries.map(({ count }, index) => (
                <td key={modes[index]}>{count}</td>
              ))}
            </tr>
            <tr>
              <th scope="row">Interrupted turns</th>
              {summaries.map(({ count, interrupted }, index) => (
                <td key={modes[index]}>
                  {count ? `${interrupted} / ${count}` : "—"}
                </td>
              ))}
            </tr>
            {timingFields.map((field) => (
              <tr key={field}>
                <th scope="row">Median {timingNames[field].toLowerCase()}</th>
                {summaries.map((summary, index) => (
                  <td key={modes[index]}>
                    {summary[field].median === null
                      ? "—"
                      : `${milliseconds.format(summary[field].median)} ms`}{" "}
                    <small>n={summary[field].count}</small>
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <details className={styles.format}>
        <summary>Voice JSON format</summary>
        <p>
          Each turn needs a mode (<code>vad</code>, <code>jev</code>, or{" "}
          <code>parallel</code>), an interruption flag, and three millisecond
          timings. Use <code>null</code> for a timing that was not measured.
        </p>
        <pre>
          {
            '{"version":1,"turns":[\n  {"mode":"vad","responseMs":420,"interruptionMs":null,"gateMs":null,"interrupted":false}\n]}'
          }
        </pre>
      </details>
    </section>
  );
}
