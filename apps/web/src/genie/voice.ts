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
 * Speech to text with live captions. While you speak, `onText` receives everything heard so far
 * (finished words plus the words still being recognised); nothing is sent automatically. Press the
 * mic again (or pause for a while) to stop, check the text, then press Send.
 */
export function useVoice(opts: { onText(text: string): void }) {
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

  /** `prefix` is text already in the box, kept in front of what you say. */
  const toggle = useCallback(
    (prefix = "") => {
      if (!Ctor) return;
      if (rec.current) {
        rec.current.stop();
        return;
      }
      const r = new Ctor();
      r.lang = lang;
      r.interimResults = true;
      r.continuous = true;
      const base = prefix.trim() ? `${prefix.trim()} ` : "";
      r.onresult = (e) => {
        // Rebuild from all results each time: final parts plus the part still being heard.
        let heard = "";
        for (let i = 0; i < e.results.length; i++) heard += e.results[i]![0].transcript;
        cb.current.onText(`${base}${heard.replace(/\s+/g, " ").trim()}`);
      };
      r.onerror = (e) => {
        if (e.error === "not-allowed" || e.error === "service-not-allowed")
          setError("Microphone access is blocked. Allow it for this site in the browser's address bar.");
        else if (e.error === "language-not-supported") setError("This browser can't listen in that language.");
        else if (e.error === "network") setError("Speech recognition needs an internet connection (Chrome or Edge).");
        else if (e.error === "audio-capture") setError("No microphone found.");
        else if (e.error !== "no-speech" && e.error !== "aborted") setError("Couldn't hear that. Try again.");
      };
      r.onend = () => {
        rec.current = null;
        setListening(false);
      };
      rec.current = r;
      setError(null);
      try {
        r.start();
        setListening(true);
      } catch {
        rec.current = null;
        setListening(false);
        setError("Couldn't start the microphone. Try again.");
      }
    },
    [Ctor, lang],
  );

  return { supported: Boolean(Ctor), listening, toggle, lang, setLang, error };
}

/** Splits text into short sentences: Chrome stops reading an utterance after about 15 seconds. */
export function sentenceChunks(text: string, max = 180): string[] {
  const parts = text.split(/(?<=[.!?।])\s+/);
  const out: string[] = [];
  for (const p of parts) {
    if (p.length <= max) {
      if (p.trim()) out.push(p.trim());
      continue;
    }
    let rest = p;
    while (rest.length > max) {
      const cut = rest.lastIndexOf(" ", max);
      const at = cut > 40 ? cut : max;
      out.push(rest.slice(0, at).trim());
      rest = rest.slice(at);
    }
    if (rest.trim()) out.push(rest.trim());
  }
  return out;
}

/** Reads Genie's replies aloud when switched on, switching voice between Hindi and English parts. */
export function useSpeaker() {
  const synth = typeof window !== "undefined" ? window.speechSynthesis : undefined;
  const [enabled, setEnabledState] = useState(() => stored(SPEAK_KEY, "off", ["on", "off"]) === "on");
  const [speaking, setSpeaking] = useState(false);
  const [missingHindi, setMissingHindi] = useState(false);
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
      // Voices often load late: read the list again now.
      const fresh = synth.getVoices();
      if (fresh.length) voices.current = fresh;
      const parts = speechSegments(text).flatMap((p) => sentenceChunks(p.text).map((t) => ({ lang: p.lang, text: t })));
      if (!parts.length) return;
      const hindiVoice = pickVoice(voices.current, "hi-IN");
      setMissingHindi(parts.some((p) => p.lang === "hi-IN") && !hindiVoice);
      parts.forEach((p, i) => {
        const u = new SpeechSynthesisUtterance(p.text);
        u.lang = p.lang;
        const v = p.lang === "hi-IN" ? hindiVoice : pickVoice(voices.current, p.lang);
        if (v) u.voice = v;
        u.rate = p.lang === "hi-IN" ? 0.95 : 1.02;
        if (i === 0) u.onstart = () => setSpeaking(true);
        if (i === parts.length - 1) u.onend = u.onerror = () => setSpeaking(false);
        synth.speak(u);
      });
    },
    [synth, enabled],
  );

  return { supported: Boolean(synth), enabled, setEnabled, speak, stop, speaking, missingHindi };
}
