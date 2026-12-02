import { config } from "../config.js";

const { phone } = config;

/** Russian replies are written in Cyrillic, Uzbek in Latin script; pick the voice to match. */
export function languageOf(text) {
  if (/[Ѐ-ӿ]/.test(text) && phone.voices["ru-RU"]) return "ru-RU";
  return phone.languages.find((l) => l !== "ru-RU") ?? phone.languages[0];
}
