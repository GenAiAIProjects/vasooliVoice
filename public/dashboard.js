window.Dashboard = (() => {
  let business = null;
  let config = { stt: { enabled: false, label: "browser speech", maxSeconds: 45 }, llm: { enabled: false, label: "offline mode" } };
  let ledger = { today: "", borrowers: [] };
  let selectedDate = "";
  let proposal = null; // what the AI understood, waiting for the user's yes/no

  const TTS_LANG = { Hindi: "hi-IN", Hinglish: "hi-IN", English: "en-IN", Gujarati: "gu-IN", Marathi: "mr-IN", Tamil: "ta-IN", Telugu: "te-IN", Kannada: "kn-IN", Bengali: "bn-IN", Punjabi: "pa-IN", Malayalam: "ml-IN", Odia: "or-IN", Marwari: "hi-IN", Rajasthani: "hi-IN", Bhojpuri: "hi-IN" };
  const addDays = (date, n) => { const d = new Date(date + "T00:00:00Z"); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
  const daysBetween = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 86400000);
  const niceDate = (d) => new Date(d + "T00:00:00").toLocaleDateString("en-IN", { day: "numeric", month: "short" });
  const weekday = (d) => new Date(d + "T00:00:00").toLocaleDateString("en-IN", { weekday: "short" });

  // ================= Open =================
  async function open(biz) {
    business = biz;
    $("#bizAvatar").textContent = biz.businessName.trim()[0].toUpperCase();
    $("#bizName").textContent = biz.businessName;
    $("#bizSub").textContent = `${biz.ownerName} · ${biz.businessType}`;
    config = await api("/api/config").catch(() => config);
    $("#engine").textContent =
      `🎧 Speech: ${config.stt.label}${config.stt.enabled ? " ✓" : ""} · 🧠 AI: ${config.llm.label}${config.llm.enabled ? " ✓" : ""}` +
      ` · 🔊 Voice: ${config.tts?.label || "browser voices"}${config.tts?.enabled ? " ✓" : ""}` +
      ` · 💳 Payments: ${config.payments?.enabled ? config.payments.label + " ✓" : "Stripe key not set"}`;
    ledger = await api("/api/ledger");
    selectedDate = ledger.today;
    render();
    if (config.payments?.enabled) watchPayments();
  }

  // When borrowers pay through their Stripe link, the server records it; refresh the dashboard and say so.
  let paymentTimer = null;
  function watchPayments() {
    clearInterval(paymentTimer);
    paymentTimer = setInterval(async () => {
      if (!$("#queue").hidden || !$("#confirm").hidden) return; // don't disturb while the user is busy
      try {
        const before = new Map(ledger.borrowers.map((b) => [b.id, b.received]));
        const fresh = await api("/api/payments/sync", "POST");
        const paid = fresh.borrowers.filter((b) => b.received > (before.get(b.id) ?? b.received));
        ledger = fresh;
        if (paid.length) {
          render();
          toast(`💳 ${paid.map((b) => `${b.name} paid ${inr(b.received - before.get(b.id))}`).join(", ")} via Stripe ✓`);
        }
      } catch {}
    }, 15000);
  }

  // ================= Render =================
  const open_ = () => ledger.borrowers.filter((b) => b.pending > 0);
  const dueOn = (date) =>
    open_().filter((b) => b.nextFollowUp && (date === ledger.today ? b.nextFollowUp <= date : b.nextFollowUp === date));

  function render() {
    const all = ledger.borrowers;
    $("#tGiven").textContent = inr(all.reduce((s, b) => s + b.given, 0));
    $("#tRecv").textContent = inr(all.reduce((s, b) => s + b.received, 0));
    $("#tPending").textContent = inr(all.reduce((s, b) => s + Math.max(0, b.pending), 0));
    renderDates();
    renderFollowups();
    renderBorrowers();
  }

  function renderDates() {
    const days = Array.from({ length: 7 }, (_, i) => addDays(ledger.today, i));
    $("#dates").innerHTML = days.map((d, i) => {
      const n = dueOn(d).length;
      return `<button data-date="${d}" class="${d === selectedDate ? "active" : ""}">
        <span class="dw">${i === 0 ? "Today" : i === 1 ? "Tomorrow" : weekday(d)}</span>
        <span class="dd">${niceDate(d)}</span>
        <span class="dn ${n ? "has" : ""}">${n}</span></button>`;
    }).join("");
    $("#dates").querySelectorAll("button").forEach((b) => b.addEventListener("click", () => { selectedDate = b.dataset.date; render(); }));
  }

  function renderFollowups() {
    const list = dueOn(selectedDate).sort((a, b) => a.nextFollowUp.localeCompare(b.nextFollowUp) || b.pending - a.pending);
    const isToday = selectedDate === ledger.today;
    $("#dateLabel").textContent = isToday ? "today + overdue" : niceDate(selectedDate);
    $("#fuList").innerHTML = list.length
      ? list.map((b) => {
          const late = daysBetween(b.nextFollowUp, ledger.today);
          return `<div class="fu">
            <div class="fu-main"><b>${esc(b.name)}</b>
              <div class="sub">${late > 0 ? `<span class="late">${late} day${late > 1 ? "s" : ""} overdue</span> · ` : ""}${b.followups.length} reminder${b.followups.length === 1 ? "" : "s"} sent</div></div>
            <div class="fu-amt">${inr(b.pending)}</div>
            <button class="mini" data-follow="${b.id}">Follow up</button>
          </div>`;
        }).join("")
      : `<div class="empty">${isToday ? "No follow-ups for today 🎉" : "Nothing scheduled for this day."}</div>`;
    $("#fuList").querySelectorAll("[data-follow]").forEach((b) => b.addEventListener("click", () => startQueue([b.dataset.follow])));

    const btn = $("#followAll");
    btn.hidden = !isToday || list.length === 0;
    btn.textContent = `📲 Follow up with all ${list.length} today`;
    btn.onclick = () => startQueue(list.map((b) => b.id));
  }

  function renderBorrowers() {
    const list = [...ledger.borrowers].sort((a, b) => b.pending - a.pending);
    $("#bCount").textContent = list.length ? `${open_().length} with dues` : "";
    $("#borrowers").innerHTML = list.length
      ? `<div class="btable">
          <div class="bh"><span>Borrower</span><span>Given</span><span>Received</span><span>To ask</span></div>
          ${list.map((b) => `
            <div class="br">
              <span><b>${esc(b.name)}</b><small>${b.pending > 0 && b.nextFollowUp ? "next: " + niceDate(b.nextFollowUp) : b.pending <= 0 ? "✓ settled" : ""}</small></span>
              <span>${inr(b.given)}</span>
              <span class="okc">${inr(b.received)}</span>
              <span class="${b.pending > 0 ? "duec" : "okc"}"><b>${inr(Math.max(0, b.pending))}</b></span>
            </div>`).join("")}
        </div>`
      : `<div class="empty">No borrowers yet. Tap the mic and say something like <i>“Ramesh ko 5,000 diye”</i>.</div>`;
  }

  // ================= Voice -> understand -> confirm =================
  let autoStop = null;
  $("#mic").addEventListener("click", async () => {
    const mic = $("#mic");
    try {
      if (!config.stt.enabled) {
        setMic("listening", "Listening…", "Speak now");
        const text = await Voice.browserListen();
        setMic("", "Tap and speak in any language");
        return text ? understand(text) : toast("Didn't catch that. Try again.");
      }
      if (Voice.isRecording()) {
        clearTimeout(autoStop);
        setMic("busy", "Understanding…", `Transcribing with ${config.stt.label}`);
        const blob = await Voice.stop();
        const audio = await Voice.toWav16kBase64(blob);
        const { text } = await api("/api/transcribe", "POST", { audio });
        setMic("", "Tap and speak in any language");
        return text ? understand(text) : toast("Didn't catch that. Try again.");
      }
      await Voice.start();
      setMic("listening", "Listening… tap again when done", "Speak in any language");
      autoStop = setTimeout(() => Voice.isRecording() && mic.click(), (config.stt.maxSeconds || 45) * 1000);
    } catch (err) {
      setMic("", "Tap and speak in any language");
      toast(err.message, true);
    }
  });

  function setMic(state, title, hint) {
    $("#mic").className = `mic ${state}`;
    $("#micTitle").textContent = title;
    $("#micHint").textContent = hint || "e.g. “Ramesh ko 5,000 diye, agle Monday tak dega” or “Sunita ne 2,000 lautaye”";
  }

  $("#typeForm").addEventListener("submit", (e) => {
    e.preventDefault();
    const t = $("#typeInput").value.trim();
    $("#typeInput").value = "";
    if (t) understand(t);
  });

  async function understand(text) {
    showConfirm({ text, loading: true });
    try {
      proposal = await api("/api/understand", "POST", { text });
      showConfirm(proposal);
      speak(proposal.entries.length ? proposal.confirmation_question : proposal.clarification, proposal.language);
    } catch (err) {
      $("#confirm").hidden = true;
      toast(err.message, true);
    }
  }

  function showConfirm(p) {
    const box = $("#confirm");
    box.hidden = false;
    $("#heard").innerHTML = `You said: <i>“${esc(p.text)}”</i>`;
    if (p.loading) {
      $("#question").textContent = "Understanding…";
      $("#entries").innerHTML = "";
      $("#saveEntry").hidden = true;
      return;
    }
    if (!p.entries.length) {
      $("#question").textContent = p.clarification || "I couldn't find an amount or a name. Please try again.";
      $("#entries").innerHTML = "";
      $("#saveEntry").hidden = true;
      $("#cancelEntry").textContent = "OK";
      return;
    }
    $("#question").textContent = p.confirmation_question;
    $("#saveEntry").hidden = false;
    $("#cancelEntry").textContent = "✕ No, cancel";
    $("#entries").innerHTML = p.entries.map((e, i) => `
      <div class="entry" data-i="${i}">
        <div class="erow">
          <input class="ename" value="${esc(e.name)}" aria-label="Borrower name" />
          <span class="tag ${e.isNew ? "new" : ""}">${e.isNew ? "new borrower" : "existing"}</span>
        </div>
        <div class="erow">
          <div class="seg">
            <button type="button" data-type="given" class="${e.type === "given" ? "on given" : ""}">➖ I gave</button>
            <button type="button" data-type="received" class="${e.type === "received" ? "on received" : ""}">➕ I received</button>
          </div>
          <div class="amt">₹<input class="eamount" type="number" inputmode="numeric" value="${e.amount}" aria-label="Amount" /></div>
        </div>
        <div class="erow small">
          <label>Remind on <input class="edate" type="date" value="${e.followUpDate}" /></label>
          <span class="preview"></span>
        </div>
        ${e.note ? `<div class="sub">📝 ${esc(e.note)}</div>` : ""}
      </div>`).join("");

    $("#entries").querySelectorAll(".entry").forEach((el) => {
      const e = p.entries[el.dataset.i];
      const update = () => {
        e.name = $(".ename", el).value.trim();
        e.amount = Math.round(Number($(".eamount", el).value) || 0);
        e.followUpDate = $(".edate", el).value;
        const match = ledger.borrowers.find((b) => b.name.toLowerCase() === e.name.toLowerCase()) ||
          (e.borrowerId && ledger.borrowers.find((b) => b.id === e.borrowerId && b.name.toLowerCase() === e.name.toLowerCase()));
        e.borrowerId = match ? match.id : "";
        e.isNew = !match;
        const before = match ? match.pending : 0;
        const after = before + (e.type === "given" ? e.amount : -e.amount);
        $(".tag", el).textContent = e.isNew ? "new borrower" : "existing";
        $(".tag", el).classList.toggle("new", e.isNew);
        $(".preview", el).innerHTML = `To ask: ${inr(before)} → <b>${inr(Math.max(0, after))}</b>${after < 0 ? " (overpaid)" : ""}`;
      };
      el.querySelectorAll("input").forEach((i) => i.addEventListener("input", update));
      el.querySelectorAll(".seg button").forEach((b) => b.addEventListener("click", () => {
        e.type = b.dataset.type;
        el.querySelectorAll(".seg button").forEach((x) => (x.className = x === b ? `on ${x.dataset.type}` : ""));
        update();
      }));
      update();
    });
  }

  $("#cancelEntry").addEventListener("click", () => { proposal = null; $("#confirm").hidden = true; });
  $("#saveEntry").addEventListener("click", async () => {
    if (!proposal) return;
    const entries = proposal.entries.filter((e) => e.name && e.amount > 0);
    if (!entries.length) return toast("Add a name and amount first", true);
    try {
      ledger = await api("/api/entries", "POST", { entries, language: proposal.language, text: proposal.text });
      $("#confirm").hidden = true;
      toast(`Saved ✓ ${entries.map((e) => `${e.name}: ${e.type === "given" ? "−" : "+"}${inr(e.amount)}`).join(", ")}`);
      proposal = null;
      render();
    } catch (err) {
      toast(err.message, true);
    }
  });

  // Speak in the language the text is written in.
  // 1) Server voice (Sarvam, 11 Indian languages) when a key is set; 2) else the browser's own voices.
  let currentAudio = null;
  async function speak(text, language) {
    if (!text) return;
    if (currentAudio) { currentAudio.pause(); currentAudio = null; }
    if ("speechSynthesis" in window) speechSynthesis.cancel();
    if (config.tts?.enabled) {
      try {
        const r = await api("/api/speak", "POST", { text, language });
        currentAudio = new Audio(`data:${r.mime};base64,${r.audio}`);
        await currentAudio.play();
        return;
      } catch (err) {
        console.warn("Server voice failed, using browser voice:", err.message);
      }
    }
    browserSpeak(text, language);
  }

  // Same idea as the server: the script of the text decides the language; the name breaks ties.
  const SCRIPT_LANG = [
    [/[ঀ-৿]/, "bn-IN"], [/[਀-੿]/, "pa-IN"], [/[઀-૿]/, "gu-IN"], [/[଀-୿]/, "or-IN"],
    [/[஀-௿]/, "ta-IN"], [/[ఀ-౿]/, "te-IN"], [/[ಀ-೿]/, "kn-IN"], [/[ഀ-ൿ]/, "ml-IN"],
    [/[ऀ-ॿ]/, "hi-IN"],
  ];
  function voiceLang(text, language) {
    const byName = TTS_LANG[language] || "";
    const s = SCRIPT_LANG.find(([re]) => re.test(text));
    if (s) return s[1] === "hi-IN" && byName === "mr-IN" ? "mr-IN" : s[1];
    return byName || "en-IN";
  }
  function browserSpeak(text, language) {
    if (!("speechSynthesis" in window)) return;
    const u = new SpeechSynthesisUtterance(text);
    u.lang = voiceLang(text, language);
    const v = speechSynthesis.getVoices().find((x) => x.lang.replace("_", "-").toLowerCase().startsWith(u.lang.slice(0, 2).toLowerCase()));
    if (v) u.voice = v; // no voice for this language on this computer: the browser uses its default
    speechSynthesis.speak(u);
  }

  let toastTimer;
  function toast(msg, error = false) {
    const t = $("#toast");
    t.hidden = false;
    t.className = `toast ${error ? "error" : ""}`;
    t.textContent = msg;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => (t.hidden = true), 4000);
  }

  // ================= Follow-up queue =================
  let queue = [];
  let qi = 0;
  let sent = 0;

  async function startQueue(ids) {
    queue = ids.map((id) => ({ borrower: ledger.borrowers.find((b) => b.id === id), message: "" }));
    qi = 0;
    sent = 0;
    $("#queue").hidden = false;
    $("#qTitle").textContent = "Writing reminders…";
    $("#qMeta").textContent = `Drafting ${queue.length} message${queue.length > 1 ? "s" : ""} in each borrower's language`;
    $("#qMsg").value = "";
    try {
      const { messages } = await api("/api/followups/draft", "POST", { ids });
      for (const m of messages) {
        const q = queue.find((x) => x.borrower.id === m.borrower_id);
        if (q) { q.message = m.message; q.tone = m.tone; q.payUrl = m.payUrl; }
      }
    } catch (err) {
      toast(err.message, true);
    }
    for (const q of queue) {
      if (!q.message) q.message = `Namaste ${q.borrower.name} ji 🙏\n${business.businessName} ka ${inr(q.borrower.pending)} pending hai. Kripya jaldi payment kar dijiye.\n– ${business.ownerName}`;
    }
    showQueueItem();
  }

  function showQueueItem() {
    if (qi >= queue.length) {
      $("#queue").hidden = true;
      render();
      if (sent) toast(`✓ ${sent} reminder${sent > 1 ? "s" : ""} sent`);
      return;
    }
    const { borrower: b, message, tone, payUrl } = queue[qi];
    $("#qTitle").textContent = `${b.name} · ${inr(b.pending)}`;
    $("#qMeta").textContent = `${qi + 1} of ${queue.length}${tone ? " · tone: " + tone : ""} · ${b.followups.length} reminder${b.followups.length === 1 ? "" : "s"} sent before` +
      (payUrl ? " · 💳 Stripe payment link included" : config.payments?.enabled ? " · ⚠️ payment link could not be created" : " · Stripe key not set: no payment link");
    $("#qMsg").value = message;
    $("#qPhone").value = b.phone || "";
    $("#qNext").value = addDays(ledger.today, 3);
  }

  $("#qSend").addEventListener("click", async () => {
    const { borrower: b } = queue[qi];
    const message = $("#qMsg").value;
    const phone = $("#qPhone").value.replace(/\D/g, "").slice(-10);
    window.open(`https://wa.me/${phone ? "91" + phone : ""}?text=${encodeURIComponent(message)}`, "_blank");
    try {
      if (phone !== (b.phone || "")) await api(`/api/borrowers/${b.id}`, "PATCH", { phone });
      ledger = await api(`/api/borrowers/${b.id}/followups`, "POST", { message, nextDate: $("#qNext").value });
      sent++;
    } catch (err) {
      toast(err.message, true);
    }
    qi++;
    showQueueItem();
  });
  $("#qSkip").addEventListener("click", () => { qi++; showQueueItem(); });
  $("#qClose").addEventListener("click", () => { qi = queue.length; showQueueItem(); });
  $("#qPhone").addEventListener("input", (e) => (e.target.value = e.target.value.replace(/\D/g, "")));

  if ("speechSynthesis" in window) speechSynthesis.onvoiceschanged = () => speechSynthesis.getVoices();
  return { open };
})();
