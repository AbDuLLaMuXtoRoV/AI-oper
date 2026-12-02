// Speech for phone calls, using Azure AI Speech: live recognition of the caller (Uzbek and
// Russian, detected automatically) and the AI's voice, both in 8 kHz phone-line audio.
import sdk from "microsoft-cognitiveservices-speech-sdk";
import { config } from "../config.js";
import { languageOf } from "./voice-language.js";

const { telephony, phone } = config;

export const speechReady = () => Boolean(telephony.azureKey && telephony.azureRegion);

/**
 * Starts recognizing a caller. Feed it 8 kHz PCM with write(); it reports partial text
 * while the caller speaks and the final text (with its language) after a short pause.
 */
export function startRecognizer({ onPartial, onFinal, onError }) {
  // Continuous language detection lets the caller switch between Uzbek and Russian mid-call.
  const endpoint = new URL(`wss://${telephony.azureRegion}.stt.speech.microsoft.com/speech/universal/v2`);
  const speechConfig = sdk.SpeechConfig.fromEndpoint(endpoint, telephony.azureKey);
  speechConfig.setProperty(sdk.PropertyId.SpeechServiceConnection_LanguageIdMode, "Continuous");
  speechConfig.setProperty(sdk.PropertyId.Speech_SegmentationSilenceTimeoutMs, "700");

  const stream = sdk.AudioInputStream.createPushStream(sdk.AudioStreamFormat.getWaveFormatPCM(8000, 16, 1));
  const recognizer = sdk.SpeechRecognizer.FromConfig(
    speechConfig,
    sdk.AutoDetectSourceLanguageConfig.fromLanguages(phone.languages),
    sdk.AudioConfig.fromStreamInput(stream),
  );
  recognizer.recognizing = (_s, e) => {
    if (e.result.text) onPartial(e.result.text);
  };
  recognizer.recognized = (_s, e) => {
    if (e.result.reason !== sdk.ResultReason.RecognizedSpeech || !e.result.text) return;
    onFinal(e.result.text, sdk.AutoDetectSourceLanguageResult.fromResult(e.result).language);
  };
  recognizer.canceled = (_s, e) => {
    if (e.reason === sdk.CancellationReason.Error) onError(new Error(`Speech recognition stopped: ${e.errorDetails}`));
  };
  recognizer.startContinuousRecognitionAsync(undefined, (err) => onError(new Error(err)));

  return {
    write(pcm) {
      stream.write(pcm.buffer.slice(pcm.byteOffset, pcm.byteOffset + pcm.length));
    },
    close() {
      stream.close();
      recognizer.stopContinuousRecognitionAsync(
        () => recognizer.close(),
        () => recognizer.close(),
      );
    },
  };
}

const escapeXml = (s) => s.replace(/[<>&'"]/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", "'": "&apos;", '"': "&quot;" })[c]);

let ttsConfig;
const phraseCache = new Map(); // fixed phrases (greetings, "one moment") are synthesized once

/** Turns text into 8 kHz 16-bit PCM in the voice for its language. */
export async function synthesize(text, { cache = false } = {}) {
  const language = languageOf(text);
  const voice = phone.voices[language];
  const key = `${voice}|${text}`;
  if (cache && phraseCache.has(key)) return phraseCache.get(key);

  if (!ttsConfig) {
    ttsConfig = sdk.SpeechConfig.fromSubscription(telephony.azureKey, telephony.azureRegion);
    ttsConfig.speechSynthesisOutputFormat = sdk.SpeechSynthesisOutputFormat.Raw8Khz16BitMonoPcm;
  }
  const ssml = `<speak version="1.0" xmlns="http://www.w3.org/2001/10/synthesis" xml:lang="${language}"><voice name="${voice}">${escapeXml(text)}</voice></speak>`;
  const synthesizer = new sdk.SpeechSynthesizer(ttsConfig, null);
  const pcm = await new Promise((resolve, reject) => {
    synthesizer.speakSsmlAsync(
      ssml,
      (result) => {
        synthesizer.close();
        if (result.reason === sdk.ResultReason.SynthesizingAudioCompleted) resolve(Buffer.from(result.audioData));
        else reject(new Error(result.errorDetails || "Speech synthesis failed"));
      },
      (err) => {
        synthesizer.close();
        reject(new Error(err));
      },
    );
  });
  if (cache) phraseCache.set(key, pcm);
  return pcm;
}
