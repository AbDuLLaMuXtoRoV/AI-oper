// Fills in the Asterisk templates in deploy/asterisk/ with the phone line details from .env
// and writes them to deploy/asterisk/generated/ (that folder is never uploaded to GitHub).
//   npm run asterisk-config
import { randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";

const env = process.env;
const trunk = env.SIP_TRUNK_NAME || "uztelecom";
// With a login and password, the line is an internet SIP account: register with Uztelecom
// and listen on every network connection. Without them, it's the IP line on the cable.
const loginLine = Boolean(env.SIP_USERNAME && env.SIP_PASSWORD);

const values = {
  SIP_SERVER: env.SIP_SERVER,
  SIP_BIND: loginLine ? "0.0.0.0" : env.SIP_LOCAL_IP,
  SIP_NUMBER: env.SIP_NUMBER,
  SIP_TRUNK_NAME: trunk,
  AMI_USERNAME: env.AMI_USERNAME || "taxi-ai",
  AMI_SECRET: env.AMI_SECRET,
  AUDIOSOCKET_PORT: env.AUDIOSOCKET_PORT || "9092",
  APP_PORT: env.PORT || "3000",
};
const optional = {
  OUTBOUND_AUTH: loginLine ? `outbound_auth=${trunk}-auth` : "",
  REGISTRATION: loginLine
    ? `
[${trunk}-auth]
type=auth
auth_type=userpass
username=${env.SIP_USERNAME}
password=${env.SIP_PASSWORD}

[${trunk}-registration]
type=registration
transport=transport-uztelecom
outbound_auth=${trunk}-auth
server_uri=sip:${env.SIP_SERVER}
client_uri=sip:${env.SIP_USERNAME}@${env.SIP_SERVER}
contact_user=${env.SIP_NUMBER}
retry_interval=60
`
    : "",
};

const missing = Object.keys(values).filter((k) => !values[k]).map((k) => (k === "SIP_BIND" ? "SIP_LOCAL_IP" : k));
if (missing.length) {
  console.error(`Set these in .env first: ${missing.join(", ")}`);
  if (missing.includes("AMI_SECRET")) console.error(`For AMI_SECRET you can use this random value: ${randomBytes(18).toString("base64url")}`);
  process.exit(1);
}

const templates = new URL("../deploy/asterisk/", import.meta.url);
const output = new URL("generated/", templates);
mkdirSync(output, { recursive: true });

for (const name of readdirSync(templates).filter((f) => f.endsWith(".conf"))) {
  const text = readFileSync(new URL(name, templates), "utf8").replace(/\{\{(\w+)\}\}/g, (match, key) => values[key] ?? optional[key] ?? match);
  const leftover = text.match(/\{\{\w+\}\}/);
  if (leftover) throw new Error(`${name}: no value for ${leftover[0]}`);
  writeFileSync(new URL(name, output), text);
  console.log(`wrote deploy/asterisk/generated/${name}`);
}
console.log("\nNext (on the Asterisk computer):");
console.log("  sudo cp -r /etc/asterisk /etc/asterisk.backup");
console.log("  sudo cp deploy/asterisk/generated/*.conf /etc/asterisk/");
console.log("  sudo systemctl restart asterisk");
