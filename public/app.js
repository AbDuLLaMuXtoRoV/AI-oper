"use strict";

const $ = (id) => document.getElementById(id);
const els = {
  messages: $("messages"), input: $("input"), send: $("send"), mic: $("mic"), form: $("composer"),
  gps: $("gps"), callMode: $("call-mode"), lang: $("lang"), newOrder: $("new-order"),
  status: $("status"), trip: $("trip"), price: $("price"), tripMeta: $("trip-meta"),
  classes: $("classes"), confirmed: $("confirmed"), cost: $("cost"),
  mapWrap: $("map-wrap"), hint: $("map-hint-text"), hintCancel: $("map-hint-cancel"),
};

const LANGS = [
  ["en-US", "English"], ["ru-RU", "Русский"], ["uz-UZ", "O‘zbek"], ["kk-KZ", "Қазақ"], ["tr-TR", "Türkçe"],
  ["ar-SA", "العربية"], ["de-DE", "Deutsch"], ["es-ES", "Español"], ["fr-FR", "Français"],
];

let cfg = null;
let sessionId = crypto.randomUUID();
let busy = false;
let callMode = false;
let lastReply = "";
let lastOrder = null;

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
  for (const [key, cls, letter] of [["pickup", "a", "A"], ["destination", "b", "B"]]) {
    const place = order[key];
    if (!place) continue;
    const marker = L.marker([place.lat, place.lon], { icon: pin(cls, letter), draggable: true, title: "Drag to adjust" })
      .bindPopup(escapeHtml(place.fullAddress || place.label))
      .addTo(tripLayer);
    marker.on("dragend", () => pickOnMap(key, marker.getLatLng(), "moved"));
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
  lastOrder = order;
  const car = order.carType && cfg.carTypes[order.carType];
  setField("pickup", order.pickup?.label);
  setField("destination", order.destination?.label);
  setField("passengers", order.passengers);
  setField("carType", car ? `${car.label} · up to ${car.seats}` : null);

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
  if (order.status === "confirmed") els.confirmed.textContent = `✓ Order ${order.orderId} placed, finding a driver…`;
  drawMap(order);
}

function renderUsage(usage) {
  const tokens = usage.inputTokens + usage.outputTokens + usage.cacheReadTokens + usage.cacheWriteTokens;
  els.cost.textContent = `AI cost this conversation: $${usage.costUsd.toFixed(4)} · ${usage.calls} AI calls · ${(tokens / 1000).toFixed(1)}k tokens`;
}

// ---------- Chat ----------
function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
}

function addMessage(role, text) {
  const div = document.createElement("div");
  div.className = `msg ${role}`;
  if (role === "typing") div.className = "msg assistant typing";
  if (role === "typing") div.innerHTML = "<span></span><span></span><span></span>";
  else div.textContent = text;
  els.messages.append(div);
  els.messages.scrollTop = els.messages.scrollHeight;
  return div;
}

function setBusy(value) {
  busy = value;
  els.send.disabled = value;
  els.gps.disabled = value;
}

async function send(text) {
  text = text.trim();
  if (!text || busy) return;
  stopListening();
  addMessage("user", text);
  els.input.value = "";
  setBusy(true);
  const typing = addMessage("typing");
  try {
    const res = await fetch("/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ sessionId, message: text }),
    });
    const data = await res.json();
    typing.remove();
    if (!res.ok) {
      addMessage("error", data.error || `Error ${res.status}`);
      return;
    }
    addMessage("assistant", data.reply);
    lastReply = data.reply;
    renderOrder(data.order);
    renderUsage(data.usage);
    if (callMode) speak(data.reply, () => data.order.status !== "confirmed" && listen());
  } catch (err) {
    typing.remove();
    addMessage("error", `Couldn't reach the server: ${err.message}`);
  } finally {
    setBusy(false);
    els.input.focus();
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

async function postJson(url, body) {
  const res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  if (res.status === 404) throw new Error("The server is running old code. Restart it (Ctrl+C, then npm start) and refresh this page.");
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || `Error ${res.status}`);
  return data;
}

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
  if (busy) {
    if (lastOrder) renderOrder(lastOrder); // put a dragged pin back
    addMessage("error", "Wait for the operator's reply, then try again.");
    return;
  }
  setBusy(true);
  let data;
  try {
    data = await postJson("/api/pick", { sessionId, field, lat: latlng.lat, lon: latlng.lng });
  } catch (err) {
    if (lastOrder) renderOrder(lastOrder);
    addMessage("error", err.message);
    return;
  } finally {
    setBusy(false);
  }
  renderOrder(data.order);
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
  if (!Recognition || busy || recognition) return;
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

// ---------- Start / reset ----------
function resetUi() {
  setPickMode(null);
  map.closePopup();
  els.messages.innerHTML = "";
  lastReply = cfg.greeting;
  addMessage("assistant", cfg.greeting);
  renderOrder({ status: "collecting" });
  renderUsage({ inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, calls: 0, costUsd: 0 });
  if (cfg.mapCenter) map.setView(cfg.mapCenter, cfg.mapZoom);
  else map.setView([25, 10], 2);
}

els.newOrder.addEventListener("click", async () => {
  stopListening();
  window.speechSynthesis?.cancel();
  await fetch("/api/reset", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ sessionId }) });
  sessionId = crypto.randomUUID();
  resetUi();
  if (callMode) speak(lastReply, listen);
});

(async () => {
  cfg = await (await fetch("/api/config")).json();
  document.title = `${cfg.company} · AI Operator`;
  $("company").textContent = `${cfg.company} · AI Operator`;
  $("model-line").textContent = `Powered by ${cfg.model}`;
  resetUi();
  els.input.focus();
})();
