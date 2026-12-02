// Keeps track of phone calls: starts outgoing calls through Asterisk, registers incoming
// ones, and hands each call's audio (from AudioSocket) to its PhoneCall.
import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { config } from "../config.js";
import { AmiClient } from "./ami.js";
import { startAudioSocketServer } from "./audiosocket.js";
import { PhoneCall } from "./call.js";
import { speechProviderName, speechReady } from "./speech.js";

const { telephony } = config;
const MAX_KEPT_CALLS = 200;
const calls = new Map(); // id -> PhoneCall, oldest first
export const callEvents = new EventEmitter(); // "update" with a call summary, for live views
callEvents.setMaxListeners(100);
let ami = null;

// OriginateResponse "Reason" codes from Asterisk.
const DIAL_FAILURES = { 0: "call failed", 1: "customer hung up", 3: "no answer", 5: "busy", 8: "number unavailable" };

export class PhoneError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const speechOk = () => process.env.PHONE_SPEECH === "mock" || speechReady();

export function phoneStatus() {
  return {
    enabled: telephony.enabled,
    asterisk: Boolean(ami?.connected),
    asteriskProblem: ami?.lastError ?? null,
    speech: speechOk(),
    callerId: telephony.callerId,
    activeCalls: [...calls.values()].filter((c) => c.status !== "ended").length,
  };
}

/** Uzbek numbers: returns the 9 national digits (e.g. "901234567"), or null. */
export function nationalNumber(input) {
  const digits = String(input ?? "").replace(/\D/g, "");
  const national = digits.length === 12 && digits.startsWith("998") ? digits.slice(3) : digits;
  return /^\d{9}$/.test(national) ? national : null;
}

function track(call) {
  calls.set(call.id, call);
  call.on("update", (summary) => callEvents.emit("update", summary));
  for (const [id, old] of calls) {
    if (calls.size <= MAX_KEPT_CALLS) break;
    if (old.status === "ended") calls.delete(id);
  }
  callEvents.emit("update", call.summary());
  return call;
}

export function startTelephony() {
  if (!telephony.enabled) return;
  startAudioSocketServer(telephony.audioSocketPort, telephony.audioSocketHost, (conn) => {
    // Asterisk sends the call id first; anything else isn't one of our calls.
    const timeout = setTimeout(() => conn.hangup(), 3000);
    conn.once("uuid", (id) => {
      clearTimeout(timeout);
      const call = calls.get(id);
      if (!call) {
        console.warn(`[phone] audio for unknown call ${id}, hanging up`);
        return conn.hangup();
      }
      call.attach(conn);
    });
  });
  console.log(`[phone] waiting for call audio from Asterisk on ${telephony.audioSocketHost}:${telephony.audioSocketPort}`);

  ami = new AmiClient(telephony.ami);
  ami.on("event", (event) => {
    if (event.Event !== "OriginateResponse" || event.Response === "Success") return;
    calls.get(event.ActionID)?.end(DIAL_FAILURES[event.Reason] ?? `call failed (reason ${event.Reason})`);
  });
  ami.connect();
  if (!speechOk()) console.warn(`[phone] the ${speechProviderName} speech key isn't set in .env; calls can't start until it is`);
}

/** Calls a customer; the AI starts talking when they answer. */
export async function placeCall(number, note = "") {
  if (!telephony.enabled) {
    throw new PhoneError(503, "The phone line is off on this computer. It works only on the computer connected to the Uztelecom line, with PHONE_ENABLED=true in .env.");
  }
  if (!ami?.connected) throw new PhoneError(503, `Not connected to Asterisk: ${ami?.lastError ?? "still connecting"}.`);
  if (!speechOk()) throw new PhoneError(503, `Speech isn't set up: add the key for ${speechProviderName} to .env (ELEVENLABS_API_KEY, or AZURE_SPEECH_KEY and AZURE_SPEECH_REGION) and restart.`);

  // "selftest" calls a fake customer inside Asterisk, to test without the Uztelecom line.
  const selfTest = String(number ?? "").trim().toLowerCase() === "selftest";
  const national = selfTest ? null : nationalNumber(number);
  if (!selfTest && !national) throw new PhoneError(400, "Enter an Uzbek phone number, e.g. 90 123 45 67 or +998 90 123 45 67.");

  const call = track(new PhoneCall({ id: randomUUID(), direction: "out", number: selfTest ? "selftest" : `+998${national}`, note }));
  try {
    await ami.action({
      Action: "Originate",
      ActionID: call.id, // Asterisk repeats it in the OriginateResponse event
      Channel: selfTest ? "Local/selftest@ai-selftest" : `PJSIP/${telephony.dialPrefix}${national}@${telephony.trunk}`,
      Context: "ai-outbound",
      Exten: "s",
      Priority: 1,
      CallerID: telephony.callerId,
      Timeout: 30000,
      Variable: `AI_CALL_ID=${call.id}`,
      Async: "true",
    });
    if (call.status === "dialing") call.setStatus("ringing");
  } catch (err) {
    call.end(`couldn't start the call: ${err.message}`);
    throw new PhoneError(502, `Asterisk didn't start the call: ${err.message}`);
  }
  return call.summary();
}

/** Asterisk asks for a call id when someone dials the taxi number. */
export function registerInbound(callerNumber) {
  const national = nationalNumber(callerNumber);
  const number = national ? `+998${national}` : String(callerNumber || "unknown");
  return track(new PhoneCall({ id: randomUUID(), direction: "in", number })).id;
}

/** The live call object (used by scripts/test-phone-call.js). */
export function findCall(id) {
  return calls.get(id);
}

export function listCalls() {
  return [...calls.values()].reverse().map((c) => c.summary());
}

export function hangUpCall(id) {
  const call = calls.get(id);
  if (!call) throw new PhoneError(404, "No such call.");
  call.hangUp("hung up by dispatcher");
  return call.summary();
}
