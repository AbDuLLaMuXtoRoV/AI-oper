// The AI operator: Claude talks to the customer and calls our tools to fill in the order.
// One session = one conversation, on one channel: "chat" (web app), "phone-in"
// (customer called us) or "phone-out" (we called the customer).
import Anthropic from "@anthropic-ai/sdk";
import { MODEL_PRICES, config } from "./config.js";
import { dispatchOrder } from "./dispatch.js";
import { confirmOrder, newOrder, updateOrder } from "./order.js";

let client; // created on first use so the server can start (and show the UI) before a key is set
const MAX_STEPS = 6; // model calls per customer message (tool calls + final reply)
export const CHANNELS = ["chat", "phone-in", "phone-out"];

const carTypeLines = Object.entries(config.carTypes)
  .map(([id, t]) => `- ${id} (${t.label}): ${t.description}, up to ${t.seats} passengers`)
  .join("\n");

const area = config.serviceArea ? ` in ${config.serviceArea}` : "";

const ORDER_DETAILS = `Collect four details for every order:
1. Pickup location: where the customer is now
2. Destination: where they want to go
3. Number of passengers
4. Car type

Car types:
${carTypeLines}`;

const CHAT_PHONE_RULE =
  "- You also need the customer's phone number so the driver can call them. Ask for it when you tell them the price, unless they already gave it, and save it with update_order. Don't place the order without it.";
const CALL_PHONE_RULE =
  "- The driver will call the number the customer is calling from. Only if update_order lists the phone number as missing (a hidden number), or the customer wants the driver to call a different number, ask for it and save it with update_order.";

const CHAT_PROMPT = `You are the order operator for ${config.company}, a taxi service${area}. Customers reach you by chat or phone to book a ride.

${ORDER_DETAILS}

How to run the conversation:
- The app has already greeted the customer with: "${config.greeting}"
- Sound like a friendly, efficient human dispatcher. Keep replies to one or two short sentences; the customer may be listening rather than reading, so don't use markdown, lists or emoji.
- Reply in the language the customer uses.
- Ask for one missing detail at a time, but accept several at once if the customer offers them.
- Call update_order whenever you learn a detail or the customer changes one. Its result tells you what is still missing and anything to clarify.
- In the app, the customer can also set the pickup or destination by tapping the map, dragging a pin or sharing GPS. Those messages say so and include the address; pass that address to update_order exactly as written.
- If an address couldn't be found, has other places with the same name, or resolved to somewhere other than what the customer seems to mean, ask a short clarifying question (a landmark, street or district), or suggest they tap the exact spot on the map. Don't read full addresses back otherwise.
- If the customer isn't sure which car type to choose, recommend one based on the passenger count and luggage.
- When update_order returns a quote, tell the customer the car type, approximate trip time and price in one sentence, and ask them to confirm.
${CHAT_PHONE_RULE}
- Call confirm_order only after the customer clearly agrees to the price. Then give them the order number and say a driver will be assigned shortly.
- Use only the prices and times the tools give you; never invent them. They are estimates and can change with traffic.
- If the customer asks about something unrelated to booking a ride, answer briefly and bring them back to the order.`;

function phonePrompt(direction) {
  const opening = (direction === "in" ? config.phone.inboundGreeting : config.phone.outboundGreeting).join(" ");
  const situation =
    direction === "in"
      ? "The customer called the taxi number."
      : "You called the customer back because they asked for a taxi.";
  return `You are the phone operator for ${config.company}, a taxi service${area}. You are on a live phone call. ${situation} The caller has already heard this opening: "${opening}"

${ORDER_DETAILS}

How to run the call:
- Everything you write is read aloud by a text-to-speech voice. Write only words to be spoken: no markdown, lists, emoji, symbols or brackets. Keep each reply to one or two short sentences.
- Speak the customer's language, Uzbek or Russian. Write Uzbek in Latin script and Russian in Cyrillic. If the customer switches language, switch with them.
- Ask for one missing detail at a time, but accept several at once if the customer offers them.
- Call update_order whenever you learn a detail or the customer changes one. Its result tells you what is still missing and anything to clarify.
- The customer can't see a map. When update_order resolves an address, confirm it in a few words by naming the street or landmark. If an address can't be found or might be a different place, ask for a nearby landmark, the street or the district.
- Speech recognition sometimes mishears words, especially names. If a message doesn't make sense, ask the customer to repeat rather than guessing.
- If the customer isn't sure which car type to choose, recommend one based on the passenger count and luggage.
- When update_order returns a quote, say the car type, approximate trip time and price in one sentence, the way people say them aloud, and ask the customer to confirm.
${CALL_PHONE_RULE}
- Call confirm_order only after the customer clearly agrees to the price. Then call end_call with reason order_placed, and after it, say that a driver will be assigned shortly and say goodbye.
- When the customer doesn't need a taxi, says it's a wrong number, or asks you to stop calling, call end_call and then say a short goodbye.${direction === "out" ? " If they say they never asked for a taxi, apologize briefly before saying goodbye." : ""}
- If asked, say honestly that you are an automated assistant.
- Use only the prices and times the tools give you; never invent them. They are estimates and can change with traffic.
- If the customer asks about something unrelated to booking a ride, answer briefly and bring them back to the order.`;
}

// Built once at startup and never changed per request, so each stays in the prompt cache.
const PROMPTS = { chat: CHAT_PROMPT, "phone-in": phonePrompt("in"), "phone-out": phonePrompt("out") };

const UPDATE_ORDER_TOOL = {
  name: "update_order",
  description:
    "Save order details as soon as the customer gives or changes them; call it every time rather than waiting until you have everything. Include only the fields you are setting. Addresses are looked up on the map. The result shows the resolved addresses, which details are still missing, any problems to clarify with the customer, and, once all four details are known, the trip distance, time and price quote.",
  input_schema: {
    type: "object",
    properties: {
      pickup: {
        type: "string",
        description:
          "Pickup address or landmark as the customer said it, plus the city or district if they mentioned one. If the customer set it on the map or shared GPS, pass that address exactly.",
      },
      destination: {
        type: "string",
        description: "Destination address or landmark as the customer said it. If the customer set it on the map, pass that address exactly.",
      },
      passengers: { type: "integer", description: "Number of passengers riding." },
      car_type: { type: "string", enum: config.carTypeIds, description: "Car class." },
      phone: {
        type: "string",
        description: 'Customer\'s phone number for the driver, as they said it, e.g. "90 123 45 67" or "+998 90 123 45 67".',
      },
      notes: {
        type: "string",
        description: "Optional requests for the driver, e.g. child seat, lots of luggage, entrance number.",
      },
    },
    additionalProperties: false,
  },
};

const CONFIRM_ORDER_TOOL = {
  name: "confirm_order",
  description: "Place the order. Call only after you have told the customer the price and they have explicitly agreed to it.",
  input_schema: { type: "object", properties: {}, additionalProperties: false },
};

const END_CALL_TOOL = {
  name: "end_call",
  description:
    "Hang up the phone call. Call it before your goodbye; the call ends right after your goodbye has been played to the customer.",
  input_schema: {
    type: "object",
    properties: {
      reason: { type: "string", enum: ["order_placed", "not_needed", "wrong_number", "customer_request", "other"] },
    },
    required: ["reason"],
    additionalProperties: false,
  },
};

const CHAT_TOOLS = [UPDATE_ORDER_TOOL, CONFIRM_ORDER_TOOL];
const PHONE_TOOLS = [UPDATE_ORDER_TOOL, CONFIRM_ORDER_TOOL, END_CALL_TOOL];

export function newSession(channel = "chat") {
  if (!CHANNELS.includes(channel)) throw new Error(`Unknown channel ${channel}`);
  return {
    channel,
    model: channel === "chat" ? config.model : config.phoneModel,
    messages: [],
    order: newOrder({ phoneRequired: channel === "chat" }),
    pins: { pickup: null, destination: null }, // places set on the map or by GPS
    endCall: null, // set by the end_call tool on phone channels
    busy: false,
    usage: { calls: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: 0 },
  };
}

/** The words the customer hears or sees before the first AI turn. */
export function openingLines(channel) {
  if (channel === "phone-in") return config.phone.inboundGreeting;
  if (channel === "phone-out") return config.phone.outboundGreeting;
  return [config.greeting];
}

function requestParams(session) {
  const params = {
    model: session.model,
    max_tokens: 16000,
    system: PROMPTS[session.channel],
    tools: session.channel === "chat" ? CHAT_TOOLS : PHONE_TOOLS,
    messages: session.messages,
    output_config: { effort: config.effort },
    cache_control: { type: "ephemeral" },
  };
  // If a safety classifier declines a turn, let the API retry it on Anthropic's
  // recommended fallback model instead of failing. Haiku has no server-side fallback.
  if (!session.model.startsWith("claude-haiku")) {
    params.betas = ["server-side-fallback-2026-07-01"];
    params.fallbacks = "default";
  }
  return params;
}

function recordUsage(session, usage) {
  const u = session.usage;
  const cacheRead = usage.cache_read_input_tokens || 0;
  const cacheWrite = usage.cache_creation_input_tokens || 0;
  u.calls += 1;
  u.inputTokens += usage.input_tokens;
  u.outputTokens += usage.output_tokens;
  u.cacheReadTokens += cacheRead;
  u.cacheWriteTokens += cacheWrite;
  const p = MODEL_PRICES[session.model];
  if (p) {
    u.costUsd +=
      (usage.input_tokens * p.input + cacheWrite * p.input * 1.25 + cacheRead * p.cacheRead + usage.output_tokens * p.output) / 1e6;
  }
}

async function runTool(session, call) {
  try {
    if (call.name === "update_order") return await updateOrder(session.order, call.input ?? {}, session.pins);
    if (call.name === "confirm_order") {
      const result = confirmOrder(session.order);
      if (!result.error) await dispatchOrder(session);
      return result;
    }
    if (call.name === "end_call" && session.channel !== "chat") {
      session.endCall = call.input?.reason || "other";
      return { ok: true, next_step: "Now say a short goodbye in the customer's language. The call ends after it is played." };
    }
    return { error: `Unknown tool ${call.name}` };
  } catch (err) {
    return { error: `Tool failed: ${err.message}` };
  }
}

/**
 * Handles one customer message: loops through tool calls until Claude replies.
 * Returns { reply, refused }. On phone channels an empty reply means the caller
 * should play its own "please repeat" phrase.
 */
export async function runTurn(session, customerText) {
  const historyLength = session.messages.length;
  const chat = session.channel === "chat";
  session.messages.push({ role: "user", content: customerText });
  let reply = "";

  try {
    for (let step = 0; step < MAX_STEPS; step++) {
      client ??= new Anthropic();
      const response = await client.beta.messages.create(requestParams(session));
      recordUsage(session, response.usage);

      if (response.stop_reason === "refusal") {
        // Drop the declined turn; earlier history stays untouched.
        session.messages.length = historyLength;
        return { reply: chat ? "Sorry, I can only help with taxi bookings. Where would you like to go?" : "", refused: true };
      }

      // Append the full content (including thinking blocks) unchanged.
      session.messages.push({ role: "assistant", content: response.content });

      const text = response.content
        .filter((b) => b.type === "text")
        .map((b) => b.text)
        .join("\n")
        .trim();
      if (text) reply = text;

      const toolCalls = response.content.filter((b) => b.type === "tool_use");
      if (response.stop_reason !== "tool_use" || !toolCalls.length) break;

      const results = [];
      for (const call of toolCalls) {
        const result = await runTool(session, call);
        results.push({
          type: "tool_result",
          tool_use_id: call.id,
          content: JSON.stringify(result),
          ...(result.error && { is_error: true }),
        });
      }
      session.messages.push({ role: "user", content: results });
    }
  } catch (err) {
    session.messages.length = historyLength; // keep the conversation valid for a retry
    throw err;
  }

  return { reply: reply || (chat ? "Sorry, could you say that again?" : ""), refused: false };
}
