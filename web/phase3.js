// DitTerm Phase 3 UI Module: Split Panes (1/2H/2V/4), MultiExec Broadcast, Syntax Highlighting,
// Serial/Raw HEX Mode, COM Port Scanner & FTP File Browser Integration.
(() => {
  "use strict";

  const api = window.DitTermAPI;
  if (!api) return;
  const { $, state, toArr, escHtml, strToB64, showToast, rpc, sendFireAndForget, fitTab, getActiveTab, saveSettingsPatch } = api;

  const DEFAULT_HL_RULES = [
    { id: "hl_err", name: "Error / Fail", pattern: "\\b(ERROR|FATAL|CRITICAL|FAIL(?:ED)?|EXCEPTION|PANIC)\\b", color: "31;1", enabled: true },
    { id: "hl_warn", name: "Warning", pattern: "\\b(WARN(?:ING)?|DEPRECATED|TIMEOUT)\\b", color: "33;1", enabled: true },
    { id: "hl_ok", name: "Success / OK", pattern: "\\b(OK|SUCCESS|PASS(?:ED)?|CONNECTED|ACTIVE|RUNNING)\\b", color: "32;1", enabled: true },
    { id: "hl_ip", name: "IPv4 Address", pattern: "\\b(?:\\d{1,3}\\.){3}\\d{1,3}(?::\\d{1,5})?\\b", color: "36", enabled: true },
    { id: "hl_url", name: "URL", pattern: "https?:\\/\\/[^\\s'\"<>]+", color: "34;4", enabled: true },
    { id: "hl_ts", name: "Timestamp", pattern: "\\b\\d{4}-\\d{2}-\\d{2}[T ]\\d{2}:\\d{2}:\\d{2}\\b", color: "90", enabled: true },
  ];

  const p3 = {
    splitMode: "1", // "1" | "2h" | "2v" | "4"
    multiExec: false,
    meExcluded: new Set(),
    hlEnabled: true,
    hlRules: DEFAULT_HL_RULES.map((r) => ({ ...r })),
    compiledRules: [],
    ftpByTab: new Map(), // termId -> { ftpId, hostLabel, cwd, homeDir, items }
  };

  // ---- 1. Split View Manager (1 / 2H / 2V / 4-Grid) ----
  function setSplitMode(mode) {
    p3.splitMode = mode;
    document.querySelectorAll("#splitLayoutGroup .split-btn").forEach((b) =>
      b.classList.toggle("active", b.dataset.split === mode)
    );
    const host = $("termHost");
    host.classList.remove("split-2h", "split-2v", "split-4");
    if (mode !== "1") host.classList.add(`split-${mode}`);
    syncSplitLayout();
  }

  function syncSplitLayout() {
    const tabs = state.tabs;
    const isHome = state.activeTabId === "home";
    const maxSlots = p3.splitMode === "1" ? 1 : p3.splitMode === "4" ? 4 : 2;

    if (isHome || p3.splitMode === "1" || tabs.length === 0) {
      for (const t of tabs) {
        t.paneEl.classList.remove("split-visible", "split-focused");
      }
      const active = getActiveTab();
      if (active) setTimeout(() => fitTab(active, true), 20);
      return;
    }

    // Choose visible tabs: always include active tab, then fill remaining slots from tabs list
    const visible = [];
    const active = getActiveTab();
    if (active) visible.push(active);
    for (const t of tabs) {
      if (visible.length >= maxSlots) break;
      if (!visible.includes(t)) visible.push(t);
    }

    for (const t of tabs) {
      const show = visible.includes(t);
      t.paneEl.classList.toggle("split-visible", show);
      t.paneEl.classList.toggle("split-focused", t.id === state.activeTabId);
    }

    setTimeout(() => {
      for (const t of visible) fitTab(t, true);
    }, 30);
  }

  // ---- 2. MultiExec (Simultaneous Broadcast Input) ----
  function getRunningTerminalTabs() {
    return state.tabs.filter((t) => t.status === "running" && t.config.type !== "ftp" && t.config.type !== "sftp" && t.config.type !== "rdp");
  }

  function getMultiExecTargets() {
    return getRunningTerminalTabs().filter((t) => !p3.meExcluded.has(t.id));
  }

  function setMultiExec(enabled) {
    p3.multiExec = !!enabled;
    $("btnMultiExec").classList.toggle("active-toggle", p3.multiExec);
    $("multiExecBar").classList.toggle("hidden", !p3.multiExec);
    renderMultiExecTargets();
    if (p3.multiExec) {
      const count = getMultiExecTargets().length;
      showToast(`MultiExec 已开启：键盘输入将同步广播至 ${count} 个终端`);
      // If >= 2 tabs open and currently in single view, hint or auto-split 2h
      if (p3.splitMode === "1" && count >= 2) {
        setSplitMode(count >= 3 ? "4" : "2h");
      }
    }
    setTimeout(() => syncSplitLayout(), 25);
  }

  function renderMultiExecTargets() {
    if (!p3.multiExec) return;
    const running = getRunningTerminalTabs();
    const wrap = $("meTargetList");
    if (running.length === 0) {
      wrap.innerHTML = `<span class="text-muted">暂无运行中的终端标签页</span>`;
      return;
    }
    wrap.innerHTML = running
      .map((t) => {
        const checked = !p3.meExcluded.has(t.id);
        return `
        <label class="me-target-chk">
          <input type="checkbox" data-me-tab="${escHtml(t.id)}" ${checked ? "checked" : ""} />
          <span>${escHtml(t.title)}</span>
        </label>`;
      })
      .join("");
  }

  function handleTermInput(sourceTab, data) {
    if (window.DitTermPhase4 && window.DitTermPhase4.recordInput) {
      window.DitTermPhase4.recordInput(data);
    }
    if (!p3.multiExec) return false;
    if (p3.meExcluded.has(sourceTab.id)) return false;
    const targets = getMultiExecTargets();
    if (targets.length === 0) return false;
    const b64 = strToB64(data);
    for (const t of targets) {
      sendFireAndForget("term.input", { termId: t.id, b64 });
    }
    return true;
  }

  function broadcastCommandLine() {
    const inp = $("meBroadcastInput");
    const cmd = inp.value;
    const targets = getMultiExecTargets();
    if (targets.length === 0) return showToast("没有勾选任何运行中的终端");
    const b64 = strToB64(cmd + "\r");
    for (const t of targets) {
      sendFireAndForget("term.input", { termId: t.id, b64 });
    }
    inp.value = "";
  }

  // ---- 3. Terminal Syntax Highlighting (ANSI-safe) ----
  const ANSI_SPLIT_RE = /(\x1b\[[0-9;?]*[A-Za-z]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[()][A-Za-z0-9])/g;

  function compileHighlightRules() {
    p3.compiledRules = [];
    for (const r of p3.hlRules) {
      if (!r.enabled || !r.pattern) continue;
      if (String(r.pattern).length > 256) continue;
      const safeColor = /^[0-9;]{1,16}$/.test(String(r.color || "")) ? String(r.color) : "33;1";
      try {
        p3.compiledRules.push({
          re: new RegExp(r.pattern, "gi"),
          color: safeColor,
        });
      } catch {}
    }
    $("btnHighlight").classList.toggle("active-toggle", p3.hlEnabled);
  }

  function applySyntaxHighlight(text) {
    if (!p3.hlEnabled || p3.compiledRules.length === 0 || !text) return text;
    // Skip very large bulk frames or alt-screen TUI frames to keep vim/htop 100% pure
    if (text.length > 8192 || text.includes("\x1b[?1049h")) return text;

    const parts = text.split(ANSI_SPLIT_RE);
    for (let i = 0; i < parts.length; i += 2) {
      let seg = parts[i];
      if (!seg) continue;
      for (const rule of p3.compiledRules) {
        rule.re.lastIndex = 0;
        seg = seg.replace(rule.re, (m) => `\x1b[${rule.color}m${m}\x1b[0m`);
      }
      parts[i] = seg;
    }
    return parts.join("");
  }

  function bytesToHexDump(bytes) {
    let out = "\x1b[36m";
    for (let i = 0; i < bytes.length; i++) {
      out += bytes[i].toString(16).toUpperCase().padStart(2, "0") + " ";
    }
    return out + "\x1b[0m";
  }

  function writeTermOutput(tab, bytes) {
    if (!tab || !tab.term) return;
    if (tab.hexView) {
      tab.term.write(bytesToHexDump(bytes));
      return;
    }
    if (!p3.hlEnabled || p3.compiledRules.length === 0) {
      tab.term.write(bytes);
      return;
    }
    // Decode UTF-8 safely with streaming decoder per tab
    if (!tab._utf8Dec) tab._utf8Dec = new TextDecoder("utf-8", { fatal: false });
    const txt = tab._utf8Dec.decode(bytes, { stream: true });
    if (txt) tab.term.write(applySyntaxHighlight(txt));
  }

  function renderHighlightModal() {
    $("chkHlEnabled").checked = p3.hlEnabled;
    const list = $("hlRuleList");
    list.innerHTML = p3.hlRules
      .map(
        (r, idx) => `
      <div class="vault-row">
        <div class="vault-row-meta">
          <label style="display:flex;align-items:center;gap:6px;cursor:pointer;">
            <input type="checkbox" data-hl-toggle="${idx}" ${r.enabled ? "checked" : ""} />
            <b>${escHtml(r.name)}</b>
            <span class="session-badge">ANSI ${escHtml(r.color)}</span>
          </label>
          <code>${escHtml(r.pattern)}</code>
        </div>
        <button class="mini-btn" data-hl-del="${idx}" title="删除规则">✕</button>
      </div>`
      )
      .join("");
  }

  function persistHighlightSettings() {
    compileHighlightRules();
    saveSettingsPatch({
      highlightEnabled: p3.hlEnabled,
      highlightRules: p3.hlRules,
    });
  }

  // ---- 4. Serial / Raw TCP HEX Bar ----
  function attachHexBar(tab) {
    if (!tab || !tab.paneEl || tab.paneEl.querySelector(".hex-bar")) return;
    const bar = document.createElement("div");
    bar.className = "hex-bar";
    bar.innerHTML = `
      <label class="search-opt" title="以十六进制显示接收字节"><input type="checkbox" class="chk-hex-view" /> HEX 显示</label>
      <input type="text" class="inp-hex-send" placeholder="输入 HEX 字节发送（如 01 03 00 00 00 02）或文本..." />
      <label class="search-opt"><input type="checkbox" class="chk-hex-mode" checked /> HEX发送</label>
      <label class="search-opt"><input type="checkbox" class="chk-hex-crlf" /> +CRLF</label>
      <button class="btn-primary btn-hex-send" style="height:24px;padding:0 10px;font-size:11.5px;">发送</button>`;
    tab.paneEl.appendChild(bar);

    const chkView = bar.querySelector(".chk-hex-view");
    const inp = bar.querySelector(".inp-hex-send");
    const chkHex = bar.querySelector(".chk-hex-mode");
    const chkCrlf = bar.querySelector(".chk-hex-crlf");
    const btnSend = bar.querySelector(".btn-hex-send");

    chkView.addEventListener("change", () => {
      tab.hexView = chkView.checked;
      showToast(tab.hexView ? "已切换至 HEX 接收显示" : "已切换至 ASCII/UTF-8 显示", 1500);
    });

    const doSend = () => {
      const raw = inp.value.trim();
      if (!raw || tab.status !== "running") return;
      let bytes;
      if (chkHex.checked) {
        const cleaned = raw.replace(/[^0-9a-fA-F]/g, "");
        if (cleaned.length < 2 || cleaned.length % 2 !== 0) {
          return showToast("请输入偶数位合法 HEX（如 41 42 0D 0A）");
        }
        bytes = new Uint8Array(cleaned.length / 2);
        for (let i = 0; i < bytes.length; i++) {
          bytes[i] = parseInt(cleaned.slice(i * 2, i * 2 + 2), 16);
        }
      } else {
        const txt = chkCrlf.checked ? raw + "\r\n" : raw;
        bytes = new TextEncoder().encode(txt);
      }
      let bin = "";
      for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
      sendFireAndForget("term.input", { termId: tab.id, b64: btoa(bin) });
    };

    btnSend.addEventListener("click", doSend);
    inp.addEventListener("keydown", (ev) => {
      if (ev.key === "Enter") doSend();
    });
    setTimeout(() => fitTab(tab, true), 30);
  }

  // ---- 5. COM Port Discovery ----
  async function refreshComPorts(notify = true) {
    try {
      const res = await rpc("serial.listPorts", {});
      const ports = toArr(res.ports);
      const dl = $("comPortDatalist");
      dl.innerHTML = ports
        .map((p) => `<option value="${escHtml(p.portName)}">${escHtml(p.friendlyName || p.portName)}</option>`)
        .join("");
      if (ports.length > 0 && !$("sessSerialPort").value) {
        $("sessSerialPort").value = ports[0].portName;
      }
      if (notify) {
        showToast(ports.length > 0 ? `扫描到 ${ports.length} 个串口: ${ports.map((p) => p.portName).join(", ")}` : "未检测到活跃 COM 串口");
      }
    } catch (e) {
      if (notify) showToast("扫描串口失败: " + e.message);
    }
  }

  // ---- 6. FTP Graphical File Browser Integration ----
  async function connectFtpForTab(tab) {
    const hostLabel = `FTP ${tab.config.user || "anonymous"}@${tab.config.host}:${tab.config.port || 21}`;
    $("sideTabSftp").click();
    $("sftpHostLabel").textContent = `Connecting ${hostLabel}...`;
    try {
      const res = await rpc("ftp.connect", {
        ftpId: tab.id,
        sessionId: tab.config.id || "",
        name: tab.title,
        host: tab.config.host,
        port: Number(tab.config.port) || 21,
        user: tab.config.user || "anonymous",
        password: tab.config.password || "",
        passive: tab.config.passive !== false,
      });
      const ctx = {
        ftpId: res.ftpId,
        hostLabel,
        cwd: res.cwd || "/",
        homeDir: res.homeDir || "/",
        items: toArr(res.items),
      };
      p3.ftpByTab.set(tab.id, ctx);
      tab.term.writeln(`\x1b[32m[DitTerm FTP]\x1b[0m 已连接 ${hostLabel}，目录: ${ctx.cwd}（共 ${ctx.items.length} 项）`);
      renderFtpIntoSidebar(ctx);
    } catch (err) {
      $("sftpHostLabel").textContent = "FTP 连接失败";
      tab.term.writeln(`\x1b[31m[DitTerm FTP]\x1b[0m 连接失败: ${err.message}`);
      showToast("FTP 连接失败: " + err.message, 3500);
    }
  }

  function renderFtpIntoSidebar(ctx) {
    $("sftpHostLabel").textContent = ctx.hostLabel;
    $("sftpPathInput").value = ctx.cwd;
    $("sftpBadge").classList.remove("hidden");
    const listEl = $("sftpFileList");
    if (ctx.items.length === 0) {
      listEl.innerHTML = `<div class="compact-empty" style="padding:14px;">(FTP 空目录)</div>`;
      return;
    }
    const sorted = [...ctx.items].sort((a, b) => (a.isDir !== b.isDir ? (a.isDir ? -1 : 1) : a.name.localeCompare(b.name)));
    listEl.innerHTML = sorted
      .map(
        (it) => `
      <div class="sftp-row ftp-row" data-ftp-id="${escHtml(ctx.ftpId)}" data-ftp-path="${escHtml(it.path)}" data-ftp-name="${escHtml(it.name)}" data-ftp-dir="${it.isDir ? "1" : "0"}">
        <span>${it.isDir ? "📁" : "📄"}</span>
        <span class="sftp-name">${escHtml(it.name)}</span>
        <span class="sftp-size">${it.isDir ? "" : it.size + " B"}</span>
        <span class="row-actions">
          ${!it.isDir ? `<button class="mini-btn" data-ftp-act="dl" title="下载到本地">⬇</button>` : ""}
          <button class="mini-btn" data-ftp-act="del" title="删除">✕</button>
        </span>
      </div>`
      )
      .join("");
  }

  // ---- Bind Phase 3 Events ----
  function bindPhase3Events() {
    // Split layout buttons
    $("splitLayoutGroup").addEventListener("click", (ev) => {
      const btn = ev.target.closest("[data-split]");
      if (!btn) return;
      setSplitMode(btn.dataset.split);
    });

    // MultiExec controls
    $("btnMultiExec").addEventListener("click", () => setMultiExec(!p3.multiExec));
    $("btnMeExit").addEventListener("click", () => setMultiExec(false));
    $("btnMeSendAll").addEventListener("click", broadcastCommandLine);
    $("meBroadcastInput").addEventListener("keydown", (ev) => {
      if (ev.key === "Enter") broadcastCommandLine();
    });
    $("btnMeSelectAll").addEventListener("click", () => {
      p3.meExcluded.clear();
      renderMultiExecTargets();
    });
    $("meTargetList").addEventListener("change", (ev) => {
      const chk = ev.target.closest("[data-me-tab]");
      if (!chk) return;
      const tid = chk.dataset.meTab;
      if (chk.checked) p3.meExcluded.delete(tid);
      else p3.meExcluded.add(tid);
    });

    // Syntax Highlighting toggle & rules modal
    $("btnHighlight").addEventListener("click", (ev) => {
      if (ev.shiftKey) {
        renderHighlightModal();
        $("highlightModal").classList.remove("hidden");
        return;
      }
      p3.hlEnabled = !p3.hlEnabled;
      persistHighlightSettings();
      showToast(p3.hlEnabled ? "终端语法高亮已开启（右键可编辑规则）" : "终端语法高亮已关闭", 1800);
    });
    $("btnHighlight").addEventListener("contextmenu", (ev) => {
      ev.preventDefault();
      renderHighlightModal();
      $("highlightModal").classList.remove("hidden");
    });
    $("chkHlEnabled").addEventListener("change", () => {
      p3.hlEnabled = $("chkHlEnabled").checked;
      persistHighlightSettings();
    });
    $("btnHlAddRule").addEventListener("click", () => {
      const name = $("hlRuleName").value.trim();
      const pattern = $("hlRulePattern").value.trim();
      const color = $("hlRuleColor").value;
      if (!name || !pattern) return showToast("请填写规则名称与正则表达式");
      try {
        new RegExp(pattern, "gi");
      } catch (e) {
        return showToast("无效正则表达式: " + e.message);
      }
      p3.hlRules.push({ id: "hl_" + Date.now(), name, pattern, color, enabled: true });
      $("hlRuleName").value = "";
      $("hlRulePattern").value = "";
      persistHighlightSettings();
      renderHighlightModal();
    });
    $("hlRuleList").addEventListener("change", (ev) => {
      const chk = ev.target.closest("[data-hl-toggle]");
      if (!chk) return;
      const r = p3.hlRules[Number(chk.dataset.hlToggle)];
      if (r) {
        r.enabled = chk.checked;
        persistHighlightSettings();
      }
    });
    $("hlRuleList").addEventListener("click", (ev) => {
      const btn = ev.target.closest("[data-hl-del]");
      if (!btn) return;
      p3.hlRules.splice(Number(btn.dataset.hlDel), 1);
      persistHighlightSettings();
      renderHighlightModal();
    });
    $("btnHlReset").addEventListener("click", () => {
      p3.hlRules = DEFAULT_HL_RULES.map((r) => ({ ...r }));
      persistHighlightSettings();
      renderHighlightModal();
      showToast("已恢复默认高亮规则");
    });

    // Serial COM port scan button
    $("btnRefreshComPorts").addEventListener("click", () => refreshComPorts(true));

    // FTP row actions inside shared file list
    $("sftpFileList").addEventListener("click", async (ev) => {
      const btn = ev.target.closest("button[data-ftp-act]");
      if (!btn) return;
      ev.stopPropagation();
      const row = btn.closest(".ftp-row");
      if (!row) return;
      const ftpId = row.dataset.ftpId;
      const path = row.dataset.ftpPath;
      const name = row.dataset.ftpName;
      const isDir = row.dataset.ftpDir === "1";
      const act = btn.dataset.ftpAct;
      if (act === "dl") {
        try {
          const res = await rpc("ftp.downloadLocal", { ftpId, remotePath: path, fileName: name });
          showToast(`FTP 已下载至: ${res.localPath}`, 3200);
        } catch (e) {
          showToast("FTP 下载失败: " + e.message);
        }
      } else if (act === "del") {
        if (!confirm(`确定删除 FTP ${isDir ? "目录" : "文件"} ${name}?`)) return;
        try {
          await rpc("ftp.delete", { ftpId, path, isDir });
          const res = await rpc("ftp.list", { ftpId });
          const ctx = p3.ftpByTab.get(ftpId);
          if (ctx) {
            ctx.cwd = res.cwd;
            ctx.items = toArr(res.items);
            renderFtpIntoSidebar(ctx);
          }
        } catch (e) {
          showToast("FTP 删除失败: " + e.message);
        }
      }
    });
    $("sftpFileList").addEventListener("dblclick", async (ev) => {
      const row = ev.target.closest(".ftp-row");
      if (!row || row.dataset.ftpDir !== "1") return;
      const ftpId = row.dataset.ftpId;
      try {
        const res = await rpc("ftp.list", { ftpId, path: row.dataset.ftpPath });
        const ctx = p3.ftpByTab.get(ftpId);
        if (ctx) {
          ctx.cwd = res.cwd;
          ctx.items = toArr(res.items);
          renderFtpIntoSidebar(ctx);
        }
      } catch (e) {
        showToast("FTP 切换目录失败: " + e.message);
      }
    });

    // React to tab changes for Split View, MultiExec target list & FTP sidebar
    api.onTabChange((tab) => {
      renderMultiExecTargets();
      syncSplitLayout();
      if (tab && p3.ftpByTab.has(tab.id)) {
        renderFtpIntoSidebar(p3.ftpByTab.get(tab.id));
      }
    });

    // Sync highlight settings on bootstrap
    const origBoot = window.DitTermPhase2?.onBootstrap;
    if (window.DitTermPhase2) {
      window.DitTermPhase2.onBootstrap = (boot) => {
        if (origBoot) origBoot(boot);
        if (boot?.settings) {
          if (boot.settings.highlightEnabled !== undefined) p3.hlEnabled = !!boot.settings.highlightEnabled;
          if (Array.isArray(boot.settings.highlightRules) && boot.settings.highlightRules.length > 0) {
            p3.hlRules = boot.settings.highlightRules;
          }
        }
        compileHighlightRules();
      };
    }

    compileHighlightRules();
  }

  window.DitTermPhase3 = {
    setSplitMode,
    syncSplitLayout,
    setMultiExec,
    handleTermInput,
    writeTermOutput,
    applySyntaxHighlight,
    attachHexBar,
    refreshComPorts,
    connectFtpForTab,
  };

  bindPhase3Events();
})();
