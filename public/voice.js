// Voice capture.
// Primary: record audio -> convert to 16 kHz mono WAV (accepted by Wispr, Sarvam and Whisper-style APIs) -> /api/transcribe.
// Fallback (no speech key set): the browser's built-in speech recognition.

window.Voice = (() => {
  let mediaRecorder = null;
  let chunks = [];
  let stream = null;

  async function start() {
    stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true } });
    chunks = [];
    mediaRecorder = new MediaRecorder(stream);
    mediaRecorder.ondataavailable = (e) => e.data.size && chunks.push(e.data);
    mediaRecorder.start();
  }

  function stop() {
    return new Promise((resolve) => {
      mediaRecorder.onstop = () => {
        stream.getTracks().forEach((t) => t.stop());
        resolve(new Blob(chunks, { type: mediaRecorder.mimeType }));
      };
      mediaRecorder.stop();
    });
  }

  // Decode whatever the browser recorded (webm/ogg/mp4) and resample to 16 kHz mono PCM WAV, base64.
  async function toWav16kBase64(blob) {
    const ctx = new AudioContext();
    const decoded = await ctx.decodeAudioData(await blob.arrayBuffer());
    ctx.close();
    const offline = new OfflineAudioContext(1, Math.ceil(decoded.duration * 16000), 16000);
    const src = offline.createBufferSource();
    src.buffer = decoded;
    src.connect(offline.destination);
    src.start();
    const samples = (await offline.startRendering()).getChannelData(0);

    const buffer = new ArrayBuffer(44 + samples.length * 2);
    const v = new DataView(buffer);
    const w = (o, s) => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
    w(0, "RIFF"); v.setUint32(4, 36 + samples.length * 2, true); w(8, "WAVE");
    w(12, "fmt "); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
    v.setUint32(24, 16000, true); v.setUint32(28, 32000, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
    w(36, "data"); v.setUint32(40, samples.length * 2, true);
    for (let i = 0; i < samples.length; i++) {
      const s = Math.max(-1, Math.min(1, samples[i]));
      v.setInt16(44 + i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true);
    }
    return new Promise((resolve) => {
      const r = new FileReader();
      r.onload = () => resolve(r.result.split(",")[1]);
      r.readAsDataURL(new Blob([buffer], { type: "audio/wav" }));
    });
  }

  // Browser fallback: one utterance, Hindi-India model (handles Hindi + English/Hinglish reasonably).
  function browserListen(lang = "hi-IN") {
    const R = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!R) return Promise.reject(new Error("Voice needs Chrome/Edge here. Please type instead."));
    return new Promise((resolve, reject) => {
      const r = new R();
      r.lang = lang;
      r.interimResults = false;
      r.onresult = (e) => resolve(e.results[0][0].transcript);
      r.onerror = (e) => reject(new Error(`Mic error: ${e.error}`));
      r.onend = () => resolve("");
      r.start();
    });
  }

  return { start, stop, toWav16kBase64, browserListen, isRecording: () => mediaRecorder?.state === "recording" };
})();
