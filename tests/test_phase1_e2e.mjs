// Phase 1 End-to-End Integration Test:
// Spawns real `dit.exe run main.aardio` (DITTERM_HEADLESS=1), verifies HTTP static assets,
// auth token enforcement, WebSocket RFC6455 handshake, Session/Settings RPC, real ConPTY I/O,
// resize, log export, and clean shutdown.

import { spawn } from "node:child_process";
import http from "node:http";
import net from "node:net";
import crypto from "node:crypto";
import fs from "node:fs";

const DIT_EXE = "D:\\dit\\runtime\\distribuild\\bin\\dit.exe";

function assert(cond, msg) {
  if (!cond) throw new Error("ASSERT FAILED: " + msg);
}

function httpGet(port, path) {
  return new Promise((resolve, reject) => {
    const req = http.get({ host: "127.0.0.1", port, path }, (res) => {
      const chunks = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () =>
        resolve({
          status: res.statusCode,
          headers: res.headers,
          body: Buffer.concat(chunks),
        })
      );
    });
    req.on("error", reject);
  });
}

// Minimal RFC 6455 WebSocket client (zero external deps)
class MiniWs {
  constructor(port, path) {
    this.port = port;
    this.path = path;
    this.sock = null;
    this.buf = Buffer.alloc(0);
    this.upgraded = false;
    this.onMessage = null;
  }

  connect() {
    return new Promise((resolve, reject) => {
      const key = crypto.randomBytes(16).toString("base64");
      const sock = net.createConnection({ host: "127.0.0.1", port: this.port }, () => {
        sock.write(
          `GET ${this.path} HTTP/1.1\r\n` +
            `Host: 127.0.0.1:${this.port}\r\n` +
            `Upgrade: websocket\r\n` +
            `Connection: Upgrade\r\n` +
            `Sec-WebSocket-Key: ${key}\r\n` +
            `Sec-WebSocket-Version: 13\r\n\r\n`
        );
      });
      this.sock = sock;

      sock.on("data", (chunk) => {
        this.buf = Buffer.concat([this.buf, chunk]);
        if (!this.upgraded) {
          const idx = this.buf.indexOf("\r\n\r\n");
          if (idx === -1) return;
          const headerText = this.buf.slice(0, idx).toString("utf8");
          this.buf = this.buf.slice(idx + 4);
          if (!headerText.startsWith("HTTP/1.1 101")) {
            const statusLine = headerText.split("\r\n")[0];
            sock.destroy();
            return reject(new Error("WS handshake rejected: " + statusLine));
          }
          this.upgraded = true;
          resolve();
        }
        this._parseFrames();
      });
      sock.on("error", (e) => {
        if (!this.upgraded) reject(e);
      });
    });
  }

  _parseFrames() {
    while (this.buf.length >= 2) {
      const b0 = this.buf[0];
      const b1 = this.buf[1];
      const opcode = b0 & 0x0f;
      let len = b1 & 0x7f;
      let off = 2;
      if (len === 126) {
        if (this.buf.length < 4) return;
        len = this.buf.readUInt16BE(2);
        off = 4;
      } else if (len === 127) {
        if (this.buf.length < 10) return;
        len = Number(this.buf.readBigUInt64BE(2));
        off = 10;
      }
      if (this.buf.length < off + len) return;
      const payload = this.buf.slice(off, off + len);
      this.buf = this.buf.slice(off + len);
      if (opcode === 1 && this.onMessage) {
        this.onMessage(payload.toString("utf8"));
      }
    }
  }

  sendText(text) {
    const payload = Buffer.from(text, "utf8");
    const mask = crypto.randomBytes(4);
    let header;
    if (payload.length < 126) {
      header = Buffer.from([0x81, 0x80 | payload.length]);
    } else if (payload.length < 65536) {
      header = Buffer.alloc(4);
      header[0] = 0x81;
      header[1] = 0x80 | 126;
      header.writeUInt16BE(payload.length, 2);
    } else {
      header = Buffer.alloc(10);
      header[0] = 0x81;
      header[1] = 0x80 | 127;
      header.writeBigUInt64BE(BigInt(payload.length), 2);
    }
    const masked = Buffer.alloc(payload.length);
    for (let i = 0; i < payload.length; i++) masked[i] = payload[i] ^ mask[i % 4];
    this.sock.write(Buffer.concat([header, mask, masked]));
  }

  close() {
    try {
      this.sock.destroy();
    } catch {}
  }
}

async function main() {
  const child = spawn(DIT_EXE, ["run", "main.aardio"], {
    cwd: "d:\\project\\DitTerm",
    env: { ...process.env, DITTERM_HEADLESS: "1", DITTERM_AUTOCLOSE_MS: "25000" },
    stdio: ["ignore", "pipe", "pipe"],
  });

  let stderrBuf = "";
  child.stderr.on("data", (d) => (stderrBuf += d.toString()));

  const readyInfo = await new Promise((resolve, reject) => {
    let out = "";
    const timer = setTimeout(() => reject(new Error("Timeout waiting for DITTERM_READY. stderr=" + stderrBuf)), 8000);
    child.stdout.on("data", (d) => {
      out += d.toString();
      for (const line of out.split(/\r?\n/)) {
        if (line.startsWith("DITTERM_READY ")) {
          clearTimeout(timer);
          return resolve(JSON.parse(line.slice("DITTERM_READY ".length)));
        }
      }
    });
    child.on("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`dit exited early (${code}). out=${out} err=${stderrBuf}`));
    });
  });

  const { port, token } = readyInfo;
  console.log(`[PASS] Gateway started on 127.0.0.1:${port}`);

  try {
    // 1. Health & static assets
    const h = await httpGet(port, "/api/health");
    assert(h.status === 200 && JSON.parse(h.body.toString()).ok === true, "health check");

    for (const [p, mime] of [
      ["/", "text/html"],
      ["/styles.css", "text/css"],
      ["/app.js", "application/javascript"],
      ["/themes.js", "application/javascript"],
      ["/vendor/xterm.js", "application/javascript"],
      ["/vendor/xterm.css", "text/css"],
    ]) {
      const r = await httpGet(port, p);
      assert(r.status === 200 && r.body.length > 500, `static asset ${p} failed status=${r.status}`);
      assert((r.headers["content-type"] || "").includes(mime), `mime mismatch for ${p}: ${r.headers["content-type"]}`);
    }
    console.log("[PASS] HTTP static files & MIME types");

    // 2. Unauthorized WS rejected
    let rejected = false;
    try {
      await new MiniWs(port, "/ws?token=WRONG_TOKEN").connect();
    } catch (e) {
      rejected = e.message.includes("403");
    }
    assert(rejected, "Unauthorized WS should be rejected with 403");
    console.log("[PASS] Unauthorized WS token rejected (403)");

    // 3. Authorized WS RPC + Real ConPTY Terminal Stream
    const ws = new MiniWs(port, `/ws?token=${encodeURIComponent(token)}`);
    let reqId = 0;
    const pending = new Map();
    let termOutput = "";

    ws.onMessage = (txt) => {
      const msg = JSON.parse(txt);
      if (msg.type === "rpc.res") {
        const p = pending.get(msg.reqId);
        if (p) {
          pending.delete(msg.reqId);
          if (msg.ok) p.resolve(msg.data);
          else p.reject(new Error(msg.error));
        }
      } else if (msg.type === "term.data") {
        termOutput += Buffer.from(msg.b64, "base64").toString("utf8");
      }
    };

    const rpc = (method, params = {}) =>
      new Promise((resolve, reject) => {
        const id = ++reqId;
        pending.set(id, { resolve, reject });
        ws.sendText(JSON.stringify({ reqId: id, method, params }));
      });

    await ws.connect();
    const boot = await rpc("app.bootstrap");
    assert(boot.engine === "hpsocket" && Array.isArray(boot.shells) && boot.shells.length >= 2, "bootstrap hpsocket");
    console.log(`[PASS] app.bootstrap engine=${boot.engine} (shells=${boot.shells.length})`);

    // Open ConPTY cmd session
    const opened = await rpc("term.open", {
      termId: "e2e_t1",
      type: "local",
      shell: "cmd",
      name: "E2E CMD",
      cols: 100,
      rows: 28,
    });
    assert(opened.pid > 0, "term.open pid");
    await rpc("term.resize", { termId: "e2e_t1", cols: 120, rows: 35 });

    // Wait briefly for prompt, send echo command
    await new Promise((r) => setTimeout(r, 350));
    ws.sendText(
      JSON.stringify({
        method: "term.input",
        params: { termId: "e2e_t1", b64: Buffer.from("echo DITTERM_E2E_VERIFIED_777\r\n").toString("base64") },
      })
    );

    const deadline = Date.now() + 6000;
    while (Date.now() < deadline && !termOutput.includes("DITTERM_E2E_VERIFIED_777")) {
      await new Promise((r) => setTimeout(r, 50));
    }
    assert(termOutput.includes("DITTERM_E2E_VERIFIED_777"), "ConPTY WS stream missing marker; got len=" + termOutput.length);
    console.log(`[PASS] Live ConPTY WS I/O + resize verified (streamed ${termOutput.length} bytes)`);

    // Save log test
    const saved = await rpc("log.save", { fileName: "e2e_test.log", content: termOutput });
    assert(saved.path && fs.existsSync(saved.path), "log.save file exists");
    fs.unlinkSync(saved.path);
    console.log("[PASS] log.save verified");

    await rpc("term.close", { termId: "e2e_t1" });
    ws.close();

    // Shutdown cleanly
    const sd = await httpGet(port, `/api/shutdown?token=${encodeURIComponent(token)}`);
    assert(sd.status === 200, "shutdown status 200");
    const exitCode = await new Promise((r) => child.on("exit", r));
    assert(exitCode === 0, "clean exit code 0, got " + exitCode);
    console.log("[PASS] Clean shutdown (exit=0)");
    console.log("ALL_PHASE1_E2E_TESTS_PASSED");
  } finally {
    try {
      child.kill();
    } catch {}
  }
}

main().catch((e) => {
  console.error("E2E FAILED:", e);
  process.exit(1);
});
