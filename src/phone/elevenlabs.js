// Speech for phone calls using ElevenLabs: live recognition of the caller (Scribe realtime,
// language detected automatically) and the AI's voice (Eleven v4 Turbo), both as 8 kHz audio.
import { config } from "../config.js";
import { languageOf } from "./voice-language.js";

const API = "https://api.elevenlabs.io";
const { elevenlabs } = config.telephony;
const CHUNK_BYTES = 1600; // send the caller's audio in 100 ms pieces

export const speechReady = () => Boolean(elevenlabs.key);

async function api(path, options = {}) {
  const res = await fetch(`${API}${path}`, {
    ...options,
    headers: { "xi-api-key": elevenlabs.key, ...(options.body && { "Content-Type": "application/json" }), ...options.headers },
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) {
    const detail = await res.text().catch(() => "");
    throw new Error(`ElevenLabs ${res.status}: ${detail.slice(0, 200)}`);
  }
  return res;
}

/** Same interface as the Azure version: write() 8 kHz PCM, get partial and final text back. */
export function startRecognizer({ onPartial, onFinal, onError }) {
  let socket = null;
  let closed = false;
  let pending = Buffer.alloc(0);
  let lastCommitted = { text: "", timer: null };

  (async () => {
    // A single-use token lets us use the standard WebSocket without custom headers.
    const { token } = await (await api("/v1/single-use-token/realtime_scribe", { method: "POST" })).json();
    const params = new URLSearchParams({
      model_id: elevenlabs.sttModel,
      token,
      audio_format: "pcm_8000",
      commit_strategy: "vad", // ElevenLabs decides when the caller has finished a sentence
      vad_silence_threshold_secs: "0.7",
      include_timestamps: "true",
      include_language_detection: "true",
    });
    socket = new WebSocket(`wss://api.elevenlabs.io/v1/speech-to-text/realtime?${params}`);
    socket.onmessage = (event) => {
      const msg = JSON.parse(event.data);
      if (process.env.DEBUG_SPEECH) console.log("[speech]", msg.message_type, msg.text ?? msg.error ?? "");
      if (msg.message_type === "partial_transcript" && msg.text) onPartial(msg.text);
      else if (msg.message_type === "committed_transcript_with_timestamps") {
        clearTimeout(lastCommitted.timer);
        if (msg.text?.trim()) onFinal(msg.text, toLocale(msg.language_code));
      } else if (msg.message_type === "committed_transcript" && msg.text?.trim()) {
        // Normally followed by the version with the language; use this one if that doesn't come.
        clearTimeout(lastCommitted.timer);
        lastCommitted = { text: msg.text, timer: setTimeout(() => onFinal(msg.text), 400) };
      } else if (msg.error && msg.message_type !== "insufficient_audio_activity") {
        onError(new Error(`ElevenLabs speech recognition: ${msg.message_type} ${msg.error}`));
      }
    };
    socket.onerror = () => !closed && onError(new Error("ElevenLabs speech recognition connection failed"));
  })().catch((err) => onError(err));

  return {
    write(pcm) {
      if (closed) return;
      pending = Buffer.concat([pending, pcm]);
      if (pending.length < CHUNK_BYTES || socket?.readyState !== WebSocket.OPEN) return;
      socket.send(JSON.stringify({ message_type: "input_audio_chunk", audio_base_64: pending.toString("base64"), commit: false, sample_rate: 8000 }));
      pending = Buffer.alloc(0);
    },
    close() {
      closed = true;
      clearTimeout(lastCommitted.timer);
      socket?.close();
    },
  };
}

function toLocale(code) {
  if (!code) return undefined;
  if (code.startsWith("ru")) return "ru-RU";
  if (code.startsWith("uz")) return "uz-UZ";
  return undefined;
}

const phraseCache = new Map();
const speechRequest = (text) => ({
  method: "POST",
  body: JSON.stringify({ text, model_id: elevenlabs.ttsModel, language_code: languageOf(text).slice(0, 2) }),
});

/** Turns text into 8 kHz 16-bit PCM, spoken in the reply's language. */
export async function synthesize(text, { cache = false } = {}) {
  const key = `${elevenlabs.voiceId}|${text}`;
  if (cache && phraseCache.has(key)) return phraseCache.get(key);
  const res = await api(`/v1/text-to-speech/${elevenlabs.voiceId}?output_format=pcm_8000`, speechRequest(text));
  const pcm = Buffer.from(await res.arrayBuffer());
  if (cache) phraseCache.set(key, pcm);
  return pcm;
}

/** Same audio, delivered in pieces as ElevenLabs makes it, so playback can start right away. */
export async function* synthesizeStream(text) {
  const res = await api(`/v1/text-to-speech/${elevenlabs.voiceId}/stream?output_format=pcm_8000`, speechRequest(text));
  let carry = Buffer.alloc(0); // samples are 2 bytes; never split one across pieces
  for await (const chunk of res.body) {
    const data = Buffer.concat([carry, Buffer.from(chunk)]);
    const even = data.length - (data.length % 2);
    carry = data.subarray(even);
    if (even) yield data.subarray(0, even);
  }
}
