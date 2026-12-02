import Anthropic from "@anthropic-ai/sdk";
import express from "express";
import { fileURLToPath } from "node:url";
import { config } from "./src/config.js";
import { reverseGeocode } from "./src/geo.js";
import { CHANNELS, newSession, openingLines, runTurn } from "./src/operator.js";
import { publicOrder, updateOrder } from "./src/order.js";
import { callEvents, hangUpCall, listCalls, phoneStatus, placeCall, registerInbound, startTelephony } from "./src/phone/manager.js";

const app = express();
app.use(express.json());
app.use(express.static(fileURLToPath(new URL("./public", import.meta.url))));

// In-memory sessions: fine for a prototype, use Redis or a database in production.
const sessions = new Map();
function getSession(id) {
  if (typeof id !== "string" || id.length < 8 || id.length > 64) return null;
  if (!sessions.has(id)) sessions.set(id, newSession());
  return sessions.get(id);
}

function sessionView(session) {
  return { order: publicOrder(session.order), usage: session.usage, model: session.model };
}

app.get("/api/config", (_req, res) => {
  res.json({
    company: config.company,
    greeting: config.greeting,
    currency: config.currency,
    mapCenter: config.mapCenter,
    mapZoom: config.mapZoom,
    carTypes: config.carTypes,
    model: config.model,
  });
});

// Starts a conversation. channel "phone-in" / "phone-out" tests the phone version of the
// AI in the browser (typed or spoken through the browser), without a phone line.
app.post("/api/session", (req, res) => {
  const id = req.body?.sessionId;
  const channel = req.body?.channel ?? "chat";
  if (typeof id !== "string" || id.length < 8 || id.length > 64 || !CHANNELS.includes(channel)) {
    return res.status(400).json({ error: "sessionId and a valid channel are required" });
  }
  sessions.set(id, newSession(channel));
  res.json({ opening: openingLines(channel), model: sessions.get(id).model });
});

app.post("/api/chat", async (req, res) => {
  const session = getSession(req.body?.sessionId);
  const message = String(req.body?.message ?? "").trim().slice(0, 2000);
  if (!session || !message) return res.status(400).json({ error: "sessionId and message are required" });
  if (session.busy) return res.status(409).json({ error: "Still answering the previous message" });

  session.busy = true;
  try {
    const { reply } = await runTurn(session, message);
    res.json({ reply: reply || "…", callEnded: session.endCall, ...sessionView(session) });
  } catch (err) {
    console.error(err);
    if (err instanceof Anthropic.AuthenticationError) {
      res.status(401).json({ error: "Claude API key is missing or invalid. Set ANTHROPIC_API_KEY in .env and restart." });
    } else if (err instanceof Anthropic.RateLimitError) {
      res.status(429).json({ error: "Claude API rate limit reached. Wait a moment and try again." });
    } else if (err instanceof Anthropic.APIError) {
      res.status(502).json({ error: `Claude API error ${err.status ?? ""}: ${err.message}` });
    } else {
      const hint = process.env.ANTHROPIC_API_KEY ? "" : " (Is ANTHROPIC_API_KEY set in .env?)";
      res.status(500).json({ error: err.message + hint });
    }
  } finally {
    session.busy = false;
  }
});

// Address preview for a spot tapped on the map.
app.post("/api/reverse", async (req, res) => {
  const lat = Number(req.body?.lat);
  const lon = Number(req.body?.lon);
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return res.status(400).json({ error: "lat and lon are required" });
  try {
    res.json({ label: (await reverseGeocode(lat, lon)).label });
  } catch (err) {
    res.status(502).json({ error: `Couldn't look up that spot: ${err.message}` });
  }
});

// Pickup or destination set on the map (tap, dragged pin or GPS). The exact spot is
// saved on the order; the browser then tells the AI the address in a chat message.
app.post("/api/pick", async (req, res) => {
  const session = getSession(req.body?.sessionId);
  const field = req.body?.field;
  const lat = Number(req.body?.lat);
  const lon = Number(req.body?.lon);
  if (!session || !["pickup", "destination"].includes(field) || !Number.isFinite(lat) || !Number.isFinite(lon)) {
    return res.status(400).json({ error: "sessionId, field, lat and lon are required" });
  }
  if (session.busy) return res.status(409).json({ error: "Wait for the operator's reply, then try again." });

  session.busy = true;
  try {
    const place = await reverseGeocode(lat, lon);
    session.pins[field] = place;
    await updateOrder(session.order, { [field]: place.label }, session.pins);
    res.json({ label: place.label, order: publicOrder(session.order) });
  } catch (err) {
    res.status(502).json({ error: `Couldn't set that spot: ${err.message}` });
  } finally {
    session.busy = false;
  }
});

app.post("/api/reset", (req, res) => {
  const id = req.body?.sessionId;
  if (typeof id === "string") sessions.delete(id);
  res.json({ ok: true });
});

// ---------- Phone calls (work only on the computer connected to the phone line) ----------
function phoneRoute(handler) {
  return async (req, res) => {
    try {
      res.json(await handler(req));
    } catch (err) {
      res.status(err.status || 500).json({ error: err.message });
    }
  };
}

app.get("/api/phone/status", phoneRoute(() => phoneStatus()));
app.get("/api/calls", phoneRoute(() => listCalls()));
app.post("/api/calls", phoneRoute((req) => placeCall(req.body?.number, String(req.body?.note ?? "").slice(0, 300))));
app.post("/api/calls/:id/hangup", phoneRoute((req) => hangUpCall(req.params.id)));

// Live call updates (status, transcript, order) for the Phone calls screen.
app.get("/api/calls/events", (req, res) => {
  res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache", Connection: "keep-alive" });
  const send = (summary) => res.write(`data: ${JSON.stringify(summary)}\n\n`);
  const ping = setInterval(() => res.write(": ping\n\n"), 25000);
  callEvents.on("update", send);
  req.on("close", () => {
    clearInterval(ping);
    callEvents.off("update", send);
  });
});

// Asterisk's dialplan calls this when someone dials the taxi number and gets back a call id.
// Only Asterisk on this same computer may use it.
app.get("/api/calls/inbound", (req, res) => {
  const ip = req.socket.remoteAddress;
  if (!["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(ip)) return res.status(403).end();
  res.type("text/plain").send(registerInbound(req.query.from));
});

startTelephony();

app.listen(config.port, () => {
  console.log(`AI taxi operator running at http://localhost:${config.port}  (model: ${config.model}, effort: ${config.effort})`);
  if (!process.env.ANTHROPIC_API_KEY && !process.env.ANTHROPIC_AUTH_TOKEN) {
    console.warn("Warning: ANTHROPIC_API_KEY is not set. Copy .env.example to .env and add your key.");
  }
});
