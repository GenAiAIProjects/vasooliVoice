# 💸 VasooliVoice

**Bolo, aur paisa wapas.** A voice-first udhaar (credit) tracker and follow-up assistant for Indian small businesses:
salt traders, kirana shops, freelancers and content creators who get paid in parts and have to keep chasing payments.

| 🌐 **Live app** | 🎬 **Demo video** | 📄 **Pitch deck** |
|---|---|---|
| [vasoolivoice.onrender.com](https://vasoolivoice.onrender.com/) | [youtu.be/58JOWS1JDpE](https://youtu.be/58JOWS1JDpE) | [Google Drive (PDF)](https://drive.google.com/file/d/1nHL74YNZRpY7vCORPjV_qrJqk_Istlo5/view?usp=sharing) |

> The live app is on Render's free tier: if nobody has used it for 15 minutes, the first load takes about a minute to wake up. Data is in memory, so it resets when the app sleeps.

Speak in your own language: *"Ramesh ko 5,000 diye, agle Monday tak dega"* or *"सुनीता ने 2000 लौटाए"*.
VasooliVoice works out who the borrower is, adds to or deducts from their balance, **asks you to confirm**, and then
reminds you who to follow up with each day. One tap sends a polite WhatsApp reminder in the borrower's language.

## Quick start (no keys, no .env needed)

```bash
git clone <this repo>
cd vasooliVoice
docker compose up
```

Open **http://localhost:3000** in **Chrome** and register a business. That's it.

Without Docker (Node.js 22+): `npm install && npm start`.

> All data is in memory and resets when the server restarts. There's no database by design.
> Requires Docker Compose v2.24+ (for the optional `.env` file).

## Features

| | |
|---|---|
| 🏪 **Register / log in** | Business name, owner, mobile, type, 4-digit PIN (hashed). |
| 🎙️ **Speak in any language** | Mic at the top of the dashboard. Matches existing borrowers (*"Ramesh bhai"* = *"रमेश"* = *"Ramesh"*) or creates new ones. Understands *hazaar, lakh, dedh, dhai, 50k*, and dates like *kal, agle hafte, 15 tareekh, Monday*. |
| ✅ **Confirm before saving** | Repeats back what it understood, in your language (on screen + spoken). Shows "To ask: ₹3,000 → ₹8,000". Everything is editable. |
| 📅 **Date-wise follow-ups** | Today (+ overdue) and the next 6 days, with counts. |
| 💰 **Totals & per-borrower view** | Given (udhaar) · Received back · Still to ask for. |
| 📲 **Follow up with all today** | Drafts one reminder per borrower. The tone escalates gentle → firm → final with each reminder. Step through them and send on WhatsApp, then set the next reminder date. |

## Pluggable providers (all optional, switch in `.env`)

No provider is hard-wired. Copy `.env.example` to `.env`, fill in what you have, and run `docker compose up -d`.

| Job | Setting | Options |
|---|---|---|
| Speech-to-text | `STT_PROVIDER` | `sarvam` (Indian languages), `wispr` (Wispr Flow), `openai` (any Whisper-compatible API, e.g. Groq or OpenAI), `browser`, `auto` |
| Understanding + reminders | `LLM_PROVIDER` | `openai`: **any OpenAI-compatible API** (Gemini, Sarvam, OpenAI, Groq, OpenRouter, local Ollama) via `LLM_BASE_URL` + `LLM_API_KEY` + `LLM_MODEL`; `anthropic` (Claude); `offline`; `auto` |

- `LLM_EXTRA_BODY` / `LLM_EXTRA_HEADERS` / `STT_EXTRA_FIELDS` (JSON) add any provider-specific settings without code changes.
- `LLM_JSON_MODE=json_schema` asks for strict JSON, and automatically falls back to putting the schema in the prompt if a provider doesn't support it.
- If any provider call fails, the app falls back to the offline parser and templates, so the demo never breaks.
- `.env.example` has ready-made presets for Gemini, Sarvam, Groq, OpenAI, OpenRouter and Ollama.

The adapters live in `providers/llm.js` and `providers/stt.js`.

## Optional: plug in AI (better accuracy, more languages)

The app runs fully **without any secret keys**, using browser speech recognition, a built-in offline parser
(English / Hinglish / Hindi) and reminder templates. The dashboard shows **"key not set"** for each missing key.
With a speech key, the mic records 16 kHz WAV and sends your existing borrower names as spelling hints
(Wispr `dictionary_context`, Sarvam `keyterms`, Whisper `prompt`). With an LLM key, any Indian language, messy phrasing
and multiple entries per sentence are understood, and reminders are written naturally in the borrower's language.

`.env` is git-ignored, so keys never get committed.

## How it works

```
 🎙️ voice ──► Wispr Flow API (or browser speech) ──► text
 text ──► Claude (or offline parser.js) ──► proposed entries ──► ✅ user confirms ──► in-memory ledger
 ledger ──► dashboard: totals · date-wise follow-ups · per-borrower dues
 "Follow up all" ──► Claude (or templates) drafts messages ──► WhatsApp (wa.me) ──► next reminder date
```

| File | Purpose |
|---|---|
| `server.js` | Express API: auth, ledger, `/api/transcribe` (Wispr), `/api/understand`, `/api/entries`, follow-ups |
| `parser.js` | Offline understanding engine (names, amounts, given vs. received, dates; Devanagari to Latin) |
| `public/voice.js` | Mic recording → 16 kHz mono WAV (Wispr format), with browser speech fallback |
| `public/dashboard.js` | Dashboard, confirmation flow, follow-up queue |
| `public/app.js` | Register / login |
