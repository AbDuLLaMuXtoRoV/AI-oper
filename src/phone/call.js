// One phone call: listens to the caller, lets the AI operator answer, speaks the reply.
import { EventEmitter } from "node:events";
import { config } from "../config.js";
import { newSession, openingLines, runTurn } from "../operator.js";
import { publicOrder } from "../order.js";
import * as speechService from "./speech.js";

const speech = process.env.PHONE_SPEECH === "mock" ? speechService.mockSpeech : speechService;
const { phone } = config;
const WAIT_PHRASE_AFTER_MS = 2500; // say "one moment" if the AI takes longer than this
const BARGE_IN_CHARS = 3; // caller speech that interrupts the AI's voice

const END_REASONS = {
  order_placed: "order placed",
  not_needed: "customer doesn't need a taxi",
  wrong_number: "wrong number",
  customer_request: "customer asked to end the call",
  other: "ended by the AI",
};

/** Events: "update" (summary) whenever something changes, "ended". */
export class PhoneCall extends EventEmitter {
  constructor({ id, direction, number, note = "" }) {
    super();
    Object.assign(this, { id, direction, number, note });
    this.session = newSession(direction === "in" ? "phone-in" : "phone-out");
    // The driver calls the number the customer is on; ask only if it's hidden.
    if (number === "unknown") this.session.order.phoneRequired = true;
    else this.session.order.contactPhone = number;
    this.status = direction === "in" ? "connecting" : "dialing";
    this.startedAt = new Date().toISOString();
    this.answeredAt = null;
    this.endedAt = null;
    this.endReason = null;
    this.transcript = []; // { who: "ai" | "customer", text, at }
    this.language = phone.languages[0];
    this.conn = null;
    this.recognizer = null;
    this.heard = []; // caller speech the AI hasn't answered yet
    this.responding = false;
    this.silencePrompts = 0;
    this.timers = {};
  }

  summary() {
    const { id, direction, number, note, status, startedAt, answeredAt, endedAt, endReason, transcript } = this;
    return {
      id, direction, number, note, status, startedAt, answeredAt, endedAt, endReason, transcript,
      order: publicOrder(this.session.order),
      usage: this.session.usage,
    };
  }

  #changed() {
    this.emit("update", this.summary());
  }

  setStatus(status) {
    this.status = status;
    this.#changed();
  }

  /** Asterisk connected the call's audio: start listening and play the opening lines. */
  async attach(conn) {
    if (this.status === "ended") return conn.hangup();
    this.conn = conn;
    this.answeredAt = new Date().toISOString();
    this.setStatus("in-progress");
    conn.on("close", () => this.end(this.direction === "in" ? "caller hung up" : "customer hung up"));
    let lastAudio = Date.now();
    conn.on("audio", (frame) => {
      lastAudio = Date.now();
      this.recognizer?.write(frame);
    });
    // Some lines send nothing while the caller is quiet. Speech recognition needs to hear the
    // silence to know a sentence has ended, so fill gaps in the caller's audio with silence.
    const silence = Buffer.alloc(320 * 5); // 100 ms
    this.timers.gapFiller = setInterval(() => {
      if (Date.now() - lastAudio > 150) this.recognizer?.write(silence);
    }, 100);

    try {
      this.recognizer = speech.startRecognizer({
        onPartial: (text) => this.#onPartial(text),
        onFinal: (text, language) => this.hear(text, language),
        onError: (err) => this.#fail(err),
      });
    } catch (err) {
      return this.#fail(err);
    }
    this.timers.limit = setTimeout(() => this.#sayAndHangUp("goodbye", "call time limit reached"), phone.maxCallMinutes * 60_000);

    this.responding = true; // hold caller speech until the opening has been played
    for (const line of openingLines(this.session.channel)) {
      if (this.heard.length) break; // the caller already started talking: skip the rest
      await this.say(line, { cache: true });
    }
    this.responding = false;
    if (this.heard.length) this.#respond();
    else this.#armSilenceTimer();
  }

  /** The caller said something (from speech recognition, or from a test). */
  hear(text, language) {
    if (this.status !== "in-progress" || !text.trim()) return;
    if (language && phone.languages.includes(language)) this.language = language;
    this.#log("customer", text.trim());
    this.heard.push(text.trim());
    this.lastHeardAt = Date.now();
    if (this.conn?.playing) this.conn.stopPlayback(); // the caller spoke: stop talking and answer
    this.silencePrompts = 0;
    this.#clearSilenceTimer();
    if (!this.responding) this.#respond();
  }

  #onPartial(text) {
    // The caller started talking: stop the AI's voice so it doesn't talk over them.
    if (text.length >= BARGE_IN_CHARS && this.conn?.playing) this.conn.stopPlayback();
    this.#armSilenceTimer();
  }

  async #respond() {
    this.responding = true;
    while (this.heard.length && this.status === "in-progress") {
      const text = this.heard.splice(0).join(" ");
      const wait = setTimeout(() => this.say(this.#phrase("wait"), { cache: true, log: false }), WAIT_PHRASE_AFTER_MS);
      let reply;
      try {
        ({ reply } = await runTurn(this.session, text));
      } catch (err) {
        clearTimeout(wait);
        this.responding = false;
        return this.#fail(err);
      } finally {
        clearTimeout(wait);
      }
      this.#changed(); // the order may have changed
      await this.say(reply || this.#phrase("repeat"));
      if (this.session.endCall) {
        this.responding = false;
        return this.hangUp(END_REASONS[this.session.endCall] ?? END_REASONS.other);
      }
    }
    this.responding = false;
    this.#armSilenceTimer();
  }

  /** Speaks text to the caller. Resolves when it has been played (or interrupted). */
  async say(text, { cache = false, log = true } = {}) {
    if (!text || !this.conn || this.conn.closed) return false;
    if (log) this.#log("ai", text);
    // If the caller speaks while this sentence is still being prepared, don't play it.
    const startedAt = Date.now();
    const overtaken = () => (this.lastHeardAt ?? 0) > startedAt;
    try {
      if (cache || !speech.synthesizeStream) {
        const pcm = await speech.synthesize(text, { cache });
        return overtaken() ? false : await this.conn.play(pcm);
      }
      // Play each piece as it arrives; stop fetching if the caller talks over the AI.
      let last = Promise.resolve(true);
      let interrupted = false;
      for await (const piece of speech.synthesizeStream(text)) {
        if (interrupted || overtaken() || this.conn.closed) break;
        last = this.conn.play(piece);
        last.then((finished) => finished || (interrupted = true));
      }
      return await last;
    } catch (err) {
      console.error(`[call ${this.id}] speech synthesis failed: ${err.message}`);
      return false;
    }
  }

  #phrase(key) {
    const phrases = phone.phrases[key];
    return phrases[this.language] ?? Object.values(phrases)[0];
  }

  #log(who, text) {
    this.transcript.push({ who, text, at: new Date().toISOString() });
    this.#changed();
  }

  #armSilenceTimer() {
    this.#clearSilenceTimer();
    if (this.status !== "in-progress") return;
    this.timers.silence = setTimeout(async () => {
      if (this.responding) return; // the AI is busy; it re-arms this when done
      this.silencePrompts += 1;
      if (this.silencePrompts > 2) return this.#sayAndHangUp("goodbye", "no answer from the customer");
      await this.say(this.#phrase("stillThere"), { cache: true });
      this.#armSilenceTimer();
    }, phone.silenceSeconds * 1000);
  }

  #clearSilenceTimer() {
    clearTimeout(this.timers.silence);
  }

  async #sayAndHangUp(phraseKey, reason) {
    if (this.status !== "in-progress") return;
    await this.say(this.#phrase(phraseKey), { cache: true });
    this.hangUp(reason);
  }

  async #fail(err) {
    console.error(`[call ${this.id}] ${err.message}`);
    if (this.status !== "in-progress") return this.end(`error: ${err.message}`);
    this.endReason = `error: ${err.message}`;
    await this.say(this.#phrase("error"), { cache: true });
    this.hangUp(this.endReason);
  }

  hangUp(reason) {
    this.endReason ??= reason;
    if (this.conn && !this.conn.closed) this.conn.hangup(); // fires "close", which calls end()
    else this.end(reason);
  }

  end(reason) {
    if (this.status === "ended") return;
    this.endReason ??= reason;
    this.status = "ended";
    this.endedAt = new Date().toISOString();
    for (const timer of Object.values(this.timers)) clearTimeout(timer);
    this.recognizer?.close();
    this.recognizer = null;
    if (this.conn && !this.conn.closed) this.conn.hangup();
    this.#changed();
    this.emit("ended");
  }
}
