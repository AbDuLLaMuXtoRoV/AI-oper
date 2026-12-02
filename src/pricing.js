import { config } from "./config.js";

// Whole-number currencies (e.g. UZS with roundTo 500) show no decimals.
const decimals = (config.roundTo || 1) >= 1 ? 0 : 2;
const money = new Intl.NumberFormat(config.locale, {
  style: "currency",
  currency: config.currency,
  minimumFractionDigits: decimals,
  maximumFractionDigits: decimals,
});

export function formatMoney(amount) {
  return money.format(amount);
}

function roundFare(amount) {
  const step = config.roundTo || 1;
  return Math.round(Math.ceil(amount / step) * step * 100) / 100;
}

/** Fare = max(minimum, base + per-km + per-minute), rounded up to the configured step. */
export function fareFor(carType, distanceKm, durationMin) {
  const t = config.carTypes[carType];
  const raw = t.base + t.perKm * distanceKm + t.perMin * durationMin;
  return roundFare(Math.max(t.minimum, raw));
}

/** Prices for every car class, so the UI can show alternatives next to the chosen one. */
export function quoteAllClasses(distanceKm, durationMin, passengers) {
  return Object.fromEntries(
    Object.entries(config.carTypes).map(([id, t]) => {
      const fare = fareFor(id, distanceKm, durationMin);
      return [id, { label: t.label, seats: t.seats, fare, fareText: formatMoney(fare), fits: !passengers || passengers <= t.seats }];
    }),
  );
}
