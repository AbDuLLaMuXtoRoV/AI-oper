// Builds dist/dunyo-taxi-office.zip: everything the office computer needs, including .env with
// the phone line switched on. It contains your API keys: send it privately, not to a group.
//   npm run office-package
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const stage = join(root, "dist", "dunyo-taxi-office");
const zip = join(root, "dist", "dunyo-taxi-office.zip");
rmSync(join(root, "dist"), { recursive: true, force: true });
mkdirSync(stage, { recursive: true });

// Project files: what git tracks plus new files it doesn't ignore (so no node_modules, data, .git).
const files = execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard"], { cwd: root, encoding: "utf8" })
  .split("\n")
  .filter((f) => f && existsSync(join(root, f)));
for (const f of files) {
  mkdirSync(dirname(join(stage, f)), { recursive: true });
  cpSync(join(root, f), join(stage, f));
}

// Settings: same as this computer, with the phone line on.
let env = readFileSync(join(root, ".env"), "utf8");
env = /^PHONE_ENABLED=.*$/m.test(env) ? env.replace(/^PHONE_ENABLED=.*$/m, "PHONE_ENABLED=true") : `${env}\nPHONE_ENABLED=true\n`;
writeFileSync(join(stage, ".env"), env);
const missing = ["ANTHROPIC_API_KEY", "SIP_SERVER", "SIP_LOCAL_IP", "SIP_NUMBER", "AMI_SECRET", "AZURE_SPEECH_KEY", "TAILSCALE_AUTHKEY"].filter(
  (k) => !new RegExp(`^${k}=\\S`, "m").test(env),
);

// This computer's SSH key, so it can log in to the office computer remotely.
const publicKey = join(homedir(), ".ssh", "id_ed25519.pub");
if (existsSync(publicKey)) cpSync(publicKey, join(stage, "deploy", "office-pc", "admin_key.pub"));

execFileSync("powershell", ["-NoProfile", "-Command", `Compress-Archive -Path '${stage}\\*' -DestinationPath '${zip}' -Force`]);
rmSync(stage, { recursive: true, force: true });

console.log(`Package ready: ${zip}`);
console.log(`${files.length} files, plus .env${existsSync(publicKey) ? " and this computer's SSH key" : ""}.`);
if (missing.length) console.log(`Not set in .env yet (fill in before sending, or the setup will skip them): ${missing.join(", ")}`);
console.log("It contains your API keys: send it privately to one person, not to a group.");
