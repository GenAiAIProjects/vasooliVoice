import express from "express";
import crypto from "node:crypto";
import { understandLocal, draftLocal } from "./parser.js";
import { llm } from "./providers/llm.js"; // pluggable: Claude / any OpenAI-compatible API / offline
import { stt } from "./providers/stt.js"; // pluggable: Wispr / Sarvam / Whisper-compatible / browser
import { tts } from "./providers/tts.js"; // pluggable: Sarvam voices / browser voices

const PORT = process.env.PORT || 3000;

const app = express();
app.use(express.json({ limit: "30mb" })); // audio arrives as base64 WAV
app.use(express.static("public"));

// ================= In-memory store (resets on server restart) =================
const businesses = new Map(); // phone -> business
const sessions = new Map(); // token -> phone
const ledgers = new Map(); // businessId -> { borrowers: [] }

// ================= Helpers =================
const today = () => new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" }); // YYYY-MM-DD in IST
const addDays = (date, n) => {
  const d = new Date(date + "T00:00:00Z");
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};
const isDate = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s || "");
// A reminder date can't be in the past: "15 tareekh" said on the 28th means the 15th of NEXT month.
function futureDate(d, t = today()) {
  if (!isDate(d)) return "";
  if (d >= t) return d;
  const [y, m, day] = d.split("-").map(Number);
  for (let k = 1; k <= 12; k++) {
    const c = new Date(Date.UTC(y, m - 1 + k, day)).toISOString().slice(0, 10);
    if (c >= t) return c;
  }
  return "";
}
const id = () => crypto.randomUUID();
const hashPin = (pin, salt) => crypto.scryptSync(pin, salt, 32).toString("hex");
const cleanPhone = (p = "") => String(p).replace(/\D/g, "").slice(-10);
const publicBiz = ({ pinHash, salt, ...b }) => b;

function borrowerView(b) {
  const given = b.transactions.filter((t) => t.type === "given").reduce((s, t) => s + t.amount, 0);
  const received = b.transactions.filter((t) => t.type === "received").reduce((s, t) => s + t.amount, 0);
  return { ...b, given, received, pending: given - received };
}
const ledgerOf = (biz) => {
  if (!ledgers.has(biz.id)) ledgers.set(biz.id, { borrowers: [] });
  return ledgers.get(biz.id);
};
const ledgerView = (biz) => ({ today: today(), borrowers: ledgerOf(biz).borrowers.map(borrowerView) });

function auth(req, res, next) {
  const phone = sessions.get((req.headers.authorization || "").replace("Bearer ", ""));
  const biz = phone && businesses.get(phone);
  if (!biz) return res.status(401).json({ errors: { form: "Please log in again" } });
  req.biz = biz;
  next();
}

// Activity log, so you can watch the AI work: `docker compose logs -f app`. Set LOG_ACTIVITY=off to silence it.
const ACTIVITY = (process.env.LOG_ACTIVITY || "on").toLowerCase() !== "off";
const secs = (start) => `${((Date.now() - start) / 1000).toFixed(1)}s`;
const clip = (s, n = 120) => (s.length > n ? s.slice(0, n) + "…" : s);
const log = (...a) => ACTIVITY && console.log(new Date().toLocaleTimeString("en-IN", { hour12: false, timeZone: "Asia/Kolkata" }), ...a);

const fail = (res, err) => {
  if (err.status && err.status < 500) console.warn(err.message);
  else console.error(err);
  res.status(err.status && err.status < 500 ? err.status : 500).json({ error: err.message || "Something went wrong" });
};


// ================= Auth =================
app.post("/api/register", (req, res) => {
  const b = req.body;
  const errors = {};
  if (!b.businessName?.trim()) errors.businessName = "Enter your business name";
  if (!b.ownerName?.trim()) errors.ownerName = "Enter your name";
  if (cleanPhone(b.phone).length !== 10) errors.phone = "Enter a 10-digit mobile number";
  if (!b.businessType) errors.businessType = "Pick what you do";
  if (!/^\d{4}$/.test(b.pin || "")) errors.pin = "PIN must be 4 digits";
  const phone = cleanPhone(b.phone);
  if (!errors.phone && businesses.has(phone)) errors.phone = "This number is already registered. Log in instead.";
  if (Object.keys(errors).length) return res.status(400).json({ errors });

  const salt = crypto.randomBytes(16).toString("hex");
  const biz = {
    id: id(), businessName: b.businessName.trim(), ownerName: b.ownerName.trim(), phone,
    businessType: b.businessType, city: (b.city || "").trim(), createdAt: new Date().toISOString(),
    salt, pinHash: hashPin(b.pin, salt),
  };
  businesses.set(phone, biz);
  const token = crypto.randomBytes(24).toString("hex");
  sessions.set(token, phone);
  res.status(201).json({ token, business: publicBiz(biz) });
});

app.post("/api/login", (req, res) => {
  const phone = cleanPhone(req.body.phone);
  const b = businesses.get(phone);
  const ok = b && /^\d{4}$/.test(req.body.pin || "") &&
    crypto.timingSafeEqual(Buffer.from(hashPin(req.body.pin, b.salt), "hex"), Buffer.from(b.pinHash, "hex"));
  if (!ok) return res.status(401).json({ errors: { form: "Wrong mobile number or PIN" } });
  const token = crypto.randomBytes(24).toString("hex");
  sessions.set(token, phone);
  res.json({ token, business: publicBiz(b) });
});

app.get("/api/me", auth, (req, res) => res.json({ business: publicBiz(req.biz) }));
app.post("/api/logout", (req, res) => {
  sessions.delete((req.headers.authorization || "").replace("Bearer ", ""));
  res.json({ ok: true });
});

// ================= Ledger =================
// Which optional engines are on. With no keys everything still works (browser speech + offline parser + templates).
app.get("/api/config", (_req, res) =>
  res.json({
    stt: { enabled: stt.enabled, provider: stt.provider, label: stt.label, maxSeconds: stt.maxSeconds },
    llm: { enabled: llm.enabled, provider: llm.provider, label: llm.label },
    tts: { enabled: tts.enabled, provider: tts.provider, label: tts.label },
  })
);
app.get("/api/ledger", auth, (req, res) => res.json(ledgerView(req.biz)));

// Read text aloud in the language it is written in (confirmations, reminders)
app.post("/api/speak", auth, async (req, res) => {
  const start = Date.now();
  try {
    const out = await tts.speak({ text: req.body.text, language: req.body.language });
    log(`🔊 VOICE   [${tts.label}] ${secs(start)} · lang=${out.code}${out.note ? ` (${out.note})` : ""} → "${clip(String(req.body.text || ""), 80)}"`);
    res.json(out);
  } catch (err) {
    log(`🔊 VOICE   [${tts.label}] ❌ ${err.message}`);
    fail(res, err);
  }
});

// 1) Speech -> text with the configured provider (borrower names passed as spelling hints)
app.post("/api/transcribe", auth, async (req, res) => {
  try {
    if (!req.body.audio) throw Object.assign(new Error("No audio received"), { status: 400 });
    const names = ledgerOf(req.biz).borrowers.map((b) => b.name);
    const start = Date.now();
    const out = await stt.transcribe({
      audio: req.body.audio,
      hints: [...names, "hazaar", "lakh", "udhaar", "vasooli"],
      userFirstName: req.biz.ownerName.split(" ")[0],
    });
    const audioSec = Math.max(0, (Buffer.byteLength(req.body.audio, "base64") - 44) / 32000).toFixed(1);
    log(`🎧 SPEECH  [${stt.label}] ${secs(start)} · ${audioSec}s audio · lang=${out.language || "?"} → "${clip(out.text)}"`);
    res.json(out);
  } catch (err) {
    log(`🎧 SPEECH  [${stt.label}] ❌ ${err.message}`);
    fail(res, err);
  }
});

// 2) Text -> proposed ledger entries (NOT saved until the user confirms)
const str = { type: "string" };
const UNDERSTAND_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["entries", "language", "confirmation_question", "clarification"],
  properties: {
    language: str,
    confirmation_question: str,
    clarification: str,
    entries: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["borrower_id", "borrower_name", "type", "amount", "follow_up_date", "phone", "note"],
        properties: {
          borrower_id: str,
          borrower_name: str,
          type: { type: "string", enum: ["given", "received"] },
          amount: { type: "number" },
          follow_up_date: str,
          phone: str,
          note: str,
        },
      },
    },
  },
};

app.post("/api/understand", auth, async (req, res) => {
  try {
    const text = (req.body.text || "").trim();
    if (!text) throw Object.assign(new Error("I didn't hear anything. Please try again."), { status: 400 });
    const borrowers = ledgerOf(req.biz).borrowers.map(borrowerView).map((b) => ({ id: b.id, name: b.name, pending: b.pending }));
    const t = today();
    const start = Date.now();
    let engine = llm.enabled ? "AI" : "offline parser";
    const out = !llm.enabled ? understandLocal(text, borrowers, t) : await llm.complete({
      name: "ledger_entries",
      system: `You are the bookkeeper inside VasooliVoice, an app for Indian small businesses (traders, shopkeepers, creators, freelancers)
who give goods/money on credit (udhaar) and must collect it back. The owner speaks in ANY language (Hindi, Gujarati, Marathi, Tamil,
English, Hinglish...). The text came from speech-to-text and may have small errors.

Extract every money movement:
- "given": the owner gave money/goods on credit to someone, or someone now owes more (e.g. "Ramesh ko 5000 diye", "maal diya 20k ka", "udhaar").
- "received": someone paid the owner back (e.g. "Ramesh ne 2000 lautaye", "payment aaya", "jama kiya").
Understand Indian amounts: hazaar=1,000, lakh=1,00,000, crore, "dedh"=1.5x, "dhai"=2.5x, "sawa"=1.25x, "k"=1,000.
Match the borrower to an existing one when the name is the same person (spelling/transliteration/honorific differences like
"Ramesh bhai" = "Ramesh", "रमेश" = "Ramesh"). Use their exact existing id. For a new person, borrower_id is "".
Write borrower_name in Latin script, as the person would normally be called (keep honorifics off).
follow_up_date: YYYY-MM-DD if the owner mentioned when they'll pay or when to remind ("agle hafte", "15 tareekh", "kal"), else "".
phone: 10 digits if spoken, else "". note: short item/context in English if mentioned (e.g. "20 bags salt"), else "".
Never invent amounts. If nothing about money or the amount is unclear, return no entries and ask a short question in "clarification".
language: the language the owner spoke, in English (e.g. "Hindi").
confirmation_question: one short sentence in the SAME language/script style the owner used, restating what you understood and asking if
it's correct (e.g. "Ramesh ko ₹5,000 diye, 10 tareekh tak wapas. Sahi hai?").`,
      prompt: `Today is ${t} (${new Date().toLocaleDateString("en-IN", { weekday: "long", timeZone: "Asia/Kolkata" })}).
Calendar for the next 14 days (use it for relative dates; "agle/next <weekday>" = the FIRST such day after today):
${Array.from({ length: 14 }, (_, i) => {
  const d = addDays(t, i + 1);
  return `${d} ${new Date(d + "T00:00:00Z").toLocaleDateString("en-IN", { weekday: "long", timeZone: "UTC" })}`;
}).join(", ")}
Existing borrowers: ${JSON.stringify(borrowers)}
Owner said: "${text}"`,
      schema: UNDERSTAND_SCHEMA,
    }).catch((err) => {
      console.warn("LLM failed, using offline parser:", err.message);
      engine = "offline parser (AI failed)";
      return understandLocal(text, borrowers, t);
    });
    const via = engine === "AI" ? `${llm.label.split(" (")[0]} · ${llm.lastModel}` : engine;

    // Attach current/after balances so the UI can show "₹10,000 → ₹8,000".
    // Defensive: third-party models may return slightly off shapes.
    const ledger = ledgerOf(req.biz);
    out.entries = (Array.isArray(out.entries) ? out.entries : [])
      .map((e) => ({ ...e, amount: Number(e.amount), type: e.type === "received" ? "received" : "given" }))
      .filter((e) => e.amount > 0 && e.borrower_name)
      .map((e) => {
        const existing = ledger.borrowers.find((b) => b.id === e.borrower_id);
        const before = existing ? borrowerView(existing).pending : 0;
        return {
          borrowerId: existing ? existing.id : "",
          name: existing ? existing.name : e.borrower_name,
          isNew: !existing,
          type: e.type,
          amount: Math.round(e.amount),
          followUpDate: futureDate(e.follow_up_date, t),
          phone: cleanPhone(e.phone),
          note: e.note || "",
          pendingBefore: before,
          pendingAfter: before + (e.type === "given" ? 1 : -1) * Math.round(e.amount),
        };
      });
    const found = out.entries.length
      ? out.entries.map((e) => `${e.name}${e.isNew ? " (new)" : ""} ${e.type === "given" ? "GAVE" : "RECEIVED"} ₹${e.amount.toLocaleString("en-IN")}${e.followUpDate ? " · remind " + e.followUpDate : ""}`).join(" | ")
      : `nothing found → asks: "${clip(out.clarification || "", 80)}"`;
    log(`🧠 UNDERSTAND [${via}] ${secs(start)} · lang=${out.language || "?"}\n      heard: "${clip(text)}"\n      found: ${found}`);
    res.json({ ...out, text });
  } catch (err) {
    fail(res, err);
  }
});

// 3) User confirmed -> save entries
app.post("/api/entries", auth, (req, res) => {
  const ledger = ledgerOf(req.biz);
  const t = today();
  for (const e of req.body.entries || []) {
    const amount = Math.round(Number(e.amount));
    if (!(amount > 0) || !["given", "received"].includes(e.type) || !e.name?.trim()) continue;

    let b = ledger.borrowers.find((x) => x.id === e.borrowerId) ||
      ledger.borrowers.find((x) => x.name.toLowerCase() === e.name.trim().toLowerCase());
    if (!b) {
      b = { id: id(), name: e.name.trim(), phone: "", language: req.body.language || "", createdAt: t, nextFollowUp: "", transactions: [], followups: [] };
      ledger.borrowers.push(b);
    }
    if (e.phone && cleanPhone(e.phone).length === 10) b.phone = cleanPhone(e.phone);
    b.transactions.push({ id: id(), type: e.type, amount, date: t, note: e.note || "", source: req.body.text || "" });
    log(`✅ SAVED   ${b.name} ${e.type === "given" ? "GAVE" : "RECEIVED"} ₹${amount.toLocaleString("en-IN")} → still to ask ₹${Math.max(0, borrowerView(b).pending).toLocaleString("en-IN")}`);

    const pending = borrowerView(b).pending;
    if (pending <= 0) b.nextFollowUp = "";
    else if (isDate(e.followUpDate)) b.nextFollowUp = e.followUpDate;
    else if (!b.nextFollowUp) b.nextFollowUp = addDays(t, 7); // sensible default: remind in a week
  }
  res.json(ledgerView(req.biz));
});

// Edit a borrower's phone / follow-up date
app.patch("/api/borrowers/:id", auth, (req, res) => {
  const b = ledgerOf(req.biz).borrowers.find((x) => x.id === req.params.id);
  if (!b) return res.status(404).json({ error: "Not found" });
  if (req.body.phone !== undefined) b.phone = cleanPhone(req.body.phone);
  if (req.body.nextFollowUp !== undefined && (req.body.nextFollowUp === "" || isDate(req.body.nextFollowUp))) b.nextFollowUp = req.body.nextFollowUp;
  res.json(ledgerView(req.biz));
});

// 4) Draft follow-up messages for many borrowers at once
const DRAFT_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["messages"],
  properties: {
    messages: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["borrower_id", "message", "tone"],
        properties: { borrower_id: str, message: str, tone: { type: "string", enum: ["gentle", "firm", "final"] } },
      },
    },
  },
};

app.post("/api/followups/draft", auth, async (req, res) => {
  try {
    const t = today();
    const list = ledgerOf(req.biz).borrowers
      .filter((b) => (req.body.ids || []).includes(b.id))
      .map(borrowerView)
      .filter((b) => b.pending > 0)
      .map((b) => ({
        borrower_id: b.id, name: b.name, language: b.language || "Hinglish", pending: b.pending,
        first_given_on: b.transactions.find((x) => x.type === "given")?.date,
        last_payment: b.transactions.filter((x) => x.type === "received").at(-1) || null,
        reminders_already_sent: b.followups.length,
        follow_up_was_due: b.nextFollowUp,
      }));
    if (!list.length) return res.json({ messages: [] });

    if (!llm.enabled) {
      log(`💬 REMINDERS [templates] ${list.length} drafted for: ${list.map((b) => b.name).join(", ")}`);
      return res.json(draftLocal(list, req.biz));
    }
    const start = Date.now();
    let engine = "AI";
    const out = await llm.complete({
      name: "reminders",
      system: `You write WhatsApp payment reminders for an Indian small business owner. Goal: get paid AND keep the relationship.
Warm, respectful Indian business etiquette ("Namaste ji", "bhai", "Hi"), never rude, no threats. Under 60 words. One clear ask.
Write in the borrower's language (Hindi/Gujarati/etc. in native script; Hinglish = Hindi in Latin script).
Tone: gentle for 0 reminders sent, firm after 1-2 (mention the earlier reminders), final after 3+ (politely ask for a fixed date).`,
      prompt: `Today: ${t}. From: ${req.biz.ownerName}, ${req.biz.businessName}.
Write one reminder for each borrower: ${JSON.stringify(list)}`,
      schema: DRAFT_SCHEMA,
    }).catch((err) => {
      console.warn("LLM failed, using reminder templates:", err.message);
      engine = "templates (AI failed)";
      return draftLocal(list, req.biz);
    });
    const via = engine === "AI" ? `${llm.label.split(" (")[0]} · ${llm.lastModel}` : engine;
    log(`💬 REMINDERS [${via}] ${secs(start)} · ${list.length} drafted\n` +
      (out.messages || []).map((m) => `      → ${list.find((b) => b.borrower_id === m.borrower_id)?.name || "?"} [${m.tone}]: "${clip(m.message.replace(/\s+/g, " "), 100)}"`).join("\n"));
    // Any borrower the model skipped gets a template message
    const got = new Set((out.messages || []).map((m) => m.borrower_id));
    const missing = list.filter((b) => !got.has(b.borrower_id));
    res.json({ messages: [...(out.messages || []), ...draftLocal(missing, req.biz).messages] });
  } catch (err) {
    fail(res, err);
  }
});

// 5) Mark a follow-up as sent and set the next reminder date
app.post("/api/borrowers/:id/followups", auth, (req, res) => {
  const b = ledgerOf(req.biz).borrowers.find((x) => x.id === req.params.id);
  if (!b) return res.status(404).json({ error: "Not found" });
  b.followups.push({ date: today(), message: req.body.message || "" });
  b.nextFollowUp = isDate(req.body.nextDate) ? req.body.nextDate : addDays(today(), 3);
  res.json(ledgerView(req.biz));
});

app.listen(PORT, () => {
  console.log(`VasooliVoice running at http://localhost:${PORT}`);
  console.log(`  Speech-to-text: ${stt.label}`);
  console.log(`  Understanding:  ${llm.label}`);
  console.log(`  Voice replies:  ${tts.label}`);
  console.log("  Data is in memory and resets on restart.");
});
