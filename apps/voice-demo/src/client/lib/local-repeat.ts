import type { Language } from "../../shared/types.ts";

export function repeatLocally(text: string, language: Language): boolean {
  const synthesis = window.speechSynthesis;
  const voice = synthesis
    ?.getVoices()
    .find(
      (candidate) =>
        candidate.localService &&
        candidate.lang.toLowerCase().split(/[-_]/)[0] === language,
    );
  if (!voice) return false;
  const utterance = new SpeechSynthesisUtterance(text);
  utterance.voice = voice;
  utterance.lang = voice.lang;
  synthesis.cancel();
  synthesis.speak(utterance);
  return true;
}
