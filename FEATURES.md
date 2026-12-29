# DitTerm 功能清单与实现进度总账

> 对标 MobaXterm，基于 `D:\dit`（DIT 2.0 `aardio` / `aardio-jit` + `lib/aardio/` 标准库）开发。
> 图例：`[x]` 已完成并验收 | `[-]` 进行中 | `[ ]` 待实现

---

## Phase 1：基础骨架与本地终端（MVP）
- [x] **F1.1 原生桌面窗口与布局框架**：Win32 `win.ui` + Edge WebView2 (`web.view`) + **`hpsocket.httpServer` Proactor AIO** 本地 HTTP/WS 网关 + MobaXterm 风格工作台布局与窗口状态持久化
- [x] **F1.2 多标签页管理**：新建/关闭/重命名/复制会话、拖拽排序、断线重连、连接状态指示灯
- [x] **F1.5 终端主题与外观定制**：内置 5 套经典配色（MobaXterm Dark / Dracula / One Dark / Solarized Dark / Light）、字体与字号缩放 (`Ctrl+滚轮`)、光标形态与滚动缓冲配置
- [x] **F1.7 剪贴板增强、搜索与日志导出**：选中即复制、右键粘贴、离线 `xterm.js` + `SearchAddon` 实时搜索、一键导出终端日志 (`.log`/`.txt`/`.html`)
- [x] **F2.1 树形会话管理器**：多级文件夹分组、图标/标签、关键字搜索过滤、Quick Connect 快速连接栏、最近连接历史、便携 JSON 持久化
- [x] **F3.1 Local Shell（本地终端）**：Windows 原生 ConPTY (`CreatePseudoConsole`) 驱动 PowerShell / CMD / Git Bash，支持实时双向 I/O 与窗口 Resize
- [x] **F3.2 WSL 快速集成**：自动探测已安装 WSL 发行版并一键以本地标签页启动

## Phase 2：SSH + SFTP 核心闭环
- [x] **F3.3 SSH-2 交互式终端**（基于 `lib/aardio/ssh` + `hpsocket.tcpPullClient`：密码/私钥/Keyboard-Interactive/Vault 凭据/PTY 自适应/KeepAlive/SOCKS5 代理/登录后自动命令）
- [x] **F4.1 SSH 联动 SFTP 侧边栏**（独立 `ssh.sftp` 连接，切换 SSH 标签自动联动远程目录）
- [x] **F4.2 Follow Terminal Folder（目录跟随）**（自动解析 OSC 7 / 终端标题路径并联动刷新 SFTP 面板）
- [x] **F4.3 SFTP 完整文件操作**（排序、隐藏文件、路径栏、新建目录/文件、重命名、递归删除、`chmod` 权限修改）
- [x] **F4.4 传输队列与断点续传**（拖拽上传、本地选择上传、下载至本地、断点续传、实时进度条与取消）
- [x] **F4.5 内置远程文本编辑器（类 MobaTextEditor）**（行号槽、查找替换、LF/CRLF 切换、`Ctrl+S` 回传保存）
- [x] **F2.3 凭据管理器与主密码保护**（Windows DPAPI + AES-256-GCM / `bcrypt_pbkdf` 主密码锁定与解锁）
- [x] **F2.4 SSH 密钥工具（类 MobaKeyGen）**（标准 OpenSSH v1 Ed25519 明文/加密私钥生成、`.pub` 复制与 `~/.ssh` 扫描）
- [x] **F2.5 Known Hosts 主机指纹校验与 TOFU 弹窗**（基于 `ssh.knownHosts`，区分首次连接与 MITM 变更告警）
- [x] **F2.2 会话导入导出**（DitTerm JSON 备份恢复、OpenSSH `~/.ssh/config` 导入、MobaXterm `.mxtsessions` 导入）

## Phase 3：终端效率增强与多协议扩展
- [x] **F1.3 多分屏视图**（单屏 / 左右 2 分屏 / 上下 2 分屏 / 4 宫格分屏，焦点框与全可见窗格自动 Fit/Resize）
- [x] **F1.4 MultiExec 多终端同步执行**（一键开启多执行模式、勾选/排除参与终端、实时同步键入与批量广播输入框）
- [x] **F1.6 终端语法高亮（Syntax Highlighting）**（ANSI 安全分层着色，内置错误/警告/成功/IPv4/URL/时间戳规则 + 自定义正则规则管理）
- [x] **F3.4 Telnet / Raw TCP 终端**（基于 `hpsocket.tcpPullClient`，完整 RFC 854 IAC NAWS/TTYPE/ECHO/SGA 协商与 Raw TCP 透明字节流 + HEX 收发栏）
- [x] **F3.5 Serial 串口终端**（`sys.comPort` 自动枚举 COM 口 + Win32 Kernel32 Comm 非阻塞读写、波特率/校验/流控配置与 ASCII/HEX 收发）
- [x] **F3.6 FTP / FTPS 图形化会话**（`inet.ftp` 目录浏览、主被动模式切换、上传/下载/删除与侧边栏文件管理集成）
- [x] **F3.7 RDP 远程桌面集成**（会话持久化、DPAPI `password 51` 加密 `.rdp` 配置生成与 `mstsc.exe` 一键启动）

## Phase 4：隧道转发、监控、宏脚本与运维工具箱
- [x] **F5.1–F5.4 SSH 隧道与端口转发**（基于 `hpsocket.tcpServer` + 多路复用 `ssh.client`：`-L` 本地 / `-R` 远程 / `-D` SOCKS5 + 可视化拓扑图与实时流量/连接统计）
- [x] **F7.1 SSH 远程主机实时监控栏**（底部独立监控条：CPU / 内存 / `/` 磁盘 / 网络 RX/TX 速率 / Load Avg 实时采样）
- [x] **F6.1–F6.3 宏录制回放 + 命令片段库 + DIT 多语言自动化脚本台**（键盘录制回放、分组片段一键下发、支持 `aardio`/`Lua 5.5`/`JS`/`PHP 8`/`Teal` 同 VM 执行与日志捕获）
- [x] **F7.2–F7.6 内置网络与运维工具箱**（Ping 延迟柱状图 / Traceroute / Do53·DoT·DoH DNS / Winsock 并发端口与 CIDR 扫描 / 本机网卡与监听端口表 / LCS 文本文件 Diff / 哈希与强密码工具）
- [x] **F8.1 内置临时 HTTP/WebDAV 文件共享服务**（基于 `hpsocket.httpServer`：目录浏览、`curl`/`wget` 命令提示、Basic Auth、PUT 上传与完整 WebDAV `OPTIONS`/`PROPFIND`/`MKCOL`/`DELETE`）

## Phase 5：扩展协议、全量回归与单文件打包
- [x] **F3.8 VNC 客户端（扩展项）**（基于 `hpsocket.tcpPullClient` + `crypt.des` 实现 RFB 3.3/3.7/3.8 握手、Bit-Reversed DES VNC Auth、SOCKS5 代理隧道、32bpp RGBX `Raw` 分条块渲染、`CopyRect`、`DesktopSize`、剪贴板/铃声与 HTML5 Canvas 鼠标滚轮/X11 Keysym 键盘及 `Ctrl+Alt+Del` 交互）
- [x] **F8.2 便携模式与 `dit build` (`DITPK01`) 单文件绿色版 `DitTerm.exe` 打包**（纯 DIT 字节码工具 [build_dist.aau](tools/build_dist.aau) + [vfs_boot.aau](tools/vfs_boot.aau)（源码见 `test/`）+ 自绘多分辨率 [ditterm.ico](assets/ditterm.ico)，启用 DIT 原生 `--bytecode`（`=ditp` 字节码编译）与最小依赖树摇（自动打包 96 个必需库 / 97 个已编译字节码模块），仅将 13 个离线 Web 资源压缩为 `ditterm_web.vfs.z` 嵌入，输出单个 `5.08 MB` GUI [DitTerm.exe](dist/DitTerm.exe)，零 Python 与零外部 `D:\dit` 依赖，`data\` 自动落盘于 `.exe` 同级目录）
