// Phase 4 End-to-End Integration Test:
// Tests Tunnels CRUD, Macros/Snippets/DIT Multi-Lang Scripts (aardio/lua/js/php),
// Network Toolbox (Ping, DNS, Port Scanner, Local Net & Ports, Crypto), and Built-In HTTP/WebDAV Share Server.

import { spawn } from "node:child_process";
import http from "node:http";
import net from "node:net";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const DIT_EXE = "D:\\dit\\runtime\\distribuild\\bin\\dit.exe";

function assert(cond, msg) {
  if (!cond) throw new Error("ASSERT FAILED: " + msg);
}

function httpReq(port, reqPath, method = "GET", body = null, headers = {}) {
  return new Promise((resolve, reject) => {
    const hdrs = { ...headers };
    if (body !== null && hdrs["Content-Length"] === undefined) {
      hdrs["Content-Length"] = Buffer.byteLength(body);
    }
    const req = http.request({ host: "127.0.0.1", port, path: reqPath, method, headers: hdrs }, (res) => {
      const chunks = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
    });
    req.on("error", reject);
    if (body !== null) req.write(body);
    req.end();
  });
}

class MiniWs {
  constructor(port, wsPath) {
    this.port = port;
    this.path = wsPath;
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
  // Temp share dir + mock TCP target for port scanner
  const tmpShareDir = path.join("d:\\project\\DitTerm\\data", "_e2e_share");
  fs.mkdirSync(tmpShareDir, { recursive: true });
  fs.writeFileSync(path.join(tmpShareDir, "hello.txt"), "SHARE_SEED_DATA", "utf8");

  const scanTargetSrv = net.createServer((s) => s.end());
  await new Promise((r) => scanTargetSrv.listen(0, "127.0.0.1", r));
  const scanOpenPort = scanTargetSrv.address().port;

  const child = spawn(DIT_EXE, ["run", "main.aardio"], {
    cwd: "d:\\project\\DitTerm",
    env: { ...process.env, DITTERM_HEADLESS: "1", DITTERM_AUTOCLOSE_MS: "30000" },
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
    // 1. /phase4.js static asset
    const r4 = await httpReq(port, "/phase4.js");
    assert(r4.status === 200 && r4.body.length > 5000, "/phase4.js served");
    console.log("[PASS] /phase4.js static asset served via hpsocket");

    const ws = new MiniWs(port, `/ws?token=${encodeURIComponent(token)}`);
    let reqId = 0;
    const pending = new Map();
    const wsEvents = [];
    ws.onMessage = (txt) => {
      const msg = JSON.parse(txt);
      if (msg.type === "rpc.res") {
        const p = pending.get(msg.reqId);
        if (p) {
          pending.delete(msg.reqId);
          if (msg.ok) p.resolve(msg.data);
          else p.reject(new Error(msg.error));
        }
      } else {
        wsEvents.push({ ts: Date.now(), msg });
      }
    };
    const rpc = (method, params = {}) =>
      new Promise((resolve, reject) => {
        const id = ++reqId;
        pending.set(id, { resolve, reject });
        ws.sendText(JSON.stringify({ reqId: id, method, params }));
      });
    await ws.connect();

    // 2. DIT Multi-Language Automation Scripts + Snippets + Macros
    const auto0 = await rpc("auto.load");
    assert(Array.isArray(auto0.langs) && auto0.langs.includes("lua") && auto0.langs.includes("aardio"), "auto.langs");

    const resAar = await rpc("auto.runScript", { lang: "aardio", code: "io.print('AAR_LOG'); return 20 + 22;" });
    assert(resAar.ok && resAar.result === "42" && resAar.logs.includes("AAR_LOG"), "aardio script failed: " + JSON.stringify(resAar));

    const resLua = await rpc("auto.runScript", { lang: "lua", code: "print('LUA_LOG', 7); return 6 * 7" });
    assert(resLua.ok && resLua.result === "42" && resLua.logs[0].includes("LUA_LOG"), "lua script failed: " + JSON.stringify(resLua));

    const resJs = await rpc("auto.runScript", { lang: "js", code: "console.log('JS_LOG'); return 10 + 32;" });
    assert(resJs.ok && resJs.result === "42" && resJs.logs.includes("JS_LOG"), "js script failed: " + JSON.stringify(resJs));

    const resPhp = await rpc("auto.runScript", { lang: "php", code: "<?php return 'PHP_' . (21 * 2);" });
    assert(resPhp.ok && resPhp.result === "PHP_42", "php script failed: " + JSON.stringify(resPhp));

    // Snippets/Macros CRUD roundtrip
    const snpAdd = await rpc("auto.snippetUpsert", { snippet: { id: "e2e_snp", name: "E2E", command: "ls", group: "Test" } });
    assert(snpAdd.doc.snippets.some((s) => s.id === "e2e_snp"), "snippet upsert");
    await rpc("auto.snippetDelete", { id: "e2e_snp" });

    const macAdd = await rpc("auto.macroUpsert", { macro: { id: "e2e_mac", name: "E2E Macro", steps: [{ text: "id\r", delayMs: 10 }] } });
    assert(macAdd.doc.macros.some((m) => m.id === "e2e_mac"), "macro upsert");
    await rpc("auto.macroDelete", { id: "e2e_mac" });
    console.log("[PASS] DIT Multi-Language Scripts (aardio/lua/js/php) + Snippets + Macros");

    // 3. SSH Tunnel CRUD + non-fatal dial error check
    const tunAdd = await rpc("tunnel.upsert", {
      tunnel: { id: "e2e_tun", name: "E2E Local", mode: "local", host: "127.0.0.1", port: 1, user: "root", bindHost: "127.0.0.1", bindPort: 0, targetHost: "127.0.0.1", targetPort: 80 },
    });
    assert(tunAdd.tunnels.some((t) => t.id === "e2e_tun"), "tunnel.upsert");
    let tunFail = false;
    try {
      await rpc("tunnel.start", { id: "e2e_tun", password: "x", timeout: 1000 });
    } catch {
      tunFail = true;
    }
    assert(tunFail, "tunnel to closed SSH port should error cleanly");
    await rpc("tunnel.delete", { id: "e2e_tun" });
    console.log("[PASS] SSH Tunnel CRUD & error safety verified");

    // 4. Network Toolbox RPCs (Streaming real-time interval Ping + sync Ping)
    const pStartT0 = Date.now();
    const pStart = await rpc("tools.pingStart", { host: "127.0.0.1", count: 3, intervalMs: 350 });
    assert(pStart.pingId && pStart.resolvedIp === "127.0.0.1", "tools.pingStart");
    await new Promise((resolve, reject) => {
      const deadline = Date.now() + 6000;
      const poll = setInterval(() => {
        if (wsEvents.some((e) => e.msg.type === "tools.pingDone" && e.msg.pingId === pStart.pingId)) {
          clearInterval(poll);
          return resolve();
        }
        if (Date.now() > deadline) {
          clearInterval(poll);
          reject(new Error("Streaming tools.pingDone timed out"));
        }
      }, 30);
    });
    const pingElapsed = Date.now() - pStartT0;
    const pingReplies = wsEvents.filter((e) => e.msg.type === "tools.pingReply" && e.msg.pingId === pStart.pingId);
    const pingDone = wsEvents.find((e) => e.msg.type === "tools.pingDone" && e.msg.pingId === pStart.pingId);
    assert(pingReplies.length === 3 && pingDone.msg.summary.recv === 3, "streaming ping 3 replies");
    assert(pingElapsed >= 600, `streaming ping must pace over intervals (got ${pingElapsed}ms)`);

    const pRes = await rpc("tools.ping", { host: "127.0.0.1", count: 2, intervalMs: 50 });
    assert(pRes.sent === 2 && pRes.recv === 2, "tools.ping");

    const dRes = await rpc("tools.dns", { domain: "localhost", qtype: "A" });
    assert(dRes.answers.some((a) => a.data === "127.0.0.1"), "tools.dns localhost");

    const sRes = await rpc("tools.scanPorts", { target: "127.0.0.1", ports: `${scanOpenPort},65431`, timeoutMs: 300 });
    assert(sRes.openPorts.some((o) => o.port === scanOpenPort) && !sRes.openPorts.some((o) => o.port === 65431), "tools.scanPorts");

    const lnRes = await rpc("tools.localNet", { listenOnly: true });
    assert(lnRes.adapters.length >= 1 && lnRes.ports.some((p) => p.localPort === port), "tools.localNet includes gateway port");

    const crRes = await rpc("tools.crypto", { op: "hash", input: "DitTerm" });
    assert(crRes.sha256 === "45D8C44455E6F16B4C36D18D6949818F185674D3D667D92B75DB835331DDCDBF", "tools.crypto sha256");
    const pwRes = await rpc("tools.crypto", { op: "genpass", length: 20 });
    assert(pwRes.password && pwRes.password.length === 20, "tools.crypto genpass");
    console.log("[PASS] Network Toolbox (Ping, DNS, Port Scan, LocalNet, Crypto) verified");

    // 5. Built-In HTTP + WebDAV File Sharing Server (with Auth + RW)
    const sh = await rpc("share.start", {
      rootDir: tmpShareDir,
      bindIp: "127.0.0.1",
      port: 0,
      readOnly: false,
      username: "ops",
      password: "secret",
    });
    assert(sh.running && sh.port > 0, "share.start");
    const sPort = sh.port;

    // 401 without auth
    const unauth = await httpReq(sPort, "/");
    assert(unauth.status === 401, "share should enforce Basic Auth 401");

    const authHdr = { Authorization: "Basic " + Buffer.from("ops:secret").toString("base64") };

    // GET directory & seed file
    const dirHtml = await httpReq(sPort, "/", "GET", null, authHdr);
    assert(dirHtml.status === 200 && dirHtml.body.toString().includes("hello.txt"), "share directory HTML");
    const seedGet = await httpReq(sPort, "/hello.txt", "GET", null, authHdr);
    assert(seedGet.status === 200 && seedGet.body.toString() === "SHARE_SEED_DATA", "share GET file");

    // PUT upload + GET verify + PROPFIND WebDAV + DELETE
    const putRes = await httpReq(sPort, "/uploaded.txt", "PUT", Buffer.from("WEBDAV_UPLOAD_OK"), authHdr);
    assert(putRes.status === 201 || putRes.status === 204, "share PUT upload status=" + putRes.status);
    const getUp = await httpReq(sPort, "/uploaded.txt", "GET", null, authHdr);
    assert(getUp.status === 200 && getUp.body.toString() === "WEBDAV_UPLOAD_OK", "share GET uploaded file");

    const davRes = await httpReq(sPort, "/", "PROPFIND", null, { ...authHdr, Depth: "1" });
    assert(davRes.status === 207 && davRes.body.toString().includes("uploaded.txt"), "WebDAV PROPFIND 207");

    const delRes = await httpReq(sPort, "/uploaded.txt", "DELETE", null, authHdr);
    assert(delRes.status === 204, "WebDAV DELETE 204");

    await rpc("share.stop");
    console.log("[PASS] Built-in HTTP/WebDAV File Share Server (Auth + GET + PUT + PROPFIND + DELETE)");

    ws.close();
    await httpReq(port, `/api/shutdown?token=${encodeURIComponent(token)}`);
    const code = await new Promise((r) => child.on("exit", r));
    assert(code === 0, "clean exit 0");
    console.log("ALL_PHASE4_E2E_TESTS_PASSED");
  } finally {
    scanTargetSrv.close();
    fs.rmSync(tmpShareDir, { recursive: true, force: true });
    try {
      child.kill();
    } catch {}
  }
}

main().catch((e) => {
  console.error("PHASE4 E2E FAILED:", e);
  process.exit(1);
});
