// Phase 2 End-to-End Integration Test (hpsocket.httpServer + Vault + KeyGen + Importer + KnownHosts + SSH/SFTP error safety)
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
            return reject(new Error("WS rejected: " + hdr.split("\r\n")[0]));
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
    env: { ...process.env, DITTERM_HEADLESS: "1", DITTERM_AUTOCLOSE_MS: "30000" },
    stdio: ["ignore", "pipe", "pipe"],
  });

  let stderrBuf = "";
  child.stderr.on("data", (d) => (stderrBuf += d.toString()));

  const ready = await new Promise((resolve, reject) => {
    let out = "";
    const timer = setTimeout(() => reject(new Error("Timeout waiting for ready. stderr=" + stderrBuf)), 8000);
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
      reject(new Error(`dit exited early (${code}) err=${stderrBuf}`));
    });
  });

  const { port, token } = ready;
  assert(ready.engine === "hpsocket", "gateway engine must be hpsocket");
  console.log(`[PASS] hpsocket gateway ready on :${port}`);

  try {
    // 1. Verify /phase2.js static asset
    const rP2 = await httpGet(port, "/phase2.js");
    assert(rP2.status === 200 && rP2.body.length > 5000, "/phase2.js served");
    console.log("[PASS] /phase2.js static asset served via hpsocket");

    const ws = new MiniWs(port, `/ws?token=${encodeURIComponent(token)}`);
    let reqId = 0;
    const pending = new Map();
    ws.onMessage = (txt) => {
      const msg = JSON.parse(txt);
      if (msg.type === "rpc.res") {
        const p = pending.get(msg.reqId);
        if (p) {
          pending.delete(msg.reqId);
          if (msg.ok) p.resolve(msg.data);
          else p.reject(new Error(msg.error));
        }
      }
    };
    const rpc = (method, params = {}) =>
      new Promise((resolve, reject) => {
        const id = ++reqId;
        pending.set(id, { resolve, reject });
        ws.sendText(JSON.stringify({ reqId: id, method, params }));
      });

    await ws.connect();

    // 2. Vault RPC lifecycle (DPAPI -> Master Password -> Lock -> Unlock -> Disable -> Cleanup)
    const vAdd = await rpc("vault.upsert", {
      credential: { name: "E2E Cred", username: "ops", kind: "password", secret: "P@ss2026!" },
    });
    assert(Array.isArray(vAdd.credentials) && vAdd.credentials.length >= 1, "vault.upsert");
    const addedCred = vAdd.credentials.find((c) => c.name === "E2E Cred");
    assert(addedCred && addedCred.hasSecret === true, "vault cred present");

    await rpc("vault.setMaster", { newPassword: "MasterTestKey" });
    const vLock = await rpc("vault.lock");
    assert(vLock.status.locked === true, "vault.lock");

    let lockedBlocked = false;
    try {
      await rpc("vault.list");
    } catch {
      lockedBlocked = true;
    }
    assert(lockedBlocked, "locked vault must block list");

    const vUnl = await rpc("vault.unlock", { password: "MasterTestKey" });
    assert(vUnl.status.locked === false, "vault.unlock");
    await rpc("vault.disableMaster", { password: "MasterTestKey" });
    await rpc("vault.delete", { id: addedCred.id });
    console.log("[PASS] Vault RPC full lifecycle (DPAPI <-> AES-256-GCM Master Password)");

    // 3. KeyGen RPC (generate + list + cleanup)
    const kg = await rpc("keygen.generate", {
      name: "e2e_test_ed25519",
      comment: "e2e@ditterm",
      passphrase: "kp123",
      save: true,
    });
    assert(kg.key && kg.key.fingerprint.startsWith("SHA256:") && fs.existsSync(kg.key.privateKeyPath), "keygen file created");
    const kl = await rpc("keygen.list");
    assert(kl.keys.some((k) => k.name === "e2e_test_ed25519"), "keygen.list includes generated key");
    fs.unlinkSync(kg.key.privateKeyPath);
    fs.unlinkSync(kg.key.publicKeyPath);
    console.log(`[PASS] KeyGen RPC Ed25519 verified (${kg.key.fingerprint})`);

    // 4. Importer / Exporter RPC
    const impSsh = await rpc("import.sshConfig", {
      content: "Host e2e-bastion\n  HostName 10.9.9.9\n  User ec2-user\n  Port 2200\n",
    });
    assert(impSsh.addedSessions === 1, "import.sshConfig");
    const impMoba = await rpc("import.moba", {
      content: "[Bookmarks]\nSubRep=E2EGroup\nImgNum=42\nE2EMoba=#109#0%10.8.8.8%22%admin%0%-1\n",
    });
    assert(impMoba.addedSessions === 1, "import.moba");
    const exp = await rpc("import.exportJson");
    assert(exp.json && exp.json.includes("e2e-bastion") && exp.json.includes("E2EMoba"), "import.exportJson");

    // Clean up imported test sessions & folders
    const bootNow = await rpc("app.bootstrap");
    for (const s of bootNow.sessionsDoc.sessions || []) {
      if (s.name === "e2e-bastion" || s.name === "E2EMoba") {
        await rpc("session.delete", { id: s.id });
      }
    }
    for (const f of bootNow.sessionsDoc.folders || []) {
      if (f.name === "SSH Config" || f.name === "E2EGroup") {
        await rpc("folder.delete", { id: f.id });
      }
    }
    console.log("[PASS] Importer/Exporter RPC (~/.ssh/config + .mxtsessions + JSON)");

    // 5. Known Hosts RPC
    const khList = await rpc("knownHosts.list");
    assert(khList.path && khList.path.endsWith("known_hosts"), "knownHosts.list");
    console.log("[PASS] Known Hosts RPC verified");

    // 6. SSH connection to unreachable port returns structured error cleanly (gateway stays healthy!)
    let sshErrMsg = "";
    try {
      await rpc("term.open", {
        termId: "e2e_ssh_fail",
        type: "ssh",
        host: "127.0.0.1",
        port: 1,
        user: "root",
        password: "x",
        timeout: 1500,
      });
    } catch (e) {
      sshErrMsg = e.message;
    }
    assert(sshErrMsg.length > 0, "SSH to closed port should return clean error");
    const healthAfter = await httpGet(port, "/api/health");
    assert(healthAfter.status === 200, "Gateway remains healthy after failed SSH dial");
    console.log(`[PASS] SSH error handling clean & non-fatal (${sshErrMsg})`);

    ws.close();
    await httpGet(port, `/api/shutdown?token=${encodeURIComponent(token)}`);
    const code = await new Promise((r) => child.on("exit", r));
    assert(code === 0, "clean exit 0");
    console.log("ALL_PHASE2_E2E_TESTS_PASSED");
  } finally {
    try {
      child.kill();
    } catch {}
  }
}

main().catch((e) => {
  console.error("PHASE2 E2E FAILED:", e);
  process.exit(1);
});
