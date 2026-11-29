// Pluggable "understanding" engine (text -> structured JSON).
//
// LLM_PROVIDER = auto | offline | anthropic | openai
//   anthropic : Claude via the official Anthropic SDK (ANTHROPIC_API_KEY, ANTHROPIC_MODEL)
//   openai    : ANY OpenAI-compatible /chat/completions API: Gemini, Sarvam, OpenAI, Groq, OpenRouter, Ollama…
//               (LLM_BASE_URL, LLM_API_KEY, LLM_MODEL, LLM_JSON_MODE, LLM_EXTRA_HEADERS, LLM_EXTRA_BODY)
//   offline   : no AI; server.js uses parser.js
//   auto      : anthropic if ANTHROPIC_API_KEY, else openai if LLM_BASE_URL + LLM_API_KEY, else offline

import Anthropic from "@anthropic-ai/sdk";
import { secret, setting, jsonSetting, hostOf } from "./env.js";

const requested = setting("LLM_PROVIDER", "auto").toLowerCase();
const anthropicKey = secret("ANTHROPIC_API_KEY");
const openaiKey = secret("LLM_API_KEY");
const baseUrl = setting("LLM_BASE_URL").replace(/\/+$/, "");

function pick() {
  if (requested === "offline") return { id: "offline" };
  if (requested === "anthropic") return anthropicKey ? { id: "anthropic" } : { id: "offline", missing: "ANTHROPIC_API_KEY" };
  if (requested === "openai") {
    if (!baseUrl) return { id: "offline", missing: "LLM_BASE_URL" };
    if (!openaiKey && !/localhost|127\.0\.0\.1|host\.docker\.internal/.test(baseUrl)) return { id: "offline", missing: "LLM_API_KEY" };
    if (!setting("LLM_MODEL")) return { id: "offline", missing: "LLM_MODEL" };
    return { id: "openai" };
  }
  if (anthropicKey) return { id: "anthropic" };
  if (baseUrl && openaiKey) return setting("LLM_MODEL") ? { id: "openai" } : { id: "offline", missing: "LLM_MODEL" };
  return { id: "offline", missing: "an LLM key" };
}
const chosen = pick();

const ANTHROPIC_MODEL = setting("ANTHROPIC_MODEL", "claude-opus-5-5");
const OPENAI_MODEL = setting("LLM_MODEL");
// Comma-separated backup models on the same provider, used when the main one is busy (e.g. free-tier 503s)
const FALLBACK_MODELS = setting("LLM_FALLBACK_MODELS").split(",").map((s) => s.trim()).filter(Boolean);
const JSON_MODE = setting("LLM_JSON_MODE", "json_schema").toLowerCase(); // json_schema | json_object | prompt
const MAX_TOKENS = Number(setting("LLM_MAX_TOKENS", "4000")) || 4000;
const TIMEOUT_MS = Number(setting("LLM_TIMEOUT_MS", "30000")) || 30000; // slow provider -> offline fallback, never a frozen UI
const EXTRA_HEADERS = jsonSetting("LLM_EXTRA_HEADERS");
const EXTRA_BODY = jsonSetting("LLM_EXTRA_BODY");

const anthropic = chosen.id === "anthropic" ? new Anthropic({ apiKey: anthropicKey, timeout: TIMEOUT_MS, maxRetries: 1 }) : null;

export const llm = {
  enabled: chosen.id !== "offline",
  provider: chosen.id,
  label:
    chosen.id === "anthropic" ? `Claude (${ANTHROPIC_MODEL})`
    : chosen.id === "openai" ? `${setting("LLM_LABEL", hostOf(baseUrl))}${OPENAI_MODEL ? ` (${OPENAI_MODEL})` : ""}`
    : chosen.missing ? `key not set (${chosen.missing}), offline mode` : "offline mode",
  /** Returns a parsed JSON object matching `schema`. Throws on failure (callers fall back to offline). */
  lastModel: "", // which model actually answered (after any fallback), for logs
  complete: async ({ system, prompt, schema, name }) => {
    if (chosen.id === "anthropic") { llm.lastModel = ANTHROPIC_MODEL; return completeAnthropic({ system, prompt, schema }); }
    if (chosen.id === "openai") return completeOpenAI({ system, prompt, schema, name });
    throw new Error("LLM key not set");
  },
};

// ---------- Claude (official SDK) ----------
async function completeAnthropic({ system, prompt, schema }) {
  const response = await anthropic.beta.messages.create({
    model: ANTHROPIC_MODEL,
    max_tokens: 16000,
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default",
    output_config: { effort: "low", format: { type: "json_schema", schema } },
    system,
    messages: [{ role: "user", content: prompt }],
  });
  if (response.stop_reason === "refusal") throw new Error("Model declined the request");
  return JSON.parse(response.content.filter((b) => b.type === "text").map((b) => b.text).join(""));
}

// ---------- Any OpenAI-compatible API ----------
function extractJson(text) {
  const t = String(text || "").replace(/^\s*```(?:json)?\s*/i, "").replace(/\s*```\s*$/, "");
  try { return JSON.parse(t); } catch {}
  const start = t.indexOf("{"), end = t.lastIndexOf("}");
  if (start >= 0 && end > start) return JSON.parse(t.slice(start, end + 1));
  throw new Error("Model did not return JSON");
}

async function callOpenAI(body) {
  const r = await fetch(`${baseUrl}/chat/completions`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(openaiKey ? { Authorization: `Bearer ${openaiKey}` } : {}),
      // Sarvam documents its own header alongside Bearer; send both so either works
      ...(openaiKey && /(^|\.)sarvam\.ai$/.test(hostOf(baseUrl)) ? { "api-subscription-key": openaiKey } : {}),
      ...EXTRA_HEADERS,
    },
    body: JSON.stringify({ ...body, ...EXTRA_BODY }),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  }).catch((err) => {
    const msg = err.name === "TimeoutError" ? `LLM timed out after ${TIMEOUT_MS / 1000}s` : `LLM unreachable: ${err.message}`;
    throw Object.assign(new Error(msg), { status: 0 }); // 0 = network/timeout, retryable
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) {
    const msg = data.error?.message || data.message || JSON.stringify(data).slice(0, 300);
    throw Object.assign(new Error(`LLM error ${r.status}: ${msg}`), { status: r.status });
  }
  return data.choices?.[0]?.message?.content ?? "";
}

// Busy / rate-limited / down / timed out -> try the next model in LLM_FALLBACK_MODELS.
const RETRYABLE = new Set([0, 408, 429, 500, 502, 503, 504]);

async function completeOpenAI(args) {
  const models = [OPENAI_MODEL, ...FALLBACK_MODELS];
  let lastErr;
  for (const model of models) {
    try {
      const out = await completeOpenAIWith(model, args);
      llm.lastModel = model;
      return out;
    } catch (err) {
      lastErr = err;
      if (!RETRYABLE.has(err.status)) throw err;
      console.warn(`Model ${model} unavailable (${err.message})${model !== models.at(-1) ? ", trying next model" : ""}`);
    }
  }
  throw lastErr;
}

async function completeOpenAIWith(model, { system, prompt, schema, name = "result" }) {
  const schemaHint = `\n\nReply with ONLY a JSON object (no markdown) matching this JSON Schema:\n${JSON.stringify(schema)}`;
  const base = { model, max_tokens: MAX_TOKENS };
  const messages = (withHint) => [
    { role: "system", content: system + (withHint ? schemaHint : "") },
    { role: "user", content: prompt },
  ];

  if (JSON_MODE === "json_schema") {
    try {
      return extractJson(await callOpenAI({
        ...base, messages: messages(false),
        response_format: { type: "json_schema", json_schema: { name, schema, strict: true } },
      }));
    } catch (err) {
      // 400 = provider doesn't support json_schema; no status = it answered but the JSON was broken
      // (some providers' constrained decoding degenerates). Either way, retry with the schema in the prompt.
      if (err.status !== 400 && err.status !== undefined) throw err;
      console.warn("json_schema mode failed, retrying with the schema in the prompt:", err.message);
    }
  }
  if (JSON_MODE === "json_object") {
    return extractJson(await callOpenAI({ ...base, messages: messages(true), response_format: { type: "json_object" } }));
  }
  return extractJson(await callOpenAI({ ...base, messages: messages(true) }));
}
