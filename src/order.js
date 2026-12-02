// Order state and the logic behind the AI's tools. No Claude calls here,
// so this can be exercised offline (see scripts/test-order-flow.js).
import { config } from "./config.js";
import { distanceKm, geocode, route } from "./geo.js";
import { fareFor, formatMoney, quoteAllClasses } from "./pricing.js";

const MAX_SEATS = Math.max(...Object.values(config.carTypes).map((t) => t.seats));

/** phoneRequired: ask the customer for a phone number (chat, or a call with a hidden number). */
export function newOrder({ phoneRequired = false } = {}) {
  return {
    pickup: null,
    destination: null,
    passengers: null,
    carType: null,
    notes: "",
    contactPhone: null, // the number the driver calls
    phoneRequired,
    route: null,
    quote: null,
    status: "collecting", // collecting -> quoted -> confirmed
    orderId: null,
    dispatch: null, // { status: "sent" | "failed" | "off", count } after confirmation
  };
}

function missingTripFields(order) {
  return [
    !order.pickup && "pickup location",
    !order.destination && "destination",
    !order.passengers && "number of passengers",
    !order.carType && "car type",
  ].filter(Boolean);
}

function missingFields(order) {
  const missing = missingTripFields(order);
  if (order.phoneRequired && !order.contactPhone) missing.push("customer phone number");
  return missing;
}

/** "90 123 45 67", "998901234567" or "+998 (90) 123-45-67" -> "+998901234567". Foreign numbers need a "+". */
export function normalizePhone(input) {
  const raw = String(input ?? "").trim();
  const digits = raw.replace(/\D/g, "");
  if (digits.length === 9) return `+998${digits}`;
  if (digits.length === 12 && digits.startsWith("998")) return `+${digits}`;
  if (raw.startsWith("+") && digits.length >= 10 && digits.length <= 15) return `+${digits}`;
  return null;
}

const normalize = (s) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();

// Places the customer set by tapping the map, dragging a pin or sharing GPS.
// Any pin matches on its exact address; the pin for the same field also matches
// a shortened address or a mention of the map/GPS.
function pinFor(text, field, pins) {
  if (!pins) return null;
  const t = normalize(text);
  const same = pins[field];
  if (same) {
    const label = normalize(same.label);
    if (t === label || (t.length >= 6 && label.includes(t)) || /\b(map|gps)\b/i.test(text)) return same;
  }
  return Object.values(pins).find((p) => p && normalize(p.label) === t) ?? null;
}

async function resolvePlace(text, field, pins) {
  const pinned = pinFor(text, field, pins);
  if (pinned) return { place: pinned };

  const [best, ...rest] = await geocode(text);
  if (!best) {
    return {
      error: `Couldn't find "${text}" on the map. If you know this place's name in English or Russian (or its official name), call update_order again with that name first. Otherwise ask for a nearby landmark, street name or district, or, in the app, ask the customer to tap the exact spot on the map.`,
    };
  }
  const alternatives = rest.filter((c) => distanceKm(best, c) > 1).map((c) => c.label);
  return { place: { ...best, query: text }, alternatives };
}

/**
 * Implements the update_order tool. Mutates `order`, returns the result shown to the model.
 * `pins` holds places set on the map ({ pickup, destination }), which win over geocoding.
 */
export async function updateOrder(order, input, pins) {
  const errors = [];
  const alternatives = {};
  const before = JSON.stringify([order.pickup, order.destination, order.passengers, order.carType]);

  for (const field of ["pickup", "destination"]) {
    const text = input[field];
    if (typeof text !== "string" || !text.trim()) continue;
    try {
      const r = await resolvePlace(text.trim(), field, pins);
      if (r.error) {
        errors.push(`${field}: ${r.error}`);
      } else {
        order[field] = r.place;
        if (r.alternatives?.length) alternatives[field] = r.alternatives;
      }
    } catch (err) {
      errors.push(`${field}: the map service is unavailable (${err.message}). Ask the customer to repeat in a moment.`);
    }
  }

  if (input.passengers != null) {
    const n = Number(input.passengers);
    if (Number.isInteger(n) && n >= 1 && n <= MAX_SEATS) order.passengers = n;
    else errors.push(`passengers: must be 1 to ${MAX_SEATS}. For larger groups, suggest booking more than one car.`);
  }

  if (input.car_type != null) {
    const id = String(input.car_type).toLowerCase();
    if (config.carTypes[id]) order.carType = id;
    else errors.push(`car_type: unknown "${input.car_type}". Options: ${config.carTypeIds.join(", ")}.`);
  }

  if (typeof input.notes === "string") order.notes = input.notes.trim();

  if (input.phone != null) {
    const phone = normalizePhone(input.phone);
    if (phone) order.contactPhone = phone;
    else errors.push(`phone: "${input.phone}" isn't a complete phone number. Ask again: 9 digits like 90 123 45 67, or with the country code.`);
  }

  const car = order.carType && config.carTypes[order.carType];
  const fitsCar = !(car && order.passengers > car.seats);
  if (!fitsCar) {
    const options = Object.values(config.carTypes)
      .filter((t) => t.seats >= order.passengers)
      .map((t) => t.label);
    errors.push(`${car.label} seats up to ${car.seats}, but there are ${order.passengers} passengers. Suggest: ${options.join(" or ")}.`);
  }

  order.route = null;
  if (order.pickup && order.destination) {
    if (distanceKm(order.pickup, order.destination) < 0.1) {
      errors.push("Pickup and destination are the same place. Ask the customer to check the destination.");
    } else {
      order.route = await route(order.pickup, order.destination);
    }
  }

  const tripMissing = missingTripFields(order);
  const missing = missingFields(order);
  order.quote = null;
  if (!tripMissing.length && order.route && fitsCar) {
    const { distanceKm: km, durationMin: min } = order.route;
    const fare = fareFor(order.carType, km, min);
    order.quote = { fare, fareText: formatMoney(fare), currency: config.currency, classes: quoteAllClasses(km, min, order.passengers) };
  }

  const changed = JSON.stringify([order.pickup, order.destination, order.passengers, order.carType]) !== before;
  if (!order.quote) order.status = "collecting";
  else if (order.status !== "confirmed" || changed) order.status = "quoted";

  return {
    order: {
      pickup: order.pickup?.label ?? null,
      destination: order.destination?.label ?? null,
      passengers: order.passengers,
      car_type: order.carType,
      phone: order.contactPhone ?? undefined,
      notes: order.notes || undefined,
    },
    missing,
    ...(errors.length && { problems: errors }),
    ...(Object.keys(alternatives).length && { other_places_with_this_name: alternatives }),
    quote: order.quote && {
      car_type: car.label,
      price: order.quote.fareText,
      price_amount: order.quote.fare,
      currency: config.currency,
      distance_km: Math.round(order.route.distanceKm * 10) / 10,
      trip_minutes: Math.round(order.route.durationMin),
      approximate_route: order.route.approximate || undefined,
    },
    next_step: errors.length
      ? "Resolve the problems with the customer."
      : tripMissing.length
        ? `Ask for: ${tripMissing[0]}.`
        : missing.length
          ? "Tell the customer the price and trip time, and ask for their phone number so the driver can call them."
          : "Tell the customer the price and trip time, and ask them to confirm.",
  };
}

/** Implements the confirm_order tool. */
export function confirmOrder(order) {
  if (!order.quote) {
    return { error: `Order isn't complete. Missing: ${missingFields(order).join(", ") || "a valid route"}.` };
  }
  if (order.phoneRequired && !order.contactPhone) {
    return { error: "Ask for the customer's phone number before placing the order, so the driver can call them." };
  }
  order.status = "confirmed";
  order.orderId ||= `TX-${Math.floor(100000 + Math.random() * 900000)}`;
  return {
    order_id: order.orderId,
    status: "confirmed",
    price: order.quote.fareText,
    message: "Order placed. A driver will be assigned shortly.",
  };
}

/** What the browser needs to draw the order card and map. */
export function publicOrder(order) {
  return {
    pickup: order.pickup,
    destination: order.destination,
    passengers: order.passengers,
    carType: order.carType,
    notes: order.notes,
    contactPhone: order.contactPhone,
    route: order.route,
    quote: order.quote,
    status: order.status,
    orderId: order.orderId,
    dispatch: order.dispatch,
  };
}
