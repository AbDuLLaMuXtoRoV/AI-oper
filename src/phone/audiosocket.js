// AudioSocket: Asterisk streams each call's audio to us over TCP and plays what we send back.
// Wire format (Asterisk docs, AudioSocket channel driver): 1-byte type, 2-byte big-endian
// payload length, then the payload. Type 0x10 audio is 16-bit little-endian PCM, 8 kHz mono.
import { EventEmitter } from "node:events";
import net from "node:net";

const KIND = { HANGUP: 0x00, UUID: 0x01, DTMF: 0x03, AUDIO: 0x10, ERROR: 0xff };
const FRAME_MS = 20;
const FRAME_BYTES = (8000 * 2 * FRAME_MS) / 1000; // 320 bytes = 20 ms of 8 kHz 16-bit audio
const LEAD_FRAMES = 3; // keep ~60 ms queued in Asterisk so playback doesn't stutter
const SILENCE = Buffer.alloc(FRAME_BYTES);

export function encodeMessage(kind, payload = Buffer.alloc(0)) {
  const header = Buffer.alloc(3);
  header[0] = kind;
  header.writeUInt16BE(payload.length, 1);
  return Buffer.concat([header, payload]);
}

function uuidFromBytes(bytes) {
  const h = bytes.toString("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

/** One call's audio. Events: "uuid" (call id), "audio" (20 ms PCM frame), "dtmf", "close". */
export class AudioSocketConnection extends EventEmitter {
  #socket;
  #queue = []; // { pcm, offset, resolve } waiting to be played
  #timer = null;
  closed = false;

  constructor(socket) {
    super();
    this.#socket = socket;
    let pending = Buffer.alloc(0);
    socket.on("data", (chunk) => {
      pending = pending.length ? Buffer.concat([pending, chunk]) : chunk;
      while (pending.length >= 3) {
        const length = pending.readUInt16BE(1);
        if (pending.length < 3 + length) break;
        this.#handle(pending[0], pending.subarray(3, 3 + length));
        pending = pending.subarray(3 + length);
      }
    });
    socket.on("close", () => this.#close());
    socket.on("error", () => this.#close());
    // Asterisk hangs up after 2 s without audio from us, so the clock runs for the whole
    // call and sends silence whenever the AI isn't speaking.
    this.#startClock();
  }

  #handle(kind, payload) {
    if (kind === KIND.UUID) this.emit("uuid", uuidFromBytes(payload));
    else if (kind === KIND.AUDIO) this.emit("audio", payload);
    else if (kind === KIND.DTMF) this.emit("dtmf", payload.toString("ascii"));
    else if (kind === KIND.HANGUP) this.#close();
  }

  /** Plays PCM to the caller at real-time speed. Resolves true when finished, false if interrupted. */
  play(pcm) {
    return new Promise((resolve) => {
      if (this.closed || !pcm.length) return resolve(!this.closed);
      this.#queue.push({ pcm, offset: 0, resolve });
    });
  }

  /** Stops everything queued, e.g. when the caller starts talking over the AI. */
  stopPlayback() {
    for (const item of this.#queue.splice(0)) item.resolve(false);
  }

  get playing() {
    return this.#queue.length > 0;
  }

  hangup() {
    if (this.closed) return;
    this.#socket.write(encodeMessage(KIND.HANGUP));
    this.#socket.end();
    this.#close();
  }

  #startClock() {
    const start = Date.now();
    let sent = 0;
    this.#timer = setInterval(() => {
      const due = Math.floor((Date.now() - start) / FRAME_MS) + LEAD_FRAMES;
      while (sent < due) {
        const item = this.#queue[0];
        let frame = SILENCE;
        if (item) {
          frame = item.pcm.subarray(item.offset, item.offset + FRAME_BYTES);
          if (frame.length < FRAME_BYTES) frame = Buffer.concat([frame, Buffer.alloc(FRAME_BYTES - frame.length)]);
          item.offset += FRAME_BYTES;
          if (item.offset >= item.pcm.length) {
            this.#queue.shift();
            item.resolve(true);
          }
        }
        this.#socket.write(encodeMessage(KIND.AUDIO, frame));
        sent++;
      }
    }, 10);
  }

  #close() {
    if (this.closed) return;
    this.closed = true;
    clearInterval(this.#timer);
    this.#timer = null;
    this.stopPlayback();
    this.emit("close");
  }
}

export function startAudioSocketServer(port, host, onConnection) {
  const server = net.createServer((socket) => {
    socket.setNoDelay(true);
    onConnection(new AudioSocketConnection(socket));
  });
  server.listen(port, host);
  return server;
}
