// Pluggable speech-to-text. The browser always records 16 kHz mono WAV (base64), which every adapter accepts.
//
// STT_PROVIDER = auto | browser | wispr | sarvam | openai
//   wispr   : Wispr Flow (WISPR_API_KEY)
//   sarvam  : Sarvam AI, great for Indian languages (SARVAM_API_KEY, SARVAM_STT_MODEL, SARVAM_STT_MODE)
//   openai  : any OpenAI-compatible /audio/transcriptions (Whisper-style): OpenAI, Groq…
//             (STT_BASE_URL, STT_API_KEY, STT_MODEL)
//   browser : no server STT; Chrome's built-in speech recognition is used
//   auto    : wispr if WISPR_API_KEY, else sarvam if SARVAM_API_KEY, else openai if STT_BASE_URL + STT_API_KEY, else browser
// STT_LANGUAGE: language hint (e.g. "hi"). Empty = auto-detect.
// STT_EXTRA_FIELDS: JSON object of extra fields sent with every request (form fields, or JSON fields for Wispr).

import { secret, setting, jsonSetting, hostOf } from "./env.js";

const requested = setting("STT_PROVIDER", "auto").toLowerCase();
const keys = { wispr: secret("WISPR_API_KEY"), sarvam: secret("SARVAM_API_KEY"), openai: secret("STT_API_KEY") };
const sttBase = setting("STT_BASE_URL").replace(/\/+$/, "");

function pick() {
  if (requested === "browser") return { id: "browser" };
  if (requested === "wispr") return keys.wispr ? { id: "wispr" } : { id: "browser", missing: "WISPR_API_KEY" };
  if (requested === "sarvam") return keys.sarvam ? { id: "sarvam" } : { id: "browser", missing: "SARVAM_API_KEY" };
  if (requested === "openai") return sttBase && keys.openai ? { id: "openai" } : { id: "browser", missing: sttBase ? "STT_API_KEY" : "STT_BASE_URL" };
  if (keys.wispr) return { id: "wispr" };
  if (keys.sarvam) return { id: "sarvam" };
  if (sttBase && keys.openai) return { id: "openai" };
  return { id: "browser", missing: "a speech key" };
}
const chosen = pick();

const LANGUAGE = setting("STT_LANGUAGE"); // e.g. "hi", "gu", "en"; empty = auto-detect
const EXTRA = jsonSetting("STT_EXTRA_FIELDS");
const SARVAM_MODEL = setting("SARVAM_STT_MODEL", "saaras:v4");
const SARVAM_MODE = setting("SARVAM_STT_MODE", "transcribe");
const OPENAI_STT_MODEL = setting("STT_MODEL", "whisper-1");
const SARVAM_URL = setting("SARVAM_STT_URL", "https://api.sarvam.ai/speech-to-text");
const WISPR_URL = setting("WISPR_URL", "https://platform-api.wisprflow.ai/api/v1/dash/api");

export const stt = {
  enabled: chosen.id !== "browser",
  provider: chosen.id,
  maxSeconds: chosen.id === "sarvam" ? 28 : 45, // Sarvam's REST endpoint is meant for clips under 30 s
  label:
    chosen.id === "wispr" ? "Wispr Flow"
    : chosen.id === "sarvam" ? `Sarvam (${SARVAM_MODEL})`
    : chosen.id === "openai" ? `${setting("STT_LABEL", hostOf(sttBase))} (${OPENAI_STT_MODEL})`
    : chosen.missing ? `key not set (${chosen.missing}), using browser speech` : "browser speech",
  /** audio: base64 16 kHz WAV. hints: names to spell correctly. Returns { text, language }. */
  transcribe: async ({ audio, hints = [], userFirstName = "" }) => {
    if (chosen.id === "wispr") return wispr(audio, hints, userFirstName);
    if (chosen.id === "sarvam") return sarvam(audio, hints);
    if (chosen.id === "openai") return whisperCompatible(audio, hints);
    throw Object.assign(new Error("Speech key not set"), { status: 400 });
  },
};

const wavBlob = (b64) => new Blob([Buffer.from(b64, "base64")], { type: "audio/wav" });

// fetch with a timeout so a slow provider shows an error instead of freezing the mic
const TIMEOUT_MS = Number(setting("STT_TIMEOUT_MS", "30000")) || 30000;
const timedFetch = (url, opts) =>
  fetch(url, { ...opts, signal: AbortSignal.timeout(TIMEOUT_MS) }).catch((err) => {
    throw new Error(err.name === "TimeoutError" ? `Speech service timed out after ${TIMEOUT_MS / 1000}s` : `Speech service unreachable: ${err.message}`);
  });

async function readError(r, who) {
  const data = await r.json().catch(() => ({}));
  const msg = data.error?.message || data.detail || data.message || JSON.stringify(data).slice(0, 300);
  return new Error(`${who} error ${r.status}: ${msg}`);
}

async function wispr(audio, hints, userFirstName) {
  const r = await timedFetch(WISPR_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${keys.wispr}` },
    body: JSON.stringify({
      audio,
      ...(LANGUAGE ? { language: [LANGUAGE] } : {}),
      context: { app: { name: "VasooliVoice", type: "ai" }, dictionary_context: hints, user_first_name: userFirstName },
      properties: {},
      ...EXTRA,
    }),
  });
  if (!r.ok) throw await readError(r, "Wispr");
  const data = await r.json();
  return { text: data.text || "", language: data.detected_language || "" };
}

async function sarvam(audio, hints) {
  const form = new FormData();
  form.append("file", wavBlob(audio), "speech.wav");
  form.append("model", SARVAM_MODEL);
  form.append("mode", SARVAM_MODE);
  form.append("language_code", LANGUAGE ? (LANGUAGE.includes("-") ? LANGUAGE : `${LANGUAGE}-IN`) : "unknown");
  if (hints.length && SARVAM_MODEL.startsWith("saaras:v4")) form.append("keyterms", JSON.stringify(hints.slice(0, 50).map((h) => h.slice(0, 64))));
  for (const [k, v] of Object.entries(EXTRA)) form.append(k, typeof v === "string" ? v : JSON.stringify(v));
  const r = await timedFetch(SARVAM_URL, {
    method: "POST",
    headers: { "api-subscription-key": keys.sarvam },
    body: form,
  });
  if (!r.ok) throw await readError(r, "Sarvam");
  const data = await r.json();
  return { text: data.transcript || "", language: data.language_code || "" };
}

async function whisperCompatible(audio, hints) {
  const form = new FormData();
  form.append("file", wavBlob(audio), "speech.wav");
  form.append("model", OPENAI_STT_MODEL);
  if (LANGUAGE) form.append("language", LANGUAGE.slice(0, 2));
  if (hints.length) form.append("prompt", `Names: ${hints.join(", ")}. Amounts in rupees, hazaar, lakh.`);
  for (const [k, v] of Object.entries(EXTRA)) form.append(k, typeof v === "string" ? v : JSON.stringify(v));
  const r = await timedFetch(`${sttBase}/audio/transcriptions`, {
    method: "POST",
    headers: { Authorization: `Bearer ${keys.openai}` },
    body: form,
  });
  if (!r.ok) throw await readError(r, "Speech API");
  const data = await r.json();
  return { text: data.text || "", language: data.language || "" };
}
