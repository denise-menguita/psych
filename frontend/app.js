// ---- Configure your API base URL ----
const API_BASE = "http://127.0.0.1:8000";

// ---- Timestamps ----
// 2:40, 2:49, 6:55, 7:38, 8:25, 10:05, 10:12, 10:18
const MOMENTS = [
  2*60 + 40,
  2*60 + 49,
  6*60 + 55,
  7*60 + 38,
  8*60 + 25,
  10*60 + 5,
  10*60 + 12,
  10*60 + 18
];

// window size around each moment (seconds)
// ex: allow AI asking from 3 seconds before to 6 seconds after
const WINDOW_BEFORE = 3;
const WINDOW_AFTER = 6;

// ask a question once every X seconds
const COOLDOWN_SEC = 20;
const ANALYZE_EVERY_SEC = 10;

const video = document.getElementById("video");
const startBtn = document.getElementById("start");
const stopBtn = document.getElementById("stop");
const statusEl = document.getElementById("status");
const tEl = document.getElementById("t");
const txtEl = document.getElementById("txt");
const catEl = document.getElementById("cat");
const scoreEl = document.getElementById("score");
const qEl = document.getElementById("q");

let greetTimer = null;
let lastInterimAt = 0;
let recognition = null;
let isListening = false;
let lastAskedAt = -Infinity;
let lastTranscript = "";
let latestText = "";      // latest interim/final text
let lastSpeechAt = Date.now() / 1000;
let contextBuffer = [];   // for story context
let analyzeTimer = null;
let selectedVoice = null; // text to speech
let currentSpeaker = Math.floor(Math.random() * 4);
let speakerUntil = Date.now() + 90_000; // same "person" for X seconds

function isGreetingText(text) {
  const t = (text || "").trim();
  return /^(hi|hello|hey)(\s+(everyone|everybody|guys|all|there))?\s*[!.]?\s*$/i.test(t) ||
         /^good\s+(morning|afternoon|evening)(\s+(everyone|everybody|guys|all|there))?\s*[!.]?\s*$/i.test(t);
}

// ### TIMING HELPERS ###
function inMomentWindow(currentTime) {
  return MOMENTS.some(m => currentTime >= (m - WINDOW_BEFORE) && currentTime <= (m + WINDOW_AFTER));
}

function canAskNow() {
  const now = Date.now() / 1000;
  return (now - lastAskedAt) >= COOLDOWN_SEC;
}

// ### TEXT TO SPEECH ###
function pickVoice() {
  const voices = window.speechSynthesis.getVoices();
  // Prefer an English voice; pick the first good match
  selectedVoice = voices.find(v => /en/i.test(v.lang)) || voices[0] || null;
}

// Voices sometimes load async
window.speechSynthesis.onvoiceschanged = pickVoice;
pickVoice();

const SPEAKERS = [
  { name: "Person A", pitch: 0.95, rate: 1.02 },
  { name: "Person B", pitch: 1.10, rate: 1.00 },
  { name: "Person C", pitch: 1.20, rate: 1.03 },
  { name: "Person D", pitch: 0.88, rate: 0.98 }
];

function speak(text, speakerIndex = 0) {
  if (!text) return;

  // Stop any previous speech so it feels snappy
  window.speechSynthesis.cancel();

  // Pause recognition so it doesn't transcribe the AI voice
  if (recognition && isListening) {
    try { recognition.stop(); } catch {}
  }

  const s = SPEAKERS[Math.abs(speakerIndex) % SPEAKERS.length];

  const u = new SpeechSynthesisUtterance(text);
  if (selectedVoice) u.voice = selectedVoice;

  u.pitch = s.pitch;   // 0–2
  u.rate = s.rate;     // 0.1–10
  u.volume = 1.0;

  u.onend = () => {
    // Resume listening after speaking
    if (recognition && isListening) {
      try { recognition.start(); } catch {}
    }
  };

  window.speechSynthesis.speak(u);
}

// ### SPEECH RECOGNITION ###
function setupRecognition() {
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SR) {
    alert("Speech recognition not supported. Use Chrome on desktop.");
    return null;
  }

  const r = new SR();
  r.continuous = true;
  r.interimResults = true; // ✅ makes transcript feel live
  r.lang = "en-US";

  r.onresult = (event) => {
    const now = Date.now() / 1000;
    const gapSec = now - lastSpeechAt;
    lastSpeechAt = now;

    let interim = "";
    let final = "";

    for (let i = event.resultIndex; i < event.results.length; i++) {
      const res = event.results[i];
      const txt = (res[0].transcript || "").trim();
      if (!txt) continue;

      if (res.isFinal) final += (final ? " " : "") + txt;
      else interim += (interim ? " " : "") + txt;
    }

    // ✅ Always show something
    latestText = final || interim || latestText;
    txtEl.textContent = latestText || "—";

    // Instant greeting response
    lastInterimAt = Date.now();

    if (isGreetingText(latestText) && canAskNow()) {
      // Reset debounce timer every time we get new speech updates
      if (greetTimer) clearTimeout(greetTimer);

      greetTimer = setTimeout(async () => {
        // Only fire if the user stopped talking for ~500ms
        if (Date.now() - lastInterimAt < 450) return;

        const recentContext = contextBuffer.join(" | ");
        const gapSec = (Date.now() / 1000) - lastSpeechAt;

        await callAnalyzeAPI(latestText.trim(), {
          gap_sec: gapSec,
          recent_context: recentContext
        });

        lastAskedAt = Date.now() / 1000;
      }, 500);
    }

    // Save FINAL lines to story context (so questions match the story)
    if (final) {
      contextBuffer.push(final);
      if (contextBuffer.length > 4) contextBuffer.shift();
    }

    // (No API call here — we call on a timer so it works even with no pauses)
  };

  r.onerror = (e) => {
    statusEl.textContent = `error: ${e.error}`;
    console.error("Speech error:", e);
  };

  r.onend = () => {
    // Chrome may stop recognition randomly
    console.warn("Recognition ended");
    if (isListening) {
      try { r.start(); } catch {}
    } else {
      statusEl.textContent = "stopped";
      startBtn.disabled = false;
      stopBtn.disabled = true;
    }
  };

  return r;
}

// ### API CALL ###
// Update callAnalyzeAPI to accept extra fields
async function callAnalyzeAPI(utterance, extras = {}) {
  const payload = {
    session_id: "demo",
    time_sec: video ? (video.currentTime || 0) : 0,
    utterance,
    ...extras
  };

  console.log("[API] sending:", payload);

  try {
    const res = await fetch(`${API_BASE}/analyze`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload)
    });

    // If the server returns 4xx/5xx, show the real reason
    if (!res.ok) {
      const txt = await res.text();
      throw new Error(`HTTP ${res.status} ${res.statusText} — ${txt}`);
    }

    const data = await res.json();
    catEl.textContent = data.category;
    scoreEl.textContent = String(data.score);
    qEl.textContent = data.question;

    if (Date.now() > speakerUntil) {      // randomize "person" talking
      currentSpeaker = Math.floor(Math.random() * 4);
      speakerUntil = Date.now() + (60_000 + Math.random() * 60_000); // every 60–120 seconds
    }
    speak(data.question, currentSpeaker); // AI says question out loud

    lastAskedAt = Date.now() / 1000;
    return data;

  } catch (err) {
    console.error("[API] failed:", err);
    statusEl.textContent = `API error (${err.message || err})`;
    return null;
  }
}

function startAnalyzeLoop() {
  stopAnalyzeLoop();

  analyzeTimer = setInterval(async () => {
    if (!isListening) return;
    if (isGreetingText(latestText)) return;

    // allow short greetings like "hi" / "hey everyone"
    const text = (latestText || "").trim();
    if (!text) return;

    const isGreeting =
      /^(hi|hello|hey)(\s+(everyone|everybody|guys|all|there))?\s*[!.]?\s*$/i.test(text) ||
      /^good\s+(morning|afternoon|evening)(\s+(everyone|everybody|guys|all|there))?\s*[!.]?\s*$/i.test(text);

    // keep the "ignore tiny fragments" rule, but NOT for greetings
    if (!isGreeting && text.length < 10) return;

    if (!canAskNow()) return;

    const recentContext = contextBuffer.join(" | ");
    const gapSec = (Date.now() / 1000) - lastSpeechAt;

    await callAnalyzeAPI(text, {
      recent_context: recentContext,
      gap_sec: gapSec,
      time_sec: video ? video.currentTime : 0
    });

    lastAskedAt = Date.now() / 1000;
  }, ANALYZE_EVERY_SEC * 1000);
}

function stopAnalyzeLoop() {
  if (analyzeTimer) {
    clearInterval(analyzeTimer);
    analyzeTimer = null;
  }
}

// ### UI EVENTS ###
video.addEventListener("timeupdate", () => {
  tEl.textContent = (video.currentTime || 0).toFixed(1);
});

startBtn.addEventListener("click", async () => {
  if (!recognition) recognition = setupRecognition();
  if (!recognition) return;

  isListening = true;
  startAnalyzeLoop();

  try {
    recognition.start();
  } catch {}

  statusEl.textContent = "listening";
  startBtn.disabled = true;
  stopBtn.disabled = false;
});

stopBtn.addEventListener("click", () => {
  isListening = false;
  stopAnalyzeLoop();

  if (recognition) recognition.stop();

  statusEl.textContent = "stopped";
  startBtn.disabled = false;
  stopBtn.disabled = true;
});