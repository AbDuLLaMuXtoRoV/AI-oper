import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const taxi = JSON.parse(readFileSync(new URL("../taxi.config.json", import.meta.url), "utf8"));
const env = process.env;

export const config = {
  ...taxi,
  carTypeIds: Object.keys(taxi.carTypes),
  model: env.OPERATOR_MODEL || "claude-opus-5-5",
  phoneModel: env.PHONE_MODEL || env.OPERATOR_MODEL || "claude-opus-5-5",
  effort: env.OPERATOR_EFFORT || "low",
  port: Number(env.PORT || 3000),
  nominatimEmail: env.NOMINATIM_EMAIL || "",
  locale: taxi.locale || "en-US",
  maps: {
    nominatimUrl: env.NOMINATIM_URL || "https://nominatim.openstreetmap.org",
    osrmUrl: env.OSRM_URL || "https://router.project-osrm.org",
  },
  // Confirmed orders go to this Telegram chat (see README, "Orders to Telegram").
  telegram: {
    token: env.TELEGRAM_BOT_TOKEN || "",
    chatId: env.TELEGRAM_CHAT_ID || "",
    apiBase: env.TELEGRAM_API_BASE || "https://api.telegram.org",
  },
  ordersLog: env.ORDERS_LOG || fileURLToPath(new URL("../data/orders.jsonl", import.meta.url)),
  // Phone line (see deploy/PHONE-SETUP.md). Off unless PHONE_ENABLED=true.
  telephony: {
    enabled: env.PHONE_ENABLED === "true",
    audioSocketHost: env.AUDIOSOCKET_HOST || "127.0.0.1",
    audioSocketPort: Number(env.AUDIOSOCKET_PORT || 9092),
    ami: {
      host: env.AMI_HOST || "127.0.0.1",
      port: Number(env.AMI_PORT || 5038),
      username: env.AMI_USERNAME || "taxi-ai",
      secret: env.AMI_SECRET || "",
    },
    trunk: env.SIP_TRUNK_NAME || "uztelecom",
    callerId: env.SIP_NUMBER || "",
    dialPrefix: env.SIP_DIAL_PREFIX ?? "998",
    speechProvider: (env.SPEECH_PROVIDER || "azure").toLowerCase(),
    elevenlabs: {
      key: env.ELEVENLABS_API_KEY || "",
      voiceId: env.ELEVENLABS_VOICE_ID || "JBFqnCBsd6RMkjVDRZzb", // a built-in voice every account has
      ttsModel: env.ELEVENLABS_TTS_MODEL || "eleven_v4_turbo", // fast, speaks Uzbek and Russian
      sttModel: env.ELEVENLABS_STT_MODEL || "scribe_v2_realtime",
    },
    azureKey: env.AZURE_SPEECH_KEY || "",
    azureRegion: env.AZURE_SPEECH_REGION || "",
  },
};

// USD per million tokens. Cache writes (5-minute TTL) bill at 1.25x input.
export const MODEL_PRICES = {
  "claude-opus-5-5": { input: 4.0, output: 20.0, cacheRead: 0.2 },
  "claude-sonnet-5-5": { input: 2.0, output: 10.0, cacheRead: 0.2 },
  "claude-haiku-5-5": { input: 0.1, output: 0.5, cacheRead: 0.01 },
};
