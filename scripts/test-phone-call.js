// Tests the phone line software without a phone line: this script pretends to be Asterisk
// (AMI + AudioSocket) and the customer. Speech is replaced by text; the AI is real, so
// ANTHROPIC_API_KEY must be set (one test call costs a few cents).
//   npm run test:phone
import { readFileSync } from "node:fs";
import http from "node:http";
import net from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.PHONE_ENABLED = "true";
process.env.PHONE_SPEECH = "mock";
process.env.AMI_PORT = "15038";
process.env.AMI_SECRET = "test-secret";
process.env.AUDIOSOCKET_PORT = "19092";
// Orders go to a fake Telegram and a temporary log, never to your real group.
process.env.TELEGRAM_BOT_TOKEN = "test-token";
process.env.TELEGRAM_CHAT_ID = "-100123";
process.env.TELEGRAM_API_BASE = "http://127.0.0.1:15081";
process.env.ORDERS_LOG = join(tmpdir(), `taxi-test-orders-${Date.now()}.jsonl`);

const telegramMessages = [];
http
  .createServer((req, res) => {
    let body = "";
    req.on("data", (d) => (body += d));
    req.on("end", () => {
      if (req.url === "/bottest-token/sendMessage") telegramMessages.push(JSON.parse(body));
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({ ok: true, result: {} }));
    });
  })
  .listen(15081, "127.0.0.1");

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const parse = (raw) => Object.fromEntries(raw.split("\r\n").map((l) => [l.slice(0, l.indexOf(":")), l.slice(l.indexOf(":") + 1).trim()]));
const send = (sock, fields) => sock.write(`${Object.entries(fields).map(([k, v]) => `${k}: ${v}`).join("\r\n")}\r\n\r\n`);

// ---- Fake Asterisk: answers calls by connecting their audio to the app ----
function connectAudio(callId) {
  const sock = net.connect(Number(process.env.AUDIOSOCKET_PORT), "127.0.0.1");
  const audio = { bytes: 0, hungUp: false };
  sock.on("connect", () => {
    const id = Buffer.from(callId.replace(/-/g, ""), "hex");
    sock.write(Buffer.concat([Buffer.from([0x01, 0x00, 0x10]), id]));
    // Like Asterisk, keep sending the caller's audio (silence here) every 20 ms.
    audio.timer = setInterval(() => sock.write(Buffer.concat([Buffer.from([0x10, 0x01, 0x40]), Buffer.alloc(320)])), 20);
  });
  sock.on("data", (d) => {
    for (let i = 0; i < d.length; ) {
      const kind = d[i];
      const len = d.readUInt16BE(i + 1);
      if (kind === 0x10) audio.bytes += len;
      if (kind === 0x00) audio.hungUp = true;
      i += 3 + len;
    }
  });
  sock.on("close", () => {
    clearInterval(audio.timer);
    audio.hungUp = true;
  });
  sock.on("error", () => {}); // the app may hang up first
  audio.hangUp = () => {
    clearInterval(audio.timer);
    sock.end();
  };
  return audio;
}

const originates = [];
const amiServer = net.createServer((sock) => {
  sock.write("Asterisk Call Manager/9.0.0\r\n");
  let buf = "";
  sock.on("data", (d) => {
    buf += d;
    let end;
    while ((end = buf.indexOf("\r\n\r\n")) !== -1) {
      const msg = parse(buf.slice(0, end));
      buf = buf.slice(end + 4);
      if (msg.Action === "Login") {
        const ok = msg.Secret === process.env.AMI_SECRET;
        send(sock, { Response: ok ? "Success" : "Error", ActionID: msg.ActionID, Message: ok ? "Authentication accepted" : "Authentication failed" });
      } else if (msg.Action === "Originate") {
        send(sock, { Response: "Success", ActionID: msg.ActionID, Message: "Originate successfully queued" });
        originates.push(msg);
        if (msg.Channel.includes("000@")) {
          setTimeout(() => send(sock, { Event: "OriginateResponse", ActionID: msg.ActionID, Response: "Failure", Reason: "5" }), 200);
        }
      }
    }
  });
});
amiServer.listen(Number(process.env.AMI_PORT), "127.0.0.1");

// ---- Start the app's phone side ----
const phone = await import("../src/phone/manager.js");
phone.startTelephony();
for (let i = 0; i < 50 && !phone.phoneStatus().asterisk; i++) await sleep(100);
const check = (label, ok, detail = "") => console.log(`${ok ? "PASS" : "FAIL"}  ${label}${detail ? `  (${detail})` : ""}`);
check("logs in to Asterisk", phone.phoneStatus().asterisk);

// 1. Busy number
const busy = await phone.placeCall("+998 90 111 1000");
await sleep(500);
const busyCall = phone.findCall(busy.id);
check("busy number ends the call", busyCall.status === "ended" && busyCall.endReason === "busy", busyCall.endReason);
check("dials through the Uztelecom trunk", originates[0]?.Channel === "PJSIP/998901111000@uztelecom", originates[0]?.Channel);

// Self-test: calls the fake customer inside Asterisk instead of the Uztelecom line
const self = await phone.placeCall("selftest");
check("selftest calls the fake customer inside Asterisk", originates.at(-1)?.Channel === "Local/selftest@ai-selftest", originates.at(-1)?.Channel);
phone.findCall(self.id).end("test finished");

// 2. Incoming call: greeting is played, then the caller hangs up
const inboundId = phone.registerInbound("998651234567");
const inAudio = connectAudio(inboundId);
await sleep(1500);
check("incoming call plays the greeting", inAudio.bytes > 8000, `${inAudio.bytes} bytes of audio`);
inAudio.hangUp();
await sleep(300);
check("caller hanging up ends the call", phone.findCall(inboundId).status === "ended", phone.findCall(inboundId).endReason);

// 3. Outgoing call with a real AI conversation
if (!process.env.ANTHROPIC_API_KEY) {
  console.log("SKIP  AI conversation (set ANTHROPIC_API_KEY to run it)");
  process.exit(0);
}
const out = await phone.placeCall("90 123 45 67", "test call");
const call = phone.findCall(out.id);
const outAudio = connectAudio(out.id);
// TEST_LANG=ru runs the same order in Russian.
const russian = process.env.TEST_LANG === "ru";
const customer = russian
  ? ["Здравствуйте. Я возле Ляби-Хауза.", "Мне нужно в международный аэропорт Бухары.", "Нас двое, эконом.", "Да, согласен, оформляйте."]
  : [
      "Assalomu alaykum. Men Labi hovuz yonidaman.",
      "Buxoro xalqaro aeroportiga borishim kerak.",
      "Ikki kishimiz, ekonom bo'lsin.",
      "Ha, roziman, buyurtma bering.",
    ];
const waits = [];
const waitForAi = async () => {
  for (let i = 0; i < 600; i++) {
    await sleep(100);
    if (call.status === "ended" || (!call.responding && call.conn && !call.conn.playing && call.transcript.at(-1)?.who === "ai")) return;
  }
};
await waitForAi(); // opening lines
for (const line of customer) {
  if (call.status === "ended") break;
  const said = Date.now();
  const before = call.transcript.length;
  call.hear(line, russian ? "ru-RU" : "uz-UZ");
  for (let i = 0; i < 600 && !call.transcript.slice(before + 1).some((t) => t.who === "ai") && call.status !== "ended"; i++) await sleep(50);
  waits.push((Date.now() - said) / 1000);
  await waitForAi();
}
for (let i = 0; i < 50 && call.status !== "ended"; i++) await sleep(100);

console.log("\n--- transcript ---");
for (const t of call.transcript) console.log(`${t.who === "ai" ? "AI      " : "CUSTOMER"}: ${t.text}`);
console.log("------------------");
const order = call.session.order;
check("order confirmed", order.status === "confirmed", `${order.pickup?.label} -> ${order.destination?.label}, ${order.passengers} pax, ${order.carType}, ${order.quote?.fareText}`);
const sent = telegramMessages[0]?.text ?? "";
check(
  "order sent to the Telegram group",
  sent.includes(order.orderId) && sent.includes("+998901234567") && telegramMessages[0].chat_id === "-100123",
  sent.split("\n").slice(0, 2).join(" | "),
);
check("order saved to the order log", readFileSync(process.env.ORDERS_LOG, "utf8").includes(order.orderId));
check("price is in so'm", /soʻm/.test(order.quote?.fareText ?? ""), order.quote?.fareText);
check("AI hung up after the goodbye", call.status === "ended" && outAudio.hungUp, call.endReason);
check("AI audio was played to the customer", outAudio.bytes > 50000, `${outAudio.bytes} bytes`);
console.log(`Customer waited for each answer: ${waits.map((w) => `${w.toFixed(1)}s`).join(", ")} (AI thinking time; real calls add ~0.5 s for speech)`);
console.log(`AI cost of this call: $${call.session.usage.costUsd.toFixed(4)} (${call.session.usage.calls} model calls, model ${call.session.model})`);
process.exit(0);
