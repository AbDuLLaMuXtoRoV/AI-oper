// Sends each confirmed order to the dispatchers' Telegram chat and appends it to a log
// file (data/orders.jsonl), so orders aren't lost when the server restarts.
import { appendFile, mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import { config } from "./config.js";

const { telegram } = config;
export const telegramReady = () => Boolean(telegram.token && telegram.chatId);

const CHANNEL_NAMES = { chat: "app chat", "phone-in": "incoming call", "phone-out": "AI call-back" };
const escapeHtml = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const place = (p) => ({ label: p.label, lat: p.lat, lon: p.lon });

function orderRecord(session) {
  const o = session.order;
  return {
    orderId: o.orderId,
    confirmedAt: new Date().toISOString(),
    channel: session.channel,
    customerPhone: o.contactPhone ?? null,
    pickup: place(o.pickup),
    destination: place(o.destination),
    passengers: o.passengers,
    carType: o.carType,
    notes: o.notes || null,
    fare: o.quote.fare,
    fareText: o.quote.fareText,
    distanceKm: Math.round(o.route.distanceKm * 10) / 10,
    durationMin: Math.round(o.route.durationMin),
  };
}

function telegramMessage(r, changed) {
  const car = config.carTypes[r.carType]?.label ?? r.carType;
  const route = `https://yandex.uz/maps/?rtext=${r.pickup.lat},${r.pickup.lon}~${r.destination.lat},${r.destination.lon}&rtt=auto`;
  const pickup = `https://maps.google.com/?q=${r.pickup.lat},${r.pickup.lon}`;
  return [
    `${changed ? "✏️ <b>Order changed</b>" : "🚕 <b>New order</b>"} ${escapeHtml(r.orderId)}`,
    r.customerPhone ? `📞 ${escapeHtml(r.customerPhone)} (${CHANNEL_NAMES[r.channel]})` : `💬 ${CHANNEL_NAMES[r.channel]}`,
    `A: ${escapeHtml(r.pickup.label)}`,
    `B: ${escapeHtml(r.destination.label)}`,
    `👥 ${r.passengers} · ${escapeHtml(car)}`,
    `💰 ${escapeHtml(r.fareText)} · ${r.distanceKm} km · ~${r.durationMin} min`,
    r.notes && `📝 ${escapeHtml(r.notes)}`,
    `🗺 <a href="${escapeHtml(route)}">Route in Yandex Maps</a> · <a href="${escapeHtml(pickup)}">Pickup in Google Maps</a>`,
  ]
    .filter(Boolean)
    .join("\n");
}

export async function sendTelegram(text) {
  const res = await fetch(`${telegram.apiBase}/bot${telegram.token}/sendMessage`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ chat_id: telegram.chatId, text, parse_mode: "HTML", link_preview_options: { is_disabled: true } }),
    signal: AbortSignal.timeout(5000),
  });
  const data = await res.json().catch(() => ({}));
  if (!data.ok) throw new Error(data.description || `Telegram answered ${res.status}`);
}

/** Called after confirm_order succeeds. Records the result on order.dispatch for the screen. */
export async function dispatchOrder(session) {
  const order = session.order;
  const record = orderRecord(session);
  const count = (order.dispatch?.count ?? 0) + 1;

  try {
    await mkdir(dirname(config.ordersLog), { recursive: true });
    await appendFile(config.ordersLog, `${JSON.stringify(record)}\n`);
  } catch (err) {
    console.error(`[orders] couldn't write the order log: ${err.message}`);
  }

  if (!telegramReady()) {
    order.dispatch = { status: "off", count };
    return;
  }
  try {
    await sendTelegram(telegramMessage(record, count > 1));
    order.dispatch = { status: "sent", count };
  } catch (err) {
    console.error(`[telegram] order ${record.orderId} wasn't sent: ${err.message}`);
    order.dispatch = { status: "failed", error: err.message, count };
  }
}
