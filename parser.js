// Offline understanding engine: runs with NO API keys.
// Handles English, Hinglish (Latin script) and Hindi (Devanagari) money sentences like:
//   "Ramesh ko 5000 diye"  "रमेश को पांच हज़ार दिए"  "Sunita ne 2 hazaar lautaye"  "I gave Amit 1.5 lakh, he'll pay next Monday"
// When ANTHROPIC_API_KEY is set, server.js uses Claude instead (better with any language), and falls back to this on errors.

// ---------- Devanagari -> Latin (good enough for names) ----------
const CONS = { क: "k", ख: "kh", ग: "g", घ: "gh", ङ: "n", च: "ch", छ: "chh", ज: "j", झ: "jh", ञ: "n", ट: "t", ठ: "th", ड: "d", ढ: "dh", ण: "n",
  त: "t", थ: "th", द: "d", ध: "dh", न: "n", प: "p", फ: "ph", ब: "b", भ: "bh", म: "m", य: "y", र: "r", ल: "l", व: "v", श: "sh", ष: "sh", स: "s", ह: "h" };
const NUKTA = { ज: "z", फ: "f", ड: "r", ढ: "rh", क: "q", ख: "kh", ग: "g" };
const VOW = { अ: "a", आ: "aa", इ: "i", ई: "ee", उ: "u", ऊ: "oo", ए: "e", ऐ: "ai", ओ: "o", औ: "au", ऋ: "ri" };
const MATRA = { "ा": "aa", "ि": "i", "ी": "ee", "ु": "u", "ू": "oo", "े": "e", "ै": "ai", "ो": "o", "ौ": "au", "ृ": "ri" };
const DEV_DIGITS = "०१२३४५६७८९";

export function translit(word) {
  let out = "";
  const chars = [...word];
  let lastInherent = false;
  for (let i = 0; i < chars.length; i++) {
    const c = chars[i];
    if (CONS[c]) {
      let base = CONS[c];
      if (chars[i + 1] === "़") { base = NUKTA[c] || base; i++; }
      const next = chars[i + 1];
      if (MATRA[next]) { out += base + MATRA[next]; i++; lastInherent = false; }
      else if (next === "्") { out += base; i++; lastInherent = false; }
      else { out += base + "a"; lastInherent = true; }
    } else if (VOW[c]) { out += VOW[c]; lastInherent = false; }
    else if (c === "ं" || c === "ँ") { out += "n"; lastInherent = false; }
    else if (c === "ः") { out += "h"; lastInherent = false; }
    else if (DEV_DIGITS.includes(c)) { out += DEV_DIGITS.indexOf(c); lastInherent = false; }
    else { out += c; lastInherent = false; }
  }
  if (lastInherent && out.length > 2) out = out.slice(0, -1); // schwa deletion: "रमेश" -> "ramesh", not "ramesha"
  return out.replace(/aa/g, "a").replace(/ee/g, "i").replace(/oo/g, "u");
}

const isDev = (s) => /[ऀ-ॿ]/.test(s);
const norm = (w) => (isDev(w) ? translit(w) : w).toLowerCase().replace(/[^a-z0-9.]/g, "");

// ---------- Vocabulary ----------
const NUM_WORDS = {
  ek: 1, do: 2, teen: 3, tin: 3, char: 4, chaar: 4, paanch: 5, panch: 5, chhe: 6, che: 6, chah: 6, saat: 7, sat: 7, aath: 8, ath: 8,
  nau: 9, das: 10, bees: 20, bis: 20, pachees: 25, pachis: 25, tees: 30, tis: 30, chalis: 40, chaalis: 40, pachas: 50, pachaas: 50,
  dedh: 1.5, derh: 1.5, dhai: 2.5, dhaai: 2.5, sawa: 1.25, sava: 1.25,
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, twenty: 20, thirty: 30, forty: 40, fifty: 50,
  // Devanagari after translit(): एक दो तीन चार पांच छह सात आठ नौ दस बीस पचास डेढ़ ढाई सवा
  chhah: 6, derh: 1.5, dhai: 2.5,
};
const MULT = { hazaar: 1e3, hazar: 1e3, hajar: 1e3, hajaar: 1e3, thousand: 1e3, k: 1e3, lakh: 1e5, lac: 1e5, lakhs: 1e5, lacs: 1e5,
  crore: 1e7, karod: 1e7, karor: 1e7, karorh: 1e7, sau: 100, hundred: 100 };

const HONORIFICS = new Set(["bhai", "bhaiya", "bhaiyya", "ji", "jee", "ben", "behen", "didi", "sir", "sahab", "saheb", "seth", "aunty", "uncle", "bhabhi", "madam", "mr", "mrs", "shri", "shree"]);
const STOP = new Set(["i", "me", "my", "maine", "mene", "humne", "hamne", "mujhe", "hume", "aaj", "today", "abhi", "kal", "aur", "and", "ne", "ko", "se", "ka", "ki", "ke",
  "rs", "rupees", "rupaye", "rupay", "rupee", "inr", "the", "a", "an", "to", "from", "he", "she", "they", "usne", "unhone", "maal", "paise", "paisa", "payment", "udhaar", "udhar",
  "diye", "diya", "de", "di", "gave", "lent", "paid", "wapas", "vapas", "jama", "mile", "mila", "received", "got", "is", "ne", "has", "have", "hai", "hain", "tha", "the", "baaki",
  "please", "ok", "okay", "haan", "ha", "yes", "no", "nahi"]);

// ---------- Pieces ----------
// Words that mean the number just before them is a date/duration, not money ("15 tareekh", "10 din")
const DATE_WORDS = new Set(["din", "dino", "day", "days", "tareekh", "tarikh", "tarik", "date", "th", "st", "nd", "rd", "baje", "mahine", "months", "month", "hafte", "weeks", "week", "saal", "years"]);

// Finds the first money amount: a run of number tokens that contains a digit or a multiplier.
// "5000" ok, "do hazaar" ok, "dedh lakh" ok, "2 lakh 50 hazaar" ok; "de do" is not an amount.
function amountOf(tokens) {
  const ts = tokens.map((raw) => norm(raw).replace(/^rs\.?(?=\d)/, ""));
  let i = 0;
  while (i < ts.length) {
    let total = 0, cur = null, valid = false, any = false;
    while (i < ts.length) {
      const t = ts[i];
      const km = /^(\d+(?:\.\d+)?)(k|l|lakh|lac)$/.exec(t);
      const isDigit = /^\d+(?:\.\d+)?$/.test(t);
      const n = isDigit ? parseFloat(t) : NUM_WORDS[t];
      const m = MULT[t];
      if (km) { if (cur !== null) total += cur; total += parseFloat(km[1]) * (km[2] === "k" ? 1e3 : 1e5); cur = null; valid = any = true; }
      else if (n !== undefined) { if (cur !== null) total += cur; cur = n; any = true; if (isDigit) valid = true; }
      else if (m !== undefined && any) { total += (cur ?? 1) * m; cur = null; valid = true; }
      else break;
      i++;
    }
    if (any) {
      const value = Math.round(total + (cur ?? 0));
      const isDate = DATE_WORDS.has(ts[i]);
      if (valid && !isDate && value > 0) return value;
    } else i++;
  }
  return 0;
}

const WEEKDAYS = [["sunday", "ravivar", "itvar", "raviwar"], ["monday", "somvar", "somwar"], ["tuesday", "mangalvar", "mangalwar"],
  ["wednesday", "budhvar", "budhwar"], ["thursday", "guruvar", "guruwar", "brihaspativar"], ["friday", "shukravar", "shukrawar"], ["saturday", "shanivar", "shaniwar"]];

function addDays(date, n) {
  const d = new Date(date + "T00:00:00Z");
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

function dateOf(text, today) {
  const t = text.split(/\s+/).map(norm).join(" ");
  const inDays = /(\d+)\s*(din|days?)/.exec(t);
  if (inDays) return addDays(today, +inDays[1]);
  if (/\b(parso|parson|day after tomorrow)\b/.test(t)) return addDays(today, 2);
  if (/\b(kal|tomorrow)\b/.test(t)) return addDays(today, 1);
  if (/\b(agle|agla|next)\s+(hafte|hafta|week)\b/.test(t)) return addDays(today, 7);
  if (/\b(agle|agla|next)\s+(mahine|mahina|month)\b/.test(t)) return addDays(today, 30);
  const dow = new Date(today + "T00:00:00Z").getUTCDay();
  for (let i = 0; i < 7; i++) {
    if (WEEKDAYS[i].some((w) => t.includes(w))) return addDays(today, ((i - dow + 7) % 7) || 7);
  }
  const dm = /(\d{1,2})\s*(tareekh|tarikh|tarik|th|st|nd|rd|date)\b/.exec(t);
  if (dm && +dm[1] >= 1 && +dm[1] <= 31) {
    const [y, m, d] = today.split("-").map(Number);
    const day = +dm[1];
    const target = day > d ? new Date(Date.UTC(y, m - 1, day)) : new Date(Date.UTC(y, m, day));
    return target.toISOString().slice(0, 10);
  }
  return "";
}

const RECEIVED = /(lautaye|lautaya|lautai|lauta|lotaye|wapas|vapas|vaapas|jama|chukaye|chukaya|chuka|paid|returned|received|mil gaye|mil gya|mil gaya|mila|mile|bheje|bheja|gave me|sent me|paid me|got)/;
const RECEIVED_DEV = /(लौटा|लोटा|वापस|जमा|चुका|मिल|भेज)/;
const GIVEN = /(udhaar|udhar|udhari|lent|gave|given|credit|maal diya|बाकी|उधार)/;

function typeOf(seg) {
  const lower = seg.toLowerCase();
  const tokens = lower.split(/\s+/).map(norm);
  const has = (w) => tokens.includes(w);
  if (/\b(i|maine|mene|humne)\s+(gave|lent|diye|diya|de diye)/.test(lower) && !/gave me/.test(lower)) return "given";
  if (has("ne") && !has("maine") && !has("mene")) return "received"; // "Ramesh ne 2000 diye" = Ramesh paid me
  if (has("ko")) return "given"; // "Ramesh ko 5000 diye, wapas Monday tak" = I gave Ramesh
  if (RECEIVED.test(lower) || RECEIVED_DEV.test(seg)) return "received";
  return "given"; // udhaar / gave / lent / default (user confirms anyway)
}

function titleCase(s) { return s.replace(/\b[a-z]/g, (c) => c.toUpperCase()); }

function nameOf(seg, borrowers) {
  const tokens = seg.split(/[\s,.!?।]+/).filter(Boolean);
  const normTokens = tokens.map(norm);

  // 1) An existing borrower mentioned by (first) name, in any script
  let best = null;
  for (const b of borrowers) {
    const parts = b.name.toLowerCase().split(/\s+/);
    const first = parts[0];
    if (normTokens.some((t) => t === first || (t.length > 3 && first.length > 3 && (t.startsWith(first) || first.startsWith(t)) && Math.abs(t.length - first.length) <= 2))) {
      const score = parts.filter((p) => normTokens.includes(p)).length;
      if (!best || score > best.score) best = { b, score };
    }
  }
  if (best) return { existing: best.b, name: best.b.name };

  // 2) Word before a Hindi particle: "<name> (bhai) ko/ne/se"
  const ok = (t) => t && t.length > 1 && !STOP.has(t) && !HONORIFICS.has(t) && !/\d/.test(t) && NUM_WORDS[t] === undefined && MULT[t] === undefined;
  for (let i = 0; i < normTokens.length; i++) {
    if (["ko", "ne", "se"].includes(normTokens[i])) {
      let j = i - 1;
      while (j >= 0 && HONORIFICS.has(normTokens[j])) j--;
      if (ok(normTokens[j])) {
        let name = normTokens[j];
        if (j > 0 && ok(normTokens[j - 1]) && /^[A-Zऀ-ॿ]/.test(tokens[j - 1])) name = normTokens[j - 1] + " " + name; // "Ramesh Patel ko"
        return { existing: null, name: titleCase(name) };
      }
    }
  }
  // 3) English: "gave/lent/to/from <name>", "<name> paid/returned"
  const lower = normTokens.join(" ");
  const en = /(?:gave|lent|to|from|for)\s+([a-z]+)/.exec(lower) || /^([a-z]+)\s+(?:paid|returned|gave|sent|has|owes)/.exec(lower);
  if (en && ok(en[1])) return { existing: null, name: titleCase(en[1]) };
  return { existing: null, name: "" };
}

function languageOf(text) {
  if (/[઀-૿]/.test(text)) return "Gujarati";
  if (isDev(text)) return "Hindi";
  if (/\b(ko|ne|diye|diya|hazaar|hazar|lakh|lautaye|wapas|baaki|udhaar|tak|agle)\b/i.test(text)) return "Hinglish";
  return "English";
}

const inr = (n) => "₹" + Math.round(n).toLocaleString("en-IN");

// ---------- Public API ----------
export function understandLocal(text, borrowers, today) {
  text = text.replace(/(\d),(?=\d)/g, "$1").replace(/[०-९]/g, (d) => DEV_DIGITS.indexOf(d)); // "5,000" -> "5000", "५०००" -> "5000"
  const language = languageOf(text);
  const segments = text.split(/\s+(?:aur|and|और|फिर|phir|then)\s+|[;।]|,\s+(?=[A-Zऀ-ॿ])/i).filter((s) => s.trim());
  const entries = [];
  const sharedDate = dateOf(text, today);
  for (const seg of segments) {
    const amount = amountOf(seg.split(/[\s,!?।]+/).filter(Boolean));
    if (!amount) continue;
    const { existing, name } = nameOf(seg, borrowers);
    if (!name) continue;
    entries.push({
      borrower_id: existing ? existing.id : "",
      borrower_name: name,
      type: typeOf(seg),
      amount,
      follow_up_date: dateOf(seg, today) || sharedDate,
      phone: (/(\d{10})/.exec(seg.replace(/\s/g, "")) || [])[1] || "",
      note: "",
    });
  }

  const summary = entries.map((e) =>
    language === "English"
      ? `${e.type === "given" ? "You gave" : "You received"} ${inr(e.amount)} ${e.type === "given" ? "to" : "from"} ${e.borrower_name}`
      : language === "Hindi"
        ? `${e.borrower_name} ${e.type === "given" ? "को" : "से"} ${inr(e.amount)} ${e.type === "given" ? "दिए" : "मिले"}`
        : `${e.borrower_name} ${e.type === "given" ? "ko" : "se"} ${inr(e.amount)} ${e.type === "given" ? "diye" : "mile"}`
  ).join(language === "English" ? ", " : ", ");
  const ask = { English: "Is this correct?", Hindi: "सही है?", Hinglish: "Sahi hai?", Gujarati: "Sahi hai?" }[language];

  return {
    entries,
    language,
    confirmation_question: entries.length ? `${summary}. ${ask}` : "",
    clarification: entries.length ? "" :
      language === "English" ? "I couldn't find a name and amount. Try: “Gave Ramesh 5000” or “Ramesh paid 2000”."
        : "Naam aur amount samajh nahi aaya. Aise boliye: “Ramesh ko 5000 diye” ya “Ramesh ne 2000 lautaye”.",
  };
}

export function draftLocal(list, biz) {
  return {
    messages: list.map((b) => {
      const n = b.reminders_already_sent;
      const tone = n === 0 ? "gentle" : n < 3 ? "firm" : "final";
      const amt = inr(b.pending);
      const lang = b.language === "English" ? "English" : b.language === "Hindi" ? "Hindi" : "Hinglish";
      const T = {
        English: {
          gentle: `Hi ${b.name} 🙏\nJust a friendly reminder that ${amt} is pending with ${biz.businessName}. Please pay when convenient.\nThank you!\n– ${biz.ownerName}`,
          firm: `Hi ${b.name},\n${amt} is still pending with ${biz.businessName}. This is reminder #${n + 1}. Please clear it this week.\n– ${biz.ownerName}`,
          final: `Hi ${b.name},\n${amt} has been pending for a while and we've sent ${n} reminders. Please share a fixed date for the payment.\n– ${biz.ownerName}, ${biz.businessName}`,
        },
        Hindi: {
          gentle: `नमस्ते ${b.name} जी 🙏\n${biz.businessName} का ${amt} बाकी है। जब सुविधा हो, भुगतान कर दीजिए।\nधन्यवाद!\n– ${biz.ownerName}`,
          firm: `नमस्ते ${b.name} जी,\n${amt} अभी भी बाकी है, हमने पहले भी याद दिलाया था। कृपया इस हफ्ते भुगतान कर दीजिए।\n– ${biz.ownerName}`,
          final: `नमस्ते ${b.name} जी,\n${amt} काफी समय से बाकी है और ${n} बार याद दिला चुके हैं। कृपया भुगतान की एक पक्की तारीख बता दीजिए।\n– ${biz.ownerName}, ${biz.businessName}`,
        },
        Hinglish: {
          gentle: `Namaste ${b.name} ji 🙏\n${biz.businessName} ka ${amt} baaki hai. Jab convenient ho, payment kar dijiye.\nDhanyavaad!\n– ${biz.ownerName}`,
          firm: `Namaste ${b.name} ji,\n${amt} abhi bhi pending hai, humne pehle bhi yaad dilaya tha. Kripya is hafte payment kar dijiye.\n– ${biz.ownerName}`,
          final: `Namaste ${b.name} ji,\n${amt} kaafi time se baaki hai aur ${n} reminders bhej chuke hain. Kripya payment ki ek pakki date bata dijiye.\n– ${biz.ownerName}, ${biz.businessName}`,
        },
      };
      return { borrower_id: b.borrower_id, message: T[lang][tone], tone };
    }),
  };
}
