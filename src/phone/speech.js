// Picks the speech service for phone calls: SPEECH_PROVIDER in .env is "azure" or "elevenlabs".
import { config } from "../config.js";
import * as azure from "./azure.js";
import * as elevenlabs from "./elevenlabs.js";

const providers = { azure, elevenlabs };
export const speechProviderName = providers[config.telephony.speechProvider] ? config.telephony.speechProvider : "azure";
export const { speechReady, startRecognizer, synthesize } = providers[speechProviderName];
// Only some services can stream the voice; without it the whole sentence is made first.
export const synthesizeStream = providers[speechProviderName].synthesizeStream;

/** Stand-in for tests (PHONE_SPEECH=mock): silence instead of voice, no recognition. */
export const mockSpeech = {
  speechReady: () => true,
  startRecognizer: () => ({ write() {}, close() {} }),
  synthesize: async (text) => Buffer.alloc(Math.min(text.length, 60) * 160), // ~10 ms per character
};
