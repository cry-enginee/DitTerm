// DitTerm Phase 4 UI Module:
// SSH Tunnels (-L/-R/-D + Topology), Remote Host Monitor Bar, Macro Recorder & Snippets,
// DIT Multi-Language Script Workbench, Network & Ops Toolbox (Ping/Tracert/DNS/Scan/Net/Diff/Crypto) & HTTP/WebDAV File Share.
(() => {
  "use strict";

  const api = window.DitTermAPI;
  if (!api) return;
  const { $, toArr, escHtml, strToB64, b64ToBytes, showToast, rpc, sendFireAndForget, getActiveTab, openTerminalTab, onWsMessage } = api;

  const p4 = {
    tunnels: [],
    tunnelTimer: null,
    monitorEnabled: false,
    monitorTimer: null,
    monitorBusy: false,
    autoDoc: { snippets: [], macros: [], scripts: [] },
    recording: false,
    recSteps: [],
    recLastTick: 0,
    activeToolTab: "ping",
    activePingId: null,
    pingReplies: [],
    pingLines: [],
  };

  function formatBytes(n) {
    n = Number(n) || 0;
    if (n < 1024) return `${n} B`;
    if (n < 1048576) return `${(n / 1024).toFixed(1)} KB`;
    if (n < 1073741824) return `${(n / 1048576).toFixed(1)} MB`;
    return `${(n / 1073741824).toFixed(2)} GB`;
  }

  function splitHostPort(val, defHost, defPort) {
    const s = String(val || "").trim();
    const idx = s.lastIndexOf(":");
    if (idx > 0 && /^\d+$/.test(s.slice(idx + 1))) {
      return { host: s.slice(0, idx), port: Number(s.slice(idx + 1)) };
    }
    return { host: s || defHost, port: Number(defPort) || 0 };
  }

  // ---- 1. SSH Tunnels (-L / -R / -D) ----
  function updateTunnelTopologyPreview() {
    const mode = $("tunMode").value;
    const sshHp = splitHostPort($("tunSshHost").value, "ssh-host", 22);
    const sshUser = $("tunSshUser").value.trim() || "root";
    const bindHp = splitHostPort($("tunBind").value, "127.0.0.1", 8080);
    const tgtHp = splitHostPort($("tunTarget").value, "127.0.0.1", 80);

    $("tunTargetWrap").style.display = mode === "dynamic" ? "none" : "";
    $("tunBindLabel").textContent = mode === "remote" ? "远端绑定 (IP:Port)" : "本地监听 (IP:Port)";
    $("tunTargetLabel").textContent = mode === "remote" ? "本地回源目标 (Host:Port)" : "远端内网目标 (Host:Port)";

    if (mode === "local") {
      $("topoLeft").innerHTML = `💻 Local App<br/><code>${escHtml(bindHp.host)}:${bindHp.port}</code>`;
      $("topoArrow1").textContent = "───▶";
      $("topoMid").innerHTML = `🔐 SSH Tunnel (-L)<br/><code>${escHtml(sshUser)}@${escHtml(sshHp.host)}:${sshHp.port}</code>`;
      $("topoArrow2").textContent = "───▶";
      $("topoRight").innerHTML = `🎯 Remote Target<br/><code>${escHtml(tgtHp.host)}:${tgtHp.port}</code>`;
    } else if (mode === "remote") {
      $("topoLeft").innerHTML = `🌐 Remote Client<br/><code>${escHtml(bindHp.host)}:${bindHp.port}</code>`;
      $("topoArrow1").textContent = "───▶";
      $("topoMid").innerHTML = `🔐 SSH Tunnel (-R)<br/><code>${escHtml(sshUser)}@${escHtml(sshHp.host)}:${sshHp.port}</code>`;
      $("topoArrow2").textContent = "───▶";
      $("topoRight").innerHTML = `💻 Local Service<br/><code>${escHtml(tgtHp.host)}:${tgtHp.port}</code>`;
    } else {
      $("topoLeft").innerHTML = `🌐 Apps / Browser<br/><code>SOCKS5 ${escHtml(bindHp.host)}:${bindHp.port}</code>`;
      $("topoArrow1").textContent = "───▶";
      $("topoMid").innerHTML = `🔐 SSH Proxy (-D)<br/><code>${escHtml(sshUser)}@${escHtml(sshHp.host)}:${sshHp.port}</code>`;
      $("topoArrow2").textContent = "───▶";
      $("topoRight").innerHTML = `🌍 Any Remote Host<br/><code>Dynamic Routing</code>`;
    }
  }

  async function refreshTunnels() {
    try {
      const res = await rpc("tunnel.list", {});
      p4.tunnels = toArr(res.tunnels);
      renderTunnelList();
    } catch (e) {
      showToast("加载隧道列表失败: " + e.message);
    }
  }

  function renderTunnelList() {
    const el = $("tunnelList");
    if (p4.tunnels.length === 0) {
      el.innerHTML = `<div class="compact-empty">暂无 SSH 隧道规则，请在上方创建 (-L / -R / -D)</div>`;
      return;
    }
    el.innerHTML = p4.tunnels
      .map((t) => {
        const modeTag = t.mode === "remote" ? "-R 远程" : t.mode === "dynamic" ? "-D SOCKS5" : "-L 本地";
        const routeStr =
          t.mode === "dynamic"
            ? `${t.bindHost}:${t.bindPort} ➔ SOCKS5 via ${t.sshUser}@${t.sshHost}:${t.sshPort}`
            : `${t.bindHost}:${t.bindPort} ⇄ ${t.targetHost}:${t.targetPort} (via ${t.sshUser}@${t.sshHost}:${t.sshPort})`;
        const stats = t.running
          ? `活跃:${t.activeConns} | 累计:${t.totalConns} | ↑${formatBytes(t.bytesIn)} ↓${formatBytes(t.bytesOut)}`
          : "未启动";
        return `
        <div class="vault-row">
          <div class="vault-row-meta">
            <div style="display:flex;align-items:center;gap:6px;">
              <span class="dot ${t.running ? "dot-ok" : "dot-idle"}"></span>
              <b>${escHtml(t.name)}</b>
              <span class="session-badge">${escHtml(modeTag)}</span>
            </div>
            <code>${escHtml(routeStr)} | ${escHtml(stats)}</code>
          </div>
          <div style="display:flex;gap:5px;">
            ${
              t.running
                ? `<button class="btn-secondary" style="height:26px;padding:0 10px;" data-tun-act="stop" data-id="${escHtml(t.id)}">■ 停止</button>`
                : `<button class="btn-primary" style="height:26px;padding:0 10px;" data-tun-act="start" data-id="${escHtml(t.id)}">▶ 启动</button>`
            }
            <button class="mini-btn" data-tun-act="del" data-id="${escHtml(t.id)}" title="删除">✕</button>
          </div>
        </div>`;
      })
      .join("");
  }

  // ---- 2. Remote Host Live Telemetry Bar (F7.1) ----
  function setMonitorMeter(barId, textId, pct, label) {
    const bar = $(barId);
    const num = Math.max(0, Math.min(100, Number(pct) || 0));
    bar.style.width = `${num}%`;
    bar.classList.remove("warn", "danger");
    if (num >= 85) bar.classList.add("danger");
    else if (num >= 65) bar.classList.add("warn");
    $(textId).textContent = label;
  }

  async function sampleActiveMonitor() {
    if (!p4.monitorEnabled || p4.monitorBusy) return;
    const tab = getActiveTab();
    if (!tab || tab.config.type !== "ssh" || tab.status !== "running") return;
    p4.monitorBusy = true;
    try {
      const m = await rpc("monitor.sample", { termId: tab.id });
      $("monHost").textContent = m.hostname || tab.config.host;
      setMonitorMeter("monCpuBar", "monCpuText", m.cpuPct, `${m.cpuPct}%`);
      setMonitorMeter("monMemBar", "monMemText", m.memPct, `${m.memUsedMb}/${m.memTotalMb}MB (${m.memPct}%)`);
      $("monDiskText").textContent = `${m.diskUsedGb}/${m.diskTotalGb}GB (${m.diskPct})`;
      $("monNetText").textContent = `↓${m.rxKbps} ↑${m.txKbps} KB/s`;
      $("monLoadText").textContent = m.load1 || "-";
    } catch {
      $("monLoadText").textContent = "N/A";
    } finally {
      p4.monitorBusy = false;
    }
  }

  function setMonitorEnabled(on) {
    p4.monitorEnabled = !!on;
    $("remoteMonitorBar").classList.toggle("hidden", !p4.monitorEnabled);
    clearInterval(p4.monitorTimer);
    if (p4.monitorEnabled) {
      sampleActiveMonitor();
      p4.monitorTimer = setInterval(sampleActiveMonitor, 3500);
    }
    const tab = getActiveTab();
    if (tab && window.DitTermPhase3) setTimeout(() => api.fitTab(tab, true), 25);
  }

  // ---- 3. Macros, Snippets & DIT Multi-Language Scripts ----
  async function loadAutomation() {
    try {
      const res = await rpc("auto.load", {});
      p4.autoDoc = res.doc || { snippets: [], macros: [], scripts: [] };
      renderMacrosAndSnippets();
      renderScriptsSelect();
    } catch (e) {
      showToast("加载自动化配置失败: " + e.message);
    }
  }

  function sendTextToTargetTerminals(text) {
    const active = getActiveTab();
    if (active && active.status === "running" && window.DitTermPhase3?.handleTermInput(active, text)) {
      active.term.focus();
      return true;
    }
    if (!active || active.status !== "running") {
      showToast("请先打开并聚焦一个运行中的终端标签页");
      return false;
    }
    sendFireAndForget("term.input", { termId: active.id, b64: strToB64(text) });
    active.term.focus();
    return true;
  }

  function renderMacrosAndSnippets() {
    const macros = toArr(p4.autoDoc.macros);
    const mEl = $("macroList");
    mEl.innerHTML =
      macros.length === 0
        ? `<div class="compact-empty">暂无已录制宏</div>`
        : macros
            .map(
              (m) => `
      <div class="compact-item" data-macro-play="${escHtml(m.id)}" title="点击回放 (${toArr(m.steps).length} 步)">
        <span>▶</span>
        <span class="session-label">${escHtml(m.name)}</span>
        <span class="session-badge">${toArr(m.steps).length} 步</span>
        <button class="mini-btn" data-macro-del="${escHtml(m.id)}" title="删除宏">✕</button>
      </div>`
            )
            .join("");

    const snps = toArr(p4.autoDoc.snippets);
    const sEl = $("snippetList");
    sEl.innerHTML =
      snps.length === 0
        ? `<div class="compact-empty">暂无命令片段</div>`
        : snps
            .map(
              (s) => `
      <div class="compact-item" data-snp-run="${escHtml(s.id)}" title="${escHtml(s.command)}">
        <span>⚡</span>
        <span class="session-label">${escHtml(s.name)}</span>
        <span class="session-badge">${escHtml(s.group || "Cmd")}</span>
        <button class="mini-btn" data-snp-del="${escHtml(s.id)}" title="删除片段">✕</button>
      </div>`
            )
            .join("");
  }

  async function playMacro(macroId) {
    const m = toArr(p4.autoDoc.macros).find((x) => x.id === macroId);
    if (!m) return;
    const steps = toArr(m.steps);
    for (const st of steps) {
      if (st.delayMs > 0) await new Promise((r) => setTimeout(r, Math.min(1500, Number(st.delayMs) || 0)));
      if (!sendTextToTargetTerminals(st.text || "")) break;
    }
    showToast(`宏已回放: ${m.name}`);
  }

  function recordInput(data) {
    if (!p4.recording || !data) return;
    const now = Date.now();
    const delay = p4.recLastTick ? Math.min(1500, now - p4.recLastTick) : 0;
    p4.recLastTick = now;
    p4.recSteps.push({ text: data, delayMs: delay });
    $("macroRecSteps").textContent = `● 录制中 (${p4.recSteps.length} 步)`;
  }

  function toggleRecording(forceStopAndSave = false) {
    if (!p4.recording && !forceStopAndSave) {
      p4.recording = true;
      p4.recSteps = [];
      p4.recLastTick = Date.now();
      $("macroRecBanner").classList.remove("hidden");
      $("btnMacroRecord").textContent = "■ 停止";
      $("macroRecSteps").textContent = "● 录制中 (0 步)";
      showToast("开始录制宏：请在终端内输入命令，完成后点击停止保存");
      return;
    }
    p4.recording = false;
    $("macroRecBanner").classList.add("hidden");
    $("btnMacroRecord").textContent = "● 录制";
    if (p4.recSteps.length === 0) return showToast("未录制到任何输入");
    const name = prompt("保存宏名称:", `Macro ${new Date().toLocaleTimeString()}`);
    if (!name || !name.trim()) return;
    rpc("auto.macroUpsert", { macro: { name: name.trim(), steps: p4.recSteps } })
      .then((res) => {
        p4.autoDoc = res.doc;
        renderMacrosAndSnippets();
        showToast(`已保存宏: ${name.trim()}`);
      })
      .catch((e) => showToast("保存宏失败: " + e.message));
  }

  // DIT Script Workbench
  function renderScriptsSelect(selectedId = null) {
    const scripts = toArr(p4.autoDoc.scripts);
    const sel = $("scrSelect");
    sel.innerHTML =
      scripts.map((s) => `<option value="${escHtml(s.id)}">${escHtml(s.name)} [${escHtml(s.lang)}]</option>`).join("") +
      `<option value="">(新建脚本...)</option>`;
    const target = (selectedId && scripts.find((s) => s.id === selectedId)) || scripts[0];
    if (target) {
      sel.value = target.id;
      $("scrName").value = target.name || "";
      $("scrLang").value = target.lang || "aardio";
      $("scrCode").value = target.code || "";
    }
  }

  // ---- 4. Network Toolbox & Diff ----
  function setToolTab(tab) {
    p4.activeToolTab = tab;
    document.querySelectorAll("#toolTabStrip .proto-pill").forEach((b) =>
      b.classList.toggle("active", b.dataset.toolTab === tab)
    );
    ["ping", "dns", "scan", "localnet", "diff", "crypto"].forEach((k) => {
      $(`toolPane_${k}`).classList.toggle("hidden", k !== tab);
    });
    if (tab === "localnet") loadLocalNet();
  }

  async function loadLocalNet() {
    const listenOnly = $("chkTlListenOnly").checked;
    const filter = $("tlPortFilter").value.trim().toLowerCase();
    try {
      const res = await rpc("tools.localNet", { listenOnly });
      const lines = ["=== 本机网卡接口 (inet.adapterInfo) ==="];
      for (const a of toArr(res.adapters)) {
        lines.push(`[${a.up ? "UP" : "DOWN"}] ${a.name || "-"} | MAC=${a.mac || "-"} | MTU=${a.mtu} | ${a.description}`);
        lines.push(`    IP: ${toArr(a.ips).join(", ")}`);
      }
      lines.push("", "=== 本机 TCP / UDP 端口表 ===");
      for (const p of toArr(res.ports)) {
        const line = `${p.proto.padEnd(4)} ${p.localIp}:${p.localPort}`.padEnd(28) + `-> ${p.remoteIp}:${p.remotePort}`.padEnd(24) + `${p.state.padEnd(13)} PID=${p.pid}`;
        if (!filter || line.toLowerCase().includes(filter)) lines.push(line);
      }
      $("tlLocalNetOut").textContent = lines.join("\n");
    } catch (e) {
      $("tlLocalNetOut").textContent = "加载失败: " + e.message;
    }
  }

  function computeLineDiff(textA, textB) {
    const a = textA.split(/\r?\n/);
    const b = textB.split(/\r?\n/);
    const m = a.length;
    const n = b.length;
    // DP LCS (bounded cleanly for interactive texts)
    if (m * n > 250000) {
      return [
        { op: "-", text: `文本过大 (${m} × ${n} 行)，仅显示首尾对比` },
      ];
    }
    const dp = Array.from({ length: m + 1 }, () => new Uint32Array(n + 1));
    for (let i = m - 1; i >= 0; i--) {
      for (let j = n - 1; j >= 0; j--) {
        dp[i][j] = a[i] === b[j] ? 1 + dp[i + 1][j + 1] : Math.max(dp[i + 1][j], dp[i][j + 1]);
      }
    }
    const out = [];
    let i = 0;
    let j = 0;
    while (i < m && j < n) {
      if (a[i] === b[j]) {
        out.push({ op: " ", text: a[i] });
        i++;
        j++;
      } else if (dp[i + 1][j] >= dp[i][j + 1]) {
        out.push({ op: "-", text: a[i++] });
      } else {
        out.push({ op: "+", text: b[j++] });
      }
    }
    while (i < m) out.push({ op: "-", text: a[i++] });
    while (j < n) out.push({ op: "+", text: b[j++] });
    return out;
  }

  // ---- 5. Built-In HTTP/WebDAV File Share Server ----
  function renderShareStatus(st) {
    const banner = $("shareStatusBanner");
    const urlsBox = $("shUrlsBox");
    if (!st || !st.running) {
      banner.className = "alert-box";
      banner.textContent = "共享服务未启动。点击下方启动后即可从局域网浏览器 / curl / WebDAV 直接访问。";
      urlsBox.classList.add("hidden");
      $("btnShStart").classList.remove("hidden");
      $("btnShStop").classList.add("hidden");
      return;
    }
    banner.className = "alert-box";
    banner.innerHTML = `✅ 共享服务运行中（端口 <b>${st.port}</b>，请求数 ${st.requests}，发送 ${formatBytes(st.bytesSent)}，接收 ${formatBytes(st.bytesRecv)}）`;
    const urls = toArr(st.urls);
    urlsBox.innerHTML =
      urls.map((u) => `<div><span>访问地址：</span><code>${escHtml(u)}</code></div>`).join("") +
      (urls[0] ? `<div><span>Linux 一键拉取：</span><code>curl -O ${escHtml(urls[0])}&lt;filename&gt;</code></div>` : "");
    urlsBox.classList.remove("hidden");
    $("btnShStart").classList.add("hidden");
    $("btnShStop").classList.remove("hidden");
  }

  // ---- Bind Phase 4 Events ----
  function bindPhase4Events() {
    // Sidebar Macros tab + top toolbar button
    $("sideTabMacros").addEventListener("click", () => {
      window.DitTermPhase2?.setSideMode("macros");
      loadAutomation();
    });
    $("btnMacrosSidebar").addEventListener("click", () => {
      window.DitTermPhase2?.setSideMode("macros");
      loadAutomation();
    });

    // Macro & Snippet events
    $("btnMacroRecord").addEventListener("click", () => toggleRecording(false));
    $("btnMacroStopSave").addEventListener("click", () => toggleRecording(true));
    $("btnOpenScriptRunner").addEventListener("click", () => {
      loadAutomation().then(() => $("scriptModal").classList.remove("hidden"));
    });

    $("btnAddSnippet").addEventListener("click", async () => {
      const name = prompt("片段名称:", "查看磁盘占用");
      if (!name || !name.trim()) return;
      const command = prompt("发送命令内容:", "df -h");
      if (!command) return;
      const group = prompt("分组标签:", "Linux") || "General";
      const res = await rpc("auto.snippetUpsert", { snippet: { name: name.trim(), command, group, appendEnter: true } });
      p4.autoDoc = res.doc;
      renderMacrosAndSnippets();
    });

    $("macroList").addEventListener("click", async (ev) => {
      const del = ev.target.closest("[data-macro-del]");
      if (del) {
        ev.stopPropagation();
        const res = await rpc("auto.macroDelete", { id: del.dataset.macroDel });
        p4.autoDoc = res.doc;
        renderMacrosAndSnippets();
        return;
      }
      const play = ev.target.closest("[data-macro-play]");
      if (play) playMacro(play.dataset.macroPlay);
    });

    $("snippetList").addEventListener("click", async (ev) => {
      const del = ev.target.closest("[data-snp-del]");
      if (del) {
        ev.stopPropagation();
        const res = await rpc("auto.snippetDelete", { id: del.dataset.snpDel });
        p4.autoDoc = res.doc;
        renderMacrosAndSnippets();
        return;
      }
      const run = ev.target.closest("[data-snp-run]");
      if (run) {
        const snp = toArr(p4.autoDoc.snippets).find((x) => x.id === run.dataset.snpRun);
        if (snp) sendTextToTargetTerminals(snp.command + (snp.appendEnter !== false ? "\r" : ""));
      }
    });

    // DIT Multi-Language Script Workbench
    $("scrSelect").addEventListener("change", () => {
      const id = $("scrSelect").value;
      const s = toArr(p4.autoDoc.scripts).find((x) => x.id === id);
      if (s) {
        $("scrName").value = s.name || "";
        $("scrLang").value = s.lang || "aardio";
        $("scrCode").value = s.code || "";
      } else {
        $("scrName").value = "";
        $("scrCode").value = "";
      }
    });
    $("btnScrNew").addEventListener("click", () => {
      $("scrSelect").value = "";
      $("scrName").value = "新脚本";
      $("scrCode").value = "";
      $("scrOutput").textContent = "";
    });
    $("btnScrSave").addEventListener("click", async () => {
      const res = await rpc("auto.scriptUpsert", {
        script: {
          id: $("scrSelect").value || undefined,
          name: $("scrName").value.trim() || "未命名脚本",
          lang: $("scrLang").value,
          code: $("scrCode").value,
        },
      });
      p4.autoDoc = res.doc;
      renderScriptsSelect();
      showToast("脚本已保存");
    });
    $("btnScrDelete").addEventListener("click", async () => {
      const id = $("scrSelect").value;
      if (!id || !confirm("确定删除该脚本？")) return;
      const res = await rpc("auto.scriptDelete", { id });
      p4.autoDoc = res.doc;
      renderScriptsSelect();
    });
    $("btnScrRun").addEventListener("click", async () => {
      $("scrOutput").textContent = "Running inside DIT VM...";
      try {
        const res = await rpc("auto.runScript", { lang: $("scrLang").value, code: $("scrCode").value });
        const lines = [];
        if (res.logs && res.logs.length > 0) lines.push(...res.logs);
        if (res.ok) {
          lines.push(`\n[RETURN] ${res.result || "(null)"}  (${res.elapsedMs} ms)`);
        } else {
          lines.push(`\n[ERROR] ${res.error}  (${res.elapsedMs} ms)`);
        }
        $("scrOutput").textContent = lines.join("\n");
      } catch (e) {
        $("scrOutput").textContent = "执行失败: " + e.message;
      }
    });

    // Tunnels Modal
    $("btnTunnels").addEventListener("click", () => {
      $("tunnelModal").classList.remove("hidden");
      updateTunnelTopologyPreview();
      window.DitTermPhase2?.populateVaultSelect($("tunSshCred"), "");
      refreshTunnels();
      clearInterval(p4.tunnelTimer);
      p4.tunnelTimer = setInterval(() => {
        if (!$("tunnelModal").classList.contains("hidden")) refreshTunnels();
        else clearInterval(p4.tunnelTimer);
      }, 2500);
    });
    ["tunMode", "tunSshHost", "tunSshUser", "tunBind", "tunTarget"].forEach((id) => {
      $(id).addEventListener("input", updateTunnelTopologyPreview);
      $(id).addEventListener("change", updateTunnelTopologyPreview);
    });
    $("btnTunSave").addEventListener("click", async () => {
      const sshHp = splitHostPort($("tunSshHost").value, "", 22);
      if (!sshHp.host) return showToast("请填写 SSH 服务器地址");
      const bindHp = splitHostPort($("tunBind").value, "127.0.0.1", 8080);
      const tgtHp = splitHostPort($("tunTarget").value, "127.0.0.1", 80);
      try {
        const res = await rpc("tunnel.upsert", {
          tunnel: {
            id: $("tunEditId").value || undefined,
            name: $("tunName").value.trim() || `${$("tunMode").value.toUpperCase()} :${bindHp.port}`,
            mode: $("tunMode").value,
            host: sshHp.host,
            port: sshHp.port || 22,
            user: $("tunSshUser").value.trim() || "root",
            credentialId: $("tunSshCred").value || "",
            bindHost: bindHp.host,
            bindPort: bindHp.port,
            targetHost: tgtHp.host,
            targetPort: tgtHp.port,
          },
        });
        p4.tunnels = toArr(res.tunnels);
        renderTunnelList();
        showToast("隧道规则已保存");
      } catch (e) {
        showToast("保存隧道失败: " + e.message);
      }
    });
    const startTunnelWithHostKey = async (id, pw, hostKeyAction = "") => {
      const res = await rpc("tunnel.start", { id, password: pw || undefined, hostKeyAction: hostKeyAction || undefined });
      if (res && res.needHostKeyConfirm && res.hostKey && window.DitTermPhase2) {
        const decision = await window.DitTermPhase2.confirmHostKey(res.hostKey);
        if (decision === "trust" || decision === "ignore") {
          return startTunnelWithHostKey(id, pw, decision);
        }
        showToast("已取消启动隧道（主机密钥未信任）");
        return;
      }
      p4.tunnels = toArr(res.tunnels);
      renderTunnelList();
      showToast("SSH 隧道已启动！");
    };
    $("tunnelList").addEventListener("click", async (ev) => {
      const btn = ev.target.closest("[data-tun-act]");
      if (!btn) return;
      const act = btn.dataset.tunAct;
      const id = btn.dataset.id;
      try {
        if (act === "start") {
          const pw = $("tunSshPass").value;
          await startTunnelWithHostKey(id, pw);
        } else if (act === "stop") {
          const res = await rpc("tunnel.stop", { id });
          p4.tunnels = toArr(res.tunnels);
          renderTunnelList();
        } else if (act === "del") {
          const res = await rpc("tunnel.delete", { id });
          p4.tunnels = toArr(res.tunnels);
          renderTunnelList();
        }
      } catch (e) {
        showToast("隧道操作失败: " + e.message, 3500);
      }
    });

    // Remote Monitor Bar toggle
    $("btnToggleMonitor").addEventListener("click", () => setMonitorEnabled(!p4.monitorEnabled));
    $("btnMonClose").addEventListener("click", () => setMonitorEnabled(false));
    $("btnMonRefreshNow").addEventListener("click", sampleActiveMonitor);
    api.onTabChange((tab) => {
      const isSsh = !!(tab && tab.config && tab.config.type === "ssh");
      $("btnToggleMonitor").classList.toggle("hidden", !isSsh);
      if (isSsh && p4.monitorEnabled) {
        sampleActiveMonitor();
      } else if (!isSsh && p4.monitorEnabled) {
        $("remoteMonitorBar").classList.add("hidden");
      } else if (isSsh && p4.monitorEnabled) {
        $("remoteMonitorBar").classList.remove("hidden");
      }
    });

    // Toolbox Modal
    $("btnToolbox").addEventListener("click", () => {
      $("toolsModal").classList.remove("hidden");
      setToolTab(p4.activeToolTab);
    });
    $("toolTabStrip").addEventListener("click", (ev) => {
      const b = ev.target.closest("[data-tool-tab]");
      if (b) setToolTab(b.dataset.toolTab);
    });
    const renderPingLive = () => {
      const shown = p4.pingReplies.slice(-60);
      const maxRtt = Math.max(10, ...shown.map((r) => Number(r.rtt) || 0));
      $("tlPingChart").innerHTML = shown
        .map((r) =>
          r.ok
            ? `<div class="ping-bar" style="height:${Math.max(12, Math.round(((r.rtt || 1) / maxRtt) * 100))}%" title="seq=${r.seq} ${r.rtt}ms"></div>`
            : `<div class="ping-bar fail" title="seq=${r.seq} timeout"></div>`
        )
        .join("");
      const outEl = $("tlPingOut");
      outEl.textContent = p4.pingLines.join("\n");
      outEl.scrollTop = outEl.scrollHeight;
    };

    onWsMessage((msg) => {
      if (!msg || !msg.pingId || msg.pingId !== p4.activePingId) return;
      if (msg.type === "tools.pingReply" && msg.reply) {
        const r = msg.reply;
        p4.pingReplies.push(r);
        p4.pingLines.push(
          r.ok
            ? `  seq=${r.seq} reply from ${r.ip}: time=${r.rtt}ms TTL=${r.ttl}`
            : `  seq=${r.seq} Request timed out (status=${r.status})`
        );
        renderPingLive();
      } else if (msg.type === "tools.pingDone") {
        const s = msg.summary;
        if (s && s.sent > 0) {
          p4.pingLines.push(
            "",
            `Stats${msg.stopped ? " (Stopped)" : ""}: Sent=${s.sent}, Received=${s.recv}, Loss=${s.lossPct}%, Min=${s.minMs}ms, Avg=${s.avgMs}ms, Max=${s.maxMs}ms`
          );
          renderPingLive();
        }
        p4.activePingId = null;
        $("btnTlPing").textContent = "▶ Ping";
      }
    });

    document.querySelectorAll('#toolsModal [data-close-modal="toolsModal"]').forEach((btn) => {
      btn.addEventListener("click", () => {
        if (p4.activePingId) {
          sendFireAndForget("tools.pingStop", { pingId: p4.activePingId });
          p4.activePingId = null;
          $("btnTlPing").textContent = "▶ Ping";
        }
      });
    });

    $("btnTlPing").addEventListener("click", async () => {
      if (p4.activePingId) {
        await rpc("tools.pingStop", { pingId: p4.activePingId }).catch(() => {});
        return;
      }
      const rawCnt = $("tlPingCount").value.trim();
      const count = rawCnt === "" ? 4 : Math.max(0, Math.min(100, Number(rawCnt) || 0));
      const intervalMs = Number($("tlPingInterval")?.value) || 1000;
      p4.pingReplies = [];
      p4.pingLines = ["Resolving & starting Ping..."];
      $("tlPingChart").innerHTML = "";
      $("tlPingOut").textContent = p4.pingLines[0];
      try {
        const started = await rpc("tools.pingStart", {
          host: $("tlPingHost").value.trim(),
          count,
          intervalMs,
          timeoutMs: 1500,
          prevPingId: p4.activePingId || undefined,
        });
        p4.activePingId = started.pingId;
        p4.pingLines = [
          `Pinging ${started.host} [${started.resolvedIp}] (${started.count === 0 ? "continuous" : started.count + " packets"}, interval=${started.intervalMs}ms):`,
          "",
        ];
        $("btnTlPing").textContent = "■ 停止";
        renderPingLive();
      } catch (e) {
        p4.activePingId = null;
        $("btnTlPing").textContent = "▶ Ping";
        $("tlPingOut").textContent = "Ping 失败: " + e.message;
      }
    });
    $("btnTlTracert").addEventListener("click", async () => {
      $("tlPingOut").textContent = "Tracing route (up to 20 hops)...";
      $("tlPingChart").innerHTML = "";
      try {
        const res = await rpc("tools.tracert", { host: $("tlPingHost").value.trim(), maxHops: 20 });
        const lines = [`Traceroute to ${res.host} [${res.targetIp}]:`, ""];
        for (const h of toArr(res.hops)) {
          lines.push(`  ${String(h.ttl).padStart(2)}  ${h.timeout ? "*  Request timed out" : `${h.ip.padEnd(18)} ${h.rtt} ms`}`);
        }
        $("tlPingOut").textContent = lines.join("\n");
      } catch (e) {
        $("tlPingOut").textContent = "Tracert 失败: " + e.message;
      }
    });
    $("btnTlDns").addEventListener("click", async () => {
      $("tlDnsOut").textContent = "Querying DNS...";
      try {
        const res = await rpc("tools.dns", {
          domain: $("tlDnsDomain").value.trim(),
          qtype: $("tlDnsType").value,
          server: $("tlDnsServer").value,
        });
        const lines = [`DNS ${res.qtype} query for ${res.domain} via ${res.server} (${res.elapsedMs} ms):`, ""];
        const ans = toArr(res.answers);
        if (ans.length === 0) lines.push("  (No matching records)");
        for (const a of ans) lines.push(`  ${a.name}  TTL=${a.ttl}  ${a.type}  ${a.data}`);
        $("tlDnsOut").textContent = lines.join("\n");
      } catch (e) {
        $("tlDnsOut").textContent = "DNS 查询失败: " + e.message;
      }
    });
    $("btnTlScan").addEventListener("click", async () => {
      $("tlScanSummary").textContent = "正在并发扫描端口...";
      $("tlScanResults").innerHTML = "";
      try {
        const res = await rpc("tools.scanPorts", {
          target: $("tlScanTarget").value.trim(),
          ports: $("tlScanPorts").value.trim(),
        });
        const hits = toArr(res.openPorts);
        $("tlScanSummary").textContent = `完成：共探测 ${res.hostCount} 台主机 × ${res.portCount} 个端口 (${res.elapsedMs} ms)，发现 ${hits.length} 个开放端口`;
        $("tlScanResults").innerHTML =
          hits.length === 0
            ? `<div class="compact-empty">未发现开放端口</div>`
            : hits
                .map(
                  (h) => `
          <div class="vault-row">
            <div class="vault-row-meta"><b>${escHtml(h.ip)}:${h.port}</b><code>Service: ${escHtml(h.service || "TCP Open")}</code></div>
            <div style="display:flex;gap:4px;">
              ${h.port === 22 ? `<button class="mini-btn" data-scan-conn="ssh" data-ip="${escHtml(h.ip)}" data-port="${h.port}">SSH 连接</button>` : ""}
              <button class="mini-btn" data-scan-conn="raw" data-ip="${escHtml(h.ip)}" data-port="${h.port}">Raw 连接</button>
            </div>
          </div>`
                )
                .join("");
      } catch (e) {
        $("tlScanSummary").textContent = "扫描失败: " + e.message;
      }
    });
    $("tlScanResults").addEventListener("click", (ev) => {
      const btn = ev.target.closest("[data-scan-conn]");
      if (!btn) return;
      $("toolsModal").classList.add("hidden");
      openTerminalTab({
        type: btn.dataset.scanConn,
        host: btn.dataset.ip,
        port: Number(btn.dataset.port),
        name: `${btn.dataset.scanConn.toUpperCase()} ${btn.dataset.ip}:${btn.dataset.port}`,
      });
    });

    $("btnTlLocalNet").addEventListener("click", loadLocalNet);
    $("chkTlListenOnly").addEventListener("change", loadLocalNet);
    $("tlPortFilter").addEventListener("input", loadLocalNet);

    // Diff tool
    const loadDiffSide = async (targetId) => {
      const picked = await rpc("dialog.pickFile", { title: "选择对比文件" });
      if (!picked?.path) return;
      const file = await rpc("tools.readLocalFile", { path: picked.path });
      $(targetId).value = new TextDecoder("utf-8", { fatal: false }).decode(b64ToBytes(file.b64 || ""));
    };
    $("btnDiffLoadA").addEventListener("click", () => loadDiffSide("diffTextA"));
    $("btnDiffLoadB").addEventListener("click", () => loadDiffSide("diffTextB"));
    $("btnDiffRun").addEventListener("click", () => {
      const diff = computeLineDiff($("diffTextA").value, $("diffTextB").value);
      $("diffOutput").innerHTML = diff
        .map(
          (d) =>
            `<div class="diff-line ${d.op === "+" ? "diff-add" : d.op === "-" ? "diff-del" : "diff-eq"}">${escHtml(d.op + " " + d.text)}</div>`
        )
        .join("");
    });

    // Crypto / Codec tool
    $("btnCryHash").addEventListener("click", async () => {
      const r = await rpc("tools.crypto", { op: "hash", input: $("tlCryInput").value });
      $("tlCryOut").textContent = `MD5:    ${r.md5}\nSHA1:   ${r.sha1}\nSHA256: ${r.sha256}\nSHA512: ${r.sha512}\nBase64: ${r.b64Encode}`;
    });
    $("btnCryB64Dec").addEventListener("click", async () => {
      const r = await rpc("tools.crypto", { op: "b64dec", input: $("tlCryInput").value.trim() });
      $("tlCryOut").textContent = r.output;
    });
    $("btnCryUrl").addEventListener("click", () => {
      const v = $("tlCryInput").value;
      let dec = "";
      try { dec = decodeURIComponent(v); } catch { dec = "(invalid percent encoding)"; }
      $("tlCryOut").textContent = `URL Encode:\n${encodeURIComponent(v)}\n\nURL Decode:\n${dec}`;
    });
    $("btnCryJson").addEventListener("click", () => {
      try {
        $("tlCryOut").textContent = JSON.stringify(JSON.parse($("tlCryInput").value), null, 2);
      } catch (e) {
        $("tlCryOut").textContent = "JSON 解析错误: " + e.message;
      }
    });
    $("btnCryGenPass").addEventListener("click", async () => {
      const r = await rpc("tools.crypto", { op: "genpass", length: 20 });
      $("tlCryOut").textContent = `Random Strong Password (20 chars):\n${r.password}`;
    });

    // Built-in File Share Server Modal
    $("btnFileShare").addEventListener("click", async () => {
      $("shareModal").classList.remove("hidden");
      const st = await rpc("share.status", {});
      renderShareStatus(st);
    });
    $("btnShPickDir").addEventListener("click", async () => {
      const r = await rpc("dialog.pickFolder", { title: "选择要分享的本地文件夹" });
      if (r?.path) $("shRootDir").value = r.path;
    });
    $("btnShStart").addEventListener("click", async () => {
      const rootDir = $("shRootDir").value.trim();
      if (!rootDir) {
        return showToast("请先选择要共享的本地文件夹", 3000);
      }
      try {
        const st = await rpc("share.start", {
          rootDir,
          bindIp: $("shBindIp").value,
          port: Number($("shPort").value) || 0,
          readOnly: $("shReadOnly").value === "1",
          username: $("shUser").value.trim(),
          password: $("shPass").value,
        });
        renderShareStatus(st);
        showToast(`文件共享服务已启动 (端口 ${st.port})`);
      } catch (e) {
        showToast("启动共享服务失败: " + e.message, 3500);
      }
    });
    $("btnShStop").addEventListener("click", async () => {
      const st = await rpc("share.stop", {});
      renderShareStatus(st);
      showToast("文件共享服务已停止");
    });
  }

  window.DitTermPhase4 = {
    recordInput,
    loadAutomation,
  };

  bindPhase4Events();
})();
