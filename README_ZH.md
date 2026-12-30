# Session2md

Session2md 是一款独立的 Tauri 桌面应用，用于浏览本地 AI CLI 会话，并将对话导出为 Markdown。

Session2md 基于开源项目 [CC Switch](https://github.com/farion1231/cc-switch) 开发。目前作为独立项目维护，专注于本地会话的浏览、管理和导出。

[English](README.md) | 简体中文 | [日本語](README_JA.md) | [Deutsch](README_DE.md)

## 功能

Session2md 可以从以下本地工具发现会话：

- Codex
- Claude Code
- Gemini CLI
- Grok Build
- OpenCode
- OpenClaw
- Hermes
- Pi
- Step Code
- MiniMax Code
- DeepSeek Harness
- Kimi Code
- ZCode
- Qoder CLI
- 千问办公
- WorkBuddy
- Antigravity CLI
- Cursor
- Kilo Code
- Cline
- Goose
- Zed
- MiMo Code
- DevEco Code
- Reasonix
- Continue
- Crush
- TeleAgent

对发现的会话可以进行以下操作：

- 浏览完整对话和目录大纲。
- 搜索会话 ID、标题、摘要、项目目录和源文件路径。
- 按供应商筛选，并在平铺列表或“供应商/项目目录”分组视图之间切换。
- 复制项目目录、源路径，以及部分供应商提供的恢复命令。
- 将单个会话导出为 Markdown，或多选会话、整组勾选项目，批量导出到同一新建文件夹，每个会话单独保存为一个 Markdown 文件。
- 删除受支持的会话（包括 DevEco Code、MiMo Code 和 DeepSeek Harness 记录），或多选并按项目目录整组删除。只读来源不提供删除入口。

## 数据与安全

Session2md 直接读取各工具的本地会话存储，不连接 CC Switch，不启动代理，不上传会话内容，也不会启动或恢复 CLI 会话。界面中的恢复命令仅在用户主动操作时复制到剪贴板。

只有应用标记为可删除的供应商才提供删除操作，并且该操作需要确认且不可逆。确认后，Session2md 会通过对应供应商的清理逻辑修改本地会话文件或数据库；删除 DeepSeek Harness 会话前会校验记录中的会话 ID，再移除该会话专属目录。应用无法恢复已删除的会话，删除可能仍在写入的会话前应先关闭对应 Agent。请在删除前备份重要数据。应用自身的语言、主题和目录覆盖设置会单独保存。导出时，用户在系统保存对话框中指定单个 Markdown 文件或批量导出文件夹的位置和名称。

## 会话目录

默认情况下，Session2md 使用各供应商的标准本地目录。进入 **设置 → 高级** 可以查看或覆盖任意供应商的目录，保存后刷新会话列表即可生效，适合便携配置或多套配置目录。未设置覆盖目录时，Codex 还会读取 `CODEX_HOME`，Hermes 读取 `HERMES_HOME`，OpenCode 读取 `XDG_DATA_HOME`，MiniMax Code 读取 `MINIMAX_DATA_DIR` 和 `MAVIS_DATA_DIR`。

## 下载

macOS、Linux 和 Windows 的安装包发布在 [Releases](https://github.com/cnctem/Session2md/releases) 页面。

## 开发

准备 Node.js、pnpm、Rust、Cargo，以及 [Tauri 所需环境](https://v2.tauri.app/start/prerequisites/)。

```bash
pnpm install
pnpm dev
```

### 在浏览器里调前端

需要浏览器开发者工具时，可以把渲染进程放进普通浏览器：Rust 进程不带窗口，通过本地
回环 HTTP/SSE 转发 `invoke`、事件和 `Channel`。

```bash
# 终端 1：后端（无窗口，监听 127.0.0.1:32123）
pnpm dev:bridge

# 终端 2：前端（Vite，浏览器打开 http://localhost:3000）
pnpm dev:web
```

- `pnpm dev:web` 等价于 `vite --mode bridge`，会加载浏览器 IPC 垫片
  （`src/dev/bridge.ts`），把 `invoke`/`listen`/`Channel` 转到 `pnpm dev:bridge`。
  普通 `pnpm dev:renderer` 不加载垫片，页面拿不到数据，只能看静态样式。
- 端口可用 `SESSION2MD_BRIDGE_PORT`（后端）和 `VITE_TAURI_BRIDGE_URL`（前端）覆盖。
- 桥只在 `dev-bridge` feature 下编译、只绑定 `127.0.0.1`，发布包不含它；但它能读本地
  会话数据，别在共享机器上长期开着。
- 原生对话框（导出 Markdown、选目录）仍会弹在后端所在的机器上。

提交修改前运行相关检查：

```bash
pnpm typecheck
pnpm format:check
pnpm test:unit
cargo fmt --check --manifest-path src-tauri/Cargo.toml
cargo check --manifest-path src-tauri/Cargo.toml
```

构建可安装的软件包：

```bash
pnpm tauri build
```

## 贡献

欢迎提交问题反馈和聚焦明确的 Pull Request。请先阅读 [CONTRIBUTING.md](CONTRIBUTING.md) 和 [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md)。

## 项目来源与开源致谢

感谢 CC Switch 的维护者以及所有 [CC Switch 贡献者](https://github.com/farion1231/cc-switch/graphs/contributors)！Session2md 继承并延续了 CC Switch 的开源 Tauri 架构、供应商适配和会话浏览基础。也欢迎通过 [Session2md 仓库](https://github.com/cnctem/Session2md) 提交改进和贡献。

Session2md 对 DeepSeek Harness 等 Agent 会话记录读取支持的实现参考了 [Nwflower/dsh-chat-import](https://github.com/Nwflower/dsh-chat-import)，在此感谢其作者与贡献者。

## 许可证

[MIT](LICENSE) © Jason Young
