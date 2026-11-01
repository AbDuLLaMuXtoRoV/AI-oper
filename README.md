# AI Taxi Operator

An AI operator that takes taxi orders. It talks with the customer, by text or voice, until it has four details:

1. **Pickup location**: where they are now
2. **Destination**: where they want to go
3. **Number of passengers**
4. **Car type**: economy, comfort, business, minivan (edit these in `taxi.config.json`)

As each address is given, it is placed on the map. Once all four details are in, the route is drawn and the fare is quoted, with prices for every car class. The AI then asks the customer to confirm.

## Run it

You need Node.js 22 or newer and a Claude API key from https://platform.claude.com/settings/keys.

```bash
npm install
copy .env.example .env      # then open .env and paste your key after ANTHROPIC_API_KEY=
npm start
```

Open http://localhost:3000. The server restarts by itself when you change the code. After editing `.env`, restart it yourself (Ctrl+C, then `npm start`).

## Using it

- **Type** in the chat, for example: "Hi, I'm at Times Square and need to get to JFK, 2 people."
- **🎤 Mic**: speak one message instead of typing. This needs Chrome or Edge. Choose your language in the dropdown.
- **📞 Call mode**: works like a phone call. The AI speaks its replies aloud and listens for your answer automatically.
- **📍 Use my location**: sends your GPS position as the pickup point.
- **New order**: starts a fresh conversation.

The bottom of the order card shows what the conversation has cost in Claude API usage so far. Run 10–20 test orders and note the average. That's your real AI cost per order, which you can enter in the cost report's calculator.

## Configure

| File | What to change |
|---|---|
| `taxi.config.json` | Company name, greeting, currency, car classes and tariffs (base fare + per km + per minute, minimum fare, seats). Also `serviceArea` (e.g. `"Chicago, USA"`), which makes address search prefer your city, and `mapCenter` (`[lat, lon]`), where the map starts. |
| `.env` | API key, `OPERATOR_MODEL` (Opus / Sonnet / Haiku) and `OPERATOR_EFFORT`. |

Fare formula: `max(minimum, base + perKm × km + perMin × minutes)`, rounded up to `roundTo`.

To test the map and pricing logic without an API key, run `npm run test:geo`.

## How it works

```
browser (chat + voice + Leaflet map)
   │  POST /api/chat
   ▼
server.js ──► src/operator.js ── Claude API (tool use)
                     │   tools: update_order, confirm_order
                     ▼
               src/order.js ──► src/geo.js (OpenStreetMap geocoding + OSRM routes)
                            └─► src/pricing.js (tariffs from taxi.config.json)
```

Claude never makes up addresses or prices. It calls `update_order` each time it learns something. The server looks up the address on the map, checks that the passengers fit the car, computes the route and fare, and tells Claude what is still missing. Claude can only place the order through `confirm_order`, after the customer agrees to the price.

## Before going live (this is a prototype)

- **Maps**: the free OpenStreetMap geocoder and OSRM demo router are for light testing only. The OSRM demo is non-commercial and the geocoder is limited to 1 request per second. Switch to Mapbox or Google Maps, or self-host both. See the cost report.
- **Sessions** are kept in memory and are lost on restart. Use a database.
- **Dispatch**: `confirm_order` only creates an order number. Connect it to your driver app or dispatch system.
- **Phone calls**: the voice here uses the browser's built-in speech. For real phone calls, connect a phone number (Twilio, a local SIP provider, or a voice platform such as Vapi or Retell) to the same `/api/chat` logic.
- **Security**: add authentication and rate limiting before exposing the server to the internet.
