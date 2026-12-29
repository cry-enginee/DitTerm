// Phase 5 End-to-End Integration Test:
// 1. Mock RFB 3.8 VNC Server (VNC Auth DES bit-reversed challenge, Raw/CopyRect/DesktopSize, Pointer/Key/CutText/Bell)
// 2. Real DitTerm Gateway (hpsocket + vncSession + phase5 RPC) E2E test (wrong password + valid auth + band splitting)
// 3. Standalone Single-File DitTerm.exe (DITPK01) verification inside isolated empty TEMP dir (Zero D:\dit dependency!)

import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DIT_BIN = "D:\\dit\\runtime\\distribuild\\bin\\dit.exe";
const STANDALONE_EXE = path.join(ROOT, "dist", "DitTerm.exe");

// ---- Minimal FIPS 46-3 DES ECB Oracle (BigInt 64-bit) for RFB Security Type 2 verification ----
const DES_PC1 = [57,49,41,33,25,17,9,1,58,50,42,34,26,18,10,2,59,51,43,35,27,19,11,3,60,52,44,36,63,55,47,39,31,23,15,7,62,54,46,38,30,22,14,6,61,53,45,37,29,21,13,5,28,20,12,4];
const DES_PC2 = [14,17,11,24,1,5,3,28,15,6,21,10,23,19,12,4,26,8,16,7,27,20,13,2,41,52,31,37,47,55,30,40,51,45,33,48,44,49,39,56,34,53,46,42,50,36,29,32];
const DES_SHIFTS = [1,1,2,2,2,2,2,2,1,2,2,2,2,2,2,1];
const DES_IP = [58,50,42,34,26,18,10,2,60,52,44,36,28,20,12,4,62,54,46,38,30,22,14,6,64,56,48,40,32,24,16,8,57,49,41,33,25,17,9,1,59,51,43,35,27,19,11,3,61,53,45,37,29,21,13,5,63,55,47,39,31,23,15,7];
const DES_FP = [40,8,48,16,56,24,64,32,39,7,47,15,55,23,63,31,38,6,46,14,54,22,62,30,37,5,45,13,53,21,61,29,36,4,44,12,52,20,60,28,35,3,43,11,51,19,59,27,34,2,42,10,50,18,58,26,33,1,41,9,49,17,57,25];
const DES_E = [32,1,2,3,4,5,4,5,6,7,8,9,8,9,10,11,12,13,12,13,14,15,16,17,16,17,18,19,20,21,20,21,22,23,24,25,24,25,26,27,28,29,28,29,30,31,32,1];
const DES_P = [16,7,20,21,29,12,28,17,1,15,23,26,5,18,31,10,2,8,24,14,32,27,3,9,19,13,30,6,22,11,4,25];
const DES_S = [
  [14,4,13,1,2,15,11,8,3,10,6,12,5,9,0,7, 0,15,7,4,14,2,13,1,10,6,12,11,9,5,3,8, 4,1,14,8,13,6,2,11,15,12,9,7,3,10,5,0, 15,12,8,2,4,9,1,7,5,11,3,14,10,0,6,13],
  [15,1,8,14,6,11,3,4,9,7,2,13,12,0,5,10, 3,13,4,7,15,2,8,14,12,0,1,10,6,9,11,5, 0,14,7,11,10,4,13,1,5,8,12,6,9,3,2,15, 13,8,10,1,3,15,4,2,11,6,7,12,0,5,14,9],
  [10,0,9,14,6,3,15,5,1,13,12,7,11,4,2,8, 13,7,0,9,3,4,6,10,2,8,5,14,12,11,15,1, 13,6,4,9,8,15,3,0,11,1,2,12,5,10,14,7, 1,10,13,0,6,9,8,7,4,15,14,3,11,5,2,12],
  [7,13,14,3,0,6,9,10,1,2,8,5,11,12,4,15, 13,8,11,5,6,15,0,3,4,7,2,12,1,10,14,9, 10,6,9,0,12,11,7,13,15,1,3,14,5,2,8,4, 3,15,0,6,10,1,13,8,9,4,5,11,12,7,2,14],
  [2,12,4,1,7,10,11,6,8,5,3,15,13,0,14,9, 14,11,2,12,4,7,13,1,5,0,15,10,3,9,8,6, 4,2,1,11,10,13,7,8,15,9,12,5,6,3,0,14, 11,8,12,7,1,14,2,13,6,15,0,9,10,4,5,3],
  [12,1,10,15,9,2,6,8,0,13,3,4,14,7,5,11, 10,15,4,2,7,12,9,5,6,1,13,14,0,11,3,8, 9,14,15,5,2,8,12,3,7,0,4,10,1,13,11,6, 4,3,2,12,9,5,15,10,11,14,1,7,6,0,8,13],
  [4,11,2,14,15,0,8,13,3,12,9,7,5,10,6,1, 13,0,11,7,4,9,1,10,14,3,5,12,2,15,8,6, 1,4,11,13,12,3,7,14,10,15,6,8,0,5,9,2, 6,11,13,8,1,4,10,7,9,5,0,15,14,2,3,12],
  [13,2,8,4,6,15,11,1,10,9,3,14,5,0,12,7, 1,15,13,8,10,3,7,4,12,5,6,11,0,14,9,2, 7,11,4,1,9,12,14,2,0,6,10,13,15,3,5,8, 2,1,14,7,4,10,8,13,15,12,9,0,3,5,6,11]
];

function permuteBits(valBig, srcWidth, table) {
  let out = 0n;
  for (let i = 0; i < table.length; i++) {
    const bit = (valBig >> BigInt(srcWidth - table[i])) & 1n;
    out = (out << 1n) | bit;
  }
  return out;
}

function desEncryptBlock(blockBuf, keyBuf) {
  const k64 = BigInt("0x" + keyBuf.toString("hex"));
  const p64 = BigInt("0x" + blockBuf.toString("hex"));
  const k56 = permuteBits(k64, 64, DES_PC1);
  let C = k56 >> 28n;
  let D = k56 & 0xfffffffn;
  const subkeys = [];
  for (let r = 0; r < 16; r++) {
    const sh = BigInt(DES_SHIFTS[r]);
    C = ((C << sh) | (C >> (28n - sh))) & 0xfffffffn;
    D = ((D << sh) | (D >> (28n - sh))) & 0xfffffffn;
    subkeys.push(permuteBits((C << 28n) | D, 56, DES_PC2));
  }
  const ip = permuteBits(p64, 64, DES_IP);
  let L = ip >> 32n;
  let R = ip & 0xffffffffn;
  for (let r = 0; r < 16; r++) {
    const exp = permuteBits(R, 32, DES_E) ^ subkeys[r];
    let sOut = 0n;
    for (let box = 0; box < 8; box++) {
      const six = Number((exp >> BigInt((7 - box) * 6)) & 0x3fn);
      const row = ((six & 0x20) >> 4) | (six & 1);
      const col = (six >> 1) & 0xf;
      sOut = (sOut << 4n) | BigInt(DES_S[box][row * 16 + col]);
    }
    const fVal = permuteBits(sOut, 32, DES_P);
    const nextR = L ^ fVal;
    L = R;
    R = nextR;
  }
  const cipher = permuteBits((R << 32n) | L, 64, DES_FP);
  return Buffer.from(cipher.toString(16).padStart(16, "0"), "hex");
}

function vncEncryptChallenge(password, challenge16) {
  const pwBytes = Buffer.from(password, "utf8");
  const k8 = Buffer.alloc(8, 0);
  for (let i = 0; i < Math.min(8, pwBytes.length); i++) {
    let b = pwBytes[i], rev = 0;
    for (let bit = 0; bit < 8; bit++) {
      if (b & (1 << bit)) rev |= 1 << (7 - bit);
    }
    k8[i] = rev;
  }
  return Buffer.concat([
    desEncryptBlock(challenge16.subarray(0, 8), k8),
    desEncryptBlock(challenge16.subarray(8, 16), k8),
  ]);
}

// Verify DES oracle against FIPS 46-3 vector
{
  const check = desEncryptBlock(Buffer.from("0123456789abcdef", "hex"), Buffer.from("133457799bbcdff1", "hex"));
  assert.strictEqual(check.toString("hex"), "85e813540f0ab405", "DES oracle FIPS 46-3 vector mismatch");
}

// ---- Minimal RFB 3.8 Mock VNC Server ----
function createMockVncServer(expectedPassword) {
  const receivedPointer = [];
  const receivedKeys = [];
  const receivedCutText = [];
  const receivedEncodings = [];
  let clientPixelFormat = null;
  let activeSock = null;

  const srv = net.createServer((sock) => {
    activeSock = sock;
    let buf = Buffer.alloc(0);
    let stage = "VER";
    let challenge = crypto.randomBytes(16);
    let needUpdateCount = 0;

    sock.write(Buffer.from("RFB 003.008\n", "ascii"));

    sock.on("data", (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      while (true) {
        if (stage === "VER") {
          if (buf.length < 12) return;
          const ver = buf.subarray(0, 12).toString("ascii");
          buf = buf.subarray(12);
          assert.strictEqual(ver, "RFB 003.008\n");
          sock.write(Buffer.from([1, 2])); // 1 security type: Type 2 VNC Auth
          stage = "SEC_CHOICE";
        } else if (stage === "SEC_CHOICE") {
          if (buf.length < 1) return;
          const st = buf[0];
          buf = buf.subarray(1);
          assert.strictEqual(st, 2);
          sock.write(challenge);
          stage = "VNC_RESP";
        } else if (stage === "VNC_RESP") {
          if (buf.length < 16) return;
          const resp = buf.subarray(0, 16);
          buf = buf.subarray(16);
          const expected = vncEncryptChallenge(expectedPassword, challenge);
          if (!resp.equals(expected)) {
            const msg = Buffer.from("Invalid VNC password");
            const failPkt = Buffer.alloc(8 + msg.length);
            failPkt.writeUInt32BE(1, 0);
            failPkt.writeUInt32BE(msg.length, 4);
            msg.copy(failPkt, 8);
            sock.end(failPkt);
            return;
          }
          const okPkt = Buffer.alloc(4, 0);
          sock.write(okPkt);
          stage = "CLIENT_INIT";
        } else if (stage === "CLIENT_INIT") {
          if (buf.length < 1) return;
          buf = buf.subarray(1);
          const desktopName = Buffer.from("DitTerm-VNC-Box", "utf8");
          const si = Buffer.alloc(24 + desktopName.length, 0);
          si.writeUInt16BE(160, 0);
          si.writeUInt16BE(120, 2);
          si[4] = 32; si[5] = 24; si[6] = 0; si[7] = 1;
          si.writeUInt16BE(255, 8); si.writeUInt16BE(255, 10); si.writeUInt16BE(255, 12);
          si[14] = 16; si[15] = 8; si[16] = 0;
          si.writeUInt32BE(desktopName.length, 20);
          desktopName.copy(si, 24);
          sock.write(si);
          stage = "MSGS";
        } else if (stage === "MSGS") {
          if (buf.length < 1) return;
          const t = buf[0];
          if (t === 0) {
            if (buf.length < 20) return;
            clientPixelFormat = buf.subarray(4, 20);
            buf = buf.subarray(20);
          } else if (t === 2) {
            if (buf.length < 4) return;
            const cnt = buf.readUInt16BE(2);
            if (buf.length < 4 + cnt * 4) return;
            for (let i = 0; i < cnt; i++) {
              receivedEncodings.push(buf.readInt32BE(4 + i * 4));
            }
            buf = buf.subarray(4 + cnt * 4);
          } else if (t === 3) {
            if (buf.length < 10) return;
            const inc = buf[1];
            buf = buf.subarray(10);
            needUpdateCount++;
            if (inc === 0 && needUpdateCount === 1) {
              // First full update: send Raw rect (10,20,16x16), CopyRect (40,20,16x16 from 10,20), plus Bell & ServerCutText
              const rawPx = Buffer.alloc(16 * 16 * 4);
              for (let p = 0; p < rawPx.length; p += 4) {
                rawPx[p] = 0x11; rawPx[p + 1] = 0x88; rawPx[p + 2] = 0xee; rawPx[p + 3] = 0x00;
              }
              const hdr = Buffer.alloc(4);
              hdr[0] = 0; hdr.writeUInt16BE(2, 2);
              const r1Hdr = Buffer.alloc(12);
              r1Hdr.writeUInt16BE(10, 0); r1Hdr.writeUInt16BE(20, 2);
              r1Hdr.writeUInt16BE(16, 4); r1Hdr.writeUInt16BE(16, 6);
              r1Hdr.writeInt32BE(0, 8);
              const r2Hdr = Buffer.alloc(16);
              r2Hdr.writeUInt16BE(40, 0); r2Hdr.writeUInt16BE(20, 2);
              r2Hdr.writeUInt16BE(16, 4); r2Hdr.writeUInt16BE(16, 6);
              r2Hdr.writeInt32BE(1, 8);
              r2Hdr.writeUInt16BE(10, 12); r2Hdr.writeUInt16BE(20, 14);
              const bell = Buffer.from([2]);
              const cut = Buffer.from("REMOTE_VNC_CLIP", "utf8");
              const cutPkt = Buffer.alloc(8 + cut.length, 0);
              cutPkt[0] = 3;
              cutPkt.writeUInt32BE(cut.length, 4);
              cut.copy(cutPkt, 8);
              sock.write(Buffer.concat([hdr, r1Hdr, rawPx, r2Hdr, bell, cutPkt]));
            }
          } else if (t === 4) {
            if (buf.length < 8) return;
            receivedKeys.push({ down: !!buf[1], keysym: buf.readUInt32BE(4) });
            buf = buf.subarray(8);
          } else if (t === 5) {
            if (buf.length < 6) return;
            receivedPointer.push({ mask: buf[1], x: buf.readUInt16BE(2), y: buf.readUInt16BE(4) });
            buf = buf.subarray(6);
          } else if (t === 6) {
            if (buf.length < 8) return;
            const len = buf.readUInt32BE(4);
            if (buf.length < 8 + len) return;
            receivedCutText.push(buf.subarray(8, 8 + len).toString("utf8"));
            buf = buf.subarray(8 + len);
          } else {
            return;
          }
        }
      }
    });
  });

  function sendResizeAndLargeUpdate(w, h) {
    if (!activeSock) throw new Error("No active mock VNC socket");
    const hdr = Buffer.alloc(4);
    hdr[0] = 0; hdr.writeUInt16BE(2, 2); // 2 rects: DesktopSize + large Raw
    const ds = Buffer.alloc(12);
    ds.writeUInt16BE(0, 0); ds.writeUInt16BE(0, 2);
    ds.writeUInt16BE(w, 4); ds.writeUInt16BE(h, 6);
    ds.writeInt32BE(-223, 8);
    const rHdr = Buffer.alloc(12);
    rHdr.writeUInt16BE(0, 0); rHdr.writeUInt16BE(0, 2);
    rHdr.writeUInt16BE(w, 4); rHdr.writeUInt16BE(h, 6);
    rHdr.writeInt32BE(0, 8);
    // 320 * 120 * 4 = 153,600 bytes (> 131,072 band threshold -> forces multi-band splitting)
    const bigRaw = Buffer.alloc(w * h * 4, 0x5a);
    activeSock.write(Buffer.concat([hdr, ds, rHdr, bigRaw]));
  }

  return {
    srv,
    receivedPointer,
    receivedKeys,
    receivedCutText,
    receivedEncodings,
    getPixelFormat: () => clientPixelFormat,
    sendResizeAndLargeUpdate,
  };
}

// ---- Pure-Node RFC 6455 WebSocket RPC Client (Node 18 compatible) ----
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
          const hdr = this.buf.subarray(0, idx).toString("utf8");
          this.buf = this.buf.subarray(idx + 4);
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
      const payload = this.buf.subarray(off, off + len);
      this.buf = this.buf.subarray(off + len);
      if (opcode === 1 && this.onMessage) this.onMessage(payload.toString("utf8"));
    }
  }
  sendText(text) {
    const payload = Buffer.from(text, "utf8");
    const mask = crypto.randomBytes(4);
    let header;
    if (payload.length < 126) {
      header = Buffer.from([0x81, 0x80 | payload.length]);
    } else if (payload.length <= 65535) {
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
    try { this.sock.destroy(); } catch {}
  }
}

async function connectWsRpc(port, token) {
  const ws = new MiniWs(port, `/ws?token=${encodeURIComponent(token)}`);
  let seq = 1;
  const pending = new Map();
  const events = [];
  const waiters = [];

  ws.onMessage = (raw) => {
    const msg = JSON.parse(raw);
    if (msg.type === "rpc.res" && msg.reqId && pending.has(msg.reqId)) {
      const p = pending.get(msg.reqId);
      pending.delete(msg.reqId);
      if (msg.ok) p.resolve(msg.data);
      else p.reject(new Error(msg.error || "rpc error"));
      return;
    }
    events.push(msg);
    for (let i = waiters.length - 1; i >= 0; i--) {
      if (waiters[i].pred(msg)) {
        const w = waiters.splice(i, 1)[0];
        w.resolve(msg);
      }
    }
  };

  await ws.connect();

  function rpc(method, params = {}) {
    const reqId = `r_${seq++}`;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(reqId);
        reject(new Error(`RPC timeout: ${method}`));
      }, 10000);
      pending.set(reqId, {
        resolve: (d) => { clearTimeout(timer); resolve(d); },
        reject: (e) => { clearTimeout(timer); reject(e); },
      });
      ws.sendText(JSON.stringify({ reqId, method, params }));
    });
  }

  function waitEvent(pred, timeoutMs = 6000) {
    const existing = events.find(pred);
    if (existing) return Promise.resolve(existing);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("Event wait timeout")), timeoutMs);
      waiters.push({
        pred,
        resolve: (m) => { clearTimeout(timer); resolve(m); },
      });
    });
  }

  return { ws, rpc, waitEvent, events };
}

function httpGet(port, p) {
  return new Promise((res, rej) => {
    http.get(`http://127.0.0.1:${port}${p}`, (r) => {
      let body = "";
      r.on("data", (c) => (body += c));
      r.on("end", () => res({ status: r.statusCode, body }));
    }).on("error", rej);
  });
}

async function waitHealth(port, timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const r = await httpGet(port, "/api/health");
      if (r.status === 200) return JSON.parse(r.body);
    } catch {}
    await new Promise((r) => setTimeout(r, 120));
  }
  throw new Error(`Health timeout on port ${port}`);
}

async function testVncAgainstBackend() {
  console.log("[Phase5 Test 1/2] VNC Client RFB 3.8 + DES Auth + Framebuffer + Input E2E ...");
  const vncMock = createMockVncServer("s3cr3t!");
  await new Promise((res) => vncMock.srv.listen(0, "127.0.0.1", res));
  const vncPort = vncMock.srv.address().port;

  const gwPort = 54410 + Math.floor(Math.random() * 400);
  const gwToken = "p5_vnc_tok_" + Date.now();
  const proc = spawn(DIT_BIN, ["run", path.join(ROOT, "main.aardio")], {
    cwd: ROOT,
    env: {
      ...process.env,
      DITTERM_HEADLESS: "1",
      DITTERM_PORT: String(gwPort),
      DITTERM_TOKEN: gwToken,
      DITTERM_AUTOCLOSE_MS: "25000",
    },
  });
  let gwLog = "";
  proc.stdout.on("data", (d) => (gwLog += d.toString()));
  proc.stderr.on("data", (d) => (gwLog += d.toString()));

  try {
    const h = await waitHealth(gwPort);
    assert.strictEqual(h.ok, true);
    assert.strictEqual(h.version, "1.0.0");

    const client = await connectWsRpc(gwPort, gwToken);

    // 1. Verify wrong VNC password fails cleanly via SecurityResult
    await assert.rejects(
      () => client.rpc("vnc.open", { host: "127.0.0.1", port: vncPort, password: "wrong!" }),
      /认证失败|Invalid VNC password/
    );

    // 2. Connect with valid VNC password
    const opened = await client.rpc("vnc.open", {
      host: "127.0.0.1",
      port: vncPort,
      password: "s3cr3t!",
      name: "MockVNC",
    });
    assert.strictEqual(opened.width, 160);
    assert.strictEqual(opened.height, 120);
    assert.strictEqual(opened.desktopName, "DitTerm-VNC-Box");

    // 3. Wait for initial Raw, CopyRect, Bell, Clipboard, FrameEnd events
    const rawEv = await client.waitEvent((m) => m.type === "vnc.event" && m.kind === "raw" && m.x === 10 && m.y === 20);
    assert.deepStrictEqual(vncMock.receivedEncodings.slice(0, 3), [0, 1, -223]);
    assert.strictEqual(rawEv.w, 16);
    assert.strictEqual(rawEv.h, 16);
    const px = Buffer.from(rawEv.b64, "base64");
    assert.strictEqual(px.length, 16 * 16 * 4);
    assert.strictEqual(px[0], 0x11);
    assert.strictEqual(px[1], 0x88);
    assert.strictEqual(px[2], 0xee);

    const copyEv = await client.waitEvent((m) => m.type === "vnc.event" && m.kind === "copyRect");
    assert.strictEqual(copyEv.x, 40);
    assert.strictEqual(copyEv.srcX, 10);

    await client.waitEvent((m) => m.type === "vnc.event" && m.kind === "bell");
    const clipEv = await client.waitEvent((m) => m.type === "vnc.event" && m.kind === "clipboard");
    assert.strictEqual(clipEv.text, "REMOTE_VNC_CLIP");

    // 4. Send Pointer, Key & CutText events
    await client.rpc("vnc.pointer", { vncId: opened.vncId, mask: 1, x: 55, y: 77 });
    await client.rpc("vnc.key", { vncId: opened.vncId, down: true, keysym: 0xffe3 });
    await client.rpc("vnc.clipboard", { vncId: opened.vncId, text: "CLIP_TO_REMOTE" });
    await new Promise((r) => setTimeout(r, 100));

    assert.deepStrictEqual(vncMock.receivedPointer[0], { mask: 1, x: 55, y: 77 });
    assert.deepStrictEqual(vncMock.receivedKeys[0], { down: true, keysym: 0xffe3 });
    assert.deepStrictEqual(vncMock.receivedCutText[0], "CLIP_TO_REMOTE");

    // 5. DesktopSize resize + large Raw rect (>131KB) band splitting
    vncMock.sendResizeAndLargeUpdate(320, 120);
    const rszEv = await client.waitEvent((m) => m.type === "vnc.event" && m.kind === "resize" && m.width === 320);
    assert.strictEqual(rszEv.height, 120);
    await client.waitEvent((m) => m.type === "vnc.event" && m.kind === "raw" && m.w === 320 && (m.y + m.h) === 120);
    const bands = client.events.filter((m) => m.type === "vnc.event" && m.kind === "raw" && m.w === 320);
    assert.ok(bands.length >= 2, `Expected multi-band raw split for 320x120, got ${bands.length}`);
    const totalRows = bands.reduce((acc, b) => acc + b.h, 0);
    assert.strictEqual(totalRows, 120);

    await client.rpc("vnc.close", { vncId: opened.vncId });
    client.ws.close();
    console.log("  -> Mock VNC RFB 3.8 + DES Auth + Band Splitting PASSED");
  } catch (err) {
    console.error("  GW_LOG:", gwLog);
    console.error("  MOCK_ENC:", vncMock.receivedEncodings, "PF:", vncMock.getPixelFormat()?.toString("hex"));
    throw err;
  } finally {
    await httpGet(gwPort, `/api/shutdown?token=${gwToken}`).catch(() => {});
    proc.kill();
    vncMock.srv.close();
  }
}

async function testIsolatedStandaloneExe() {
  console.log("[Phase5 Test 2/2] Isolated Single-File DitTerm.exe + Portable Mode + GUI WebView2 ...");
  assert.ok(fs.existsSync(STANDALONE_EXE), `Missing standalone exe: ${STANDALONE_EXE}`);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "ditterm-p5-iso-"));
  const isoExe = path.join(tmpDir, "DitTerm.exe");
  fs.copyFileSync(STANDALONE_EXE, isoExe);

  const isoEnv = {
    SYSTEMROOT: process.env.SYSTEMROOT,
    WINDIR: process.env.WINDIR,
    TEMP: process.env.TEMP,
    TMP: process.env.TMP,
    USERPROFILE: process.env.USERPROFILE,
    APPDATA: process.env.APPDATA,
    LOCALAPPDATA: process.env.LOCALAPPDATA,
    ComSpec: process.env.ComSpec,
    PATH: "C:\\Windows\\System32;C:\\Windows",
  };

  // A. Headless verification with zero D:\dit dependency
  const port = 54910 + Math.floor(Math.random() * 400);
  const token = "iso_p5_" + Date.now();
  const proc = spawn(isoExe, [], {
    cwd: tmpDir,
    env: {
      ...isoEnv,
      DITTERM_HEADLESS: "1",
      DITTERM_PORT: String(port),
      DITTERM_TOKEN: token,
      DITTERM_AUTOCLOSE_MS: "20000",
    },
  });

  try {
    const health = await waitHealth(port, 10000);
    assert.strictEqual(health.engine, "hpsocket");
    assert.strictEqual(health.version, "1.0.0");

    const idx = await httpGet(port, "/");
    assert.strictEqual(idx.status, 200);
    assert.ok(idx.body.includes("DitTerm v1.0.0"));
    assert.ok(idx.body.includes('data-proto="vnc"'));

    const p5 = await httpGet(port, "/phase5.js");
    assert.strictEqual(p5.status, 200);
    assert.ok(p5.body.includes("connectVncTab"));

    const client = await connectWsRpc(port, token);
    const boot = await client.rpc("app.bootstrap", {});
    assert.strictEqual(boot.version, "1.0.0");
    assert.ok(boot.shells.length > 0);

    // Test ConPTY local terminal inside standalone exe
    const term = await client.rpc("term.open", {
      type: "local",
      shell: "cmd",
      cols: 90,
      rows: 24,
    });
    assert.ok(term.termId);
    client.ws.sendText(JSON.stringify({
      method: "term.input",
      params: { termId: term.termId, b64: Buffer.from("echo STANDALONE_PTY_OK\r\n").toString("base64") },
    }));
    let accOut = "";
    await client.waitEvent((m) => {
      if (m.type === "term.data" && m.termId === term.termId) {
        accOut += Buffer.from(m.b64, "base64").toString("utf8");
        return accOut.includes("STANDALONE_PTY_OK");
      }
      return false;
    }, 8000);
    await client.rpc("term.close", { termId: term.termId });

    // Test DIT multi-language script eval (aardio using stdlib) inside standalone exe
    const evRes = await client.rpc("auto.runScript", {
      lang: "aardio",
      code: 'import string; io.print("ISO_EVAL_" ++ string.upper("ok")); return "RET_OK";',
    });
    assert.strictEqual(evRes.ok, true, `Eval failed: ${JSON.stringify(evRes)}`);
    assert.ok((evRes.logs || []).join("\n").includes("ISO_EVAL_OK"), `Unexpected eval logs: ${JSON.stringify(evRes)}`);
    assert.strictEqual(evRes.result, "RET_OK");

    // Test portable data persistence beside DitTerm.exe
    const savedCfg = await client.rpc("settings.save", { settings: { fontSize: 16 } });
    assert.strictEqual(savedCfg.settings.fontSize, 16);
    assert.ok(fs.existsSync(path.join(tmpDir, "data", "settings.json")), "Portable settings.json not created beside exe");
    assert.ok(fs.existsSync(path.join(tmpDir, "data", "sessions.json")), "Portable sessions.json not created beside exe");
    client.ws.close();
  } finally {
    await httpGet(port, `/api/shutdown?token=${token}`).catch(() => {});
    await new Promise((r) => setTimeout(r, 400));
    try { proc.kill(); } catch {}
  }

  // B. Real GUI WebView2 autoclose launch from isolated temp dir
  const guiPort = 54950 + Math.floor(Math.random() * 200);
  const guiExit = await new Promise((resolve, reject) => {
    const g = spawn(isoExe, [], {
      cwd: tmpDir,
      env: {
        ...isoEnv,
        DITTERM_PORT: String(guiPort),
        DITTERM_AUTOCLOSE_MS: "2500",
      },
    });
    const timer = setTimeout(() => {
      try { g.kill(); } catch {}
      reject(new Error("GUI standalone exe autoclose timed out"));
    }, 10000);
    g.on("exit", (code) => {
      clearTimeout(timer);
      resolve(code);
    });
  });
  assert.strictEqual(guiExit, 0, `Standalone GUI exited with code ${guiExit}`);

  fs.rmSync(tmpDir, { recursive: true, force: true });
  console.log("  -> Isolated Standalone DitTerm.exe (Zero D:\\dit + ConPTY + dit.eval + GUI WebView2) PASSED");
}

(async () => {
  await testVncAgainstBackend();
  await testIsolatedStandaloneExe();
  console.log("\nALL_PHASE5_E2E_TESTS_PASSED");
})().catch((err) => {
  console.error("PHASE5_E2E_FAILED:", err);
  process.exit(1);
});
