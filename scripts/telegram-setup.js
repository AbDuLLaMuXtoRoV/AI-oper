// Connects the dispatchers' Telegram group. Steps:
// 1. In Telegram, open @BotFather, send /newbot, and put the token it gives you in .env
//    as TELEGRAM_BOT_TOKEN.
// 2. Add the bot to your dispatchers' group and send any message in the group.
// 3. Run "npm run telegram-setup": it lists the group's chat id. Put it in .env as TELEGRAM_CHAT_ID.
// 4. Run it again: it sends a test message to that group.
import { config } from "../src/config.js";
import { sendTelegram } from "../src/dispatch.js";

const { token, chatId, apiBase } = config.telegram;
if (!token) {
  console.log("Set TELEGRAM_BOT_TOKEN in .env first (create a bot with @BotFather in Telegram).");
  process.exit(1);
}

async function call(method) {
  const res = await fetch(`${apiBase}/bot${token}/${method}`);
  const data = await res.json();
  if (!data.ok) throw new Error(data.description);
  return data.result;
}

const me = await call("getMe").catch((err) => {
  console.log(`Telegram rejected the bot token: ${err.message}`);
  process.exit(1);
});
console.log(`Bot: @${me.username}`);

if (chatId) {
  await sendTelegram(`✅ ${config.company}: test message. New taxi orders will appear in this chat.`);
  console.log(`Sent a test message to chat ${chatId}. Check the group in Telegram.`);
  process.exit(0);
}

const chats = new Map();
for (const update of await call("getUpdates")) {
  const chat = (update.message ?? update.my_chat_member ?? update.channel_post)?.chat;
  if (chat) chats.set(chat.id, chat.title ?? chat.username ?? chat.first_name ?? chat.type);
}
if (!chats.size) {
  console.log("No chats yet. Add the bot to your group, send any message there, then run this again.");
} else {
  console.log("Chats the bot can see. Put the right id in .env as TELEGRAM_CHAT_ID, then run this again:");
  for (const [id, name] of chats) console.log(`  ${id}   ${name}`);
}
