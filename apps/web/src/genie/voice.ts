import { useCallback, useEffect, useRef, useState } from "react";

/**
 * Bilingual voice for Genie, using only the browser's own speech engines (free, no keys, and no
 * audio is sent to our servers). Listening shows live captions while you speak; replies can be read
 * aloud, with Hindi parts in a Hindi voice and English parts in an English voice.
 */

export type VoiceLang = "en-IN" | "hi-IN";

const DEVANAGARI = /[\u0900-\u097F]/;

/** Turns a chat reply into plain speakable text: no markdown, links, emoji or rupee symbol. */
export function cleanForSpeech(text: string): string {
  return text
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/[*_`#>|~]/g, "")
    .replace(/₹\s?(\d[\d,]*)/g, "$1 rupees")
    .replace(/\p{Extended_Pictographic}|\u200d|\ufe0f/gu, "")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Splits text into runs of Hindi (Devanagari) and English, so each run is spoken by a voice that can
 * pronounce it. Spaces, digits and punctuation stay with the run they are in.
 */
export function speechSegments(text: string): { lang: VoiceLang; text: string }[] {
  const out: { lang: VoiceLang; text: string }[] = [];
  for (const word of cleanForSpeech(text).split(" ")) {
    if (!word) continue;
    // "rupees" (from ₹) follows the language around it, and is said in Hindi inside Hindi.
    if (word === "rupees") {
      const prev = out[out.length - 1];
      if (prev) prev.text += prev.lang === "hi-IN" ? " रुपये" : " rupees";
      else out.push({ lang: "en-IN", text: word });
      continue;
    }
    const lang: VoiceLang = DEVANAGARI.test(word)
      ? "hi-IN"
      : /[A-Za-z]/.test(word)
        ? "en-IN"
        : (out[out.length - 1]?.lang ?? "en-IN");
    const last = out[out.length - 1];
    if (last && last.lang === lang) last.text += ` ${word}`;
    else out.push({ lang, text: word });
  }
  return out;
}

/** The best installed voice for a language: an exact match, then the same language anywhere. */
export function pickVoice<V extends { lang: string; localService?: boolean }>(
  voices: readonly V[],
  lang: VoiceLang,
): V | undefined {
  const norm = (l: string) => l.replace("_", "-").toLowerCase();
  const exact = voices.filter((v) => norm(v.lang) === lang.toLowerCase());
  if (exact.length) return exact.find((v) => !v.localService) ?? exact[0];
  const base = lang.slice(0, 2);
  return voices.find((v) => norm(v.lang).startsWith(base));
}

const LANG_KEY = "twiggy.voice.lang";
const SPEAK_KEY = "twiggy.voice.speak";

function stored<T extends string>(key: string, fallback: T, allowed: readonly T[]): T {
  try {
    const v = localStorage.getItem(key) as T | null;
    return v && allowed.includes(v) ? v : fallback;
  } catch {
    return fallback;
  }
}

type Rec = {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  start(): void;
  stop(): void;
  abort(): void;
  onresult:
    ((e: { resultIndex: number; results: ArrayLike<{ isFinal: boolean; 0: { transcript: string } }> }) => void) | null;
  onerror: ((e: { error: string }) => void) | null;
  onend: (() => void) | null;
};

function recognitionCtor(): (new () => Rec) | undefined {
  if (typeof window === "undefined") return undefined;
  const w = window as unknown as { SpeechRecognition?: new () => Rec; webkitSpeechRecognition?: new () => Rec };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition;
}

/**
 * Speech to text with live captions. `onInterim` receives the words so far while you speak;
 * `onFinal` receives the finished sentence once you pause.
 */
export function useVoice(opts: { onInterim(text: string): void; onFinal(text: string): void }) {
  const Ctor = recognitionCtor();
  const [listening, setListening] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [lang, setLangState] = useState<VoiceLang>(() => stored(LANG_KEY, "en-IN", ["en-IN", "hi-IN"]));
  const rec = useRef<Rec | null>(null);
  const cb = useRef(opts);
  cb.current = opts;

  const setLang = useCallback((l: VoiceLang) => {
    setLangState(l);
    try {
      localStorage.setItem(LANG_KEY, l);
    } catch {
      /* private mode: keep it for this visit only */
    }
  }, []);

  useEffect(() => () => rec.current?.abort(), []);

  const toggle = useCallback(() => {
    if (!Ctor) return;
    if (rec.current) {
      rec.current.stop();
      return;
    }
    const r = new Ctor();
    r.lang = lang;
    r.interimResults = true;
    r.continuous = false;
    let finalText = "";
    r.onresult = (e) => {
      let interim = "";
      for (let i = 0; i < e.results.length; i++) {
        const res = e.results[i]!;
        if (res.isFinal) finalText = `${finalText} ${res[0].transcript}`.trim();
        else interim += res[0].transcript;
      }
      cb.current.onInterim(`${finalText} ${interim}`.trim());
    };
    r.onerror = (e) => {
      if (e.error === "not-allowed" || e.error === "service-not-allowed")
        setError("Microphone access is blocked. Allow it in the browser's site settings.");
      else if (e.error === "language-not-supported") setError("This browser can't listen in that language.");
      else if (e.error !== "no-speech" && e.error !== "aborted") setError("Couldn't hear that. Try again.");
    };
    r.onend = () => {
      rec.current = null;
      setListening(false);
      if (finalText) cb.current.onFinal(finalText);
    };
    rec.current = r;
    setError(null);
    setListening(true);
    try {
      r.start();
    } catch {
      rec.current = null;
      setListening(false);
    }
  }, [Ctor, lang]);

  return { supported: Boolean(Ctor), listening, toggle, lang, setLang, error };
}

/** Reads Genie's replies aloud when switched on, switching voice between Hindi and English parts. */
export function useSpeaker() {
  const synth = typeof window !== "undefined" ? window.speechSynthesis : undefined;
  const [enabled, setEnabledState] = useState(() => stored(SPEAK_KEY, "off", ["on", "off"]) === "on");
  const [speaking, setSpeaking] = useState(false);
  const voices = useRef<SpeechSynthesisVoice[]>([]);

  useEffect(() => {
    if (!synth) return;
    const load = () => (voices.current = synth.getVoices());
    load();
    synth.addEventListener?.("voiceschanged", load);
    return () => {
      synth.removeEventListener?.("voiceschanged", load);
      synth.cancel();
    };
  }, [synth]);

  const stop = useCallback(() => {
    synth?.cancel();
    setSpeaking(false);
  }, [synth]);

  const setEnabled = useCallback(
    (on: boolean) => {
      setEnabledState(on);
      if (!on) stop();
      try {
        localStorage.setItem(SPEAK_KEY, on ? "on" : "off");
      } catch {
        /* keep for this visit only */
      }
    },
    [stop],
  );

  const speak = useCallback(
    (text: string) => {
      if (!synth || !enabled) return;
      synth.cancel();
      const parts = speechSegments(text);
      if (!parts.length) return;
      parts.forEach((p, i) => {
        const u = new SpeechSynthesisUtterance(p.text);
        u.lang = p.lang;
        const v = pickVoice(voices.current, p.lang);
        if (v) u.voice = v;
        u.rate = 1.02;
        if (i === 0) u.onstart = () => setSpeaking(true);
        if (i === parts.length - 1) u.onend = u.onerror = () => setSpeaking(false);
        synth.speak(u);
      });
    },
    [synth, enabled],
  );

  return { supported: Boolean(synth), enabled, setEnabled, speak, stop, speaking };
}
