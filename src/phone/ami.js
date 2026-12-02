// Minimal Asterisk Manager Interface (AMI) client: log in, send actions, receive events.
// Messages are "Key: Value" lines ending with a blank line; replies carry our ActionID.
import { EventEmitter } from "node:events";
import net from "node:net";

function parse(raw) {
  const msg = {};
  for (const line of raw.split("\r\n")) {
    const i = line.indexOf(":");
    if (i > 0) msg[line.slice(0, i).trim()] ??= line.slice(i + 1).trim();
  }
  return msg;
}

/** Events: "event" (any AMI event), "status" (connected or disconnected). Reconnects by itself. */
export class AmiClient extends EventEmitter {
  connected = false;
  lastError = null;
  #socket = null;
  #pending = new Map();
  #nextId = 1;

  constructor({ host, port, username, secret }) {
    super();
    Object.assign(this, { host, port, username, secret });
  }

  connect() {
    const socket = net.connect(this.port, this.host);
    this.#socket = socket;
    socket.setEncoding("utf8");
    let buffer = "";
    let greeted = false;

    socket.on("data", (chunk) => {
      buffer += chunk;
      if (!greeted) {
        const nl = buffer.indexOf("\r\n"); // "Asterisk Call Manager/x.y" banner
        if (nl === -1) return;
        greeted = true;
        buffer = buffer.slice(nl + 2);
        this.#login();
      }
      let end;
      while ((end = buffer.indexOf("\r\n\r\n")) !== -1) {
        const msg = parse(buffer.slice(0, end));
        buffer = buffer.slice(end + 4);
        const waiting = msg.ActionID && msg.Response && this.#pending.get(msg.ActionID);
        if (waiting) {
          this.#pending.delete(msg.ActionID);
          waiting.resolve(msg);
        } else if (msg.Event) {
          this.emit("event", msg);
        }
      }
    });
    socket.on("error", (err) => {
      this.lastError = err.code === "ECONNREFUSED" ? "Asterisk isn't running or AMI is disabled" : err.message;
    });
    socket.on("close", () => {
      if (this.connected) console.warn("[phone] lost connection to Asterisk, reconnecting");
      this.connected = false;
      this.emit("status");
      for (const p of this.#pending.values()) p.reject(new Error("Connection to Asterisk closed"));
      this.#pending.clear();
      setTimeout(() => this.connect(), 3000);
    });
  }

  async #login() {
    try {
      const res = await this.action({ Action: "Login", Username: this.username, Secret: this.secret, Events: "call" });
      this.connected = true;
      this.lastError = null;
      console.log("[phone] connected to Asterisk");
      this.emit("status");
      return res;
    } catch (err) {
      this.lastError = `Asterisk login failed: ${err.message}. Check AMI_USERNAME/AMI_SECRET against manager.conf.`;
      console.error(`[phone] ${this.lastError}`);
      this.#socket.end();
    }
  }

  /** Sends an action and resolves with Asterisk's reply. Rejects on "Response: Error". */
  action(fields) {
    return new Promise((resolve, reject) => {
      if (!this.#socket || this.#socket.destroyed) return reject(new Error("Not connected to Asterisk"));
      const id = fields.ActionID ?? `taxi-${this.#nextId++}`;
      const timeout = setTimeout(() => {
        if (this.#pending.delete(id)) reject(new Error(`${fields.Action} got no reply from Asterisk`));
      }, 10000);
      this.#pending.set(id, {
        resolve: (msg) => {
          clearTimeout(timeout);
          if (msg.Response === "Error") reject(new Error(msg.Message || "Asterisk returned an error"));
          else resolve(msg);
        },
        reject: (err) => {
          clearTimeout(timeout);
          reject(err);
        },
      });
      const lines = Object.entries({ ...fields, ActionID: id }).map(([k, v]) => `${k}: ${v}`);
      this.#socket.write(`${lines.join("\r\n")}\r\n\r\n`);
    });
  }
}
