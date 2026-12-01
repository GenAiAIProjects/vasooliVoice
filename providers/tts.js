// Pluggable text-to-speech: how the app talks back (confirmations, reminders).
//
// TTS_PROVIDER = auto | browser | sarvam
//   sarvam  : Sarvam "Bulbul" voices for 11 Indian languages (uses SARVAM_API_KEY)
//   browser : the browser's own voices (few Indian languages on most computers)
//   auto    : sarvam if SARVAM_API_KEY is set, else browser
//
// The language is picked from the SCRIPT of the text being spoken (the read-back is written in the
// speaker's own script), with the language name as a tie-breaker (e.g. Marathi vs Hindi, both Devanagari).
// Dialects without a voice (Marwari, Bhojpuri, Rajasthani…) use the closest supported language.

import { secret, setting } from "./env.js";

const requested = setting("TTS_PROVIDER", "auto").toLowerCase();
const sarvamKey = secret("SARVAM_API_KEY");
const chosen =
  requested === "browser" ? { id: "browser" }
  : requested === "sarvam" ? (sarvamKey ? { id: "sarvam" } : { id: "browser", missing: "SARVAM_API_KEY" })
  : sarvamKey ? { id: "sarvam" } : { id: "browser", missing: "SARVAM_API_KEY" };

const MODEL = setting("TTS_MODEL", "bulbul:v3");
const SPEAKER = setting("TTS_SPEAKER"); // empty = the model's default voice
const PACE = Number(setting("TTS_PACE", "1")) || 1;
const TTS_URL = setting("SARVAM_TTS_URL", "https://api.sarvam.ai/text-to-speech");
const TIMEOUT_MS = Number(setting("TTS_TIMEOUT_MS", "20000")) || 20000;

// Languages Sarvam can speak
const SUPPORTED = new Set(["bn-IN", "en-IN", "gu-IN", "hi-IN", "kn-IN", "ml-IN", "mr-IN", "od-IN", "pa-IN", "ta-IN", "te-IN"]);

// Unicode script blocks -> language code
const SCRIPTS = [
  [/[ঀ-৿]/, "bn-IN"], // Bengali / Assamese
  [/[਀-੿]/, "pa-IN"], // Gurmukhi
  [/[઀-૿]/, "gu-IN"], // Gujarati
  [/[଀-୿]/, "od-IN"], // Odia
  [/[஀-௿]/, "ta-IN"], // Tamil
  [/[ఀ-౿]/, "te-IN"], // Telugu
  [/[ಀ-೿]/, "kn-IN"], // Kannada
  [/[ഀ-ൿ]/, "ml-IN"], // Malayalam
  [/[ऀ-ॿ]/, "hi-IN"], // Devanagari (Hindi, Marathi, Marwari, Nepali…) - refined below
];

// Language names (as the AI labels them) -> code. Dialects map to their closest voice.
const NAMES = {
  english: "en-IN", hindi: "hi-IN", hinglish: "hi-IN", marathi: "mr-IN", gujarati: "gu-IN", bengali: "bn-IN", bangla: "bn-IN",
  tamil: "ta-IN", telugu: "te-IN", kannada: "kn-IN", malayalam: "ml-IN", punjabi: "pa-IN", odia: "od-IN", oriya: "od-IN",
  assamese: "bn-IN", marwari: "hi-IN", rajasthani: "hi-IN", bhojpuri: "hi-IN", haryanvi: "hi-IN", awadhi: "hi-IN",
  maithili: "hi-IN", chhattisgarhi: "hi-IN", konkani: "mr-IN", nepali: "hi-IN", urdu: "hi-IN",
};

const NO_OWN_VOICE = new Set(["marwari", "rajasthani", "bhojpuri", "haryanvi", "awadhi", "maithili", "chhattisgarhi", "konkani", "nepali", "urdu", "assamese"]);

/** Decide which voice language to use. Returns { code, note } where note explains a fallback, if any. */
export function pickVoiceLanguage(text = "", languageName = "") {
  const name = String(languageName || "").toLowerCase().trim();
  const byName = NAMES[name] || (SUPPORTED.has(languageName) ? languageName : "");
  const script = SCRIPTS.find(([re]) => re.test(text));
  let code;
  if (script) {
    code = script[1];
    if (code === "hi-IN" && byName === "mr-IN") code = "mr-IN"; // Marathi shares Devanagari with Hindi
  } else {
    // Latin script: English, or Hinglish / romanised Indian language -> use the named language's voice
    code = byName || "en-IN";
  }
  const note = NO_OWN_VOICE.has(name) ? `${languageName} has no dedicated voice; using ${code}` : "";
  return { code, note };
}

export const tts = {
  enabled: chosen.id === "sarvam",
  provider: chosen.id,
  label: chosen.id === "sarvam" ? `Sarvam (${MODEL})` : chosen.missing ? `key not set (${chosen.missing}), using browser voices` : "browser voices",
  /** Returns { audio: base64, mime, code, note }. Throws on failure (client falls back to browser voices). */
  speak: async ({ text, language }) => {
    if (chosen.id !== "sarvam") throw Object.assign(new Error("Voice key not set"), { status: 400 });
    const clean = String(text || "").trim().slice(0, 2500);
    if (!clean) throw Object.assign(new Error("Nothing to say"), { status: 400 });
    const { code, note } = pickVoiceLanguage(clean, language);
    const r = await fetch(TTS_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json", "api-subscription-key": sarvamKey },
      body: JSON.stringify({
        text: clean,
        language_code: code,
        model: MODEL,
        ...(SPEAKER ? { speaker: SPEAKER } : {}),
        pace: PACE,
        output_audio_codec: "mp3",
        speech_sample_rate: 24000,
      }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    }).catch((err) => {
      throw new Error(err.name === "TimeoutError" ? `Voice timed out after ${TIMEOUT_MS / 1000}s` : `Voice service unreachable: ${err.message}`);
    });
    const data = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(`Voice error ${r.status}: ${data.error?.message || JSON.stringify(data).slice(0, 200)}`);
    if (!data.audios?.length) throw new Error("Voice service returned no audio");
    return { audio: data.audios.join(""), mime: "audio/mpeg", code, note };
  },
};
