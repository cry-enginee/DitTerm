// DitTerm Phase 5 UI Module: VNC / RFB Remote Desktop HTML5 Canvas Viewer
(() => {
  "use strict";

  const api = window.DitTermAPI;
  if (!api) return;
  const {
    state,
    toArr,
    escHtml,
    b64ToBytes,
    showToast,
    rpc,
    sendFireAndForget,
    renderTabs,
    updateStatusBar,
    renderRecentList,
    renderHomeDashboard,
    showExitBanner,
    onWsMessage,
  } = api;

  const vncTabs = new Map(); // vncId -> tabCtx

  // Map browser KeyboardEvent to X11 keysym (RFC 6143 §7.5.4)
  function keyToX11Keysym(ev) {
    const k = ev.key;
    const special = {
      Backspace: 0xff08,
      Tab: 0xff09,
      Enter: 0xff0d,
      Pause: 0xff13,
      ScrollLock: 0xff14,
      Escape: 0xff1b,
      Delete: 0xffff,
      Home: 0xff50,
      ArrowLeft: 0xff51,
      ArrowUp: 0xff52,
      ArrowRight: 0xff53,
      ArrowDown: 0xff54,
      PageUp: 0xff55,
      PageDown: 0xff56,
      End: 0xff57,
      Insert: 0xff63,
      ContextMenu: 0xff67,
      Shift: ev.location === 2 ? 0xffe2 : 0xffe1,
      Control: ev.location === 2 ? 0xffe4 : 0xffe3,
      Alt: ev.location === 2 ? 0xffea : 0xffe9,
      Meta: ev.location === 2 ? 0xffe8 : 0xffe7,
      CapsLock: 0xffe5,
      NumLock: 0xff7f,
      F1: 0xffbe,
      F2: 0xffbf,
      F3: 0xffc0,
      F4: 0xffc1,
      F5: 0xffc2,
      F6: 0xffc3,
      F7: 0xffc4,
      F8: 0xffc5,
      F9: 0xffc6,
      F10: 0xffc7,
      F11: 0xffc8,
      F12: 0xffc9,
    };
    if (special[k] !== undefined) return special[k];
    if (k && k.length === 1) {
      const code = k.charCodeAt(0);
      if (code >= 0x20 && code <= 0xff) return code;
      return 0x01000000 | code;
    }
    return 0;
  }

  function toVncMouseCoords(canvas, ev) {
    const rect = canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return { x: 0, y: 0 };
    const x = Math.max(0, Math.min(canvas.width - 1, Math.round(((ev.clientX - rect.left) / rect.width) * canvas.width)));
    const y = Math.max(0, Math.min(canvas.height - 1, Math.round(((ev.clientY - rect.top) / rect.height) * canvas.height)));
    return { x, y };
  }

  async function connectVncTab(tab) {
    tab.xtermWrap.style.display = "none";

    // Remove previous VNC viewer container on reconnect
    const oldViewer = tab.paneEl.querySelector(".vnc-viewer");
    if (oldViewer) oldViewer.remove();
    if (tab.vncCleanup) {
      try { tab.vncCleanup(); } catch {}
    }

    const viewer = document.createElement("div");
    viewer.className = "vnc-viewer";
    viewer.innerHTML = `
      <div class="vnc-toolbar">
        <div class="vnc-toolbar-group">
          <span class="vnc-meta-label">🖵 正在连接 ${escHtml(tab.config.host || "")}:${Number(tab.config.port) || 5900}...</span>
        </div>
        <div class="vnc-toolbar-group">
          <button type="button" class="btn-secondary vnc-btn-fit" style="height:24px;padding:0 8px;">自适应缩放</button>
          <button type="button" class="btn-secondary vnc-btn-refresh" style="height:24px;padding:0 8px;">↻ 刷新画面</button>
          <button type="button" class="btn-secondary vnc-btn-cad" style="height:24px;padding:0 8px;">Ctrl+Alt+Del</button>
          <button type="button" class="btn-secondary vnc-btn-clip" style="height:24px;padding:0 8px;">📋 发送剪贴板</button>
          <button type="button" class="btn-secondary vnc-btn-recv-clip hidden" style="height:24px;padding:0 8px;">📥 复制远端剪贴板</button>
        </div>
      </div>
      <div class="vnc-canvas-stage">
        <canvas class="vnc-canvas fit-mode" tabindex="0" width="800" height="600"></canvas>
      </div>`;
    tab.paneEl.appendChild(viewer);

    const metaLabel = viewer.querySelector(".vnc-meta-label");
    const btnFit = viewer.querySelector(".vnc-btn-fit");
    const btnRefresh = viewer.querySelector(".vnc-btn-refresh");
    const btnCad = viewer.querySelector(".vnc-btn-cad");
    const btnClip = viewer.querySelector(".vnc-btn-clip");
    const btnRecvClip = viewer.querySelector(".vnc-btn-recv-clip");
    const canvas = viewer.querySelector(".vnc-canvas");
    const ctx = canvas.getContext("2d", { alpha: false });
    tab.vncCanvas = canvas;

    let btnMask = 0;
    let fitMode = true;

    const mapBtnMaskBit = (button) => (button === 0 ? 1 : button === 1 ? 2 : button === 2 ? 4 : 0);

    const onMouseDown = (ev) => {
      canvas.focus();
      ev.preventDefault();
      if (!tab.vncId || tab.status !== "running") return;
      btnMask |= mapBtnMaskBit(ev.button);
      const pt = toVncMouseCoords(canvas, ev);
      sendFireAndForget("vnc.pointer", { vncId: tab.vncId, mask: btnMask, x: pt.x, y: pt.y });
    };
    const onMouseUp = (ev) => {
      ev.preventDefault();
      if (!tab.vncId || tab.status !== "running") return;
      btnMask &= ~mapBtnMaskBit(ev.button);
      const pt = toVncMouseCoords(canvas, ev);
      sendFireAndForget("vnc.pointer", { vncId: tab.vncId, mask: btnMask, x: pt.x, y: pt.y });
    };
    const onMouseMove = (ev) => {
      if (!tab.vncId || tab.status !== "running") return;
      const pt = toVncMouseCoords(canvas, ev);
      sendFireAndForget("vnc.pointer", { vncId: tab.vncId, mask: btnMask, x: pt.x, y: pt.y });
    };
    const onWheel = (ev) => {
      ev.preventDefault();
      if (!tab.vncId || tab.status !== "running") return;
      const pt = toVncMouseCoords(canvas, ev);
      const wheelBit = ev.deltaY < 0 ? 8 : 16;
      sendFireAndForget("vnc.pointer", { vncId: tab.vncId, mask: btnMask | wheelBit, x: pt.x, y: pt.y });
      sendFireAndForget("vnc.pointer", { vncId: tab.vncId, mask: btnMask, x: pt.x, y: pt.y });
    };
    const onContextMenu = (ev) => ev.preventDefault();

    const onKeyDown = (ev) => {
      const ks = keyToX11Keysym(ev);
      if (!ks || !tab.vncId || tab.status !== "running") return;
      ev.preventDefault();
      ev.stopPropagation();
      sendFireAndForget("vnc.key", { vncId: tab.vncId, down: true, keysym: ks });
    };
    const onKeyUp = (ev) => {
      const ks = keyToX11Keysym(ev);
      if (!ks || !tab.vncId || tab.status !== "running") return;
      ev.preventDefault();
      ev.stopPropagation();
      sendFireAndForget("vnc.key", { vncId: tab.vncId, down: false, keysym: ks });
    };

    canvas.addEventListener("mousedown", onMouseDown);
    canvas.addEventListener("mouseup", onMouseUp);
    canvas.addEventListener("mousemove", onMouseMove);
    canvas.addEventListener("wheel", onWheel, { passive: false });
    canvas.addEventListener("contextmenu", onContextMenu);
    canvas.addEventListener("keydown", onKeyDown);
    canvas.addEventListener("keyup", onKeyUp);

    btnFit.addEventListener("click", () => {
      fitMode = !fitMode;
      canvas.classList.toggle("fit-mode", fitMode);
      btnFit.textContent = fitMode ? "自适应缩放" : "1:1 原比例";
    });
    btnRefresh.addEventListener("click", () => {
      if (tab.vncId) sendFireAndForget("vnc.refresh", { vncId: tab.vncId, full: true });
    });
    btnCad.addEventListener("click", () => {
      if (!tab.vncId || tab.status !== "running") return;
      const keys = [0xffe3, 0xffe9, 0xffff];
      for (const ks of keys) sendFireAndForget("vnc.key", { vncId: tab.vncId, down: true, keysym: ks });
      for (const ks of keys.slice().reverse()) sendFireAndForget("vnc.key", { vncId: tab.vncId, down: false, keysym: ks });
      showToast("已发送 Ctrl+Alt+Del");
    });
    btnClip.addEventListener("click", async () => {
      if (!tab.vncId || tab.status !== "running") return;
      let txt = "";
      try { txt = await navigator.clipboard.readText(); } catch {}
      const val = prompt("发送剪贴板文本至远端 VNC 桌面:", txt || "");
      if (val !== null) sendFireAndForget("vnc.clipboard", { vncId: tab.vncId, text: val });
    });
    btnRecvClip.addEventListener("click", () => {
      if (!tab.remoteClipboard) return;
      if (navigator.clipboard) {
        navigator.clipboard.writeText(tab.remoteClipboard).then(() => showToast("已将远端 VNC 剪贴板复制到本机", 1800)).catch(() => {});
      }
    });

    tab.vncCleanup = () => {
      if (tab.vncId) vncTabs.delete(tab.vncId);
    };

    try {
      const r = await rpc("vnc.open", {
        vncId: `vnc_${tab.id}`,
        sessionId: tab.config.id || "",
        name: tab.title,
        host: tab.config.host || "",
        port: Number(tab.config.port) || 5900,
        password: tab.config.password || "",
        credentialId: tab.config.credentialId || "",
        proxy: tab.config.proxy || "",
        viewOnly: !!tab.config.viewOnly,
      });

      tab.vncId = r.vncId;
      tab.status = "running";
      tab.vncSize = `${r.width}×${r.height}`;
      canvas.width = r.width || 800;
      canvas.height = r.height || 600;
      ctx.fillStyle = "#111";
      ctx.fillRect(0, 0, canvas.width, canvas.height);

      metaLabel.textContent = `🖵 ${r.desktopName || tab.config.host} — ${r.width}×${r.height}${r.viewOnly ? " (只读)" : ""}`;
      vncTabs.set(tab.vncId, { tab, canvas, ctx, metaLabel, btnRecvClip });

      if (r.recent) {
        state.sessionsDoc.recent = toArr(r.recent);
        renderRecentList();
        renderHomeDashboard();
      }
      renderTabs();
      updateStatusBar();
      canvas.focus();
    } catch (err) {
      tab.status = "exited";
      tab.exitCode = -1;
      metaLabel.textContent = `❌ VNC 连接失败: ${err.message}`;
      showToast("VNC 连接失败: " + err.message, 4000);
      showExitBanner(tab);
      renderTabs();
      updateStatusBar();
    }
  }

  onWsMessage((msg) => {
    if (!msg || !msg.vncId) return;
    const entry = vncTabs.get(msg.vncId);
    if (!entry) return;
    const { tab, canvas, ctx, metaLabel, btnRecvClip } = entry;

    if (msg.type === "vnc.event") {
      if (msg.kind === "resize") {
        if (msg.width > 0 && msg.height > 0) {
          canvas.width = msg.width;
          canvas.height = msg.height;
          tab.vncSize = `${msg.width}×${msg.height}`;
          metaLabel.textContent = `🖵 ${tab.title} — ${msg.width}×${msg.height}`;
          if (state.activeTabId === tab.id) updateStatusBar();
        }
      } else if (msg.kind === "raw" && msg.b64) {
        const bytes = b64ToBytes(msg.b64);
        const expected = msg.w * msg.h * 4;
        if (bytes.length >= expected && msg.w > 0 && msg.h > 0) {
          for (let i = 3; i < expected; i += 4) bytes[i] = 255;
          const img = new ImageData(new Uint8ClampedArray(bytes.buffer, bytes.byteOffset, expected), msg.w, msg.h);
          ctx.putImageData(img, msg.x, msg.y);
        }
      } else if (msg.kind === "copyRect") {
        if (msg.w > 0 && msg.h > 0) {
          ctx.drawImage(canvas, msg.srcX, msg.srcY, msg.w, msg.h, msg.x, msg.y, msg.w, msg.h);
        }
      } else if (msg.kind === "clipboard" && typeof msg.text === "string" && msg.text.length > 0) {
        // DT-10: Do NOT silently overwrite host clipboard (especially in viewOnly mode); require explicit user click
        if (tab.config && tab.config.viewOnly) return;
        tab.remoteClipboard = msg.text;
        if (btnRecvClip) btnRecvClip.classList.remove("hidden");
        showToast("收到远端 VNC 剪贴板（点击工具栏「复制远端剪贴板」手动同步）", 2400);
      } else if (msg.kind === "bell") {
        canvas.style.borderColor = "#f59e0b";
        setTimeout(() => { canvas.style.borderColor = ""; }, 220);
      }
    } else if (msg.type === "vnc.closed") {
      tab.status = "exited";
      tab.exitCode = 0;
      metaLabel.textContent = `■ VNC 连接已断开${msg.reason ? ": " + msg.reason : ""}`;
      showExitBanner(tab);
      renderTabs();
      updateStatusBar();
    }
  });

  window.DitTermPhase5 = { connectVncTab };
})();
