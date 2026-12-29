// DitTerm Phase 2 UI Module: Linked SFTP Sidebar, Remote Text Editor, Known Hosts TOFU, Vault, KeyGen & Importer
(() => {
  "use strict";

  const api = window.DitTermAPI;
  if (!api) return;
  const { $, toArr, normDoc, escHtml, b64ToBytes, strToB64, showToast, rpc, renderAll, getActiveTab, downloadBlob } = api;

  const p2 = {
    sideMode: "sessions",
    activeSftpId: null,
    sftpByTab: new Map(), // termId -> { sftpId, hostLabel, cwd, homeDir, items }
    transfers: new Map(), // transferId -> { id, direction, path, done, total, pct, status }
    editor: {
      open: false,
      sftpId: null,
      path: "",
      original: "",
      dirty: false,
      eol: "LF",
    },
    vaultCreds: [],
    impTab: "sshconfig",
  };

  function formatBytes(n) {
    n = Number(n) || 0;
    if (n < 1024) return `${n} B`;
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
    if (n < 1024 * 1024 * 1024) return `${(n / 1048576).toFixed(1)} MB`;
    return `${(n / 1073741824).toFixed(2)} GB`;
  }

  function joinPosix(dir, name) {
    const d = (dir || "/").replace(/\/+$/, "");
    return `${d}/${name}`.replace(/\/+/g, "/");
  }

  function parentPosix(dir) {
    if (!dir || dir === "/") return "/";
    const trimmed = dir.replace(/\/+$/, "");
    const idx = trimmed.lastIndexOf("/");
    if (idx <= 0) return "/";
    return trimmed.slice(0, idx);
  }

  // ---- Sidebar Dual/Triple Mode ----
  function setSideMode(mode) {
    p2.sideMode = mode;
    $("sideTabSessions")?.classList.toggle("active", mode === "sessions");
    $("sideTabSftp")?.classList.toggle("active", mode === "sftp");
    $("sideTabMacros")?.classList.toggle("active", mode === "macros");
    $("sidePanelSessions")?.classList.toggle("hidden", mode !== "sessions");
    $("sidePanelSftp")?.classList.toggle("hidden", mode !== "sftp");
    $("sidePanelMacros")?.classList.toggle("hidden", mode !== "macros");
  }

  // ---- SFTP Linked Browser ----
  async function connectSftpForTab(tab, switchSidebar = false, extraOpts = {}) {
    if (!tab || !tab.config || (tab.config.type !== "ssh" && tab.config.type !== "sftp")) return;
    const hostLabel = `${tab.config.user || "root"}@${tab.config.host}:${tab.config.port || 22}`;
    if (switchSidebar) setSideMode("sftp");
    $("sftpHostLabel").textContent = `Connecting ${hostLabel}...`;

    try {
      const res = await rpc("sftp.connect", {
        sftpId: tab.id,
        termId: tab.config.type === "ssh" ? tab.id : "",
        host: tab.config.host,
        port: Number(tab.config.port) || 22,
        user: tab.config.user || "root",
        password: tab.config.password || "",
        keyFile: tab.config.keyFile || "",
        passphrase: tab.config.passphrase || "",
        credentialId: tab.config.credentialId || "",
        proxy: tab.config.proxy || "",
        hostKeyAction: extraOpts.hostKeyAction || "",
      });
      if (res && res.needHostKeyConfirm && res.hostKey) {
        const decision = await confirmHostKey(res.hostKey);
        if (decision === "trust" || decision === "ignore") {
          return connectSftpForTab(tab, switchSidebar, { hostKeyAction: decision });
        }
        $("sftpHostLabel").textContent = "用户取消了 SFTP 主机信任";
        return;
      }
      const ctx = {
        sftpId: res.sftpId,
        hostLabel,
        cwd: res.cwd || "/",
        homeDir: res.homeDir || "/",
        items: toArr(res.items),
      };
      p2.sftpByTab.set(tab.id, ctx);
      p2.activeSftpId = ctx.sftpId;
      $("sftpBadge").classList.remove("hidden");
      renderSftpView(ctx);
      if (tab.config.type === "sftp" && tab.term) {
        tab.term.writeln(`\x1b[32m[DitTerm SFTP]\x1b[0m 已连接 ${hostLabel}，当前目录: ${ctx.cwd}`);
      }
    } catch (err) {
      $("sftpHostLabel").textContent = `SFTP 连接失败`;
      showToast("SFTP 连接失败: " + err.message, 3500);
      if (tab.config.type === "sftp" && tab.term) {
        tab.term.writeln(`\x1b[31m[DitTerm SFTP]\x1b[0m 连接失败: ${err.message}`);
      }
    }
  }

  function getActiveSftpCtx() {
    const tab = getActiveTab();
    if (tab && p2.sftpByTab.has(tab.id)) return p2.sftpByTab.get(tab.id);
    if (p2.activeSftpId) {
      for (const ctx of p2.sftpByTab.values()) {
        if (ctx.sftpId === p2.activeSftpId) return ctx;
      }
    }
    return null;
  }

  async function refreshSftpDir(targetPath = null) {
    const ctx = getActiveSftpCtx();
    if (!ctx) return showToast("当前没有已连接的 SFTP 会话");
    try {
      const res = await rpc("sftp.list", { sftpId: ctx.sftpId, path: targetPath || ctx.cwd });
      ctx.cwd = res.cwd || ctx.cwd;
      ctx.items = toArr(res.items);
      renderSftpView(ctx);
    } catch (e) {
      showToast("刷新目录失败: " + e.message);
    }
  }

  function renderSftpView(ctx) {
    const listEl = $("sftpFileList");
    if (!ctx) {
      $("sftpHostLabel").textContent = "未连接 SSH/SFTP";
      $("sftpPathInput").value = "";
      listEl.innerHTML = `<div class="compact-empty" style="padding:18px 12px;">打开 SSH 会话后自动联动 SFTP 文件浏览，或点击 ⚡ 连接。</div>`;
      return;
    }

    $("sftpHostLabel").textContent = ctx.hostLabel;
    $("sftpPathInput").value = ctx.cwd;

    const showHidden = $("chkSftpHidden").checked;
    const filtered = ctx.items
      .filter((it) => showHidden || !it.name.startsWith("."))
      .sort((a, b) => {
        if (a.isDir !== b.isDir) return a.isDir ? -1 : 1;
        return a.name.localeCompare(b.name);
      });

    if (filtered.length === 0) {
      listEl.innerHTML = `<div class="compact-empty" style="padding:14px;">(空目录 — 拖拽本地文件至此即可上传)</div>`;
      return;
    }

    listEl.innerHTML = filtered
      .map((it) => {
        const icon = it.isDir ? "📁" : it.isSymlink ? "🔗" : "📄";
        return `
        <div class="sftp-row" data-sftp-path="${escHtml(it.path)}" data-sftp-name="${escHtml(it.name)}" data-sftp-dir="${it.isDir ? "1" : "0"}" data-sftp-mode="${escHtml(it.mode || "0644")}">
          <span>${icon}</span>
          <span class="sftp-name" title="${escHtml(it.path)}">${escHtml(it.name)}</span>
          <span class="sftp-size">${it.isDir ? "" : formatBytes(it.size)}</span>
          <span class="sftp-mode">${escHtml(it.mode || "")}</span>
          <span class="row-actions">
            ${!it.isDir ? `<button class="mini-btn" data-sftp-act="edit" title="在线编辑">✎</button>` : ""}
            ${!it.isDir ? `<button class="mini-btn" data-sftp-act="dl" title="下载到本地">⬇</button>` : ""}
            <button class="mini-btn" data-sftp-act="ren" title="重命名">Aa</button>
            <button class="mini-btn" data-sftp-act="chmod" title="权限 chmod">🛡</button>
            <button class="mini-btn" data-sftp-act="del" title="删除">✕</button>
          </span>
        </div>`;
      })
      .join("");
  }

  // ---- Transfer Queue UI ----
  function updateTransferProgress(ev) {
    p2.transfers.set(ev.transferId, {
      id: ev.transferId,
      direction: ev.direction,
      path: ev.path,
      done: ev.done || 0,
      total: ev.total || 0,
      pct: Math.min(100, Math.round(ev.pct || 0)),
      status: ev.pct >= 100 ? "done" : "running",
    });
    renderTransfers();
  }

  function renderTransfers() {
    const box = $("sftpTransferBox");
    const list = $("sftpTransferList");
    if (p2.transfers.size === 0) {
      box.classList.add("hidden");
      return;
    }
    box.classList.remove("hidden");
    const items = Array.from(p2.transfers.values()).slice(-6).reverse();
    list.innerHTML = items
      .map((x) => {
        const fname = (x.path || "").split("/").pop() || x.path;
        const arrow = x.direction === "upload" ? "⬆" : "⬇";
        return `
        <div class="xfer-item">
          <div class="xfer-row">
            <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${arrow} ${escHtml(fname)}</span>
            <span>${x.pct}% (${formatBytes(x.done)})</span>
          </div>
          <div class="xfer-bar-bg"><div class="xfer-bar-fill" style="width:${x.pct}%"></div></div>
        </div>`;
      })
      .join("");
  }

  async function uploadBrowserFiles(fileList) {
    const ctx = getActiveSftpCtx();
    if (!ctx) return showToast("请先连接 SFTP 会话");
    for (const file of Array.from(fileList)) {
      const remotePath = joinPosix(ctx.cwd, file.name);
      const buf = await file.arrayBuffer();
      const bytes = new Uint8Array(buf);
      let bin = "";
      for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
      const b64 = btoa(bin);
      const tid = "xfer_" + Date.now() + "_" + Math.floor(Math.random() * 1000);
      try {
        await rpc("sftp.uploadB64", { sftpId: ctx.sftpId, remotePath, b64, transferId: tid });
        showToast(`上传完成: ${file.name}`);
      } catch (e) {
        showToast(`上传失败 (${file.name}): ${e.message}`, 3500);
      }
    }
    refreshSftpDir();
  }

  // ---- Remote Text Editor (MobaTextEditor) ----
  function syncEditorGutter() {
    const ta = $("edTextarea");
    const count = (ta.value.match(/\n/g) || []).length + 1;
    let nums = "";
    for (let i = 1; i <= count; i++) nums += i + "\n";
    $("edGutter").textContent = nums;
  }

  function setEditorDirty(dirty) {
    p2.editor.dirty = dirty;
    $("edDirtyBadge").classList.toggle("hidden", !dirty);
  }

  async function openRemoteEditor(remotePath, isNew = false) {
    const ctx = getActiveSftpCtx();
    if (!ctx) return showToast("SFTP 未连接");

    let text = "";
    let meta = "New File";
    if (!isNew) {
      try {
        const res = await rpc("sftp.readFile", { sftpId: ctx.sftpId, path: remotePath });
        const bytes = b64ToBytes(res.b64 || "");
        text = new TextDecoder("utf-8", { fatal: false }).decode(bytes);
        meta = `${formatBytes(res.size)} | ${res.mode || "0644"}`;
      } catch (e) {
        return showToast("打开远程文件失败: " + e.message, 3500);
      }
    }

    const hasCrlf = text.includes("\r\n");
    p2.editor = {
      open: true,
      sftpId: ctx.sftpId,
      path: remotePath,
      original: text,
      dirty: isNew,
      eol: hasCrlf ? "CRLF" : "LF",
    };

    $("edTitle").textContent = remotePath;
    $("edMeta").textContent = meta;
    $("edEol").value = p2.editor.eol;
    $("edTextarea").value = text.replace(/\r\n/g, "\n");
    setEditorDirty(isNew);
    syncEditorGutter();
    $("remoteEditorModal").classList.remove("hidden");
    $("edTextarea").focus();
  }

  async function saveRemoteEditor() {
    if (!p2.editor.open) return;
    let text = $("edTextarea").value;
    if (p2.editor.eol === "CRLF") {
      text = text.replace(/\r?\n/g, "\r\n");
    } else {
      text = text.replace(/\r\n/g, "\n");
    }
    try {
      await rpc("sftp.writeFile", {
        sftpId: p2.editor.sftpId,
        path: p2.editor.path,
        b64: strToB64(text),
      });
      p2.editor.original = text;
      setEditorDirty(false);
      showToast(`已保存至远端: ${p2.editor.path}`);
      refreshSftpDir();
    } catch (e) {
      showToast("保存远程文件失败: " + e.message, 3500);
    }
  }

  function closeRemoteEditor() {
    if (p2.editor.dirty && !confirm("文件尚未保存，确定放弃修改并关闭吗？")) return;
    p2.editor.open = false;
    $("remoteEditorModal").classList.add("hidden");
  }

  // ---- Known Hosts TOFU / MITM Confirm Modal ----
  function confirmHostKey(hk) {
    return new Promise((resolve) => {
      const isMismatch = hk.status === "mismatch";
      const banner = $("hostKeyBanner");
      banner.className = isMismatch ? "alert-box danger" : "alert-box";
      banner.textContent = isMismatch
        ? "⚠️ 警告：远程主机密钥已发生变化！可能存在中间人攻击 (MITM) 或服务器重装。请仔细核对指纹后再决定是否继续！"
        : "首次连接此 SSH 主机，尚未记录在 known_hosts 中。请确认以下主机指纹是否可信：";
      $("hkHost").textContent = `${hk.host}:${hk.port}`;
      $("hkType").textContent = hk.keyType || "-";
      $("hkFp").textContent = hk.fingerprint || "-";

      const modal = $("hostKeyModal");
      modal.classList.remove("hidden");

      const done = (val) => {
        modal.classList.add("hidden");
        $("btnHkCancel").onclick = null;
        $("btnHkOnce").onclick = null;
        $("btnHkTrust").onclick = null;
        resolve(val);
      };
      $("btnHkCancel").onclick = () => done("cancel");
      $("btnHkOnce").onclick = () => done("ignore");
      $("btnHkTrust").onclick = () => done("trust");
    });
  }

  // ---- Credential Vault Modal ----
  function updateVaultIcon(st) {
    if (!st) return;
    api.state.vault = st;
    $("vaultLockIcon").textContent = st.locked ? "🔒" : st.hasMasterPassword ? "🛡" : "🔓";
  }

  async function refreshVaultModal() {
    try {
      const st = await rpc("vault.status", {});
      updateVaultIcon(st);
      const banner = $("vaultStatusBanner");
      if (st.locked) {
        banner.className = "alert-box danger";
        banner.textContent = "🔒 保险库已由主密码 (AES-256-GCM + bcrypt_pbkdf) 锁定，请先解锁后再管理凭据。";
        $("vaultUnlockBox").classList.remove("hidden");
        $("vaultUnlockedArea").classList.add("hidden");
      } else {
        banner.className = "alert-box";
        banner.textContent = st.hasMasterPassword
          ? "🛡 当前加密模式：主密码保护 (AES-256-GCM + bcrypt_pbkdf) — 已解锁。"
          : "🔓 当前加密模式：Windows DPAPI 本机当前用户自动加密（可选设置主密码进一步加强跨设备加密）。";
        $("vaultUnlockBox").classList.add("hidden");
        $("vaultUnlockedArea").classList.remove("hidden");
        $("btnVaultLockNow").classList.toggle("hidden", !st.hasMasterPassword);
        $("btnVaultDisableMaster").classList.toggle("hidden", !st.hasMasterPassword);

        const res = await rpc("vault.list", {});
        p2.vaultCreds = toArr(res.credentials);
        renderVaultCredList();
      }
    } catch (e) {
      showToast("读取保险库状态失败: " + e.message);
    }
  }

  function renderVaultCredList() {
    const el = $("vaultCredList");
    if (p2.vaultCreds.length === 0) {
      el.innerHTML = `<div class="compact-empty">暂无保存的凭据</div>`;
      return;
    }
    el.innerHTML = p2.vaultCreds
      .map(
        (c) => `
      <div class="vault-row">
        <div class="vault-row-meta">
          <b>${escHtml(c.name)} <span class="session-badge">${escHtml(c.kind)}</span></b>
          <code>用户: ${escHtml(c.username || "(未指定)")} | 密文已加密存储</code>
        </div>
        <button class="mini-btn" data-del-cred="${escHtml(c.id)}" title="删除凭据">✕ 删除</button>
      </div>`
      )
      .join("");
  }

  async function populateVaultSelect(selectEl, selectedId = "") {
    let creds = p2.vaultCreds;
    if (!api.state.vault.locked) {
      try {
        const res = await rpc("vault.list", {});
        creds = toArr(res.credentials);
        p2.vaultCreds = creds;
      } catch {}
    }
    selectEl.innerHTML =
      `<option value="">(不使用凭据库，手动填写)</option>` +
      creds
        .map(
          (c) =>
            `<option value="${escHtml(c.id)}">${escHtml(c.name)} (${escHtml(c.username || c.kind)})</option>`
        )
        .join("");
    selectEl.value = selectedId || "";
  }

  // ---- SSH KeyGen Modal ----
  async function openKeygenModal() {
    $("keygenModal").classList.remove("hidden");
    try {
      const res = await rpc("keygen.list", {});
      renderKeyList(toArr(res.keys));
    } catch (e) {
      showToast("加载密钥列表失败: " + e.message);
    }
  }

  function renderKeyList(keys) {
    const el = $("kgKeyList");
    if (keys.length === 0) {
      el.innerHTML = `<div class="compact-empty">未检测到私钥，可点击上方按钮快速生成 Ed25519 密钥对</div>`;
      return;
    }
    el.innerHTML = keys
      .map(
        (k) => `
      <div class="vault-row">
        <div class="vault-row-meta">
          <b>${escHtml(k.name)} <span class="session-badge">${escHtml(k.source)}</span> <span class="session-badge">${escHtml(k.type)}</span></b>
          <code title="${escHtml(k.path)}">${escHtml(k.fingerprint || k.path)}</code>
        </div>
        <div style="display:flex;gap:4px;">
          ${k.publicKey ? `<button class="mini-btn" data-copy-pub="${escHtml(k.publicKey)}">复制公钥</button>` : ""}
          <button class="mini-btn" data-copy-path="${escHtml(k.path)}">复制路径</button>
        </div>
      </div>`
      )
      .join("");
  }

  // ---- Import / Export Modal ----
  function setImpTab(tab) {
    p2.impTab = tab;
    document.querySelectorAll("#impTabStrip .proto-pill").forEach((b) =>
      b.classList.toggle("active", b.dataset.impTab === tab)
    );
    $("btnImpExportJson").classList.toggle("hidden", tab !== "json");
    if (tab === "sshconfig") {
      $("impHint").innerHTML = "留空直接点击导入将自动读取本机 <code>~/.ssh/config</code>，也可直接粘贴配置或选择文件。";
    } else if (tab === "moba") {
      $("impHint").innerHTML = "选择或粘贴 MobaXterm 导出的 <code>.mxtsessions</code> 文件内容，自动保留文件夹与 SSH/Telnet/Serial 配置。";
    } else {
      $("impHint").innerHTML = "导入/导出 DitTerm 原生 JSON 会话备份文件。";
    }
  }

  // ---- Bind Phase 2 UI Events ----
  function bindPhase2Events() {
    // Sidebar dual tabs
    $("sideTabSessions").addEventListener("click", () => setSideMode("sessions"));
    $("sideTabSftp").addEventListener("click", () => setSideMode("sftp"));

    // SFTP toolbar & navigation
    $("btnSftpConnect").addEventListener("click", () => {
      const tab = getActiveTab();
      if (!tab || (tab.config.type !== "ssh" && tab.config.type !== "sftp")) {
        return showToast("请先切换到一个 SSH/SFTP 标签页");
      }
      connectSftpForTab(tab, true);
    });
    $("btnSftpUp").addEventListener("click", () => {
      const ctx = getActiveSftpCtx();
      if (ctx) refreshSftpDir(parentPosix(ctx.cwd));
    });
    $("btnSftpHome").addEventListener("click", () => {
      const ctx = getActiveSftpCtx();
      if (ctx) refreshSftpDir(ctx.homeDir || "/");
    });
    $("btnSftpRefresh").addEventListener("click", () => refreshSftpDir());
    $("sftpPathInput").addEventListener("keydown", (ev) => {
      if (ev.key === "Enter") refreshSftpDir($("sftpPathInput").value.trim());
    });
    $("chkSftpHidden").addEventListener("change", () => renderSftpView(getActiveSftpCtx()));

    $("btnSftpNewDir").addEventListener("click", async () => {
      const ctx = getActiveSftpCtx();
      if (!ctx) return showToast("SFTP 未连接");
      const name = prompt("新建远程目录名称:");
      if (!name || !name.trim()) return;
      try {
        await rpc("sftp.mkdir", { sftpId: ctx.sftpId, path: joinPosix(ctx.cwd, name.trim()) });
        refreshSftpDir();
      } catch (e) {
        showToast("新建目录失败: " + e.message);
      }
    });

    $("btnSftpNewFile").addEventListener("click", () => {
      const ctx = getActiveSftpCtx();
      if (!ctx) return showToast("SFTP 未连接");
      const name = prompt("新建远程文件名:", "untitled.txt");
      if (!name || !name.trim()) return;
      openRemoteEditor(joinPosix(ctx.cwd, name.trim()), true);
    });

    $("btnSftpUpload").addEventListener("click", async () => {
      const ctx = getActiveSftpCtx();
      if (!ctx) return showToast("SFTP 未连接");
      try {
        const res = await rpc("sftp.uploadLocal", { sftpId: ctx.sftpId, remoteDir: ctx.cwd, resume: true });
        if (res && !res.cancelled) {
          showToast(`上传完成: ${res.remotePath} (${formatBytes(res.bytes)})`);
          refreshSftpDir();
        }
      } catch (e) {
        showToast("上传失败: " + e.message, 3500);
      }
    });

    // SFTP drag-and-drop upload
    const dropZone = $("sftpDropZone");
    dropZone.addEventListener("dragover", (ev) => {
      ev.preventDefault();
      dropZone.classList.add("drop-active");
    });
    dropZone.addEventListener("dragleave", () => dropZone.classList.remove("drop-active"));
    dropZone.addEventListener("drop", (ev) => {
      ev.preventDefault();
      dropZone.classList.remove("drop-active");
      if (ev.dataTransfer && ev.dataTransfer.files && ev.dataTransfer.files.length > 0) {
        uploadBrowserFiles(ev.dataTransfer.files);
      }
    });

    // SFTP file row actions & double click
    $("sftpFileList").addEventListener("click", async (ev) => {
      const btn = ev.target.closest("button[data-sftp-act]");
      if (!btn) return;
      ev.stopPropagation();
      const row = btn.closest(".sftp-row");
      const ctx = getActiveSftpCtx();
      if (!row || !ctx) return;
      const path = row.dataset.sftpPath;
      const name = row.dataset.sftpName;
      const isDir = row.dataset.sftpDir === "1";
      const act = btn.dataset.sftpAct;

      if (act === "edit") {
        openRemoteEditor(path, false);
      } else if (act === "dl") {
        try {
          const res = await rpc("sftp.downloadLocal", { sftpId: ctx.sftpId, remotePath: path, fileName: name, resume: true });
          showToast(`已下载至: ${res.localPath}`, 3600);
        } catch (e) {
          showToast("下载失败: " + e.message, 3500);
        }
      } else if (act === "ren") {
        const next = prompt("重命名为:", name);
        if (!next || !next.trim() || next.trim() === name) return;
        try {
          await rpc("sftp.rename", { sftpId: ctx.sftpId, oldPath: path, newPath: joinPosix(parentPosix(path), next.trim()) });
          refreshSftpDir();
        } catch (e) {
          showToast("重命名失败: " + e.message);
        }
      } else if (act === "chmod") {
        const curMode = row.dataset.sftpMode || "0644";
        const mode = prompt("修改权限 (八进制，如 755 / 644):", curMode.replace(/^0/, ""));
        if (!mode || !mode.trim()) return;
        try {
          await rpc("sftp.chmod", { sftpId: ctx.sftpId, path, mode: mode.trim() });
          showToast(`已修改权限为 ${mode.trim()}`);
          refreshSftpDir();
        } catch (e) {
          showToast("chmod 失败: " + e.message);
        }
      } else if (act === "del") {
        if (!confirm(`确定永久删除远程${isDir ? "目录及内部全部文件" : "文件"} "${name}" 吗？`)) return;
        try {
          await rpc("sftp.delete", { sftpId: ctx.sftpId, path, isDir });
          refreshSftpDir();
        } catch (e) {
          showToast("删除失败: " + e.message);
        }
      }
    });

    $("sftpFileList").addEventListener("dblclick", (ev) => {
      const row = ev.target.closest(".sftp-row");
      if (!row) return;
      if (row.dataset.sftpDir === "1") {
        refreshSftpDir(row.dataset.sftpPath);
      } else {
        openRemoteEditor(row.dataset.sftpPath, false);
      }
    });

    $("btnClearXfers").addEventListener("click", () => {
      p2.transfers.clear();
      renderTransfers();
    });

    // Remote Editor events
    const edTa = $("edTextarea");
    edTa.addEventListener("input", () => {
      setEditorDirty(true);
      syncEditorGutter();
    });
    edTa.addEventListener("scroll", () => {
      $("edGutter").scrollTop = edTa.scrollTop;
    });
    edTa.addEventListener("keydown", (ev) => {
      if (ev.ctrlKey && ev.key.toLowerCase() === "s") {
        ev.preventDefault();
        saveRemoteEditor();
      } else if (ev.ctrlKey && ev.key.toLowerCase() === "f") {
        ev.preventDefault();
        $("edFindBar").classList.remove("hidden");
        $("edFindInput").focus();
      } else if (ev.key === "Tab") {
        ev.preventDefault();
        const start = edTa.selectionStart;
        const end = edTa.selectionEnd;
        edTa.value = edTa.value.slice(0, start) + "  " + edTa.value.slice(end);
        edTa.selectionStart = edTa.selectionEnd = start + 2;
        setEditorDirty(true);
      }
    });
    $("edEol").addEventListener("change", (ev) => {
      p2.editor.eol = ev.target.value;
      setEditorDirty(true);
    });
    $("btnEdSave").addEventListener("click", saveRemoteEditor);
    $("btnEdClose").addEventListener("click", closeRemoteEditor);
    $("btnEdFindToggle").addEventListener("click", () => {
      $("edFindBar").classList.toggle("hidden");
      if (!$("edFindBar").classList.contains("hidden")) $("edFindInput").focus();
    });
    $("btnEdFindNext").addEventListener("click", () => {
      const q = $("edFindInput").value;
      if (!q) return;
      const idx = edTa.value.indexOf(q, edTa.selectionEnd);
      const hit = idx !== -1 ? idx : edTa.value.indexOf(q, 0);
      if (hit === -1) return showToast("未找到匹配文本");
      edTa.focus();
      edTa.setSelectionRange(hit, hit + q.length);
    });
    $("btnEdReplaceOne").addEventListener("click", () => {
      const q = $("edFindInput").value;
      const rep = $("edReplaceInput").value;
      if (!q) return;
      if (edTa.value.slice(edTa.selectionStart, edTa.selectionEnd) === q) {
        const s = edTa.selectionStart;
        edTa.value = edTa.value.slice(0, s) + rep + edTa.value.slice(edTa.selectionEnd);
        edTa.setSelectionRange(s, s + rep.length);
        setEditorDirty(true);
        syncEditorGutter();
      } else {
        $("btnEdFindNext").click();
      }
    });
    $("btnEdReplaceAll").addEventListener("click", () => {
      const q = $("edFindInput").value;
      const rep = $("edReplaceInput").value;
      if (!q) return;
      const parts = edTa.value.split(q);
      if (parts.length <= 1) return showToast("未找到匹配文本");
      edTa.value = parts.join(rep);
      setEditorDirty(true);
      syncEditorGutter();
      showToast(`已替换 ${parts.length - 1} 处`);
    });

    // Browse SSH Private Key in Session Modal
    $("btnBrowseKey").addEventListener("click", async () => {
      try {
        const res = await rpc("dialog.pickFile", { title: "选择 OpenSSH 私钥文件" });
        if (res && res.path) $("sessSshKeyFile").value = res.path;
      } catch (e) {
        showToast("文件选择失败: " + e.message);
      }
    });

    // Vault Modal
    $("btnVault").addEventListener("click", () => {
      $("vaultModal").classList.remove("hidden");
      refreshVaultModal();
    });
    $("btnVaultUnlock").addEventListener("click", async () => {
      const pw = $("vaultUnlockPass").value;
      try {
        const res = await rpc("vault.unlock", { password: pw });
        $("vaultUnlockPass").value = "";
        updateVaultIcon(res.status);
        refreshVaultModal();
        showToast("保险库已解锁");
      } catch (e) {
        showToast("解锁失败: " + e.message, 3000);
      }
    });
    $("btnVaultLockNow").addEventListener("click", async () => {
      const res = await rpc("vault.lock", {});
      updateVaultIcon(res.status);
      refreshVaultModal();
      showToast("保险库已锁定");
    });
    $("btnVaultSetMaster").addEventListener("click", async () => {
      let op = "";
      if (api.state.vault && api.state.vault.hasMasterPassword) {
        op = prompt("请输入当前原主密码以验证身份:");
        if (op === null) return;
      }
      const np = prompt("设置新主密码 (至少 8 位，用于 AES-256-GCM 加密):");
      if (!np) return;
      try {
        const res = await rpc("vault.setMaster", { newPassword: np, oldPassword: op });
        updateVaultIcon(res.status);
        refreshVaultModal();
        showToast("主密码已启用");
      } catch (e) {
        showToast("设置主密码失败: " + e.message, 3500);
      }
    });
    $("btnVaultDisableMaster").addEventListener("click", async () => {
      const cp = prompt("请输入当前主密码以确认取消主密码并切回 Windows DPAPI 模式:");
      if (cp === null || !cp) return;
      try {
        const res = await rpc("vault.disableMaster", { password: cp });
        updateVaultIcon(res.status);
        refreshVaultModal();
        showToast("已切回 Windows DPAPI 模式");
      } catch (e) {
        showToast("切换失败: " + e.message, 3500);
      }
    });
    $("btnVaultAddCred").addEventListener("click", async () => {
      const name = $("vCredName").value.trim();
      const secret = $("vCredSecret").value;
      if (!name || !secret) return showToast("请填写凭据名称和密文");
      try {
        const res = await rpc("vault.upsert", {
          credential: {
            name,
            username: $("vCredUser").value.trim(),
            kind: $("vCredKind").value,
            secret,
          },
        });
        $("vCredName").value = "";
        $("vCredUser").value = "";
        $("vCredSecret").value = "";
        updateVaultIcon(res.status);
        p2.vaultCreds = toArr(res.credentials);
        renderVaultCredList();
        showToast(`已加密保存凭据: ${name}`);
      } catch (e) {
        showToast("保存凭据失败: " + e.message);
      }
    });
    $("vaultCredList").addEventListener("click", async (ev) => {
      const btn = ev.target.closest("[data-del-cred]");
      if (!btn) return;
      if (!confirm("确定删除该凭据？")) return;
      const res = await rpc("vault.delete", { id: btn.dataset.delCred });
      updateVaultIcon(res.status);
      p2.vaultCreds = toArr(res.credentials);
      renderVaultCredList();
    });

    // KeyGen Modal
    $("btnKeyGen").addEventListener("click", openKeygenModal);
    $("btnKgGenerate").addEventListener("click", async () => {
      const payload = {
        name: $("kgName").value.trim() || "id_ed25519_ditterm",
        comment: $("kgComment").value.trim() || "user@ditterm",
        passphrase: $("kgPassphrase").value,
        save: true,
      };
      const doGenerate = async (overwrite) => {
        const res = await rpc("keygen.generate", { ...payload, overwrite });
        $("kgResultBox").classList.remove("hidden");
        $("kgResFp").textContent = `${res.key.fingerprint} (${res.key.privateKeyPath})`;
        $("kgResPub").value = res.key.publicKey;
        renderKeyList(toArr(res.keys));
        showToast(`已生成并保存 Ed25519 密钥: ${res.key.name}`);
      };
      try {
        await doGenerate(false);
      } catch (e) {
        if (String(e.message || "").includes("已存在")) {
          if (confirm(`私钥 "${payload.name}" 已存在，覆盖将永久丢失旧私钥。确定覆盖吗？`)) {
            try {
              await doGenerate(true);
            } catch (e2) {
              showToast("生成密钥失败: " + e2.message);
            }
          }
          return;
        }
        showToast("生成密钥失败: " + e.message);
      }
    });
    $("btnKgCopyPub").addEventListener("click", () => {
      navigator.clipboard?.writeText($("kgResPub").value).then(() => showToast("已复制公钥到剪贴板"));
    });
    $("kgKeyList").addEventListener("click", (ev) => {
      const cpPub = ev.target.closest("[data-copy-pub]");
      if (cpPub) {
        navigator.clipboard?.writeText(cpPub.dataset.copyPub).then(() => showToast("已复制公钥"));
        return;
      }
      const cpPath = ev.target.closest("[data-copy-path]");
      if (cpPath) {
        navigator.clipboard?.writeText(cpPath.dataset.copyPath).then(() => showToast("已复制私钥路径"));
      }
    });

    // Import / Export Modal
    $("btnImportExport").addEventListener("click", () => {
      setImpTab("sshconfig");
      $("impTextArea").value = "";
      $("importModal").classList.remove("hidden");
    });
    $("impTabStrip").addEventListener("click", (ev) => {
      const b = ev.target.closest("[data-imp-tab]");
      if (b) setImpTab(b.dataset.impTab);
    });
    $("impFileInput").addEventListener("change", async (ev) => {
      const f = ev.target.files?.[0];
      if (!f) return;
      $("impTextArea").value = await f.text();
    });
    $("btnImpExportJson").addEventListener("click", async () => {
      const res = await rpc("import.exportJson", {});
      downloadBlob(`ditterm_sessions_${new Date().toISOString().slice(0, 10)}.json`, res.json, "application/json");
      showToast("已导出会话 JSON 备份");
    });
    $("btnImpRun").addEventListener("click", async () => {
      const content = $("impTextArea").value;
      try {
        let res;
        if (p2.impTab === "sshconfig") {
          res = await rpc("import.sshConfig", { content });
        } else if (p2.impTab === "moba") {
          res = await rpc("import.moba", { content });
        } else {
          res = await rpc("import.json", { content });
        }
        api.state.sessionsDoc = normDoc(res.sessionsDoc);
        renderAll();
        $("importModal").classList.add("hidden");
        const warn = res.strippedCount > 0 ? `（安全策略已自动剥离 ${res.strippedCount} 个高危自动执行/凭据字段）` : "";
        showToast(`成功导入 ${res.addedSessions || 0} 个会话！${warn}`, res.strippedCount > 0 ? 4500 : 2600);
      } catch (e) {
        showToast("导入失败: " + e.message, 3500);
      }
    });

    // Subscribe to backend push events (term.cwd Follow Folder & sftp.progress)
    api.onWsMessage((msg) => {
      if (msg.type === "sftp.progress") {
        updateTransferProgress(msg);
      } else if (msg.type === "term.cwd") {
        if (!$("chkSftpFollow").checked) return;
        const active = getActiveTab();
        if (active && active.id === msg.termId && p2.sftpByTab.has(active.id)) {
          const ctx = p2.sftpByTab.get(active.id);
          if (msg.cwd && msg.cwd !== ctx.cwd) {
            refreshSftpDir(msg.cwd);
          }
        }
      }
    });

    // Auto-switch SFTP sidebar view when switching between SSH tabs
    api.onTabChange((tab) => {
      if (tab && p2.sftpByTab.has(tab.id)) {
        const ctx = p2.sftpByTab.get(tab.id);
        p2.activeSftpId = ctx.sftpId;
        renderSftpView(ctx);
      } else if (!tab || (tab.config.type !== "ssh" && tab.config.type !== "sftp")) {
        if (p2.sideMode === "sftp" && !getActiveSftpCtx()) {
          renderSftpView(null);
        }
      }
    });
  }

  window.DitTermPhase2 = {
    onBootstrap: (boot) => {
      if (boot.vault) updateVaultIcon(boot.vault);
    },
    setSideMode,
    connectSftpForTab,
    confirmHostKey,
    populateVaultSelect,
  };

  bindPhase2Events();
})();
