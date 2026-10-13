// Spec 004 — dictée via l'API Web Speech du navigateur. Module sans DOM à
// l'import (testable sous node) : tout passe par `globalThis`.

// lib.dom ne décrit pas SpeechRecognition : types minimaux locaux.
interface SpeechResultAlternative {
  transcript: string;
}
interface SpeechResult {
  isFinal: boolean;
  length: number;
  [index: number]: SpeechResultAlternative;
}
interface SpeechResultEvent {
  resultIndex: number;
  results: { length: number; [index: number]: SpeechResult };
}
interface SpeechErrorEvent {
  error: string;
}
export interface SpeechRecognitionLike {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onresult: ((e: SpeechResultEvent) => void) | null;
  onerror: ((e: SpeechErrorEvent) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
}
type SpeechRecognitionCtor = new () => SpeechRecognitionLike;

function ctor(): SpeechRecognitionCtor | null {
  const g = globalThis as unknown as { SpeechRecognition?: SpeechRecognitionCtor; webkitSpeechRecognition?: SpeechRecognitionCtor };
  return g.SpeechRecognition ?? g.webkitSpeechRecognition ?? null;
}

export function isDictationSupported(): boolean {
  return ctor() !== null;
}

export function dictationLang(navigatorLanguage: string | undefined): string {
  return navigatorLanguage && navigatorLanguage.toLowerCase().startsWith("fr") ? navigatorLanguage : "fr-FR";
}

const ERROR_LABELS: Record<string, string> = {
  "not-allowed": "Micro refusé par le navigateur : autorise-le dans les réglages du site.",
  "service-not-allowed": "Reconnaissance vocale indisponible sur ce navigateur.",
  "audio-capture": "Aucun micro détecté.",
  network: "Reconnaissance vocale indisponible (réseau).",
  aborted: "Dictée interrompue.",
};

export interface DictationHandlers {
  onInterim: (text: string) => void;
  onFinal: (text: string) => void;
  /** Appelé à la fin (arrêt volontaire, fin de parole ou erreur). `error` lisible, ou null. */
  onEnd: (error: string | null) => void;
}

export interface DictationSession {
  stop(): void;
}

/**
 * Démarre une écoute continue. Renvoie `null` si l'API est absente. Les
 * transcripts finaux arrivent un par un via `onFinal` ; l'appelant les ajoute au
 * brouillon, jamais au fil.
 */
export function startDictation(handlers: DictationHandlers, lang = "fr-FR"): DictationSession | null {
  const Ctor = ctor();
  if (!Ctor) return null;
  const rec = new Ctor();
  rec.lang = lang;
  rec.continuous = true;
  rec.interimResults = true;
  let ended = false;
  let lastError: string | null = null;

  rec.onresult = (e) => {
    let interim = "";
    for (let i = e.resultIndex; i < e.results.length; i++) {
      const r = e.results[i];
      const t = (r[0]?.transcript ?? "").trim();
      if (!t) continue;
      if (r.isFinal) handlers.onFinal(t);
      else interim += (interim ? " " : "") + t;
    }
    handlers.onInterim(interim);
  };
  rec.onerror = (e) => {
    // `no-speech` : silence prolongé, pas une erreur pour l'utilisateur.
    if (e.error === "no-speech") return;
    lastError = ERROR_LABELS[e.error] ?? `Dictée en erreur (${e.error}).`;
  };
  rec.onend = () => {
    if (ended) return;
    ended = true;
    handlers.onEnd(lastError);
  };
  rec.start();
  return {
    stop() {
      try {
        rec.stop();
      } catch {
        if (!ended) {
          ended = true;
          handlers.onEnd(lastError);
        }
      }
    },
  };
}
