// DitTerm Frontend Workbench Controller (Phase 1: Desktop Shell, Sessions, ConPTY, WSL, Themes, Search, Export)
(() => {
  "use strict";

  const params = new URLSearchParams(window.location.search);
  const TOKEN = params.get("token") || "";

  const state = {
    ws: null,
    wsReady: false,
    reqSeq: 0,
    pending: new Map(),
    version: "1.0.0",
    settings: {},
    sessionsDoc: { folders: [], sessions: [], recent: [] },
    shells: [],
    wslDistros: [],
    tabs: [], // { id, title, status, config, paneEl, term, fitAddon, searchAddon, pid, exitCode, unread }
    activeTabId: "home",
    filterText: "",
    dragTabId: null,
    vault: { mode: "dpapi", hasMasterPassword: false, locked: false, count: 0 },
    wsListeners: [],
    tabListeners: [],
  };

  // ---- DOM Helpers ----
  const $ = (id) => document.getElementById(id);
  const toArr = (v) => (Array.isArray(v) ? v : []);
  const normDoc = (d) => ({
    version: d?.version || 1,
    folders: toArr(d?.folders),
    sessions: toArr(d?.sessions),
    recent: toArr(d?.recent),
  });
  const escHtml = (s) =>
    String(s ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");

  let toastTimer = null;
  function showToast(msg, ms = 2600) {
    const el = $("toast");
    el.textContent = msg;
    el.classList.remove("hidden");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.add("hidden"), ms);
  }

  function b64ToBytes(b64) {
    const bin = atob(b64);
    const len = bin.length;
    const arr = new Uint8Array(len);
    for (let i = 0; i < len; i++) arr[i] = bin.charCodeAt(i);
    return arr;
  }

  function strToB64(str) {
    const bytes = new TextEncoder().encode(str);
    let bin = "";
    for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    return btoa(bin);
  }

  // ---- WebSocket + Promise RPC ----
  function connectWs() {
    const proto = location.protocol === "https:" ? "wss:" : "ws:";
    const wsUrl = `${proto}//${location.host}/ws?token=${encodeURIComponent(TOKEN)}`;
    const ws = new WebSocket(wsUrl);
    state.ws = ws;

    ws.onopen = async () => {
      state.wsReady = true;
      setConnStatus("ok", "Connected");
      try {
        const boot = await rpc("app.bootstrap", {});
        state.version = boot.version || "1.0.0";
        state.settings = boot.settings || {};
        state.sessionsDoc = normDoc(boot.sessionsDoc);
        state.shells = toArr(boot.shells);
        state.wslDistros = toArr(boot.wslDistros);
        if (boot.vault) state.vault = boot.vault;
        $("sbVersion").textContent = `DitTerm v${state.version}`;
        if ($("sbEngine") && boot.engine) $("sbEngine").textContent = boot.engine;
        applySettingsToUi();
        renderAll();
        if (window.DitTermPhase2 && window.DitTermPhase2.onBootstrap) {
          window.DitTermPhase2.onBootstrap(boot);
        }
      } catch (err) {
        showToast("Bootstrap 失败: " + err.message, 4000);
      }
    };

    ws.onmessage = (ev) => {
      let msg;
      try {
        msg = JSON.parse(ev.data);
      } catch {
        return;
      }
      if (msg.type === "rpc.res") {
        const p = state.pending.get(msg.reqId);
        if (!p) return;
        state.pending.delete(msg.reqId);
        if (msg.ok) p.resolve(msg.data);
        else p.reject(new Error(msg.error || "RPC error"));
        return;
      }
      if (msg.type === "term.data") {
        const tab = state.tabs.find((t) => t.id === msg.termId);
        if (tab && tab.term && msg.b64) {
          const bytes = b64ToBytes(msg.b64);
          if (window.DitTermPhase3 && window.DitTermPhase3.writeTermOutput) {
            window.DitTermPhase3.writeTermOutput(tab, bytes);
          } else {
            tab.term.write(bytes);
          }
          if (state.activeTabId !== tab.id && !tab.unread) {
            tab.unread = true;
            renderTabs();
          }
        }
        return;
      }
      if (msg.type === "term.exit") {
        const tab = state.tabs.find((t) => t.id === msg.termId);
        if (tab) {
          tab.status = "exited";
          tab.exitCode = msg.exitCode ?? 0;
          showExitBanner(tab);
          renderTabs();
          updateStatusBar();
        }
        return;
      }
      for (const fn of state.wsListeners) {
        try { fn(msg); } catch {}
      }
    };

    ws.onclose = () => {
      state.wsReady = false;
      setConnStatus("err", "Disconnected");
      for (const [, p] of state.pending) p.reject(new Error("WebSocket closed"));
      state.pending.clear();
      setTimeout(connectWs, 1200);
    };

    ws.onerror = () => {
      setConnStatus("warn", "Reconnecting...");
    };
  }

  function rpc(method, params = {}) {
    return new Promise((resolve, reject) => {
      if (!state.ws || !state.wsReady) {
        return reject(new Error("网关未连接"));
      }
      const reqId = ++state.reqSeq;
      state.pending.set(reqId, { resolve, reject });
      state.ws.send(JSON.stringify({ reqId, method, params }));
    });
  }

  function sendFireAndForget(method, params = {}) {
    if (!state.ws || !state.wsReady) return;
    state.ws.send(JSON.stringify({ method, params }));
  }

  function setConnStatus(kind, label) {
    const dot = $("sbConnDot");
    dot.className = "dot " + (kind === "ok" ? "dot-ok" : kind === "err" ? "dot-err" : "dot-warn");
    $("sbConnText").textContent = label;
  }

  // ---- Themes & Settings ----
  function getThemeObj(themeId) {
    return window.DITTERM_THEMES[themeId] || window.DITTERM_THEMES["mobaxterm-dark"];
  }

  function applyTheme(themeId) {
    const t = getThemeObj(themeId);
    const r = document.documentElement.style;
    r.setProperty("--bg-app", t.ui.bgApp);
    r.setProperty("--bg-toolbar", t.ui.bgToolbar);
    r.setProperty("--bg-sidebar", t.ui.bgSidebar);
    r.setProperty("--bg-panel", t.ui.bgPanel);
    r.setProperty("--bg-hover", t.ui.bgHover);
    r.setProperty("--bg-active", t.ui.bgActive);
    r.setProperty("--bg-tabbar", t.ui.bgTabBar);
    r.setProperty("--bg-tab", t.ui.bgTab);
    r.setProperty("--bg-tab-active", t.ui.bgTabActive);
    r.setProperty("--border", t.ui.border);
    r.setProperty("--text", t.ui.text);
    r.setProperty("--text-muted", t.ui.textMuted);
    r.setProperty("--accent", t.ui.accent);
    r.setProperty("--accent-hover", t.ui.accentHover);
    r.setProperty("--success", t.ui.success);
    r.setProperty("--warn", t.ui.warn);
    r.setProperty("--danger", t.ui.danger);

    $("sbThemeName").textContent = t.name;
    $("themeQuickSelect").value = t.id;

    for (const tab of state.tabs) {
      if (tab.term) tab.term.options.theme = t.xterm;
    }
  }

  function applySettingsToUi() {
    const s = state.settings;
    // Populate theme dropdowns
    const themeOpts = Object.values(window.DITTERM_THEMES)
      .map((t) => `<option value="${t.id}">${escHtml(t.name)}</option>`)
      .join("");
    $("themeQuickSelect").innerHTML = themeOpts;
    $("setTheme").innerHTML = themeOpts;

    applyTheme(s.theme || "mobaxterm-dark");

    const sw = Math.max(180, Math.min(480, Number(s.sidebarWidth) || 260));
    document.documentElement.style.setProperty("--sidebar-width", `${sw}px`);
    const sb = $("sidebar");
    const res = $("sidebarResizer");
    if (s.sidebarVisible === false) {
      sb.classList.add("collapsed");
      res.classList.add("hidden-resizer");
    } else {
      sb.classList.remove("collapsed");
      res.classList.remove("hidden-resizer");
    }

    $("sbFontSize").textContent = `${s.fontSize || 14}px`;

    // Apply live to existing terminals
    for (const tab of state.tabs) {
      if (!tab.term) continue;
      tab.term.options.fontFamily = s.fontFamily || "Consolas, monospace";
      tab.term.options.fontSize = Number(s.fontSize) || 14;
      tab.term.options.lineHeight = Number(s.lineHeight) || 1.2;
      tab.term.options.cursorStyle = s.cursorStyle || "block";
      tab.term.options.cursorBlink = s.cursorBlink !== false;
      tab.term.options.scrollback = Number(s.scrollback) || 5000;
      fitTab(tab);
    }
  }

  async function saveSettingsPatch(patch) {
    Object.assign(state.settings, patch);
    applySettingsToUi();
    try {
      const res = await rpc("settings.save", { settings: patch });
      if (res && res.settings) state.settings = res.settings;
    } catch (e) {
      showToast("保存设置失败: " + e.message);
    }
  }

  // ---- Render Sidebar, Home & Tabs ----
  function renderAll() {
    renderSessionTree();
    renderWslList();
    renderRecentList();
    renderHomeDashboard();
    renderTabs();
    updateStatusBar();
  }

  function renderSessionTree() {
    const container = $("sessionTree");
    const doc = state.sessionsDoc;
    const kw = state.filterText.trim().toLowerCase();
    const folders = doc.folders || [];
    const sessions = doc.sessions || [];

    const matchSession = (s) =>
      !kw ||
      (s.name && s.name.toLowerCase().includes(kw)) ||
      (s.host && s.host.toLowerCase().includes(kw)) ||
      (s.user && s.user.toLowerCase().includes(kw)) ||
      (s.shell && s.shell.toLowerCase().includes(kw)) ||
      (s.distro && s.distro.toLowerCase().includes(kw)) ||
      (s.type && s.type.toLowerCase().includes(kw));

    const badgeOf = (s) => {
      if (s.type === "ssh") return "SSH";
      if (s.type === "sftp") return "SFTP";
      if (s.type === "telnet") return "TELNET";
      if (s.type === "raw") return "RAW";
      if (s.type === "serial") return s.portName || "COM";
      if (s.type === "ftp") return "FTP";
      if (s.type === "rdp") return "RDP";
      if (s.type === "vnc") return "VNC";
      if (s.type === "wsl") return "WSL";
      return s.shell || "sh";
    };

    const renderSessionRow = (s) => `
      <div class="session-row" data-session-id="${escHtml(s.id)}" title="双击连接 ${escHtml(s.name)}">
        <span class="session-dot" style="background:${escHtml(s.color || "#3b82f6")}"></span>
        <span class="session-label">${escHtml(s.name)}</span>
        <span class="session-badge">${escHtml(badgeOf(s))}</span>
        <span class="row-actions">
          <button class="mini-btn" data-act="edit-sess" data-id="${escHtml(s.id)}" title="编辑">✎</button>
          <button class="mini-btn" data-act="del-sess" data-id="${escHtml(s.id)}" title="删除">✕</button>
        </span>
      </div>`;

    let html = "";
    const usedSessionIds = new Set();

    for (const fld of folders) {
      const childSessions = sessions.filter((s) => s.folderId === fld.id && matchSession(s));
      const folderMatches = !kw || fld.name.toLowerCase().includes(kw);
      if (kw && !folderMatches && childSessions.length === 0) continue;
      childSessions.forEach((s) => usedSessionIds.add(s.id));
      const expanded = kw ? true : fld.expanded !== false;
      html += `
        <div class="folder-block" data-folder-id="${escHtml(fld.id)}">
          <div class="folder-row" data-toggle-folder="${escHtml(fld.id)}">
            <span class="folder-caret">${expanded ? "▾" : "▸"}</span>
            <span>📁</span>
            <span class="folder-name">${escHtml(fld.name)}</span>
            <span class="row-actions">
              <button class="mini-btn" data-act="ren-fld" data-id="${escHtml(fld.id)}" title="重命名">✎</button>
              <button class="mini-btn" data-act="del-fld" data-id="${escHtml(fld.id)}" title="删除文件夹">✕</button>
            </span>
          </div>
          <div class="folder-children ${expanded ? "" : "hidden"}">
            ${childSessions.map(renderSessionRow).join("")}
          </div>
        </div>`;
    }

    // Root-level sessions (no folder or missing folder)
    const rootSessions = sessions.filter((s) => !usedSessionIds.has(s.id) && matchSession(s));
    if (rootSessions.length > 0) {
      html += rootSessions.map(renderSessionRow).join("");
    }

    if (!html) {
      html = `<div class="compact-empty">无匹配会话，点击 ＋ 新建</div>`;
    }
    container.innerHTML = html;
  }

  function renderWslList() {
    const el = $("wslList");
    const dl = $("wslDatalist");
    if (!state.wslDistros || state.wslDistros.length === 0) {
      el.innerHTML = `<div class="compact-empty">未检测到已安装的 WSL 发行版</div>`;
      dl.innerHTML = "";
      return;
    }
    el.innerHTML = state.wslDistros
      .map(
        (d) => `
      <div class="compact-item" data-wsl-distro="${escHtml(d)}" title="点击启动 WSL: ${escHtml(d)}">
        <span>🐧</span>
        <span class="session-label">${escHtml(d)}</span>
        <span class="session-badge">WSL</span>
      </div>`
      )
      .join("");
    dl.innerHTML = state.wslDistros.map((d) => `<option value="${escHtml(d)}"></option>`).join("");
  }

  function renderRecentList() {
    const el = $("recentList");
    const rec = (state.sessionsDoc.recent || []).slice(0, 6);
    if (rec.length === 0) {
      el.innerHTML = `<div class="compact-empty">暂无最近连接</div>`;
      return;
    }
    el.innerHTML = rec
      .map(
        (r, idx) => `
      <div class="compact-item" data-recent-idx="${idx}" title="点击重新打开 ${escHtml(r.name)}">
        <span>🕒</span>
        <span class="session-label">${escHtml(r.name)}</span>
        <span class="session-badge">${escHtml(r.target || r.type)}</span>
      </div>`
      )
      .join("");
  }

  function renderHomeDashboard() {
    const shellWrap = $("homeShellCards");
    const shells = state.shells.length
      ? state.shells
      : [
          { id: "powershell", name: "Windows PowerShell" },
          { id: "cmd", name: "Command Prompt (CMD)" },
        ];
    let cardsHtml = shells
      .map(
        (sh) => `
      <button class="quick-launch-btn" data-launch-shell="${escHtml(sh.id)}" data-launch-name="${escHtml(sh.name)}">
        <span>&gt;_ ${escHtml(sh.name)}</span>
        <span class="session-badge">ConPTY</span>
      </button>`
      )
      .join("");
    if (state.wslDistros.length > 0) {
      cardsHtml += state.wslDistros
        .slice(0, 3)
        .map(
          (d) => `
        <button class="quick-launch-btn" data-launch-wsl="${escHtml(d)}">
          <span>🐧 WSL: ${escHtml(d)}</span>
          <span class="session-badge">WSL</span>
        </button>`
        )
        .join("");
    }
    shellWrap.innerHTML = cardsHtml;

    const hr = $("homeRecentList");
    const rec = (state.sessionsDoc.recent || []).slice(0, 5);
    if (rec.length === 0) {
      hr.innerHTML = `<div class="compact-empty">打开任意终端后将显示在此处</div>`;
    } else {
      hr.innerHTML = rec
        .map(
          (r, idx) => `
        <button class="quick-launch-btn" data-recent-idx="${idx}">
          <span>🕒 ${escHtml(r.name)}</span>
          <span class="session-badge">${escHtml(r.target || r.type)}</span>
        </button>`
        )
        .join("");
    }
  }

  function renderTabs() {
    const list = $("tabList");
    let html = `
      <div class="tab-item ${state.activeTabId === "home" ? "active" : ""}" data-tab-id="home" style="min-width:84px;">
        <span>🏠</span>
        <span class="tab-title">Home</span>
      </div>`;

    for (const tab of state.tabs) {
      const dotCls =
        tab.status === "running"
          ? "dot-ok"
          : tab.status === "connecting"
          ? "dot-warn"
          : "dot-err";
      html += `
        <div class="tab-item ${state.activeTabId === tab.id ? "active" : ""}"
             data-tab-id="${escHtml(tab.id)}"
             draggable="true">
          <span class="dot ${dotCls}"></span>
          <span class="tab-title" title="${escHtml(tab.title)}">${escHtml(tab.title)}${tab.unread ? " •" : ""}</span>
          <button class="tab-close" data-close-tab="${escHtml(tab.id)}" title="关闭标签页">✕</button>
        </div>`;
    }
    list.innerHTML = html;
  }

  function updateStatusBar() {
    const tab = getActiveTab();
    if (!tab) {
      $("sbSessionInfo").textContent = "Home";
      $("sbTermDims").textContent = "-";
      return;
    }
    const statusLabel =
      tab.status === "running"
        ? `Running (PID ${tab.pid || "-"})`
        : tab.status === "connecting"
        ? "Starting..."
        : `Exited (${tab.exitCode ?? 0})`;
    $("sbSessionInfo").textContent = `${tab.title} — ${statusLabel}`;
    if (tab.config && tab.config.type === "vnc") {
      $("sbTermDims").textContent = tab.vncSize || "VNC";
    } else if (tab.term) {
      $("sbTermDims").textContent = `${tab.term.cols} × ${tab.term.rows}`;
    }
  }

  function getActiveTab() {
    if (state.activeTabId === "home") return null;
    return state.tabs.find((t) => t.id === state.activeTabId) || null;
  }

  // ---- Terminal Lifecycle (xterm.js + ConPTY) ----
  async function openTerminalTab(cfg) {
    const termId = "term_" + Date.now() + "_" + Math.floor(Math.random() * 10000);
    const title = cfg.name || (cfg.type === "wsl" ? `WSL: ${cfg.distro || "Default"}` : cfg.shell || "Terminal");

    const paneEl = document.createElement("div");
    paneEl.className = "term-pane";
    paneEl.dataset.termId = termId;

    const miniHdr = document.createElement("div");
    miniHdr.className = "pane-mini-hdr";
    miniHdr.innerHTML = `<span class="pane-mini-title">${escHtml(title)}</span><button class="mini-btn" data-close-tab="${escHtml(termId)}" title="关闭">✕</button>`;
    paneEl.appendChild(miniHdr);

    const xtermWrap = document.createElement("div");
    xtermWrap.className = "term-xterm-wrap";
    paneEl.appendChild(xtermWrap);
    $("termHost").appendChild(paneEl);

    paneEl.addEventListener("mousedown", () => {
      if (state.activeTabId !== termId) activateTab(termId);
    });

    const themeObj = getThemeObj(state.settings.theme);
    const term = new window.Terminal({
      fontFamily: state.settings.fontFamily || "'Cascadia Mono', Consolas, monospace",
      fontSize: Number(state.settings.fontSize) || 14,
      lineHeight: Number(state.settings.lineHeight) || 1.2,
      cursorStyle: state.settings.cursorStyle || "block",
      cursorBlink: state.settings.cursorBlink !== false,
      scrollback: Number(state.settings.scrollback) || 5000,
      theme: themeObj.xterm,
      allowProposedApi: true,
      windowsMode: false,
    });

    const fitAddon = new window.FitAddon.FitAddon();
    const searchAddon = new window.SearchAddon.SearchAddon();
    const webLinksAddon = new window.WebLinksAddon.WebLinksAddon((ev, uri) => {
      if (/^https?:\/\//i.test(uri)) {
        rpc("shell.openExternal", { url: uri }).catch((e) => showToast("打开外部链接失败: " + e.message));
      }
    });
    term.loadAddon(fitAddon);
    term.loadAddon(searchAddon);
    term.loadAddon(webLinksAddon);

    const tab = {
      id: termId,
      title,
      status: "connecting",
      config: { ...cfg },
      paneEl,
      xtermWrap,
      term,
      fitAddon,
      searchAddon,
      pid: 0,
      exitCode: null,
      unread: false,
      resizeObs: null,
    };

    state.tabs.push(tab);
    activateTab(termId);

    term.open(xtermWrap);
    fitTab(tab, false);

    // Send user keystrokes to backend (and mirror to MultiExec targets when active)
    term.onData((data) => {
      if (tab.status !== "running") return;
      if (window.DitTermPhase3 && window.DitTermPhase3.handleTermInput) {
        if (window.DitTermPhase3.handleTermInput(tab, data)) return;
      }
      sendFireAndForget("term.input", { termId, b64: strToB64(data) });
    });

    // Copy on select (MobaXterm style)
    term.onSelectionChange(() => {
      if (state.settings.copyOnSelect === false) return;
      const sel = term.getSelection();
      if (sel && sel.length > 0 && navigator.clipboard) {
        navigator.clipboard.writeText(sel).catch(() => {});
      }
    });

    // Right-click paste (MobaXterm style; Shift+RightClick opens tab menu)
    xtermWrap.addEventListener("contextmenu", async (ev) => {
      if (ev.shiftKey || state.settings.rightClickPaste === false) {
        ev.preventDefault();
        showTabContextMenu(ev.clientX, ev.clientY, tab.id);
        return;
      }
      ev.preventDefault();
      if (tab.status !== "running") return;
      try {
        const text = await navigator.clipboard.readText();
        if (!text) return;
        // DT-10: Warn before pasting multi-line commands and use term.paste() to preserve Bracketed Paste Mode
        if (/[\r\n]/.test(text) && state.settings.warnMultilinePaste !== false) {
          const nonEmptyLines = text.split(/\r?\n/).filter((ln) => ln.length > 0).length;
          if (nonEmptyLines > 1 && !confirm(`即将粘贴 ${nonEmptyLines} 行包含换行符的文本（可能立即执行命令），确定粘贴吗？`)) {
            return;
          }
        }
        tab.term.paste(text);
      } catch {
        showToast("无法读取剪贴板（可用 Ctrl+Shift+V 粘贴）");
      }
    });

    // Ctrl + Wheel zoom
    xtermWrap.addEventListener(
      "wheel",
      (ev) => {
        if (!ev.ctrlKey) return;
        ev.preventDefault();
        const cur = Number(state.settings.fontSize) || 14;
        const next = Math.max(10, Math.min(28, cur + (ev.deltaY < 0 ? 1 : -1)));
        if (next !== cur) saveSettingsPatch({ fontSize: next });
      },
      { passive: false }
    );

    // Responsive ResizeObserver
    let resizeTimer = null;
    const ro = new ResizeObserver(() => {
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(() => fitTab(tab, true), 40);
    });
    ro.observe(xtermWrap);
    tab.resizeObs = ro;

    await startTabBackend(tab);
    return tab;
  }

  async function startTabBackend(tab, extraOpts = {}) {
    removeExitBanner(tab);
    tab.status = "connecting";
    renderTabs();
    updateStatusBar();

    const ttype = (tab.config.type || "local").toLowerCase();

    // Pure SFTP session opens the SFTP sidebar directly without spawning a PTY
    if (ttype === "sftp") {
      tab.status = "running";
      tab.term.writeln(`\x1b[36m[DitTerm SFTP]\x1b[0m 正在左侧 SFTP 侧边栏连接 ${tab.config.user || "root"}@${tab.config.host}:${tab.config.port || 22} ...`);
      renderTabs();
      updateStatusBar();
      if (window.DitTermPhase2) {
        window.DitTermPhase2.connectSftpForTab(tab, true);
      }
      return;
    }

    // FTP graphical file browser session
    if (ttype === "ftp") {
      tab.status = "running";
      tab.term.writeln(`\x1b[36m[DitTerm FTP]\x1b[0m 正在左侧文件浏览器连接 ftp://${tab.config.user || "anonymous"}@${tab.config.host}:${tab.config.port || 21} ...`);
      renderTabs();
      updateStatusBar();
      if (window.DitTermPhase3 && window.DitTermPhase3.connectFtpForTab) {
        window.DitTermPhase3.connectFtpForTab(tab);
      }
      return;
    }

    // VNC Remote Desktop HTML5 Canvas viewer
    if (ttype === "vnc") {
      if (window.DitTermPhase5 && window.DitTermPhase5.connectVncTab) {
        return window.DitTermPhase5.connectVncTab(tab);
      }
      tab.status = "exited";
      tab.term.writeln("\x1b[31m[DitTerm VNC]\x1b[0m VNC UI 模块未加载");
      showExitBanner(tab);
      renderTabs();
      return;
    }

    // RDP native Windows Remote Desktop launcher
    if (ttype === "rdp") {
      try {
        tab.term.writeln(`\x1b[36m[DitTerm RDP]\x1b[0m 正在生成配置并启动 Windows 远程桌面 (mstsc.exe) -> ${tab.config.host}:${tab.config.port || 3389} ...`);
        const r = await rpc("rdp.launch", { ...tab.config, sessionId: tab.config.id || "", name: tab.title });
        tab.status = "running";
        tab.term.writeln(`\x1b[32m[DitTerm RDP]\x1b[0m 已启动 mstsc.exe（配置文件: ${r.rdpPath}）`);
        if (r.recent) {
          state.sessionsDoc.recent = toArr(r.recent);
          renderRecentList();
          renderHomeDashboard();
        }
        renderTabs();
        updateStatusBar();
      } catch (err) {
        tab.status = "exited";
        tab.term.writeln(`\x1b[31m[DitTerm RDP]\x1b[0m 启动失败: ${err.message}`);
        showExitBanner(tab);
        renderTabs();
      }
      return;
    }

    try {
      let res;
      if (ttype === "ssh") {
        tab.term.writeln(`\x1b[36m[DitTerm SSH]\x1b[0m Connecting to ${tab.config.user || "root"}@${tab.config.host}:${tab.config.port || 22} ...`);
        res = await rpc("term.open", {
          termId: tab.id,
          sessionId: tab.config.id || "",
          type: "ssh",
          host: tab.config.host || "",
          port: Number(tab.config.port) || 22,
          user: tab.config.user || "root",
          password: tab.config.password || "",
          keyFile: tab.config.keyFile || "",
          passphrase: tab.config.passphrase || "",
          credentialId: tab.config.credentialId || "",
          proxy: tab.config.proxy || "",
          keepAliveSec: Number(tab.config.keepAliveSec) || 30,
          startupCmd: tab.config.startupCmd || "",
          hostKeyAction: extraOpts.hostKeyAction || "",
          name: tab.title,
          cols: tab.term.cols || 100,
          rows: tab.term.rows || 30,
        });

        // Known Hosts TOFU / MITM confirmation flow
        if (res && res.needHostKeyConfirm && res.hostKey && window.DitTermPhase2) {
          const decision = await window.DitTermPhase2.confirmHostKey(res.hostKey);
          if (decision === "trust" || decision === "ignore") {
            return startTabBackend(tab, { hostKeyAction: decision });
          }
          tab.status = "exited";
          tab.exitCode = -1;
          tab.term.writeln("\r\n\x1b[33m[DitTerm SSH] 用户取消了主机指纹信任。\x1b[0m");
          showExitBanner(tab);
          renderTabs();
          updateStatusBar();
          return;
        }
        tab.fingerprint = res.fingerprint || "";
      } else if (ttype === "telnet" || ttype === "raw") {
        tab.term.writeln(`\x1b[36m[DitTerm ${ttype.toUpperCase()}]\x1b[0m Connecting to ${tab.config.host}:${tab.config.port || (ttype === "raw" ? 80 : 23)} via hpsocket ...`);
        res = await rpc("term.open", {
          termId: tab.id,
          sessionId: tab.config.id || "",
          type: ttype,
          host: tab.config.host || "",
          port: Number(tab.config.port) || (ttype === "raw" ? 80 : 23),
          proxy: tab.config.proxy || "",
          name: tab.title,
          cols: tab.term.cols || 100,
          rows: tab.term.rows || 30,
        });
        tab.term.writeln(`\x1b[32m[Connected]\x1b[0m\r\n`);
        if (ttype === "raw" && window.DitTermPhase3) window.DitTermPhase3.attachHexBar(tab);
      } else if (ttype === "serial") {
        tab.term.writeln(`\x1b[36m[DitTerm Serial]\x1b[0m Opening ${tab.config.portName || "COM1"} @ ${tab.config.baudRate || 115200} bps ...`);
        res = await rpc("term.open", {
          termId: tab.id,
          sessionId: tab.config.id || "",
          type: "serial",
          portName: tab.config.portName || "COM1",
          baudRate: Number(tab.config.baudRate) || 115200,
          dataBits: Number(tab.config.dataBits) || 8,
          parity: tab.config.parity || "none",
          stopBits: tab.config.stopBits || "1",
          flowControl: tab.config.flowControl || "none",
          name: tab.title,
        });
        tab.term.writeln(`\x1b[32m[Port Open]\x1b[0m\r\n`);
        if (window.DitTermPhase3) window.DitTermPhase3.attachHexBar(tab);
      } else {
        res = await rpc("term.open", {
          termId: tab.id,
          sessionId: tab.config.id || "",
          type: ttype,
          shell: tab.config.shell || state.settings.defaultShell || "powershell",
          distro: tab.config.distro || "",
          command: tab.config.command || "",
          cwd: tab.config.cwd || "",
          name: tab.title,
          cols: tab.term.cols || 100,
          rows: tab.term.rows || 30,
        });
      }

      tab.status = "running";
      tab.pid = res.pid || 0;
      if (res.recent) {
        state.sessionsDoc.recent = toArr(res.recent);
        renderRecentList();
        renderHomeDashboard();
      }
      renderTabs();
      updateStatusBar();
      tab.term.focus();

      // Auto-link SFTP sidebar when SSH connects (MobaXterm signature feature)
      if (ttype === "ssh" && tab.config.autoSftp !== false && window.DitTermPhase2) {
        window.DitTermPhase2.connectSftpForTab(tab, true);
      }
    } catch (err) {
      tab.status = "exited";
      tab.exitCode = -1;
      tab.term.writeln(`\r\n\x1b[31m[DitTerm] 启动会话失败: ${err.message}\x1b[0m`);
      showExitBanner(tab);
      renderTabs();
      updateStatusBar();
    }
  }

  function showExitBanner(tab) {
    removeExitBanner(tab);
    const banner = document.createElement("div");
    banner.className = "term-exit-banner";
    banner.innerHTML = `
      <span>会话已结束（退出码: ${tab.exitCode ?? 0}）</span>
      <div class="banner-btns">
        <button class="btn-primary" data-reconnect="${escHtml(tab.id)}" style="height:26px;padding:0 10px;">重新连接</button>
        <button class="btn-secondary" data-close-tab="${escHtml(tab.id)}" style="height:26px;padding:0 10px;">关闭标签</button>
      </div>`;
    tab.paneEl.appendChild(banner);
  }

  function removeExitBanner(tab) {
    const old = tab.paneEl.querySelector(".term-exit-banner");
    if (old) old.remove();
  }

  function fitTab(tab, notifyBackend = true) {
    if (!tab || !tab.fitAddon || !tab.term) return;
    if (tab.config && tab.config.type === "vnc") return;
    if (!tab.paneEl.classList.contains("active") && !tab.paneEl.classList.contains("split-visible")) return;
    try {
      tab.fitAddon.fit();
      if (notifyBackend && tab.status === "running") {
        sendFireAndForget("term.resize", {
          termId: tab.id,
          cols: tab.term.cols,
          rows: tab.term.rows,
        });
      }
      if (state.activeTabId === tab.id) updateStatusBar();
    } catch {}
  }

  function activateTab(tabId) {
    state.activeTabId = tabId;
    const home = $("homeView");
    const isHome = tabId === "home";
    home.classList.toggle("hidden", !isHome);

    for (const tab of state.tabs) {
      const active = tab.id === tabId;
      tab.paneEl.classList.toggle("active", active);
      tab.paneEl.classList.toggle("split-focused", active);
      if (active) {
        tab.unread = false;
        setTimeout(() => {
          if (tab.config && tab.config.type === "vnc") {
            if (tab.vncCanvas) tab.vncCanvas.focus();
          } else {
            fitTab(tab, true);
            tab.term.focus();
          }
        }, 15);
      }
    }
    if (isHome) closeSearchBar();
    if (window.DitTermPhase3 && window.DitTermPhase3.syncSplitLayout) {
      window.DitTermPhase3.syncSplitLayout();
    }
    renderTabs();
    updateStatusBar();
    for (const fn of state.tabListeners) {
      try { fn(getActiveTab()); } catch {}
    }
  }

  async function closeTab(tabId) {
    const idx = state.tabs.findIndex((t) => t.id === tabId);
    if (idx === -1) return;
    const tab = state.tabs[idx];
    state.tabs.splice(idx, 1);

    if (tab.resizeObs) tab.resizeObs.disconnect();
    if (tab.vncCleanup) {
      try { tab.vncCleanup(); } catch {}
    }
    try {
      tab.term.dispose();
    } catch {}
    tab.paneEl.remove();
    if (tab.vncId) {
      sendFireAndForget("vnc.close", { vncId: tab.vncId });
    }
    sendFireAndForget("term.close", { termId: tabId });

    if (state.activeTabId === tabId) {
      if (state.tabs.length > 0) {
        const nextIdx = Math.min(idx, state.tabs.length - 1);
        activateTab(state.tabs[nextIdx].id);
      } else {
        activateTab("home");
      }
    } else {
      renderTabs();
    }
  }

  function renameTabPrompt(tabId) {
    const tab = state.tabs.find((t) => t.id === tabId);
    if (!tab) return;
    const next = prompt("重命名标签页:", tab.title);
    if (next && next.trim()) {
      tab.title = next.trim();
      renderTabs();
      updateStatusBar();
    }
  }

  function duplicateTab(tabId) {
    const tab = state.tabs.find((t) => t.id === tabId);
    if (!tab) return;
    openTerminalTab({ ...tab.config, name: tab.title });
  }

  async function reconnectTab(tabId) {
    const tab = state.tabs.find((t) => t.id === tabId);
    if (!tab) return;
    tab.term.writeln("\r\n\x1b[36m--- Reconnecting session... ---\x1b[0m\r\n");
    await startTabBackend(tab);
  }

  // ---- Terminal Search ----
  function openSearchBar() {
    const tab = getActiveTab();
    if (!tab) return showToast("请先切换到一个终端标签页");
    $("termSearchBar").classList.remove("hidden");
    const inp = $("termSearchInput");
    inp.focus();
    inp.select();
  }

  function closeSearchBar() {
    $("termSearchBar").classList.add("hidden");
    const tab = getActiveTab();
    if (tab && tab.term) tab.term.focus();
  }

  function runTerminalSearch(direction = "next") {
    const tab = getActiveTab();
    if (!tab || !tab.searchAddon) return;
    const q = $("termSearchInput").value;
    if (!q) return;
    const opts = {
      caseSensitive: $("chkSearchCase").checked,
      regex: $("chkSearchRegex").checked,
    };
    const found =
      direction === "prev"
        ? tab.searchAddon.findPrevious(q, opts)
        : tab.searchAddon.findNext(q, opts);
    if (!found) showToast("未找到匹配内容", 1400);
  }

  // ---- Terminal Log Export (.log / .txt / .html) ----
  function extractTerminalText(tab) {
    const buf = tab.term.buffer.active;
    const lines = [];
    for (let i = 0; i < buf.length; i++) {
      const line = buf.getLine(i);
      if (line) lines.push(line.translateToString(true));
    }
    while (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
    return lines.join("\r\n");
  }

  async function exportActiveTerminal(fmt) {
    const tab = getActiveTab();
    if (!tab) return showToast("当前没有活动的终端标签页");
    const text = extractTerminalText(tab);
    const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
    const baseName = `${tab.title.replace(/[^\w\u4e00-\u9fa5-]+/g, "_")}_${stamp}`;

    if (fmt === "log") {
      try {
        const res = await rpc("log.save", { fileName: `${baseName}.log`, content: text });
        showToast(`已保存日志: ${res.path}`, 3600);
      } catch (e) {
        showToast("保存日志失败: " + e.message);
      }
      return;
    }

    if (fmt === "txt") {
      downloadBlob(`${baseName}.txt`, text, "text/plain;charset=utf-8");
      showToast(`已导出 ${baseName}.txt`);
      return;
    }

    if (fmt === "html") {
      const theme = getThemeObj(state.settings.theme);
      const htmlDoc = `<!DOCTYPE html><html><head><meta charset="UTF-8"><title>${escHtml(
        tab.title
      )}</title><style>body{background:${theme.xterm.background};color:${
        theme.xterm.foreground
      };font-family:Consolas,monospace;font-size:13px;padding:18px;margin:0;}pre{white-space:pre-wrap;word-break:break-all;line-height:1.35;}</style></head><body><pre>${escHtml(
        text
      )}</pre></body></html>`;
      downloadBlob(`${baseName}.html`, htmlDoc, "text/html;charset=utf-8");
      showToast(`已导出 ${baseName}.html`);
    }
  }

  function downloadBlob(fileName, content, mime) {
    const blob = new Blob([content], { type: mime });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = fileName;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => {
      URL.revokeObjectURL(a.href);
      a.remove();
    }, 300);
  }

  // ---- Quick Connect ----
  function handleQuickConnect() {
    const raw = $("quickConnectInput").value.trim();
    if (!raw) return;
    const lower = raw.toLowerCase();
    if (lower === "cmd" || lower === "powershell" || lower === "pwsh" || lower === "gitbash") {
      openTerminalTab({ type: "local", shell: lower, name: raw });
      $("quickConnectInput").value = "";
      return;
    }
    if (lower === "wsl" || lower.startsWith("wsl:")) {
      const distro = raw.includes(":") ? raw.slice(raw.indexOf(":") + 1).trim() : "";
      openTerminalTab({ type: "wsl", distro, name: distro ? `WSL: ${distro}` : "WSL" });
      $("quickConnectInput").value = "";
      return;
    }
    if (lower.startsWith("telnet ") || lower.startsWith("raw ")) {
      const isRaw = lower.startsWith("raw ");
      const rest = raw.slice(isRaw ? 4 : 7).trim();
      const [h, pStr] = rest.split(":");
      if (h) {
        openTerminalTab({
          type: isRaw ? "raw" : "telnet",
          host: h.trim(),
          port: Number(pStr) || (isRaw ? 80 : 23),
          name: `${isRaw ? "Raw" : "Telnet"} ${h.trim()}`,
        });
        $("quickConnectInput").value = "";
        return;
      }
    }
    if (lower.startsWith("serial ")) {
      const rest = raw.slice(7).trim();
      const [portName, baudStr] = rest.split(":");
      if (portName) {
        openTerminalTab({
          type: "serial",
          portName: portName.trim().toUpperCase(),
          baudRate: Number(baudStr) || 115200,
          name: `${portName.trim().toUpperCase()} (${Number(baudStr) || 115200})`,
        });
        $("quickConnectInput").value = "";
        return;
      }
    }
    if (lower.startsWith("rdp ")) {
      const rest = raw.slice(4).trim();
      const [h, pStr] = rest.split(":");
      if (h) {
        openTerminalTab({
          type: "rdp",
          host: h.trim(),
          port: Number(pStr) || 3389,
          name: `RDP ${h.trim()}`,
        });
        $("quickConnectInput").value = "";
        return;
      }
    }
    if (lower.startsWith("vnc ")) {
      const rest = raw.slice(4).trim();
      const [h, pStr] = rest.split(":");
      if (h) {
        const pw = prompt(`输入 VNC 密码 (${h.trim()}:${Number(pStr) || 5900})，无密码请直接确定:`, "");
        if (pw === null) return;
        openTerminalTab({
          type: "vnc",
          host: h.trim(),
          port: Number(pStr) || 5900,
          password: pw,
          name: `VNC ${h.trim()}`,
        });
        $("quickConnectInput").value = "";
        return;
      }
    }
    if (lower.startsWith("ssh ") || raw.includes("@")) {
      const target = lower.startsWith("ssh ") ? raw.slice(4).trim() : raw;
      const m = target.match(/^(?:([^@\s]+)@)?([^:\s]+)(?::(\d+))?$/);
      if (m) {
        const user = m[1] || "root";
        const host = m[2];
        const port = Number(m[3]) || 22;
        const password = prompt(`输入 SSH 密码 (${user}@${host}:${port})，留空则尝试默认私钥:`, "");
        if (password === null) return;
        openTerminalTab({
          type: "ssh",
          host,
          port,
          user,
          password,
          autoSftp: true,
          name: `${user}@${host}`,
        });
        $("quickConnectInput").value = "";
        return;
      }
    }
    // Treat as custom command under ConPTY
    openTerminalTab({ type: "local", shell: "custom", command: raw, name: raw });
    $("quickConnectInput").value = "";
  }

  // ---- Session Modal ----
  let selectedProto = "local";
  let selectedColor = "#3b82f6";

  function openSessionModal(editSession = null) {
    $("sessionModalTitle").textContent = editSession ? "编辑会话 (Edit Session)" : "新建会话 (New Session)";
    $("sessEditId").value = editSession ? editSession.id : "";
    $("sessName").value = editSession ? editSession.name || "" : "";
    $("sessCwd").value = editSession ? editSession.cwd || "" : "";
    $("sessCommand").value = editSession ? editSession.command || "" : "";
    $("sessWslDistro").value = editSession ? editSession.distro || "" : "";

    const folderSel = $("sessFolder");
    folderSel.innerHTML =
      `<option value="">(根目录)</option>` +
      (state.sessionsDoc.folders || [])
        .map((f) => `<option value="${escHtml(f.id)}">${escHtml(f.name)}</option>`)
        .join("");
    folderSel.value = editSession ? editSession.folderId || "" : (state.sessionsDoc.folders[0]?.id || "");

    setModalProto(editSession ? editSession.type || "local" : "local");
    $("sessShell").value = editSession ? editSession.shell || "powershell" : state.settings.defaultShell || "powershell";
    updateCustomCmdVisibility();

    // Populate SSH/SFTP fields
    $("sessSshHost").value = editSession ? editSession.host || "" : "";
    $("sessSshPort").value = editSession ? editSession.port || 22 : 22;
    $("sessSshUser").value = editSession ? editSession.user || "root" : "root";
    $("sessSshPassword").value = "";
    $("sessSshKeyFile").value = editSession ? editSession.keyFile || "" : "";
    $("sessSshPassphrase").value = "";
    $("sessSshProxy").value = editSession ? editSession.proxy || "" : "";
    $("sessSshStartup").value = editSession ? editSession.startupCmd || "" : "";
    $("sessSshKeepAlive").value = editSession ? (editSession.keepAliveSec ?? 30) : 30;
    $("sessAutoSftp").checked = editSession ? editSession.autoSftp !== false : true;
    if (window.DitTermPhase2 && window.DitTermPhase2.populateVaultSelect) {
      window.DitTermPhase2.populateVaultSelect($("sessSshCred"), editSession ? editSession.credentialId || "" : "");
    }

    // Populate Phase 3 protocol fields
    $("sessTelnetHost").value = editSession ? editSession.host || "" : "";
    $("sessTelnetPort").value = editSession ? editSession.port || (selectedProto === "raw" ? 80 : 23) : 23;
    $("sessTelnetProxy").value = editSession ? editSession.proxy || "" : "";
    $("sessSerialPort").value = editSession ? editSession.portName || "COM1" : "COM1";
    $("sessSerialBaud").value = String(editSession ? editSession.baudRate || 115200 : 115200);
    $("sessSerialDataBits").value = String(editSession ? editSession.dataBits || 8 : 8);
    $("sessSerialParity").value = editSession ? editSession.parity || "none" : "none";
    $("sessSerialStopBits").value = String(editSession ? editSession.stopBits || "1" : "1");
    $("sessSerialFlow").value = editSession ? editSession.flowControl || "none" : "none";
    $("sessFtpHost").value = editSession ? editSession.host || "" : "";
    $("sessFtpPort").value = editSession ? editSession.port || 21 : 21;
    $("sessFtpUser").value = editSession ? editSession.user || "anonymous" : "anonymous";
    $("sessFtpPassword").value = "";
    $("sessFtpPassive").checked = editSession ? editSession.passive !== false : true;
    $("sessRdpHost").value = editSession ? editSession.host || "" : "";
    $("sessRdpPort").value = editSession ? editSession.port || 3389 : 3389;
    $("sessRdpUser").value = editSession ? editSession.user || "Administrator" : "Administrator";
    $("sessRdpDomain").value = editSession ? editSession.domain || "" : "";
    $("sessRdpPassword").value = "";
    $("sessRdpRes").value = editSession && editSession.fullscreen ? "fullscreen" : (editSession && editSession.width ? `${editSession.width}x${editSession.height}` : "1440x900");
    $("sessRdpClipboard").checked = editSession ? editSession.redirectClipboard !== false : true;
    $("sessRdpDrives").checked = editSession ? editSession.redirectDrives === true : false;
    $("sessVncHost").value = editSession ? editSession.host || "" : "";
    $("sessVncPort").value = editSession ? editSession.port || 5900 : 5900;
    $("sessVncPassword").value = "";
    $("sessVncProxy").value = editSession ? editSession.proxy || "" : "";
    $("sessVncViewOnly").checked = editSession ? editSession.viewOnly === true : false;
    if (window.DitTermPhase2 && window.DitTermPhase2.populateVaultSelect) {
      window.DitTermPhase2.populateVaultSelect($("sessVncCred"), editSession ? editSession.credentialId || "" : "");
    }

    selectedColor = editSession ? editSession.color || "#3b82f6" : "#3b82f6";
    document.querySelectorAll("#sessColorSwatches .swatch").forEach((sw) => {
      sw.classList.toggle("active", sw.dataset.color === selectedColor);
    });

    $("sessionModal").classList.remove("hidden");
    $("sessName").focus();
  }

  function setModalProto(proto) {
    selectedProto = proto;
    document.querySelectorAll("#protoStrip .proto-pill").forEach((b) => {
      b.classList.toggle("active", b.dataset.proto === proto);
    });
    $("localFields").style.display = proto === "local" ? "" : "none";
    $("wslFields").style.display = proto === "wsl" ? "" : "none";
    $("sshFields").style.display = proto === "ssh" || proto === "sftp" ? "" : "none";
    $("telnetFields").style.display = proto === "telnet" || proto === "raw" ? "" : "none";
    $("serialFields").style.display = proto === "serial" ? "" : "none";
    $("ftpFields").style.display = proto === "ftp" ? "" : "none";
    $("rdpFields").style.display = proto === "rdp" ? "" : "none";
    $("vncFields").style.display = proto === "vnc" ? "" : "none";
    if (proto === "raw" && $("sessTelnetPort").value === "23") $("sessTelnetPort").value = "80";
    if (proto === "telnet" && $("sessTelnetPort").value === "80") $("sessTelnetPort").value = "23";
    if (proto === "serial" && window.DitTermPhase3) window.DitTermPhase3.refreshComPorts(false);
  }

  function updateCustomCmdVisibility() {
    $("customCmdRow").style.display = $("sessShell").value === "custom" ? "" : "none";
  }

  async function saveSessionFromModal(andConnect) {
    const shell = $("sessShell").value;
    const distro = $("sessWslDistro").value.trim();
    const isSshLike = selectedProto === "ssh" || selectedProto === "sftp";
    const sshHost = $("sessSshHost").value.trim();
    const sshUser = $("sessSshUser").value.trim() || "root";

    if (isSshLike && !sshHost) {
      showToast("请填写远程主机地址 (Host / IP)");
      $("sessSshHost").focus();
      return;
    }

    const defaultName = isSshLike
      ? `${sshUser}@${sshHost}`
      : selectedProto === "wsl"
      ? distro
        ? `WSL: ${distro}`
        : "WSL Default"
      : shell === "custom"
      ? $("sessCommand").value.trim() || "Custom Shell"
      : shell.toUpperCase();

    const payload = {
      id: $("sessEditId").value || undefined,
      name: $("sessName").value.trim() || defaultName,
      type: selectedProto,
      folderId: $("sessFolder").value,
      color: selectedColor,
    };

    if (isSshLike) {
      payload.host = sshHost;
      payload.port = Number($("sessSshPort").value) || 22;
      payload.user = sshUser;
      payload.credentialId = $("sessSshCred").value || "";
      payload.keyFile = $("sessSshKeyFile").value.trim();
      payload.proxy = $("sessSshProxy").value.trim();
      payload.startupCmd = $("sessSshStartup").value.trim();
      payload.keepAliveSec = Number($("sessSshKeepAlive").value) || 30;
      payload.autoSftp = $("sessAutoSftp").checked;
    } else if (selectedProto === "telnet" || selectedProto === "raw") {
      const th = $("sessTelnetHost").value.trim();
      if (!th) return showToast("请填写目标主机地址");
      payload.host = th;
      payload.port = Number($("sessTelnetPort").value) || (selectedProto === "raw" ? 80 : 23);
      payload.proxy = $("sessTelnetProxy").value.trim();
      if (!$("sessName").value.trim()) payload.name = `${selectedProto.toUpperCase()} ${th}:${payload.port}`;
    } else if (selectedProto === "serial") {
      payload.portName = $("sessSerialPort").value.trim().toUpperCase() || "COM1";
      payload.baudRate = Number($("sessSerialBaud").value) || 115200;
      payload.dataBits = Number($("sessSerialDataBits").value) || 8;
      payload.parity = $("sessSerialParity").value || "none";
      payload.stopBits = $("sessSerialStopBits").value || "1";
      payload.flowControl = $("sessSerialFlow").value || "none";
      if (!$("sessName").value.trim()) payload.name = `${payload.portName} (${payload.baudRate})`;
    } else if (selectedProto === "ftp") {
      const fh = $("sessFtpHost").value.trim();
      if (!fh) return showToast("请填写 FTP 主机地址");
      payload.host = fh;
      payload.port = Number($("sessFtpPort").value) || 21;
      payload.user = $("sessFtpUser").value.trim() || "anonymous";
      payload.passive = $("sessFtpPassive").checked;
      if (!$("sessName").value.trim()) payload.name = `FTP ${fh}`;
    } else if (selectedProto === "rdp") {
      const rh = $("sessRdpHost").value.trim();
      if (!rh) return showToast("请填写 RDP 主机地址");
      payload.host = rh;
      payload.port = Number($("sessRdpPort").value) || 3389;
      payload.user = $("sessRdpUser").value.trim();
      payload.domain = $("sessRdpDomain").value.trim();
      const resVal = $("sessRdpRes").value;
      payload.fullscreen = resVal === "fullscreen";
      if (!payload.fullscreen && resVal.includes("x")) {
        const [rw, rh2] = resVal.split("x").map(Number);
        payload.width = rw || 1440;
        payload.height = rh2 || 900;
      }
      payload.redirectClipboard = $("sessRdpClipboard").checked;
      payload.redirectDrives = $("sessRdpDrives").checked;
      if (!$("sessName").value.trim()) payload.name = `RDP ${rh}`;
    } else if (selectedProto === "vnc") {
      const vh = $("sessVncHost").value.trim();
      if (!vh) return showToast("请填写 VNC 主机地址");
      payload.host = vh;
      payload.port = Number($("sessVncPort").value) || 5900;
      payload.credentialId = $("sessVncCred").value || "";
      payload.proxy = $("sessVncProxy").value.trim();
      payload.viewOnly = $("sessVncViewOnly").checked;
      if (!$("sessName").value.trim()) payload.name = `VNC ${vh}`;
    } else {
      payload.shell = selectedProto === "local" ? shell : "wsl";
      payload.command = shell === "custom" ? $("sessCommand").value.trim() : "";
      payload.cwd = $("sessCwd").value.trim();
      payload.distro = distro;
    }

    // Transient password/passphrase (never written plaintext into sessions.json!)
    const runtimePass =
      selectedProto === "ftp"
        ? $("sessFtpPassword").value
        : selectedProto === "rdp"
        ? $("sessRdpPassword").value
        : selectedProto === "vnc"
        ? $("sessVncPassword").value
        : $("sessSshPassword").value;
    const runtimePassphrase = $("sessSshPassphrase").value;

    try {
      const res = await rpc("session.upsert", { session: payload });
      state.sessionsDoc = normDoc(res.sessionsDoc);
      renderAll();
      $("sessionModal").classList.add("hidden");
      showToast(`已保存会话: ${res.session.name}`);
      if (andConnect) {
        const launchCfg = { ...res.session };
        if (runtimePass) launchCfg.password = runtimePass;
        if (runtimePassphrase) launchCfg.passphrase = runtimePassphrase;
        openTerminalTab(launchCfg);
      }
    } catch (e) {
      showToast("保存会话失败: " + e.message);
    }
  }

  // ---- Settings Modal ----
  function openSettingsModal() {
    const s = state.settings;
    $("setTheme").value = s.theme || "mobaxterm-dark";
    $("setFontFamily").value = s.fontFamily || "";
    $("setFontSize").value = s.fontSize || 14;
    $("setLineHeight").value = s.lineHeight || 1.2;
    $("setCursorStyle").value = s.cursorStyle || "block";
    $("setScrollback").value = s.scrollback || 5000;
    $("setDefaultShell").value = s.defaultShell || "powershell";
    $("setCursorBlink").checked = s.cursorBlink !== false;
    $("setCopyOnSelect").checked = s.copyOnSelect !== false;
    $("setRightClickPaste").checked = s.rightClickPaste !== false;
    $("settingsModal").classList.remove("hidden");
  }

  // ---- Context Menu ----
  function hideContextMenu() {
    $("contextMenu").classList.add("hidden");
  }

  function showTabContextMenu(x, y, tabId) {
    const menu = $("contextMenu");
    menu.innerHTML = `
      <button data-ctx="rename" data-id="${escHtml(tabId)}">重命名标签</button>
      <button data-ctx="duplicate" data-id="${escHtml(tabId)}">复制会话 (Duplicate)</button>
      <button data-ctx="reconnect" data-id="${escHtml(tabId)}">重新连接 (Reconnect)</button>
      <div class="ctx-sep"></div>
      <button data-ctx="clear" data-id="${escHtml(tabId)}">清空屏幕</button>
      <button data-ctx="export-log" data-id="${escHtml(tabId)}">导出 .log 日志</button>
      <div class="ctx-sep"></div>
      <button data-ctx="close" data-id="${escHtml(tabId)}" class="ctx-danger">关闭标签</button>
      <button data-ctx="close-others" data-id="${escHtml(tabId)}" class="ctx-danger">关闭其他标签</button>`;
    menu.style.left = Math.min(x, window.innerWidth - 190) + "px";
    menu.style.top = Math.min(y, window.innerHeight - 230) + "px";
    menu.classList.remove("hidden");
  }

  // ---- Event Bindings ----
  function bindEvents() {
    // Sidebar toggle
    $("btnToggleSidebar").addEventListener("click", () => {
      const next = state.settings.sidebarVisible === false;
      saveSettingsPatch({ sidebarVisible: next });
      setTimeout(() => {
        const tab = getActiveTab();
        if (tab) fitTab(tab, true);
      }, 30);
    });

    // Sidebar splitter resize
    const resizer = $("sidebarResizer");
    let dragging = false;
    resizer.addEventListener("mousedown", () => {
      dragging = true;
      resizer.classList.add("dragging");
    });
    window.addEventListener("mousemove", (ev) => {
      if (!dragging) return;
      const w = Math.max(180, Math.min(480, ev.clientX));
      document.documentElement.style.setProperty("--sidebar-width", `${w}px`);
    });
    window.addEventListener("mouseup", () => {
      if (!dragging) return;
      dragging = false;
      resizer.classList.remove("dragging");
      const w = parseInt(getComputedStyle(document.documentElement).getPropertyValue("--sidebar-width"), 10) || 260;
      saveSettingsPatch({ sidebarWidth: w });
      const tab = getActiveTab();
      if (tab) fitTab(tab, true);
    });

    // Top toolbar buttons
    $("btnNewSession").addEventListener("click", () => openSessionModal());
    $("btnAddSessionSide").addEventListener("click", () => openSessionModal());
    $("btnQuickLocal").addEventListener("click", () =>
      openTerminalTab({ type: "local", shell: state.settings.defaultShell || "powershell", name: "Local Shell" })
    );
    $("btnTabAdd").addEventListener("click", () =>
      openTerminalTab({ type: "local", shell: state.settings.defaultShell || "powershell", name: "Local Shell" })
    );
    $("btnSearchTerm").addEventListener("click", openSearchBar);
    $("btnSettings").addEventListener("click", openSettingsModal);

    // Export dropdown
    $("btnExportMenu").addEventListener("click", (ev) => {
      ev.stopPropagation();
      $("exportDropdown").classList.toggle("hidden");
    });
    $("exportDropdown").addEventListener("click", (ev) => {
      const btn = ev.target.closest("button[data-export]");
      if (!btn) return;
      $("exportDropdown").classList.add("hidden");
      exportActiveTerminal(btn.dataset.export);
    });

    // Quick theme switcher
    $("themeQuickSelect").addEventListener("change", (ev) => {
      saveSettingsPatch({ theme: ev.target.value });
    });

    // Quick connect
    $("btnQuickConnectGo").addEventListener("click", handleQuickConnect);
    $("quickConnectInput").addEventListener("keydown", (ev) => {
      if (ev.key === "Enter") handleQuickConnect();
    });

    // Sidebar filter & add folder
    $("sessionFilterInput").addEventListener("input", (ev) => {
      state.filterText = ev.target.value;
      renderSessionTree();
    });

    $("btnAddFolder").addEventListener("click", async () => {
      const name = prompt("新建文件夹名称:", "New Group");
      if (!name || !name.trim()) return;
      const res = await rpc("folder.create", { name: name.trim(), parentId: "" });
      state.sessionsDoc = normDoc(res.sessionsDoc);
      renderSessionTree();
    });

    $("btnRefreshWsl").addEventListener("click", async () => {
      const res = await rpc("wsl.refresh", {});
      state.wslDistros = toArr(res.wslDistros);
      renderWslList();
      renderHomeDashboard();
      showToast(`已刷新 WSL 发行版 (${state.wslDistros.length})`);
    });

    // Session Tree clicks & double clicks
    $("sessionTree").addEventListener("click", async (ev) => {
      const actBtn = ev.target.closest("button[data-act]");
      if (actBtn) {
        ev.stopPropagation();
        const act = actBtn.dataset.act;
        const id = actBtn.dataset.id;
        if (act === "edit-sess") {
          const s = state.sessionsDoc.sessions.find((x) => x.id === id);
          if (s) openSessionModal(s);
        } else if (act === "del-sess") {
          if (!confirm("确定删除该会话吗？")) return;
          const res = await rpc("session.delete", { id });
          state.sessionsDoc = normDoc(res.sessionsDoc);
          renderSessionTree();
        } else if (act === "ren-fld") {
          const f = state.sessionsDoc.folders.find((x) => x.id === id);
          const next = prompt("重命名文件夹:", f ? f.name : "");
          if (next && next.trim()) {
            const res = await rpc("folder.rename", { id, name: next.trim() });
            state.sessionsDoc = normDoc(res.sessionsDoc);
            renderSessionTree();
          }
        } else if (act === "del-fld") {
          if (!confirm("删除该文件夹？（内部会话将移至根目录）")) return;
          const res = await rpc("folder.delete", { id });
          state.sessionsDoc = normDoc(res.sessionsDoc);
          renderSessionTree();
        }
        return;
      }

      const fldRow = ev.target.closest("[data-toggle-folder]");
      if (fldRow) {
        const fid = fldRow.dataset.toggleFolder;
        const f = state.sessionsDoc.folders.find((x) => x.id === fid);
        if (f) {
          f.expanded = f.expanded === false ? true : false;
          renderSessionTree();
        }
      }
    });

    $("sessionTree").addEventListener("dblclick", (ev) => {
      const sRow = ev.target.closest("[data-session-id]");
      if (!sRow) return;
      const s = state.sessionsDoc.sessions.find((x) => x.id === sRow.dataset.sessionId);
      if (!s) return;
      const launch = { ...s };
      if ((launch.type === "ssh" || launch.type === "sftp") && !launch.credentialId && !launch.keyFile) {
        const pw = prompt(`输入密码 (${launch.user || "root"}@${launch.host}:${launch.port || 22})，留空取消:`, "");
        if (pw === null) return;
        launch.password = pw;
      } else if (launch.type === "vnc" && !launch.credentialId) {
        const pw = prompt(`输入 VNC 密码 (${launch.host}:${launch.port || 5900})，无密码请直接确定:`, "");
        if (pw === null) return;
        launch.password = pw;
      }
      openTerminalTab(launch);
    });

    // WSL & Recent clicks
    $("wslList").addEventListener("click", (ev) => {
      const item = ev.target.closest("[data-wsl-distro]");
      if (item) {
        const distro = item.dataset.wslDistro;
        openTerminalTab({ type: "wsl", distro, name: `WSL: ${distro}` });
      }
    });

    const handleRecentClick = (ev) => {
      const item = ev.target.closest("[data-recent-idx]");
      if (!item) return;
      const rec = (state.sessionsDoc.recent || [])[Number(item.dataset.recentIdx)];
      if (!rec) return;
      if (rec.id) {
        const saved = state.sessionsDoc.sessions.find((x) => x.id === rec.id);
        if (saved) return openTerminalTab(saved);
      }
      openTerminalTab({
        type: rec.type || "local",
        shell: rec.type === "wsl" ? "wsl" : rec.target || "powershell",
        distro: rec.type === "wsl" ? rec.target : "",
        name: rec.name,
      });
    };
    $("recentList").addEventListener("click", handleRecentClick);
    $("homeRecentList").addEventListener("click", handleRecentClick);

    // Home quick launch cards
    $("homeShellCards").addEventListener("click", (ev) => {
      const btn = ev.target.closest(".quick-launch-btn");
      if (!btn) return;
      if (btn.dataset.launchWsl) {
        const d = btn.dataset.launchWsl;
        openTerminalTab({ type: "wsl", distro: d, name: `WSL: ${d}` });
      } else if (btn.dataset.launchShell) {
        openTerminalTab({
          type: "local",
          shell: btn.dataset.launchShell,
          name: btn.dataset.launchName || btn.dataset.launchShell,
        });
      }
    });

    // Tab bar interactions + Drag-and-drop reorder
    const tabList = $("tabList");
    tabList.addEventListener("click", (ev) => {
      const closeBtn = ev.target.closest("[data-close-tab]");
      if (closeBtn) {
        ev.stopPropagation();
        closeTab(closeBtn.dataset.closeTab);
        return;
      }
      const tabEl = ev.target.closest("[data-tab-id]");
      if (tabEl) activateTab(tabEl.dataset.tabId);
    });
    tabList.addEventListener("dblclick", (ev) => {
      const tabEl = ev.target.closest("[data-tab-id]");
      if (tabEl && tabEl.dataset.tabId !== "home") renameTabPrompt(tabEl.dataset.tabId);
    });
    tabList.addEventListener("contextmenu", (ev) => {
      const tabEl = ev.target.closest("[data-tab-id]");
      if (!tabEl || tabEl.dataset.tabId === "home") return;
      ev.preventDefault();
      showTabContextMenu(ev.clientX, ev.clientY, tabEl.dataset.tabId);
    });
    tabList.addEventListener("dragstart", (ev) => {
      const tabEl = ev.target.closest("[data-tab-id]");
      if (!tabEl || tabEl.dataset.tabId === "home") return;
      state.dragTabId = tabEl.dataset.tabId;
    });
    tabList.addEventListener("dragover", (ev) => {
      const tabEl = ev.target.closest("[data-tab-id]");
      if (!tabEl || tabEl.dataset.tabId === "home" || !state.dragTabId) return;
      ev.preventDefault();
      tabEl.classList.add("drag-over");
    });
    tabList.addEventListener("dragleave", (ev) => {
      const tabEl = ev.target.closest("[data-tab-id]");
      if (tabEl) tabEl.classList.remove("drag-over");
    });
    tabList.addEventListener("drop", (ev) => {
      const tabEl = ev.target.closest("[data-tab-id]");
      if (tabEl) tabEl.classList.remove("drag-over");
      if (!tabEl || !state.dragTabId || tabEl.dataset.tabId === "home") return;
      const fromIdx = state.tabs.findIndex((t) => t.id === state.dragTabId);
      const toIdx = state.tabs.findIndex((t) => t.id === tabEl.dataset.tabId);
      if (fromIdx !== -1 && toIdx !== -1 && fromIdx !== toIdx) {
        const [moved] = state.tabs.splice(fromIdx, 1);
        state.tabs.splice(toIdx, 0, moved);
        renderTabs();
      }
      state.dragTabId = null;
    });

    // Exit banner buttons
    $("termHost").addEventListener("click", (ev) => {
      const recBtn = ev.target.closest("[data-reconnect]");
      if (recBtn) return reconnectTab(recBtn.dataset.reconnect);
      const clsBtn = ev.target.closest("[data-close-tab]");
      if (clsBtn) return closeTab(clsBtn.dataset.closeTab);
    });

    // Context menu actions
    $("contextMenu").addEventListener("click", (ev) => {
      const btn = ev.target.closest("button[data-ctx]");
      if (!btn) return;
      const act = btn.dataset.ctx;
      const id = btn.dataset.id;
      hideContextMenu();
      if (act === "rename") renameTabPrompt(id);
      else if (act === "duplicate") duplicateTab(id);
      else if (act === "reconnect") reconnectTab(id);
      else if (act === "clear") {
        const t = state.tabs.find((x) => x.id === id);
        if (t && t.term) t.term.clear();
      } else if (act === "export-log") {
        activateTab(id);
        exportActiveTerminal("log");
      } else if (act === "close") closeTab(id);
      else if (act === "close-others") {
        const others = state.tabs.filter((x) => x.id !== id).map((x) => x.id);
        others.forEach((oid) => closeTab(oid));
      }
    });

    // Search bar events
    $("termSearchInput").addEventListener("keydown", (ev) => {
      if (ev.key === "Enter") runTerminalSearch(ev.shiftKey ? "prev" : "next");
      else if (ev.key === "Escape") closeSearchBar();
    });
    $("btnSearchNext").addEventListener("click", () => runTerminalSearch("next"));
    $("btnSearchPrev").addEventListener("click", () => runTerminalSearch("prev"));
    $("btnSearchClose").addEventListener("click", closeSearchBar);

    // Session Modal events
    $("protoStrip").addEventListener("click", (ev) => {
      const pill = ev.target.closest(".proto-pill");
      if (!pill || pill.classList.contains("disabled")) return;
      setModalProto(pill.dataset.proto);
    });
    $("sessShell").addEventListener("change", updateCustomCmdVisibility);
    $("sessColorSwatches").addEventListener("click", (ev) => {
      const sw = ev.target.closest(".swatch");
      if (!sw) return;
      selectedColor = sw.dataset.color;
      document.querySelectorAll("#sessColorSwatches .swatch").forEach((b) => b.classList.toggle("active", b === sw));
    });
    $("btnSessSaveOnly").addEventListener("click", () => saveSessionFromModal(false));
    $("btnSessSaveConnect").addEventListener("click", () => saveSessionFromModal(true));

    // Settings Modal save
    $("btnSaveSettings").addEventListener("click", async () => {
      await saveSettingsPatch({
        theme: $("setTheme").value,
        fontFamily: $("setFontFamily").value.trim() || "Consolas, monospace",
        fontSize: Math.max(10, Math.min(28, Number($("setFontSize").value) || 14)),
        lineHeight: Math.max(1.0, Math.min(2.0, Number($("setLineHeight").value) || 1.2)),
        cursorStyle: $("setCursorStyle").value,
        scrollback: Math.max(500, Math.min(50000, Number($("setScrollback").value) || 5000)),
        defaultShell: $("setDefaultShell").value,
        cursorBlink: $("setCursorBlink").checked,
        copyOnSelect: $("setCopyOnSelect").checked,
        rightClickPaste: $("setRightClickPaste").checked,
      });
      $("settingsModal").classList.add("hidden");
      showToast("设置已应用并保存");
    });

    // Close modals
    document.querySelectorAll("[data-close-modal]").forEach((btn) => {
      btn.addEventListener("click", () => $(btn.dataset.closeModal).classList.add("hidden"));
    });

    // Global click to dismiss popups
    window.addEventListener("click", () => {
      $("exportDropdown").classList.add("hidden");
      hideContextMenu();
    });

    // Global keyboard shortcuts
    window.addEventListener("keydown", (ev) => {
      if (ev.ctrlKey && !ev.shiftKey && ev.key.toLowerCase() === "b") {
        ev.preventDefault();
        $("btnToggleSidebar").click();
      } else if (ev.ctrlKey && !ev.shiftKey && ev.key.toLowerCase() === "t") {
        ev.preventDefault();
        $("btnQuickLocal").click();
      } else if (ev.ctrlKey && !ev.shiftKey && ev.key.toLowerCase() === "n") {
        ev.preventDefault();
        openSessionModal();
      } else if (ev.ctrlKey && !ev.shiftKey && ev.key.toLowerCase() === "w") {
        if (state.activeTabId !== "home") {
          ev.preventDefault();
          closeTab(state.activeTabId);
        }
      } else if (ev.ctrlKey && ev.shiftKey && ev.key.toLowerCase() === "f") {
        ev.preventDefault();
        openSearchBar();
      } else if (ev.key === "Escape") {
        $("sessionModal").classList.add("hidden");
        $("settingsModal").classList.add("hidden");
        hideContextMenu();
      }
    });
  }

  // Expose clean extension API for Phase 2+ modules
  window.DitTermAPI = {
    state,
    $,
    toArr,
    normDoc,
    escHtml,
    b64ToBytes,
    strToB64,
    showToast,
    rpc,
    sendFireAndForget,
    renderAll,
    openTerminalTab,
    getActiveTab,
    fitTab,
    saveSettingsPatch,
    downloadBlob,
    renderTabs,
    updateStatusBar,
    renderRecentList,
    renderHomeDashboard,
    showExitBanner,
    onWsMessage: (fn) => state.wsListeners.push(fn),
    onTabChange: (fn) => state.tabListeners.push(fn),
  };

  // ---- Boot ----
  bindEvents();
  connectWs();
})();
