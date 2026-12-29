# DitTerm

> 对标 MobaXterm 的全能终端与远程计算桌面客户端（Windows x64 单文件绿色版），基于 [DIT 2.0](https://github.com/cry-enginee/DIT)（`aardio-jit` + `lib/aardio/` 标准库）、Edge WebView2（`web.view`）、离线 `xterm.js` 与 `hpsocket` Proactor AIO 构建。

![Version](https://img.shields.io/badge/version-v1.0.0-blue) ![Platform](https://img.shields.io/badge/platform-Windows%20x64-lightgrey) ![Runtime](https://img.shields.io/badge/runtime-DIT%202.0%20--bytecode-green)

---

## 快速开始（直接运行打包产物）

仓库已包含编译好的单文件便携可执行程序：

- **下载/运行**：[`dist/DitTerm.exe`](dist/DitTerm.exe)（约 `5.08 MB`，GUI 子系统，启用 DIT 原生 `--bytecode` 与最小依赖树打包）
- **零外部运行时**：无需安装 `D:\dit`、Node.js 或 Python（仅需 Windows 10/11 系统内置的 Microsoft Edge WebView2 Runtime）
- **绿色便携模式**：所有配置、会话库、加密凭据与日志均自动保存在 `DitTerm.exe` 同级 `data/` 目录中

---

## 核心功能一览

详细功能矩阵见 [FEATURES.md](FEATURES.md)，系统架构与模块说明见 [docs/DitTerm_技术说明.md](docs/DitTerm_技术说明.md) 与 [docs/DitTerm_技术说明.pdf](docs/DitTerm_技术说明.pdf)：

- **本地工作台与终端**：Win32 `win.ui` + WebView2 桌面宿主；Windows 原生 ConPTY（PowerShell 7 / Windows PowerShell / CMD / Git Bash）与 WSL 集成；多标签页管理、1/2H/2V/4 宫格分屏、MultiExec 多端同步广播、5 套内置主题、ANSI 安全语法高亮与日志导出。
- **SSH-2、SFTP 与安全中心**：SSH-2 交互式终端、联动 SFTP 侧边栏（Follow Terminal Folder 目录跟随、队列断点续传、内置远程文本编辑器）、双模式 Vault 凭据库（DPAPI / `bcrypt_pbkdf` 64 轮 + AES-256-GCM）、Ed25519 密钥生成器、OpenSSH/MobaXterm 导入导出与 Known Hosts（TOFU / MITM 校验）。
- **多协议会话与远程桌面**：Telnet（RFC 854 IAC）、Raw TCP（HEX 收发）、Serial 串口（COM 自动扫描）、FTP、RDP（DPAPI 加密 `.rdp` + `mstsc.exe`）、内置 VNC 客户端（RFB 3.3/3.7/3.8 + DES 认证 + HTML5 Canvas 交互）。
- **隧道、监控、脚本与运维工具箱**：SSH `-L`/`-R`/`-D` 端口转发与拓扑统计、SSH 远程主机状态监控条、宏录制回放与 DIT 同进程多语言脚本台（`aardio` / `Lua 5.5` / `JS` / `PHP 8` / `Teal`）、实时流式 Ping 图表 / Traceroute / Do53·DoT·DoH DNS / 端口与 CIDR 扫描 / 本机连接表 / Diff / 哈希密码工具，以及内置 HTTP/WebDAV 目录共享。

---

## 运行期业务分工与数据流（泳道图）

以下泳道图展示运行期各层职责边界与输入/数据回流链路，其中 **`★ DIT 业务代码`**（`main.aardio`、`lib/ditterm/*`）为本项目内修改 `aardio` 代码可直接控制与扩展的部分：

### 1. 全景业务分工（DIT 代码 vs 前端与外部工具）

![全景业务分工泳道图](docs/images/swimlane-overview.png)

### 2. 终端业务流程（SSH-2 / 本地 ConPTY / Telnet / 串口）

![终端业务流程泳道图](docs/images/swimlane-terminal.png)

### 3. SFTP / SSH 隧道 / 监控与多语言脚本（`dit.eval`）

![SFTP 隧道与脚本泳道图](docs/images/swimlane-ops.png)

### 4. 远程桌面架构对比（VNC 全走 DIT vs RDP 交由 `mstsc.exe`）

![远程桌面对比泳道图](docs/images/swimlane-desktop.png)

---

## 目录结构

```text
DitTerm/
├── main.aardio                 # 桌面主入口 (win.ui + WebView2 + Gateway 启动)
├── dit.toml                    # DIT 项目配置
├── build.cmd                   # 调用纯 DIT 字节码工具生成单文件 dist/DitTerm.exe
├── run.cmd                     # 开发模式运行入口
├── FEATURES.md                 # 完整功能清单
├── assets/
│   └── ditterm.ico             # 自绘多分辨率应用图标 (16..256px)
├── dist/
│   └── DitTerm.exe             # 打包好的单文件便携可执行程序 (5.08 MB)
├── docs/
│   ├── DitTerm_技术说明.md      # 架构与功能技术说明文档 (Markdown)
│   ├── DitTerm_技术说明.pdf     # 架构与功能技术说明文档 (PDF)
│   └── images/                 # 运行期业务分工与数据流泳道图 (PNG)
├── lib/ditterm/                # 后端业务、协议与网关模块 (22 个模块)
├── web/                        # 离线前端工作台 (HTML/CSS/JS + web/vendor 离线 xterm.js)
├── test/                       # 纯 DIT 打包/图标/VFS 引导工具源码 (.aardio)
├── tools/                      # 编译后的打包/图标/VFS 引导字节码 (.aau)
└── tests/                      # 核心单元测试与 Phase 1–5 端到端集成测试
```

---

## 开发运行与重新打包

依赖环境：[DIT 2.0](https://github.com/cry-enginee/DIT)（需包含 `dit-win-x64-jit.exe` 与 `dit-runner-win-x64-jit.exe`）。

```bat
:: 1. 开发模式直接运行
run.cmd

:: 2. 使用 DIT --bytecode + 最小依赖树打包单文件 dist\DitTerm.exe
build.cmd

:: 3. 如修改 test/*.aardio 工具源码，可重新编译 tools/*.aau 字节码
dit run test\compile_tools.aardio --lang aardio
```

---

## 隐私与安全说明

- 本仓库不包含任何真实密码、SSH 私钥、`known_hosts`、个人会话配置或运行期 `data/` 文件。
- 所有用户运行期数据默认存放在本地 `.exe` 同级 `data/`（或开发目录 `data/`），已通过 `.gitignore` 严格排除。
