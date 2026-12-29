// Phase 3 End-to-End Integration Test:
// Tests real Telnet RFC 854 IAC negotiation (NAWS + TTYPE + stream), Raw TCP binary echo,
// Serial COM discovery & error safety, RDP .rdp profile generation (DPAPI password 51),
// and static /phase3.js serving via hpsocket.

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
    http
      .get({ host: "127.0.0.1", port, path }, (res) => {
        const chunks = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
      })
      .on("error", reject);
  });
}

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
          `GET ${this.path} HTTP/1.1\r\nHost: 127.0.0.1:${this.port}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: ${key}\r\nSec-WebSocket-Version: 13\r\n\r\n`
        );
      });
      this.sock = sock;
      sock.on("data", (chunk) => {
        this.buf = Buffer.concat([this.buf, chunk]);
        if (!this.upgraded) {
          const idx = this.buf.indexOf("\r\n\r\n");
          if (idx === -1) return;
          const hdr = this.buf.slice(0, idx).toString("utf8");
          this.buf = this.buf.slice(idx + 4);
          if (!hdr.startsWith("HTTP/1.1 101")) {
            sock.destroy();
            return reject(new Error("WS rejected"));
          }
          this.upgraded = true;
          resolve();
        }
        this._parse();
      });
      sock.on("error", (e) => {
        if (!this.upgraded) reject(e);
      });
    });
  }
  _parse() {
    while (this.buf.length >= 2) {
      const opcode = this.buf[0] & 0x0f;
      let len = this.buf[1] & 0x7f;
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
      if (opcode === 1 && this.onMessage) this.onMessage(payload.toString("utf8"));
    }
  }
  sendText(text) {
    const payload = Buffer.from(text, "utf8");
    const mask = crypto.randomBytes(4);
    let header;
    if (payload.length < 126) {
      header = Buffer.from([0x81, 0x80 | payload.length]);
    } else {
      header = Buffer.alloc(4);
      header[0] = 0x81;
      header[1] = 0x80 | 126;
      header.writeUInt16BE(payload.length, 2);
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
  // Start local Mock Telnet Server (verifies RFC 854 IAC NAWS & TTYPE negotiation + echo)
  let sawWillNaws = false;
  let sawNawsSize = false;
  let sawTtypeReply = false;
  const telnetSrv = net.createServer((sock) => {
    // Send IAC DO NAWS (255,253,31) + IAC DO TTYPE (255,253,24) + Banner
    sock.write(Buffer.from([255, 253, 31, 255, 253, 24]));
    sock.write("TELNET_MOCK_READY\r\n");
    sock.on("data", (buf) => {
      if (buf.includes(Buffer.from([255, 251, 31]))) sawWillNaws = true;
      if (buf.includes(Buffer.from([255, 250, 31]))) sawNawsSize = true;
      if (buf.includes(Buffer.from([255, 251, 24]))) {
        // Ask client for TTYPE: IAC SB TTYPE SEND IAC SE
        sock.write(Buffer.from([255, 250, 24, 1, 255, 240]));
      }
      if (buf.toString("latin1").includes("xterm-256color")) sawTtypeReply = true;
      // Echo plain text lines back
      const txt = buf.toString("utf8");
      if (txt.includes("PING_TELNET")) sock.write("PONG_TELNET_OK\r\n");
    });
  });
  await new Promise((r) => telnetSrv.listen(0, "127.0.0.1", r));
  const telnetPort = telnetSrv.address().port;

  // Start local Mock Raw TCP Echo Server
  const rawSrv = net.createServer((sock) => {
    sock.on("data", (buf) => sock.write(buf));
  });
  await new Promise((r) => rawSrv.listen(0, "127.0.0.1", r));
  const rawPort = rawSrv.address().port;

  const child = spawn(DIT_EXE, ["run", "main.aardio"], {
    cwd: "d:\\project\\DitTerm",
    env: { ...process.env, DITTERM_HEADLESS: "1", DITTERM_AUTOCLOSE_MS: "25000" },
    stdio: ["ignore", "pipe", "pipe"],
  });

  let stderrBuf = "";
  child.stderr.on("data", (d) => (stderrBuf += d.toString()));
  const ready = await new Promise((resolve, reject) => {
    let out = "";
    const timer = setTimeout(() => reject(new Error("Timeout waiting ready: " + stderrBuf)), 8000);
    child.stdout.on("data", (d) => {
      out += d.toString();
      for (const line of out.split(/\r?\n/)) {
        if (line.startsWith("DITTERM_READY ")) {
          clearTimeout(timer);
          return resolve(JSON.parse(line.slice("DITTERM_READY ".length)));
        }
      }
    });
  });

  const { port, token } = ready;
  try {
    // 1. Verify /phase3.js served via hpsocket
    const r3 = await httpGet(port, "/phase3.js");
    assert(r3.status === 200 && r3.body.length > 5000, "/phase3.js served");
    console.log("[PASS] /phase3.js static asset served via hpsocket");

    const ws = new MiniWs(port, `/ws?token=${encodeURIComponent(token)}`);
    let reqId = 0;
    const pending = new Map();
    const outputs = new Map();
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
        const prev = outputs.get(msg.termId) || Buffer.alloc(0);
        outputs.set(msg.termId, Buffer.concat([prev, Buffer.from(msg.b64, "base64")]));
      }
    };
    const rpc = (method, params = {}) =>
      new Promise((resolve, reject) => {
        const id = ++reqId;
        pending.set(id, { resolve, reject });
        ws.sendText(JSON.stringify({ reqId: id, method, params }));
      });

    await ws.connect();

    // 2. Real Telnet RFC 854 test over hpsocket
    await rpc("term.open", { termId: "t_telnet", type: "telnet", host: "127.0.0.1", port: telnetPort, cols: 100, rows: 30 });
    await new Promise((r) => setTimeout(r, 250));
    await rpc("term.resize", { termId: "t_telnet", cols: 120, rows: 40 });
    ws.sendText(
      JSON.stringify({ method: "term.input", params: { termId: "t_telnet", b64: Buffer.from("PING_TELNET\r\n").toString("base64") } })
    );
    const dl1 = Date.now() + 3000;
    while (Date.now() < dl1 && !(outputs.get("t_telnet")?.toString("utf8") || "").includes("PONG_TELNET_OK")) {
      await new Promise((r) => setTimeout(r, 40));
    }
    const tOut = outputs.get("t_telnet")?.toString("utf8") || "";
    assert(tOut.includes("TELNET_MOCK_READY") && tOut.includes("PONG_TELNET_OK"), "Telnet I/O failed: " + tOut);
    assert(sawWillNaws && sawNawsSize && sawTtypeReply, `Telnet IAC negotiation failed naws=${sawWillNaws}/${sawNawsSize} ttype=${sawTtypeReply}`);
    await rpc("term.close", { termId: "t_telnet" });
    console.log("[PASS] Telnet RFC 854 IAC (NAWS + TTYPE + stream + resize) via hpsocket");

    // 3. Real Raw TCP transparent binary stream (including 0xFF byte!)
    await rpc("term.open", { termId: "t_raw", type: "raw", host: "127.0.0.1", port: rawPort });
    const rawPayload = Buffer.from([0x01, 0x03, 0xff, 0x00, 0xab, 0xcd]);
    ws.sendText(JSON.stringify({ method: "term.input", params: { termId: "t_raw", b64: rawPayload.toString("base64") } }));
    const dl2 = Date.now() + 3000;
    while (Date.now() < dl2 && (outputs.get("t_raw")?.length || 0) < rawPayload.length) {
      await new Promise((r) => setTimeout(r, 40));
    }
    const rOut = outputs.get("t_raw") || Buffer.alloc(0);
    assert(rOut.equals(rawPayload), "Raw TCP binary echo mismatch");
    await rpc("term.close", { termId: "t_raw" });
    console.log("[PASS] Raw TCP transparent binary echo (incl. 0xFF) via hpsocket");

    // 4. Serial COM port discovery & error safety
    const sp = await rpc("serial.listPorts");
    assert(sp && sp.ports !== undefined, "serial.listPorts");
    let comErr = "";
    try {
      await rpc("term.open", { termId: "t_ser", type: "serial", portName: "COM254", baudRate: 115200 });
    } catch (e) {
      comErr = e.message;
    }
    assert(comErr.includes("COM254"), "serial open error should report port name: " + comErr);
    console.log("[PASS] Serial COM discovery & non-existent port error handling");

    // 5. RDP profile builder (dryRun with DPAPI password 51)
    const rdp = await rpc("rdp.launch", {
      name: "E2E WinServer",
      host: "10.10.10.50",
      port: 3390,
      user: "Administrator",
      domain: "CORP",
      password: "RdpSecretPassword!",
      width: 1920,
      height: 1080,
      redirectClipboard: true,
      redirectDrives: true,
      dryRun: true,
    });
    assert(rdp.ok && rdp.rdpPath && fs.existsSync(rdp.rdpPath), "rdp file created");
    const rdpTxt = fs.readFileSync(rdp.rdpPath, "utf8");
    assert(
      rdpTxt.includes("full address:s:10.10.10.50:3390") &&
        rdpTxt.includes("username:s:CORP\\Administrator") &&
        rdpTxt.includes("password 51:b:") &&
        rdpTxt.includes("drivestoredirect:s:*"),
      "rdp file content invalid"
    );
    fs.unlinkSync(rdp.rdpPath);
    console.log("[PASS] RDP .rdp profile builder + DPAPI password 51 verified");

    ws.close();
    await httpGet(port, `/api/shutdown?token=${encodeURIComponent(token)}`);
    const code = await new Promise((r) => child.on("exit", r));
    assert(code === 0, "clean exit 0");
    console.log("ALL_PHASE3_E2E_TESTS_PASSED");
  } finally {
    telnetSrv.close();
    rawSrv.close();
    try {
      child.kill();
    } catch {}
  }
}

main().catch((e) => {
  console.error("PHASE3 E2E FAILED:", e);
  process.exit(1);
});
