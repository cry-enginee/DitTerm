# DitTerm 技术架构与实现说明

- **项目版本**：`v1.0.0`
- **基础运行时**：DIT 2.0（纯 C11 多语言运行时、`aardio-jit` 与 `lib/aardio/` 标准库）
- **目标定位**：对标 MobaXterm 的全能终端与远程计算桌面客户端（Windows x64 单文件绿色版）
- **核心引擎**：`win.ui` + Edge WebView2 (`web.view`) + 离线 `xterm.js` + `hpsocket` Proactor AIO

---

## 1. 概述与设计原则

DitTerm 将本地 Windows 终端（ConPTY / WSL）、多协议远程访问（SSH-2 / SFTP / Telnet / Raw TCP / Serial / FTP / RDP / VNC）、端口转发隧道（`-L` / `-R` / `-D`）、监控自动化与运维工具箱整合于统一的便携桌面工作台中，并严格贯彻以下工程原则：

1. **零外部运行时与全离线前端**：不依赖 Node.js / Python / CDN 或外部 DLL，终端核心 `@xterm/xterm` 与 `addon-fit` / `addon-search` / `addon-web-links` 均完整本地内置于 `web/vendor/`；最终构建产物 `DitTerm.exe`（5.08 MB，基于 DIT `--bytecode` 与最小依赖树打包）可在无 `D:\dit` 环境的全新系统目录独立运行。
2. **统一 `hpsocket` Proactor AIO 事件总线**：本地 HTTP/WebSocket 网关采用 `hpsocket.httpServer`，全部 TCP 协议客户端与转发监听器（Telnet / Raw TCP / VNC / SSH Tunnel / HTTP·WebDAV Share）统一基于 `hpsocket.tcpPullClient`、`hpsocket.tcpServer` 与 `hpsocket.socks5Client`，由主线程定时器每 10ms 驱动 `_aio.poll(0)`，避免多线程锁竞争。
3. **凭据安全与便携持久化**：运行时配置与会话数据以原子写入（`MoveFileExW`）落盘于应用同级 `data/` 目录；凭据库默认采用 Windows DPAPI（`crypt.protectData`），并支持切换 `bcrypt_pbkdf` + AES-256-GCM 主密码加密模式；RDP 密码通过 UTF-16LE DPAPI 写入标准 `password 51:b:` 字段。

---

## 2. 系统总体架构

### 2.1 分层架构与数据流

```text
+-------------------------------------------------------------------------+
|                    桌面宿主层 (main.aardio: win.ui + web.view)            |
|  - Win32 主窗口与窗体几何状态持久化 / 无头诊断模式 (DITTERM_HEADLESS=1)    |
|  - 10ms 定时器驱动 gw.tick() 协同轮询所有网络 Socket 与伪终端输出          |
+------------------------------------+------------------------------------+
                                     | http://127.0.0.1:<ephemeral>/?token=...
                                     v ws://127.0.0.1:<ephemeral>/ws?token=...
+-------------------------------------------------------------------------+
|                  本地网关层 (lib/ditterm/gateway.aardio)                 |
|  - hpsocket.httpServer: 静态资源服务 (磁盘 web/ 或内存 DTVF1 VFS 回退)      |
|  - /api/health, /api/shutdown, Token 校验的 RFC 6455 WebSocket 升级       |
|  - rpcQueue FIFO 队列 + addTickHook / addCleanupHook 插件化扩展机制       |
+------+-------------+-------------+-------------+-------------+----------+
       |             |             |             |             |
       v             v             v             v             v
+------------+ +-----------+ +-----------+ +-----------+ +---------------+
| 本地 PTY   | | SSH/SFTP  | | Telnet/   | | 隧道/监控/ | | VNC / 运维工具  |
| & 持久化   | | & 安全层   | | Serial/   | | 自动化/共享| |               |
|            | |           | | FTP/RDP   | |           | |               |
| conpty     | | sshSession| | telnetSess| | sshTunnel | | vncSession    |
| store      | | sftpSess  | | serialSess| | sshMonitor| | netTools      |
|            | | vault     | | ftpSession| | automation| |               |
|            | | keygen    | | rdpSession| | fileShare | |               |
|            | | importer  | |           | |           | |               |
+------------+ +-----------+ +-----------+ +-----------+ +---------------+
```

### 2.2 关键机制设计

1. **进程级 Token 鉴权**：网关每次启动随机绑定回环随机端口（`127.0.0.1:0`）并基于 PID 与 Tick 生成一次性 Token；所有 WebSocket 握手及敏感管理接口均强制校验 `?token=`，拒绝未授权本机访问（HTTP 403）。
2. **主线程安全 RPC 队列 (`rpcQueue`)**：`hpsocket.httpServer.onWsMessage` 在 AIO 回调内仅完成 JSON 解析与入队，由 `gw.tick()` 在主线程批量出队分发至 `_handleRpc`，保证嵌套网络操作（如在 RPC 内执行握手轮询）不破坏 AIO 重入安全。
3. **插件化分期注册**：`gateway` 通过 `registerHandler(method, fn)`、`addTickHook(fn)` 与 `addCleanupHook(fn)` 解耦业务，各阶段能力由 `phase2.aardio` 至 `phase5.aardio` 独立注册。

---

## 3. 核心模块与协议实现清单

### 3.1 后端模块 (`lib/ditterm/`)

| 模块文件 | 核心能力与关键技术细节 |
| :--- | :--- |
| `store.aardio` | 维护 `data/` 下 `settings.json`、`sessions.json`、`logs/`、`keys/`、`rdp/`，通过临时文件 + `MoveFileExW` 保障原子写入。 |
| `conpty.aardio` | 封装 Windows `CreatePseudoConsole` 与 `CreateProcessW`（显式 `STARTF_USESTDHANDLES=0x100` 空标准句柄修复 ConPTY 输入绑定），自动发现 PowerShell 7 / Windows PowerShell / CMD / Git Bash 及 WSL 发行版。 |
| `gateway.aardio` | `hpsocket.httpServer` HTTP/1.1 + WS 网关、MIME 解析、ConPTY/SSH/Stream 字节泵、目录嗅探转发与内存 VFS 静态资源回退。 |
| `sshSession.aardio` | 基于 `lib/aardio/ssh` 实现 SSH-2 会话、密码/私钥/Keyboard-Interactive/Vault 认证、SOCKS5 代理、KeepAlive、Known Hosts（TOFU / MITM 警告）与 OSC 7 / 窗口标题 CWD 目录跟随嗅探。 |
| `sftpSession.aardio` | 基于 `ssh.sftp` 实现独立 SFTP 文件浏览、重命名/权限修改(`chmod`)/递归删除、大文件分段进度与断点续传传输队列及远程文件在线读写。 |
| `vault.aardio` | 双模式凭据库：`crypt.protectData`（Windows DPAPI 本机自动解锁）与 `crypto.bcryptPbkdf` + `crypto.aesGcmSeal`/`Open`（主密码保护，250k PBKDF 迭代）。 |
| `keygen.aardio` | 标准 OpenSSH v1 Ed25519 密钥对生成器（支持空口令及加密 PEM）与 `~/.ssh` / `data/keys` 私钥扫描。 |
| `importer.aardio` | DitTerm JSON 备份导入导出、OpenSSH `~/.ssh/config` 解析导入、MobaXterm `.mxtsessions` INI 会话导入。 |
| `telnetSession.aardio` | 基于 `hpsocket.tcpPullClient` 与可选 `hpsocket.socks5Client`，实现 RFC 854 Telnet IAC 状态机（`NAWS`/`TTYPE`/`ECHO`/`SGA` 协商）及 Raw TCP 透明二进制通道（含 `0xFF` 透传）。 |
| `serialSession.aardio` | `sys.comPort` 自动枚举 COM 口 + Win32 `CreateFileW` / `SetCommState` / `COMMTIMEOUTS` 非阻塞串口收发，支持波特率/数据位/校验位/停止位与 `RTS/CTS` / `XON/XOFF` 流控。 |
| `ftpSession.aardio` | 基于 `inet.ftp` 的 PASV/PORT 模式目录解析、二进制上传下载及远程删除。 |
| `rdpSession.aardio` | 生成含 DPAPI 加密 `password 51:b:` 的 `.rdp` 文件并通过 `ShellExecuteW` 启动系统原生 `mstsc.exe`。 |
| `sshTunnel.aardio` | `hpsocket.tcpServer` + 多路复用 `ssh.client` 实现 `-L` 本地端口转发、`-R` 远端转发（`tcpip-forward` / `forwarded-tcpip`）及 `-D` 动态 SOCKS5 代理，实时统计连接数与字节吞吐。 |
| `sshMonitor.aardio` | 通过 SSH `exec` 通道轻量采样远端 Linux Hostname、CPU、内存、`/` 磁盘使用率、网卡速率与 Load Average。 |
| `automation.aardio` | 管理命令片段与键盘录制宏，并通过 DIT `dit.eval` 在同进程 VM 中沙箱执行 `aardio` / `Lua 5.5` / `JS` / `PHP 8` / `Teal` 脚本与捕获日志。 |
| `netTools.aardio` | `icmp.ping`、`icmp.tracert`、`dns`（Do53/DoT/DoH）、Winsock 批量非阻塞端口与 CIDR 网段扫描、`inet.adapterInfo` + `GetExtendedTcpTable`/`UdpTable` 连接表及哈希/随机密码工具。 |
| `fileShare.aardio` | 基于 `hpsocket.httpServer` 的内置目录文件共享与 WebDAV 服务（支持 Basic Auth、`GET`/`HEAD`/`PUT` 上传及 `OPTIONS`/`PROPFIND`/`MKCOL`/`DELETE`）。 |
| `vncSession.aardio` | 基于 `hpsocket.tcpPullClient` 实现 RFB 3.3/3.7/3.8 协议栈、Type 1/2 安全认证（`crypt.des` ECB 零填充 + RFB 位反转 8-byte 密钥）、32bpp RGBX `Raw` 超过 131 KB 自动水平分条块推送、`CopyRect`、`DesktopSize` 与键鼠/剪贴板交互。 |

### 3.2 前端工作台与工具链 (`web/`、`tools/`、`assets/`)

- **前端核心**：[index.html](../web/index.html)、[styles.css](../web/styles.css)、[themes.js](../web/themes.js)（5 套配色主题）、[app.js](../web/app.js)（多标签管理、树形会话库、Quick Connect、日志导出）、[phase2.js](../web/phase2.js)（SFTP/在线文本编辑器/Vault/KeyGen/Importer）、[phase3.js](../web/phase3.js)（1/2H/2V/4 宫格分屏、MultiExec 同步执行、ANSI 安全语法高亮、HEX 收发栏）、[phase4.js](../web/phase4.js)（SSH 隧道拓扑图、监控条、宏/脚本控制台、网络工具箱、文件文本 Diff、HTTP/WebDAV 面板）、[phase5.js](../web/phase5.js)（HTML5 Canvas VNC 渲染器、X11 Keysym 键鼠映射、`Ctrl+Alt+Del` 工具栏）。
- **纯 DIT 打包与资源工具链**：`tools/` 目录下保存编译后的 `.aau` 字节码产物——[gen_icon.aau](../tools/gen_icon.aau)（使用 `gdip` 与 `gdip.icoBuilder` 绘制生成 `16..256px` 7 档位 [ditterm.ico](../assets/ditterm.ico)）、[build_dist.aau](../tools/build_dist.aau) / [build.cmd](../build.cmd)（纯 DIT 打包字节码）与 [vfs_boot.aau](../tools/vfs_boot.aau)（`DITPK01` 预加载内存 VFS 引导字节码）；对应 `.aardio` 源码位于 `test/`。

---

## 4. 核心功能与特性说明

DitTerm 对标 MobaXterm，面向 Windows x64 运维与开发提供以下完整功能矩阵：

### 4.1 桌面工作台与终端效率
- **多标签与分屏工作区**：MobaXterm 风格侧边栏与 Home 仪表盘；支持新建、重命名、复制、拖拽排序、断线状态指示灯与一键重连；支持**单屏 / 左右 2 分屏 / 上下 2 分屏 / 4 宫格分屏**布局，焦点自动跟随与全可见窗格自适应缩放。
- **MultiExec 多终端同步执行**：一键开启同步模式，自由勾选或排除目标终端，实现键盘实时同步广播与批量命令下发。
- **外观、搜索、高亮与日志**：内置 5 套经典主题（MobaXterm Dark / Dracula / One Dark / Solarized Dark / Light）、`Ctrl+滚轮`字号缩放与光标/缓冲配置；支持选中即复制、右键粘贴、实时关键词搜索、`ANSI` 安全分层语法高亮（错误/警告/成功/IPv4/URL/自定义正则规则）以及 `.log` / `.txt` / `.html` 一键导出。

### 4.2 本地终端与会话资产管理
- **Local Shell & WSL 集成**：基于 Win32 `ConPTY` 自动发现并驱动 PowerShell 7 / Windows PowerShell / CMD / Git Bash 与自定义命令行，实时双向 TTY 与窗口大小协商；自动探测已安装 WSL 发行版并一键启动。
- **树形会话库与配置迁移**：支持多级文件夹分组、标识色块、关键词过滤、Quick Connect 快速连接栏（支持直接输入 `ssh` / `telnet` / `raw` / `serial` / `rdp` / `vnc` / `wsl` 或命令）与最近连接记录；支持 DitTerm JSON 备份恢复、`OpenSSH ~/.ssh/config` 解析导入以及 MobaXterm `.mxtsessions` 导入。

### 4.3 SSH-2、联动 SFTP 与安全中心
- **SSH-2 交互式终端**：支持密码、私钥（含口令）、Keyboard-Interactive 与 Vault 凭据认证，支持 SOCKS5 代理隧道、心跳 KeepAlive、登录后自动命令与 `Known Hosts` 首次信任（TOFU）/ 指纹变更 MITM 告警。
- **联动 SFTP 文件管理器与远程编辑器**：打开 SSH 自动联动左侧 SFTP 面板，并支持 **Follow Terminal Folder** 自动识别远程当前目录；完整支持排序、隐藏文件、新建目录/文件、重命名、递归删除、`chmod` 权限修改、拖拽或选文件上传、断点续传进度队列与取消；双击远程文件即可通过内置编辑器修改、`LF/CRLF` 切换与 `Ctrl+S` 回传保存。
- **安全凭据库与 SSH 密钥工具**：凭据管理器（Vault）支持 Windows DPAPI 自动解锁，以及 250k 迭代 `bcrypt_pbkdf` + AES-256-GCM 主密码加密解锁；内置 Ed25519 密钥生成器支持生成明文/加密 OpenSSH v1 密钥对、复制公钥与本地密钥扫描。

### 4.4 多协议终端与远程桌面
- **Telnet / Raw TCP / Serial**：完整 RFC 854 Telnet（`NAWS`/`TTYPE`/`ECHO`/`SGA` 协商）；Raw TCP 透明字节流与 HEX 收发工具栏；Serial 串口自动扫描枚举 COM 口，支持波特率（9600–921600）、数据位、校验位、停止位、`RTS/CTS` / `XON/XOFF` 流控与 ASCII/HEX 收发。
- **FTP / FTPS**：集成侧边栏图形化文件浏览器，支持 PASV/PORT 模式切换、目录列表、上传、下载与删除。
- **RDP 与内置 VNC 客户端**：RDP 支持分辨率/全屏/剪贴板/磁盘映射配置，以 DPAPI 加密写入 `password 51:b:` `.rdp` 文件后一键启动 `mstsc.exe`；VNC 支持 RFB 3.3/3.7/3.8 握手、None/DES 密码认证、SOCKS5 隧道、HTML5 Canvas 自适应/1:1 显示、鼠标滚轮与键盘交互、`Ctrl+Alt+Del` 快捷键与剪贴板同步。

### 4.5 SSH 隧道、远程监控与自动化
- **SSH 隧道与端口转发**：支持 `-L` 本地端口转发、`-R` 远端转发与 `-D` 动态 SOCKS5 代理，提供实时拓扑预览图与活跃连接数/上下行吞吐统计。
- **远程主机监控栏**：底部独立状态栏实时采样并展示远端 Linux 主机名、CPU、内存、`/` 磁盘、网络 RX/TX 速率与 Load Average。
- **宏、代码片段与多语言脚本台**：支持键盘宏录制回放与一键执行、分组命令片段库，以及同进程安全运行 `aardio` / `Lua 5.5` / `JavaScript` / `PHP 8` / `Teal` 脚本并捕获日志返回结果。

### 4.6 运维工具箱、文件共享与绿色便携
- **内置网络与运维工具箱**：集成可视化 Ping 延迟柱状图、Traceroute 路由追踪、Do53/DoT/DoH DNS 查询、并发 TCP 端口与 CIDR 网段扫描、本机网卡配置与 TCP/UDP 监听连接表、LCS 文本对比 Diff 以及哈希计算/强密码生成工具。
- **内置 HTTP / WebDAV 文件共享与绿色便携**：一键分享本地目录（生成局域网 `curl`/`wget` 访问地址），支持只读/读写、Basic Auth、HTTP 上传与完整 WebDAV 目录浏览/新建/删除；单文件 `DitTerm.exe` 开箱即用，所有配置与日志自动保存在 `.exe` 同级 `data\` 目录。
