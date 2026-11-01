// The AI operator: Claude talks to the customer and calls our tools to fill in the order.
import Anthropic from "@anthropic-ai/sdk";
import { MODEL_PRICES, config } from "./config.js";
import { confirmOrder, newOrder, updateOrder } from "./order.js";

let client; // created on first use so the server can start (and show the UI) before a key is set
const MAX_STEPS = 6; // model calls per customer message (tool calls + final reply)

const carTypeLines = Object.entries(config.carTypes)
  .map(([id, t]) => `- ${id} (${t.label}): ${t.description}, up to ${t.seats} passengers`)
  .join("\n");

// Built once at startup and never changed per request, so it stays in the prompt cache.
const SYSTEM_PROMPT = `You are the order operator for ${config.company}, a taxi service${config.serviceArea ? ` in ${config.serviceArea}` : ""}. Customers reach you by chat or phone to book a ride.

Collect four details for every order:
1. Pickup location: where the customer is now
2. Destination: where they want to go
3. Number of passengers
4. Car type

Car types:
${carTypeLines}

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
- Call confirm_order only after the customer clearly agrees to the price. Then give them the order number and say a driver will be assigned shortly.
- Use only the prices and times the tools give you; never invent them. They are estimates and can change with traffic.
- If the customer asks about something unrelated to booking a ride, answer briefly and bring them back to the order.`;

const TOOLS = [
  {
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
        notes: {
          type: "string",
          description: "Optional requests for the driver, e.g. child seat, lots of luggage, entrance number.",
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: "confirm_order",
    description: "Place the order. Call only after you have told the customer the price and they have explicitly agreed to it.",
    input_schema: { type: "object", properties: {}, additionalProperties: false },
  },
];

export function newSession() {
  return {
    messages: [],
    order: newOrder(),
    pins: { pickup: null, destination: null }, // places set on the map or by GPS
    busy: false,
    usage: { calls: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: 0 },
  };
}

function requestParams(session) {
  const params = {
    model: config.model,
    max_tokens: 16000,
    system: SYSTEM_PROMPT,
    tools: TOOLS,
    messages: session.messages,
    output_config: { effort: config.effort },
    cache_control: { type: "ephemeral" },
  };
  // If a safety classifier declines a turn, let the API retry it on Anthropic's
  // recommended fallback model instead of failing. Haiku has no server-side fallback.
  if (!config.model.startsWith("claude-haiku")) {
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
  const p = MODEL_PRICES[config.model];
  if (p) {
    u.costUsd +=
      (usage.input_tokens * p.input + cacheWrite * p.input * 1.25 + cacheRead * p.cacheRead + usage.output_tokens * p.output) / 1e6;
  }
}

async function runTool(session, call) {
  try {
    if (call.name === "update_order") return await updateOrder(session.order, call.input ?? {}, session.pins);
    if (call.name === "confirm_order") return confirmOrder(session.order);
    return { error: `Unknown tool ${call.name}` };
  } catch (err) {
    return { error: `Tool failed: ${err.message}` };
  }
}

/** Handles one customer message: loops through tool calls until Claude replies. */
export async function runTurn(session, customerText) {
  const historyLength = session.messages.length;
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
        return { reply: "Sorry, I can only help with taxi bookings. Where would you like to go?" };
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

  return { reply: reply || "Sorry, could you say that again?" };
}
