// Exercises the order tools against the real map services, no Claude API key needed.
// Simulates the calls the AI makes during a typical chat conversation.
import { confirmOrder, newOrder, updateOrder } from "../src/order.js";

const order = newOrder({ phoneRequired: true }); // chat orders need the customer's phone number
const steps = [
  ["update_order", { pickup: "Labi Hovuz, Buxoro" }],
  ["update_order", { destination: "Bukhara International Airport" }],
  ["update_order", { passengers: 6, car_type: "economy" }], // too many people for an economy car
  ["update_order", { car_type: "minivan", notes: "two big suitcases" }],
  ["confirm_order", {}], // refused: no phone number yet
  ["update_order", { phone: "12345" }], // not a phone number
  ["update_order", { phone: "90 123 45 67" }],
  ["confirm_order", {}],
];

for (const [tool, input] of steps) {
  const result = tool === "update_order" ? await updateOrder(order, input, null) : confirmOrder(order);
  console.log(`\n> ${tool} ${JSON.stringify(input)}`);
  console.log(JSON.stringify(result, null, 2));
}

console.log(`\nFinal status: ${order.status}, phone: ${order.contactPhone}, route points: ${order.route?.geometry.length}`);
console.log("All classes:", Object.values(order.quote.classes).map((c) => `${c.label} ${c.fareText}${c.fits ? "" : " (too small)"}`).join(" | "));
