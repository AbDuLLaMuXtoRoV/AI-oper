"use strict";

const $ = (id) => document.getElementById(id);
const els = {
  messages: $("messages"), input: $("input"), send: $("send"), mic: $("mic"), form: $("composer"),
  gps: $("gps"), callMode: $("call-mode"), lang: $("lang"), newOrder: $("new-order"), convType: $("conv-type"),
  status: $("status"), trip: $("trip"), price: $("price"), tripMeta: $("trip-meta"),
  classes: $("classes"), confirmed: $("confirmed"), cost: $("cost"),
  mapWrap: $("map-wrap"), hint: $("map-hint-text"), hintCancel: $("map-hint-cancel"),
  tabChat: $("tab-chat"), tabCalls: $("tab-calls"), chatView: $("chat-view"), callsView: $("calls-view"),
  callsBadge: $("calls-badge"), lineStatus: $("line-status"), callForm: $("call-form"), callNumber: $("call-number"),
  callNote: $("call-note"), callBtn: $("call-btn"), callError: $("call-error"), callList: $("call-list"),
  callDetail: $("call-detail"), callTitle: $("call-title"), callSubtitle: $("call-subtitle"),
  hangupBtn: $("hangup-btn"), callTranscript: $("call-transcript"),
};

const LANGS = [
  ["en-US", "English"], ["ru-RU", "Русский"], ["uz-UZ", "O‘zbek"], ["kk-KZ", "Қазақ"], ["tr-TR", "Türkçe"],
  ["ar-SA", "العربية"], ["de-DE", "Deutsch"], ["es-ES", "Español"], ["fr-FR", "Français"],
];
const EMPTY_USAGE = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, calls: 0, costUsd: 0 };

let cfg = null;
let sessionId = crypto.randomUUID();
let busy = false;
let callEnded = false; // a phone test conversation the AI has hung up
let callMode = false;
let lastReply = "";
let activeTab = "chat";
let chatOrder = { status: "collecting" };
let chatUsage = EMPTY_USAGE;

// ---------- Map ----------
const map = L.map("map", { zoomControl: false });
L.control.zoom({ position: "bottomleft" }).addTo(map);
L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
  maxZoom: 19,
  attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
}).addTo(map);
const tripLayer = L.layerGroup().addTo(map);

const pin = (cls, letter) =>
  L.divIcon({ className: "", html: `<div class="pin ${cls}"><span>${letter}</span></div>`, iconSize: [30, 30], iconAnchor: [15, 30] });

function drawMap(order) {
  tripLayer.clearLayers();
  const points = [];
  if (order.route) {
    const line = L.polyline(order.route.geometry, {
      color: "#1f2937", weight: 5, opacity: 0.8, dashArray: order.route.approximate ? "8 8" : null,
    }).addTo(tripLayer);
    points.push(...line.getLatLngs());
  }
  const editable = activeTab === "chat";
  for (const [key, cls, letter] of [["pickup", "a", "A"], ["destination", "b", "B"]]) {
    const place = order[key];
    if (!place) continue;
    const marker = L.marker([place.lat, place.lon], { icon: pin(cls, letter), draggable: editable, title: editable ? "Drag to adjust" : "" })
      .bindPopup(escapeHtml(place.fullAddress || place.label))
      .addTo(tripLayer);
    if (editable) marker.on("dragend", () => pickOnMap(key, marker.getLatLng(), "moved"));
    points.push(L.latLng(place.lat, place.lon));
  }
  if (points.length === 1) map.setView(points[0], 15);
  else if (points.length > 1) {
    // Leave room on the right for the order card on wide screens.
    const right = window.innerWidth > 760 ? 380 : 40;
    map.fitBounds(L.latLngBounds(points), { paddingTopLeft: [40, 40], paddingBottomRight: [right, 40] });
  }
}

// ---------- Order card ----------
function setField(name, value) {
  const li = document.querySelector(`#order-card [data-field="${name}"]`);
  li.classList.toggle("done", value != null && value !== "");
  li.querySelector("b").textContent = value ?? "—";
}

function renderOrder(order) {
  const car = order.carType && cfg.carTypes[order.carType];
  setField("pickup", order.pickup?.label);
  setField("destination", order.destination?.label);
  setField("passengers", order.passengers);
  setField("carType", car ? `${car.label} · up to ${car.seats}` : null);
  setField("contactPhone", order.contactPhone);

  els.status.className = `status ${order.status}`;
  els.status.textContent = { collecting: "Collecting details", quoted: "Waiting for confirmation", confirmed: "Confirmed" }[order.status];

  els.trip.hidden = !order.route;
  if (order.route) {
    const km = order.route.distanceKm.toFixed(1);
    const min = Math.round(order.route.durationMin);
    els.tripMeta.innerHTML = `${km} km<br>~${min} min${order.route.approximate ? "<br><small>approx. route</small>" : ""}`;
    els.price.textContent = order.quote ? order.quote.fareText : "—";
    els.classes.innerHTML = "";
    const classes = order.quote?.classes;
    if (classes) {
      for (const [id, c] of Object.entries(classes)) {
        const li = document.createElement("li");
        li.className = (id === order.carType ? "selected " : "") + (c.fits ? "" : "nofit");
        li.innerHTML = `<span>${escapeHtml(c.label)}</span><span>${escapeHtml(c.fareText)}</span>`;
        li.title = c.fits ? `Up to ${c.seats} passengers` : `Only ${c.seats} seats`;
        els.classes.append(li);
      }
    }
  }

  els.confirmed.hidden = order.status !== "confirmed";
  if (order.status === "confirmed") {
    const d = order.dispatch;
    els.confirmed.classList.toggle("warn", d?.status === "failed");
    els.confirmed.textContent =
      d?.status === "sent"
        ? `✓ Order ${order.orderId} placed and sent to the dispatch Telegram group`
        : d?.status === "failed"
          ? `⚠ Order ${order.orderId} placed, but not sent to Telegram: ${d.error}`
          : `✓ Order ${order.orderId} placed (Telegram isn't set up, so it went to the order log only)`;
  }
  drawMap(order);
}

function renderUsage(usage) {
  const tokens = usage.inputTokens + usage.outputTokens + usage.cacheReadTokens + usage.cacheWriteTokens;
  els.cost.textContent = `AI cost this conversation: $${usage.costUsd.toFixed(4)} · ${usage.calls} AI calls · ${(tokens / 1000).toFixed(1)}k tokens`;
}

function showChatOrder(order, usage) {
  chatOrder = order;
  if (usage) chatUsage = usage;
  if (activeTab !== "chat") return;
  renderOrder(order);
  renderUsage(chatUsage);
}

// ---------- Chat ----------
function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
}

function addMessage(role, text, container = els.messages) {
  const div = document.createElement("div");
  div.className = `msg ${role}`;
  if (role === "typing") div.className = "msg assistant typing";
  if (role === "typing") div.innerHTML = "<span></span><span></span><span></span>";
  else div.textContent = text;
  container.append(div);
  container.scrollTop = container.scrollHeight;
  return div;
}

function setBusy(value) {
  busy = value;
  els.send.disabled = value || callEnded;
  els.gps.disabled = value || callEnded;
}

function setCallEnded(reason) {
  callEnded = true;
  stopListening();
  addMessage("note", `📞 The AI ended the call (${reason.replace(/_/g, " ")}). Press New order to try again.`);
  els.input.disabled = true;
  setBusy(busy);
}

async function postJson(url, body) {
  const res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  if (res.status === 404) throw new Error("The server is running old code. Restart it (Ctrl+C, then npm start) and refresh this page.");
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || `Error ${res.status}`);
  return data;
}

async function send(text) {
  text = text.trim();
  if (!text || busy || callEnded) return;
  stopListening();
  addMessage("user", text);
  els.input.value = "";
  setBusy(true);
  const typing = addMessage("typing");
  try {
    const data = await postJson("/api/chat", { sessionId, message: text });
    typing.remove();
    addMessage("assistant", data.reply);
    lastReply = data.reply;
    showChatOrder(data.order, data.usage);
    if (data.callEnded) setCallEnded(data.callEnded);
    if (callMode) speak(data.reply, () => !callEnded && data.order.status !== "confirmed" && listen());
  } catch (err) {
    typing.remove();
    addMessage("error", err.message.startsWith("Failed to fetch") ? `Couldn't reach the server: ${err.message}` : err.message);
  } finally {
    setBusy(false);
    if (!callEnded) els.input.focus();
  }
}

els.form.addEventListener("submit", (e) => {
  e.preventDefault();
  send(els.input.value);
});

// ---------- Choosing places on the map ----------
const FIELD_NAMES = { pickup: "pickup point", destination: "destination" };
const DEFAULT_HINT = els.hint.textContent;
let pickMode = null; // set by "Choose on map": the next tap on the map sets this field

function setPickMode(field) {
  pickMode = field;
  els.mapWrap.classList.toggle("picking", Boolean(field));
  els.hint.textContent = field ? `Tap the map to set your ${FIELD_NAMES[field]}.` : DEFAULT_HINT;
  els.hintCancel.hidden = !field;
  for (const btn of document.querySelectorAll("[data-choose]")) {
    btn.setAttribute("aria-pressed", String(btn.dataset.choose === field));
  }
}

for (const btn of document.querySelectorAll("[data-choose]")) {
  btn.addEventListener("click", () => setPickMode(pickMode === btn.dataset.choose ? null : btn.dataset.choose));
}
els.hintCancel.addEventListener("click", () => setPickMode(null));
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && pickMode) setPickMode(null);
});

map.on("click", (e) => {
  if (activeTab !== "chat") return;
  if (pickMode) {
    const field = pickMode;
    setPickMode(null);
    pickOnMap(field, e.latlng, "picked");
  } else {
    openPickPopup(e.latlng);
  }
});

function openPickPopup(latlng) {
  const box = document.createElement("div");
  box.className = "pick-popup";
  box.innerHTML = `<p>Finding the address…</p>
    <button type="button" data-pick="pickup"><span class="dot a">A</span>Set as pickup</button>
    <button type="button" data-pick="destination"><span class="dot b">B</span>Set as destination</button>`;
  const popup = L.popup({ minWidth: 200 }).setLatLng(latlng).setContent(box).openOn(map);
  const address = box.querySelector("p");
  postJson("/api/reverse", { lat: latlng.lat, lon: latlng.lng })
    .then((data) => (address.textContent = data.label))
    .catch(() => (address.textContent = "Address unknown. The exact pin position will be used."));
  for (const btn of box.querySelectorAll("button")) {
    btn.addEventListener("click", () => {
      map.closePopup(popup);
      pickOnMap(btn.dataset.pick, latlng, "picked");
    });
  }
}

/** Saves a map spot as the pickup or destination, then tells the AI about it. */
async function pickOnMap(field, latlng, how) {
  if (busy || callEnded) {
    renderOrder(chatOrder); // put a dragged pin back
    if (busy) addMessage("error", "Wait for the operator's reply, then try again.");
    return;
  }
  setBusy(true);
  let data;
  try {
    data = await postJson("/api/pick", { sessionId, field, lat: latlng.lat, lon: latlng.lng });
  } catch (err) {
    renderOrder(chatOrder);
    addMessage("error", err.message);
    return;
  } finally {
    setBusy(false);
  }
  showChatOrder(data.order);
  const name = FIELD_NAMES[field];
  const text =
    how === "gps"
      ? `My current location (GPS): ${data.label}`
      : how === "moved"
        ? `I moved the ${name} pin on the map to: ${data.label}`
        : `My ${name} is here (picked on the map): ${data.label}`;
  send(text);
}

// ---------- GPS pickup ----------
els.gps.addEventListener("click", () => {
  if (!navigator.geolocation) return addMessage("error", "This browser can't share location.");
  els.gps.disabled = true;
  navigator.geolocation.getCurrentPosition(
    ({ coords }) => {
      els.gps.disabled = false;
      pickOnMap("pickup", { lat: coords.latitude, lng: coords.longitude }, "gps");
    },
    (err) => {
      els.gps.disabled = false;
      addMessage("error", `Location unavailable: ${err.message}`);
    },
    { enableHighAccuracy: true, timeout: 10000 },
  );
});

// ---------- Voice (browser speech recognition + speech synthesis) ----------
const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
let recognition = null;

for (const [code, name] of LANGS) els.lang.add(new Option(name, code));
try {
  els.lang.value = localStorage.getItem("taxi-lang") || (LANGS.find(([c]) => c.startsWith(navigator.language.slice(0, 2)))?.[0] ?? "en-US");
} catch {
  els.lang.value = "en-US";
}
els.lang.addEventListener("change", () => {
  try { localStorage.setItem("taxi-lang", els.lang.value); } catch {}
});

function listen() {
  if (!Recognition || busy || callEnded || recognition) return;
  recognition = new Recognition();
  recognition.lang = els.lang.value;
  recognition.interimResults = true;
  recognition.continuous = false;
  let finalText = "";
  recognition.onresult = (e) => {
    let interim = "";
    for (const r of Array.from(e.results)) {
      if (r.isFinal) finalText = r[0].transcript;
      else interim += r[0].transcript;
    }
    els.input.value = finalText || interim;
  };
  recognition.onerror = (e) => {
    if (e.error !== "no-speech" && e.error !== "aborted") addMessage("error", `Voice input error: ${e.error}`);
  };
  recognition.onend = () => {
    recognition = null;
    els.mic.classList.remove("listening");
    if (finalText) send(finalText);
  };
  recognition.start();
  els.mic.classList.add("listening");
}

function stopListening() {
  if (recognition) recognition.abort();
}

function speak(text, onDone) {
  if (!("speechSynthesis" in window)) return onDone?.();
  speechSynthesis.cancel();
  const u = new SpeechSynthesisUtterance(text);
  u.lang = els.lang.value;
  const voice = speechSynthesis.getVoices().find((v) => v.lang.replace("_", "-").startsWith(els.lang.value.slice(0, 2)));
  if (voice) u.voice = voice;
  u.onend = () => onDone?.();
  speechSynthesis.speak(u);
}

if (!Recognition) {
  els.mic.disabled = true;
  els.mic.title = "Voice input needs Chrome or Edge";
}
els.mic.addEventListener("click", () => (recognition ? stopListening() : listen()));

els.callMode.addEventListener("click", () => {
  callMode = !callMode;
  els.callMode.setAttribute("aria-pressed", String(callMode));
  if (callMode) speak(lastReply, listen);
  else {
    window.speechSynthesis?.cancel();
    stopListening();
  }
});

// ---------- Start a conversation ----------
function resetUi(opening) {
  setPickMode(null);
  map.closePopup();
  els.messages.innerHTML = "";
  callEnded = false;
  els.input.disabled = false;
  setBusy(false);
  for (const line of opening) addMessage("assistant", line);
  lastReply = opening.join(" ");
  showChatOrder({ status: "collecting" }, EMPTY_USAGE);
  if (cfg.mapCenter) map.setView(cfg.mapCenter, cfg.mapZoom);
  else map.setView([25, 10], 2);
}

async function startConversation() {
  stopListening();
  window.speechSynthesis?.cancel();
  const previous = sessionId;
  sessionId = crypto.randomUUID();
  postJson("/api/reset", { sessionId: previous }).catch(() => {});
  try {
    const { opening, model } = await postJson("/api/session", { sessionId, channel: els.convType.value });
    $("model-line").textContent = `Powered by ${model}`;
    resetUi(opening);
  } catch (err) {
    resetUi([cfg.greeting]);
    addMessage("error", err.message);
  }
  if (callMode) speak(lastReply, listen);
}

els.newOrder.addEventListener("click", startConversation);
els.convType.addEventListener("change", startConversation);

// "Test call": the phone version of the AI calls you here in the browser and you talk
// hands-free, using the browser's own speech (no phone line or speech account needed).
$("test-call").addEventListener("click", () => {
  els.convType.value = "phone-out";
  callMode = true;
  els.callMode.setAttribute("aria-pressed", "true");
  startConversation();
});

// ---------- Tabs ----------
function showTab(tab) {
  activeTab = tab;
  els.chatView.hidden = tab !== "chat";
  els.callsView.hidden = tab !== "calls";
  els.tabChat.setAttribute("aria-selected", String(tab === "chat"));
  els.tabCalls.setAttribute("aria-selected", String(tab === "calls"));
  els.newOrder.hidden = tab !== "chat";
  document.body.classList.toggle("calls-mode", tab === "calls");
  setPickMode(null);
  map.closePopup();
  if (tab === "chat") {
    renderOrder(chatOrder);
    renderUsage(chatUsage);
  } else {
    refreshLineStatus();
    renderCalls();
  }
}
els.tabChat.addEventListener("click", () => showTab("chat"));
els.tabCalls.addEventListener("click", () => showTab("calls"));

// ---------- Phone calls ----------
const calls = new Map(); // id -> latest summary from the server
let selectedCallId = null;
let lineReady = false;

const STATUS_LABELS = { dialing: "Dialing", ringing: "Ringing", connecting: "Connecting", "in-progress": "On call" };
const callLabel = (c) => STATUS_LABELS[c.status] ?? (c.endReason ? c.endReason[0].toUpperCase() + c.endReason.slice(1) : "Ended");
const timeOf = (iso) => new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

async function refreshLineStatus() {
  let s;
  try {
    s = await (await fetch("/api/phone/status")).json();
  } catch {
    s = { enabled: false };
  }
  lineReady = s.enabled && s.asterisk && s.speech;
  els.lineStatus.className = `line-status ${lineReady ? "ready" : ""}`;
  els.lineStatus.textContent = !s.enabled
    ? "The phone line isn't connected to this computer. It works on the computer plugged into the Uztelecom line (see deploy/PHONE-SETUP.md). To try the phone conversation now, use a Phone test in the Chat tab."
    : !s.asterisk
      ? `Not connected to Asterisk: ${s.asteriskProblem ?? "connecting…"}`
      : !s.speech
        ? "Speech isn't set up: add AZURE_SPEECH_KEY and AZURE_SPEECH_REGION to .env and restart."
        : `Phone line ready${s.callerId ? ` · calls come from ${s.callerId}` : ""}`;
  els.callBtn.disabled = !lineReady;
}

function renderCalls() {
  const active = [...calls.values()].filter((c) => c.status !== "ended").length;
  els.callsBadge.hidden = !active;
  els.callsBadge.textContent = active;
  if (activeTab !== "calls") return;

  const list = [...calls.values()].sort((a, b) => b.startedAt.localeCompare(a.startedAt));
  els.callList.innerHTML = list.length
    ? ""
    : `<li class="empty">No calls yet. Calls you start here and calls to the taxi number appear in this list.</li>`;
  for (const c of list) {
    const li = document.createElement("li");
    const state = c.status === "ended" ? (c.order.status === "confirmed" ? "done" : "ended") : "live";
    li.innerHTML = `<button type="button" class="call-item ${c.id === selectedCallId ? "selected" : ""}">
      <span class="dir" title="${c.direction === "in" ? "Incoming" : "Outgoing"}">${c.direction === "in" ? "↙" : "↗"}</span>
      <span class="num">${escapeHtml(c.number)}</span>
      <span class="pill ${state}">${escapeHtml(callLabel(c))}</span>
      <time>${timeOf(c.startedAt)}</time>
    </button>`;
    li.querySelector("button").addEventListener("click", () => {
      selectedCallId = c.id;
      renderCalls();
    });
    els.callList.append(li);
  }

  const call = calls.get(selectedCallId);
  els.callDetail.hidden = !call;
  if (!call) {
    renderOrder({ status: "collecting" });
    renderUsage(EMPTY_USAGE);
    return;
  }
  els.callTitle.textContent = `${call.direction === "in" ? "Incoming call from" : "Call to"} ${call.number}`;
  els.callSubtitle.textContent = [callLabel(call), call.note].filter(Boolean).join(" · ");
  els.hangupBtn.hidden = call.status === "ended";
  els.callTranscript.innerHTML = "";
  if (!call.transcript.length) addMessage("note", call.status === "ended" ? "Nobody spoke on this call." : "Waiting for the customer to answer…", els.callTranscript);
  for (const t of call.transcript) addMessage(t.who === "ai" ? "assistant" : "user", t.text, els.callTranscript);
  renderOrder(call.order);
  renderUsage(call.usage);
}

els.callForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  els.callError.hidden = true;
  els.callBtn.disabled = true;
  try {
    const call = await postJson("/api/calls", { number: els.callNumber.value, note: els.callNote.value });
    calls.set(call.id, call);
    selectedCallId = call.id;
    els.callNumber.value = "";
    els.callNote.value = "";
    renderCalls();
  } catch (err) {
    els.callError.textContent = err.message;
    els.callError.hidden = false;
  } finally {
    els.callBtn.disabled = !lineReady;
  }
});

els.hangupBtn.addEventListener("click", async () => {
  if (!selectedCallId) return;
  try {
    await postJson(`/api/calls/${selectedCallId}/hangup`, {});
  } catch (err) {
    els.callError.textContent = err.message;
    els.callError.hidden = false;
  }
});

function followCalls() {
  fetch("/api/calls")
    .then((r) => r.json())
    .then((list) => {
      for (const c of list) calls.set(c.id, c);
      renderCalls();
    })
    .catch(() => {});
  const stream = new EventSource("/api/calls/events");
  stream.onmessage = (e) => {
    const call = JSON.parse(e.data);
    calls.set(call.id, call);
    if (call.direction === "in" && !selectedCallId) selectedCallId = call.id;
    renderCalls();
  };
}

(async () => {
  cfg = await (await fetch("/api/config")).json();
  document.title = `${cfg.company} · AI Operator`;
  $("company").textContent = `${cfg.company} · AI Operator`;
  await startConversation();
  followCalls();
  els.input.focus();
})();
