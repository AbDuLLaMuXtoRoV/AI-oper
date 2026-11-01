import { readFileSync } from "node:fs";

const taxi = JSON.parse(readFileSync(new URL("../taxi.config.json", import.meta.url), "utf8"));

export const config = {
  ...taxi,
  carTypeIds: Object.keys(taxi.carTypes),
  model: process.env.OPERATOR_MODEL || "claude-opus-5-5",
  effort: process.env.OPERATOR_EFFORT || "low",
  port: Number(process.env.PORT || 3000),
  nominatimEmail: process.env.NOMINATIM_EMAIL || "",
};

// USD per million tokens. Cache writes (5-minute TTL) bill at 1.25x input.
export const MODEL_PRICES = {
  "claude-opus-5-5": { input: 4.0, output: 20.0, cacheRead: 0.2 },
  "claude-sonnet-5-5": { input: 2.0, output: 10.0, cacheRead: 0.2 },
  "claude-haiku-5-5": { input: 0.1, output: 0.5, cacheRead: 0.01 },
};
