# AI Taxi Operator

An AI operator that takes taxi orders. It talks with the customer by chat, by voice in the browser, or on real phone calls, until it has four details:

1. **Pickup location**: where they are now
2. **Destination**: where they want to go
3. **Number of passengers**
4. **Car type**: economy, comfort, business, minivan (edit these in `taxi.config.json`)

In chat it also asks for the customer's **phone number** so the driver can call them. On phone calls the caller's own number is used.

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
- **Customer chat / Phone test**: the dropdown switches the AI to its phone version (customer calls, or AI calls the customer). This lets you try the phone conversation here, typed or with Call mode, before the phone line is set up.

The bottom of the order card shows what the conversation has cost in Claude API usage so far. Run 10–20 test orders and note the average. That's your real AI cost per order, which you can enter in the cost report's calculator.

## Phone calls

The **Phone calls** tab lets the AI call a customer (enter the number and press **Call**). It also shows calls to the taxi number. While a call is on, you can follow what each side says and see the order on the map. **Hang up** ends a call.

On the phone, the AI speaks Uzbek or Russian (whichever the caller speaks) and reads addresses back, since the caller can't see a map. It hangs up by itself after the order is placed or the customer says they don't need a taxi. It uses Asterisk for the phone line and Azure AI Speech for listening and speaking.

The phone line works only on a computer plugged into the Uztelecom SIP line. That can be a Windows laptop ([deploy/LAPTOP-SETUP.md](deploy/LAPTOP-SETUP.md)) or a dedicated Linux computer ([deploy/PHONE-SETUP.md](deploy/PHONE-SETUP.md)). To test the phone code without a line, run `npm run test:phone`. It pretends to be Asterisk and a customer and runs one real AI call, which costs a few cents.

## Orders to Telegram

Each confirmed order (from chat or a phone call) is posted to your dispatchers' Telegram group. The post has the order number, the customer's phone (for calls), A and B, passengers, car type, price, and a route link for Yandex Maps. Every order is also saved to `data/orders.jsonl`, so nothing is lost if the server restarts.

To connect your group:
1. In Telegram, open **@BotFather**, send `/newbot`, and follow the steps. Put the token it gives you in `.env` as `TELEGRAM_BOT_TOKEN=`.
2. Add the new bot to your dispatchers' group and send any message in the group.
3. Run `npm run telegram-setup`. It shows the group's chat id. Put it in `.env` as `TELEGRAM_CHAT_ID=`.
4. Run `npm run telegram-setup` again. It sends a test message to the group. Restart the server.

The order card shows whether each order reached Telegram.

## Configure

| File | What to change |
|---|---|
| `taxi.config.json` | Company name, greeting, currency, car classes and tariffs (base fare + per km + per minute, minimum fare, seats). **The tariffs are example prices in so'm; put in your real ones.** Also `serviceArea` (now `"Buxoro"`), which makes address search look in your city first, and `mapCenter` (`[lat, lon]`), where the map starts. |
| `.env` | API key, `OPERATOR_MODEL` (Opus / Sonnet / Haiku) and `OPERATOR_EFFORT`. On the phone-line computer: the phone settings (see `deploy/PHONE-SETUP.md`). |
| `taxi.config.json` → `phone` | What the AI says on calls (greetings, "one moment", goodbye), its voices and languages. |

Fare formula: `max(minimum, base + perKm × km + perMin × minutes)`, rounded up to `roundTo`.

To test the map and pricing logic without an API key, run `npm run test:geo`.

## How it works

```
browser (chat + voice + Leaflet map)          phone ─► Uztelecom ─► Asterisk
   │  POST /api/chat                                                  │ AudioSocket
   ▼                                                                  ▼
server.js ──────────────────────────────────────────────► src/phone/ (Azure speech in/out)
   │                                                                  │
   └────────────► src/operator.js ── Claude API (tool use) ◄──────────┘
                     │   tools: update_order, confirm_order, end_call (phone)
                     ▼
               src/order.js ──► src/geo.js (OpenStreetMap geocoding + OSRM routes)
                            └─► src/pricing.js (tariffs from taxi.config.json)
```

Claude never makes up addresses or prices. It calls `update_order` each time it learns something. The server looks up the address on the map, checks that the passengers fit the car, computes the route and fare, and tells Claude what is still missing. Claude can only place the order through `confirm_order`, after the customer agrees to the price.

## Before going live (this is a prototype)

- **Maps**: the free public OpenStreetMap servers are for testing only. Run your own copies on the office computer with Uzbekistan's map data (free, see `deploy/PHONE-SETUP.md`, "Maps") and set `NOMINATIM_URL` and `OSRM_URL`.
- **Sessions** are kept in memory and are lost on restart. Use a database.
- **Dispatch**: confirmed orders go to a Telegram group (above). If you use dispatch software, it can be connected instead.
- **Phone calls**: only call people who asked for a taxi or a callback. The opening line says the caller is talking to an automated operator; keep it that way.
- **Security**: add authentication and rate limiting before exposing the server to the internet.
