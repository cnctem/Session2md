# 上游 Session 同步与换芯实施清单

## 2026-12-30 增量同步

从 Session2md 4.1.0（`66b6efe83`）切出 `sync/upstream-session-4.0.65`，按上游 `4dc4bdc63..0263bbd149451920325bb4fcaa30c52ce78e9a8b` 移植会话相关增量。下次同步从 CC Switch 4.0.65 的 `0263bbd14` 开始比较。

- 加入 Step Code，共 31 个来源。恢复命令只供复制，从专用安装目录识别可执行文件。
- OpenClaw 同时读取 SQLite 和旧 JSONL，数据库会话由 OpenClaw 管理删除。WorkBuddy 兼容国内版和国际版。Orca 增加 Linux 和 WSL 路径。DSH 过滤子代理，保留回退会话和离线删除。
- 全文索引空闲时释放连接。目录支持只看章节。阅读器复制与 CC Switch 导出跟随当前视图，扁平导出沿用 Session2md 的选项。

## 2026-12-09 首次移植记录

> 状态：**P1–P5 已完成，P6 自动检查通过；仅剩真机 GUI 手工清单**。本文件是开工前的基线，记录 D1–D9 决策、分阶段动作与验收标准。
>
> - 本地基线：`master @ 8f283570b`（Session2md 3.4.0）
> - 工作分支：`sync/upstream-session-4.0.51`
> - 上游基线：`upstream/main @ 4dc4bdc63`（`v4.0.51-3`，cc-switch 4.0.51）
> - 分歧：本地领先 63 个提交、落后 1953 个提交
> - 范围：`src-tauri/src/session_manager/`、`src-tauri/src/commands/session_manager.rs`、前端 sessions API/query/reader
> - 更新日期：2026-12-09

## 0. 执行进度（2026-12-09）

- [x] P1 依赖与基础设施（`rusqlite backup/hooks`、`sha2`、`uuid`、`zstd`、`thiserror`、`serde_yaml`、`toml_edit`、dev `serial_test`）。
- [x] P1 上游 session 后端原样移植：`model/content/cache/search/search_revision/terminal`、18 个上游 provider、6 个契约 fixture、`search/tests/cancellation.rs`。
- [x] P1 薄适配层：`sync_utils`、`codex_rollout_file`、`codex_state_db`、`test_support`、`config`、`settings`、`app_config`、9 个 `*_config`（`host_open` 只保留 `reveal_path`）。
- [x] P1 命令层：12 个上游命令去除 `launch_session_terminal`/usage；`markdown` 参数已改名 `content`；`list_sessions` 在扫描后过滤隐藏 provider。
- [x] P1 搜索索引：路径改为 Session2md 配置目录（`config::get_app_config_dir`），`session_content_search_enabled` 默认 `true`。
- [x] P2 同名 provider 全部替换；`SessionMeta` 增加 `can_delete`（后端计算）；DSH 保留离线删除；`agy` 仅 CLI 根可删。
- [x] P3 4 个新 Agent：`agy/codebuddy/copilot/omp` 后端随 P2 编入；前端 provider 列表 30 个、图标、4 套 locale、设置页目录项已更新。
- [x] P4 本地 12 个 provider 全部迁移并注册（文件源 + SQLite 源）；`deveco/mimocode` 保留删除，其余 `canDelete=false`；旧 `common.rs`/`opencode_family.rs` 保留为兼容适配层（未按原计划删除）。
- [x] P5 前端换芯：
  - `types.ts` 新模型（含 `canDelete`）；`api/sessions.ts` 12 个方法；`query/sessions.ts` 流式/分页/图片缓存。
  - 上游 `reader/` 26 文件原样迁入；移除 usage 汇总；外链改走 `open_external_url`；`PathChip`/图片走本地命令；i18n 69 个 reader key 合并进 4 套 locale。
  - `SessionManagerPage` 重写为列表 + 阅读器分栏；元数据搜索 + FTS 正文搜索；多选删除 + DSH 离线警告；导出对话框（`session2md`/`reader` 双格式、5 个选项、工具输出按 `ContentRef` 取全文）。
  - 设置页新增导出格式、正文搜索开关；删除 `show_message_model`/`render_markdown`/`default_expand_*`。
- [x] P6 自动检查：`pnpm format:check`、`pnpm typecheck`、`pnpm test:unit`（199 passed）、`pnpm build:renderer`、`cargo fmt --check`、`cargo check`、`cargo test --lib`（390 passed / 2 ignored）、`cargo test` 通过。
- [x] 运行时冒烟：`pnpm tauri dev` 启动成功，无 panic；启动后后台 FTS 索引按预期建立。
- [ ] P6 手工 GUI 清单（30 个 provider 抽样、灯箱/diff/outline/find、两种导出格式的实际文件）需在真机上人工确认。

实现备注：

- 测试 home 环境变量由 `CC_SWITCH_TEST_HOME` 改为 `SESSION2MD_TEST_HOME`；`test_support::TestHome` 仍会重置进程内测试设置。
- `settings::get_settings/update_settings` 仅在测试中提供内存覆盖，避免测试改写真实 `settings.json`；运行时只读 Session2md 设置。
- `codex_state_db` 采用上游完整实现（含 `sqlite/` 与显式 `sqlite_home` 候选、WSL 不可锁跳过）。
- 本地 12 个 provider 的旧文件已被新兼容层替换并注册；`common.rs`/`opencode_family.rs` 不删除（作为本地 provider 的 blocks 兼容层）。
- 终端启动（D9b）未移植；usage DB/命令（D9c）未移植；`antigravity` 设置不做迁移（D2b）。
- 已知非阻塞项：`cargo check` 有 33 个 dead-code warning（多为裁掉 usage/终端后上游保留的工具函数）。

---

上游会话子系统自 fork 点 `0b5da5101`（v3.20.0）以来被整体重写：`session_manager` 34 个文件、`+28,903 / −1,402`，上游 33,646 行 vs 本地 15,880 行。因此“Session 逻辑以上游为准”落地为**子树移植**，不是 `git merge upstream/main`。

---

## 1. 决策基线（D1–D9）

| # | 决策点 | 结论 |
|---|---|---|
| D1 | 同步方式 | 子树移植：搬上游 session 后端（model/content/cache/search/reader）+ commands + 前端 reader；保留 Session2md 外壳；本地差异维护成补丁集 |
| D2a | 本地 12 个独有 provider | 全部保留、分批移植：先 JSONL 系，后 SQLite 系；每批先“能读”，再补 blocks |
| D2b | `antigravity → agy` | 直接改名，**不迁移**旧设置（`antigravity` 的目录覆盖/隐藏项需手动重配） |
| D3 | 搜索 | 完全跟随上游：FTS5 正文搜索 + 前端元数据搜索；删除本地高级搜索面板与 roles/kinds/date/model 筛选 |
| D4 | 导出 | 双格式设置项：`session2md`（扁平 5 选项，工具输出按 `ContentRef` 导全文）+ `reader`（turn 格式，仅 thinking）；默认 `session2md` |
| D5 | 删除 | 跟随上游拒绝名单，但**保留 DSH 删除 + 离线警告**；保留后端 `SessionMeta.canDelete`；本地独有 provider 保留各自删除实现 |
| D6 | Markdown 渲染 | 会话内用上游 `SessionMarkdown`，通过 `onOpenLink`/`renderLocalImage` 桥接本地链接/图片命令；更新日志暂留 react-markdown |
| D7a | 模型展示 | 完全跟随上游：只显示 `meta.model`；删除会话级模型列表与 `show_message_model`；保留导出 `export_model` 选项 |
| D7b | 注入/展开 | 完全跟随上游：`injected` 标志 + show-injected；删除本地启发式、System run、`default_expand_*`；保留 `export_system` |
| D7c | 极简模式 | 保留，在新外壳上重新实现 |
| D7d | `renderMarkdown` | 删除设置，始终 Markdown 渲染 |
| D8 | 阅读器 UI | 保留左右分栏，右侧嵌入上游 `SessionReader`；返回/前后导航改为右栏可选操作，outline 放右栏 |
| D9a | 搜索索引 | 放 Session2md 配置目录，默认开启；与 CC Switch 隔离 |
| D9b | 终端启动 | 不移植 `launch_session_terminal`，只保留复制 resume 命令；保留打开项目目录/定位文件 |
| D9c | usage 汇总 | 裁掉，不移植 usage DB/命令 |
| D9d | 路径适配 | 薄 `*_config` 适配层（9 个模块，仅路径/resume 函数），内部转调 `paths.rs` + `session2md_settings` |

### 1.1 默认保留项（由决策推导）

- Provider 最终 **30 个**：上游 18 个（含 `agy/codebuddy/copilot/omp`）+ 本地 12 个；`antigravity` 不再单独存在。
- 设置页保留：目录覆盖、隐藏 provider、`prompt_before_export`、导出 5 选项、极简模式。
- 设置页新增：`exportFormat`、搜索索引开关。
- 设置页删除：`show_message_model`、`render_markdown`、`default_expand_thinking/tools/system`。
- 保留本地命令：`open_external_url`、`open_local_path`、`read_local_image`、打开项目目录；DSH 删除改为“离线删除”提示。
- 前端 4 个 locale（en/ja/zh/zh-TW）补 reader/新 Agent 文案；新增 codebuddy/copilot/omp 图标，`agy` 沿用 Antigravity 图标。
- 测试采用上游 6 个 `*.messages.json` + `agy.jsonl` 契约 fixture；本地 12 个 provider 后续各自补 fixture。

### 1.2 上游参考

- 上游仓库：<https://github.com/farion1231/cc-switch/tree/4dc4bdc63>
- 关键文件（pinned）：`src-tauri/src/session_manager/{model,content,cache,search,search_revision,mod}.rs`、`src-tauri/src/commands/session_manager.rs`、`src/components/sessions/reader/`

### 1.3 DSH 删除决策依据

DSH 官方持久化接口**没有删除 API**，日志只能由外部清理；官方只支持归档。安全的外部删除要求：停止所有 writer、校验 header、接受 workspace 账目残留（`workspace.json` 成员/归档集合、`session_projcache` 为派生缓存）。本地实现只删除会话自有目录，已做 3 段路径校验、header id 校验、子代理排除、符号链接拒绝，因此**有条件保留**，但必须加“离线删除”警告。

- <https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/session/session-persistence-jsonl/README.md>
- <https://deepseek-harness.github.io/deepseek-harness/en/reference/subsystems/persistence.md>
- <https://deepseek-harness.github.io/deepseek-harness/en/reference/subsystems/workspace.md>
- <https://github.com/sandbaseai/deepseek-harness-handbook/blob/main/docs/en/operations/session-archive-trash-delete.md>

---

## 2. Provider 清单

### 2.1 同名 provider（14，换上游实现）

`claude`、`codex`、`gemini`、`grokbuild`、`hermes`、`openclaw`、`opencode`、`pi`、`kimi`、`mcode`、`dsh`、`workbuddy`、`qoder`、`zcode`

- 其中 `kimi/mcode/dsh/workbuddy/qoder/zcode` 与本地是两套独立实现，替换后本地相关提交（OpenCode V2、Gemini JSONL、DSH injected、保序等）不再需要。
- `dsh` 删除行为与上游不同：本地保留删除（见 D5）。

### 2.2 新增 Agent（4）

| id | 显示名 | 会话源 | 删除 / 恢复 | 备注 |
|---|---|---|---|---|
| `agy` | Antigravity | `~/.gemini/{antigravity-cli,antigravity,antigravity-ide,antigravity-acp}/brain`、`~/.cc-switch/agy/<provider>/…`、T3、Orca | 仅 CLI 根可删；resume `agy --conversation=<id>` / `--gemini_dir=…` | 取代本地 `antigravity`；需 `agy_config` 薄层 |
| `codebuddy` | CodeBuddy | `<data_dir>/projects/<sanitized cwd>/<id>.jsonl` | 拒绝删除（原生提示） | `codebuddy_config` 薄层 + usage 两函数 |
| `copilot` | Copilot CLI | `~/.copilot/session-state/<id>/events.jsonl` + `workspace.yaml` | 拒绝删除（原生提示） | `copilot_config` 薄层 |
| `omp` | Oh My Pi | `PI_CODING_AGENT_SESSION_DIR` 或 `~/.omp/agent/sessions` | 支持删除 | 先移植上游 `pi.rs` 的 `Dialect/SessionLayout/SessionRootResolution` |

### 2.3 本地独有 provider（12）

`cline`、`continue`、`crush`、`cursor`、`deveco`、`goose`、`kilocode`、`mimocode`、`qwen`、`reasonix`、`teleagent`、`zed`

- Batch A（JSONL/JSON）：`cline`、`continue`、`cursor`、`qwen`、`reasonix`
- Batch B（SQLite）：`crush`、`deveco`、`goose`、`kilocode`、`mimocode`、`teleagent`、`zed`
- `deveco`/`mimocode` 删除实现保留；其余按原 `canDelete` 策略。

---

## 3. P1：基础设施与依赖（约 2–4 天）

### 3.1 Cargo

- [ ] `rusqlite`: `["bundled"]` → `["bundled", "backup", "hooks"]`（FTS 取消需要 `hooks`）
- [ ] 新增 `sha2 = "0.10"`（搜索索引 revision）
- [ ] 新增 `uuid = { version = "1", features = ["v4"] }`（`search_session_content` 请求 ID）
- [ ] 新增 `zstd = "0.13"`（Codex `.jsonl.zst`、上游 DSH 读取；保留 `ruzstd` 给 Zed）
- [ ] 新增 `thiserror = "2"`（若采用上游 `error.rs`；也可写极简错误类型）
- [ ] dev: `serial_test`（上游 commands 测试）
- [ ] 验证 Tauri 2.8.2 的 `Channel`/`InvokeResponseBody`/`Response` 与 `@tauri-apps/api` 版本兼容；不兼容再评估升级

### 3.2 新增基础设施模块

| 文件 | 上游行数 | 处理 |
|---|---|---|
| `sync_utils.rs` | 136 | 原样拷贝；依赖 `error::AppError` + `log` |
| `host_open.rs` | 448 | 拷贝，或与本地 `commands/session_links.rs` 合并；保留 `reveal_path`/`open_url` |
| `codex_rollout_file.rs` | 279 | 拷贝；依赖 `config::atomic_write`、`error::AppError` |
| `error.rs` | 202 | 优先拷贝上游版本；或保留本地版本并补依赖 |
| `test_support.rs` | 156 | 测试用，可延后到 P6 |
| `hermes_wsl.rs` + `hermes_wsl_reader.py` | 199 + 88 | Windows 必需，`cfg(windows)` |
| `config.rs` | 本地已有 | 只保留 session 需要的函数；`get_claude_config_dir`/`get_app_config_dir` 的覆盖来源改接 `session2md_settings`，避免拖入 `app_store`/旧 `settings` |
| `settings.rs` | 本地已有但未编译 | 替换成薄模块：`get_settings().session_content_search_enabled`、`get_override_dir(...)` |
| `app_config.rs` | 本地已有但未编译 | 替换成薄模块，仅供 `get_override_dir` 使用；或改 `codebuddy.rs` 一行调用本地 override |
| `codex_state_db.rs` | 上游 218 / 本地 100 | 补齐 `codex_state_db_is_lockable`、`count_threads_with_model_provider` |
| `services/session_usage_codebuddy.rs` | 528 | 只实现 `request_model`/`token_counts` 两个纯函数；不移植 usage 同步 |

### 3.3 薄 config 适配层（D9d）

| 模块 | 必需函数 |
|---|---|
| `agy_config.rs` | `agy_dir()`、`override_root_dir()`、`key_profiles_root()`、`resume_command(Option<&Path>, &str)` |
| `codebuddy_config.rs` | `data_dir()` |
| `copilot_config.rs` | `session_state_dir()`、`resume_command(&str)` |
| `omp_config.rs` | `get_omp_data_dir()`、`get_omp_agent_dir()`、`get_omp_native_agent_dir()`、`get_omp_active_profile()`（`test_support` 可选） |
| `kimi_config.rs` | `data_dir()` |
| `mcode_config.rs` | `data_dir()` |
| `workbuddy_config.rs` | `data_dir()` |
| `zcode_config.rs` | `get_zcode_dir()` / `database_path()` |
| `dsh_config.rs` | `data_dir()` |

- [ ] 审计本地已有 `codex_config/gemini_config/grok_config/hermes_config/openclaw_config/opencode_config/pi_config` 的函数签名是否与上游调用一致；不一致补薄包装，不注册旧的大文件依赖。
- [ ] 所有薄模块内部转调 `session_manager::paths::*` 与 `session2md_settings::directory_override`，保证目录覆盖生效。

### 3.4 搜索索引（D9a）

- [ ] 改上游 `search.rs::index_path()`：存到 Session2md 配置目录（与 `settings.json` 同级），不再用 `~/.cc-switch/session-index.db`。
- [ ] `session_content_search_enabled` 加入 `Session2mdSettings`，默认 `true`。
- [ ] 前端设置页加“搜索消息正文”开关；关闭时调用 `clear_session_index`。
- [ ] 确认 `INDEX_VERSION` 迁移/损坏重建逻辑不变。

### 3.5 命令层（D9b/D9c）

拷贝上游 `commands/session_manager.rs`（343 行），裁剪：

- [ ] 去掉 `launch_session_terminal` 及 `get_user_shell`/`provider_command_flag_for_shell`/agy Key/代理注入依赖。
- [ ] 去掉 usage 相关（D9c）。
- [ ] `export_session_markdown` 参数名 `markdown` → `content`，前端同步。
- [ ] 保留 `get_session_image`、`reveal_session_path`。
- [ ] `list_sessions` 增加 hidden provider 过滤（扫描后过滤，不进上游 `scan_sessions`）。
- [ ] `lib.rs` 注册 11 个命令：`list_sessions`、`sync_session_index`、`cancel_session_content_search`、`search_session_content`、`clear_session_index`、`get_session_messages`、`stream_session_messages`、`get_session_block_content`、`get_session_image`、`reveal_session_path`、`delete_session(s)`、`export_session_markdown`。
- [ ] 保留 Session2md 自有命令：`get_session2md_settings`/`save_session2md_settings`、`open_external_url`/`open_local_path`/`read_local_image`、打开项目目录。

**P1 验收**：`cargo check` 通过；仅注册 18 个上游 provider 时列表/扫描/流式读取/索引搜索/导出可用；本地 12 个 provider 暂不出现。

---

## 4. P2：核心替换与同名 provider（约 3–5 天）

### 4.1 原样拷贝

- [ ] `session_manager/model.rs`
- [ ] `session_manager/content.rs`
- [ ] `session_manager/cache.rs`
- [ ] `session_manager/search.rs`
- [ ] `session_manager/search_revision.rs`
- [ ] `session_manager/search/tests/cancellation.rs`
- [ ] `providers/blocks.rs`
- [ ] `providers/codex_items.rs`
- [ ] `providers/opencode_blocks.rs`
- [ ] `providers/pi_blocks.rs`

### 4.2 替换同名 provider

`claude`、`codex`、`gemini`、`grokbuild`、`hermes`、`openclaw`、`opencode`、`pi`、`kimi`、`mcode`、`dsh`、`workbuddy`、`qoder`、`zcode`。

### 4.3 `session_manager/mod.rs` 合并点（不能盲替换）

- [ ] 扫描表：上游 18 个 + 本地 12 个（分批启用）；本地先包 `|_| xxx::scan_sessions()` 适配 `ScanStatus`。
- [ ] hidden provider 过滤：`scan_sessions_with_status()` 之后过滤。
- [ ] `provider_roots`：补齐本地 12 个 provider 根目录，否则 `validate_source` 读取会报 `Unsupported provider`。
- [ ] `load_messages` 分派：补齐本地 12 个的 source scheme（path / `sqlite:` / `mcode:` / `zcode:`）。
- [ ] 删除：上游拒绝名单 + 本地保留 DSH 删除（离线警告）+ 本地独有 provider 删除；`agy` 仅 CLI 根可删。
- [ ] `SessionMeta`：保留后端 `canDelete`（D5）；删除 `models` 字段（D7a）。
- [ ] 删除扁平模型类型：`SessionMessageKind`、`SessionMessageMetadata`、旧 `SessionMessage`。
- [ ] `content.rs::validate_source`：为本地 SQLite 系 provider 增加 `SourceLocation::Sqlite` 分支与表/列白名单（P4 补）。

### 4.4 删除本地旧文件

- [ ] `session_manager/search.rs`（本地高级搜索）
- [ ] `providers/common.rs`
- [ ] `providers/opencode_family.rs`
- [ ] `providers/antigravity.rs`（由 `agy` 取代）
- [ ] 保留 `paths.rs` 作为适配层

**P2 验收**：14 个同名 provider 的读取/流式/删除/缓存/搜索测试通过；`cargo test --lib session_manager` 绿。

---

## 5. P3：新增 4 个 Agent（约 2–3 天）

### 5.1 后端

- [ ] `agy`：拷贝 `agy.rs`（3,943 行）；移除 `antigravity` 注册/文件；provider id 为 `agy`；`agy_config` 薄层；`config` 助手（home/临时目录/WSL 判断）。
- [ ] `omp`：先落地上游 `pi.rs` 的 `Dialect/SessionLayout/SessionRootResolution`，再拷贝 `omp.rs`（462 行）；`omp_config` 薄层。
- [ ] `copilot`：拷贝 `copilot.rs`（414 行）；删除拒绝；`copilot_config` 薄层。
- [ ] `codebuddy`：拷贝 `codebuddy.rs`（452 行）；删除拒绝；`codebuddy_config` 薄层 + usage 两函数。
- [ ] 测试：`agy.jsonl` fixture；copilot `events.jsonl` + `workspace.yaml`；codebuddy JSONL 事件；omp 复用 Pi 树测试；全部使用临时目录。

### 5.2 前端

- [ ] `src/lib/sessionProviders.ts`：30 个 id（移除 `antigravity`，新增 `agy/codebuddy/copilot/omp`），同步 `SESSION_DIRECTORY_IDS`。
- [ ] `session2md_settings.rs::SESSION_PROVIDER_IDS` 同步 30 个。
- [ ] 图标：新增 codebuddy/copilot/omp；`agy` 复用 Antigravity 资源。
- [ ] 4 个 locale：`apps.*` 名称、删除提示、reader 样式文案。
- [ ] 设置页目录覆盖新增 4 项。

**P3 验收**：4 个新 agent 可列/可读/可导出；删除行为符合 D5；缺失目录/损坏源不崩溃。

---

## 6. P4：本地 12 个 provider 分批回归（约 4–6 天）

### 6.1 Batch A：JSONL/JSON（先做）

`cline`、`continue`、`cursor`、`qwen`、`reasonix`

- [ ] `provider_roots` + `load_messages` + `content::validate_source` 根目录登记。
- [ ] 先输出纯 `content`（上游前端 `effectiveBlocks` 有 legacy 回退），再补 Text/Thinking/ToolCall/ToolResult blocks。
- [ ] `meta.model` 从原 `metadata.models` 取（有则取首/聚合）。
- [ ] `canDelete`/删除分支按原实现。
- [ ] 每 provider 拷贝/改造 inline 测试。

### 6.2 Batch B：SQLite

`crush`、`deveco`、`goose`、`kilocode`、`mimocode`、`teleagent`、`zed`

- [ ] `SourceLocation::Sqlite` 分支：本地 source 为 `sqlite:<db>#<id>`，在 `content.rs` 增加解析与校验。
- [ ] 每个 DB 加只读表/列白名单。
- [ ] `delete_session_with_roots` 补分支（`deveco`/`mimocode` 保留；其余按原策略）。
- [ ] 补 blocks/meta；Zed 的 `ruzstd` 内嵌流保留。
- [ ] 每 provider 用临时 DB 测试扫描/读取/损坏容忍/删除策略。

### 6.3 通用迁移映射

- `kind` → block 类型
- `toolCallId/toolName` → `ToolCall`/`ToolResult`
- `metadata.models` → `meta.model`
- 注入内容 → `injected`
- turn：`assign_turn_ids` 或上游工具生成

**P4 验收**：30 个 provider 全部可列/可读；已知格式 fixture 测试通过；缺失/损坏源不崩溃。

---

## 7. P5：前端换血（约 8–12 天）

### 7.1 类型/API/查询

- [ ] `src/types.ts`：删除 `SessionMessageKind`/旧 `SessionMessage`/`SessionSearch*`；拷贝上游 `SessionBlock`/`MessageMeta`/`ContentRef`/`ImageRef`/`TurnIndex`/`TranscriptChunk`/`SessionIndexStatus`；`SessionMeta` 保留 `canDelete` 扩展。
- [ ] `src/lib/api/sessions.ts`：重写为 11 个方法；`Channel` 流式；block content 分页；image；索引搜索/取消/清空；导出参数 `content`。
- [ ] `src/lib/query/sessions.ts`：transcript 分块 reducer、block content、图片 Blob LRU、索引状态事件。
- [ ] 新增 `hooks/useSessionContentSearch.ts`；`useSessionSearch` 改为上游字面量元数据搜索（删 FlexSearch）。
- [ ] 删除 advanced search mutation 与 `AdvancedSessionSearch*` 组件。

### 7.2 阅读器

- [ ] 拷贝 `components/sessions/reader/**`（26 文件，8,053 行）。
- [ ] 补缺失依赖：`components/shell/AppGlyph`、`AppPageHeader`、`ui/segmented-control`、`ui/hover-tip`、`ui/search-field`、`ui/notice`、`components/usage/format`、`lib/toast`（按本地实现适配）。
- [ ] 移植 Tailwind v7 token（`text-fg-*`、`bg-subtle`、`border-strong`、`rounded-panel/control`、`--agent-*` 等）或做等价映射。
- [ ] D8 分栏：`SessionReaderHeader` 返回/前后导航改为右栏可选操作；outline 固定右栏；高度/滚动适配。
- [ ] D7：只显示 `meta.model`；删除模型 chip 聚合/`show_message_model`；`injected` 驱动显隐，删除 `isInjectedUserMessage`/System run/`default_expand_*`；始终 Markdown；极简模式在外壳重新实现。
- [ ] D9c：裁掉 `useSessionUsageSummary` 与 reader header usage 区块。
- [ ] D6：保留上游 `SessionMarkdown`；桥接 `open_local_path`/`read_local_image`；更新日志继续用 react-markdown。

### 7.3 列表页与产品功能

- [ ] `SessionManagerPage.tsx`：保留本地列表/分组/筛选/多选删除；右侧嵌入 reader；移除 `messageGroups`/`SessionMessageItem`/`SessionToc` 渲染路径。
- [ ] 搜索：列表元数据搜索（前端）+ 正文 FTS（后端）；去掉高级搜索面板与进度事件。
- [ ] D4 导出：`exportFormat` 设置；`session2md` 格式从 blocks 重建（5 选项、工具输出 `ContentRef` 取全文、超限回退 preview）；`reader` 格式用上游 `exportMarkdown`；导出弹窗加格式选择。
- [ ] D5 删除：前端按 provider/根类型推导 + 后端 `canDelete`；DSH 离线警告弹窗；本地独有 provider 删除保留。
- [ ] 设置页：保留目录覆盖/隐藏 provider/导出选项/prompt；新增导出格式、搜索开关；删除 `show_message_model`/`renderMarkdown`/`default_expand_*`。
- [ ] 图标/本地化：新增 4 个 agent 图标；4 个 locale 补 reader（约 115 键）、新 agent、设置增删、DSH 警告。

### 7.4 测试

- [ ] 拷贝上游 `tests/fixtures/sessions/*.messages.json`（6 个）+ `agy.jsonl`；加 `sessionFixtures.test.ts`。
- [ ] 重写 `SessionManagerPage.test.tsx`、`sessionUtils.test.ts`、`messageGroups.test.ts`、`MarkdownMessageContent.test.tsx`、`SessionExportDialog.test.tsx`。
- [ ] MSW handlers/state 增加新命令：流式 Channel、block content、image、索引、删除、导出。
- [ ] 删除旧 `canDelete`/`models`/`kind` 断言。

**P5 验收**：`pnpm typecheck`、`pnpm test:unit` 通过；分栏/极简模式/双格式导出/图片/diff/outline/find 手工验证。

---

## 8. P6：回归与验收（约 2–3 天）

```bash
pnpm format:check
pnpm typecheck
pnpm test:unit
cargo fmt --check --manifest-path src-tauri/Cargo.toml
cargo check --manifest-path src-tauri/Cargo.toml
cargo test --manifest-path src-tauri/Cargo.toml --lib session_manager
cargo test --manifest-path src-tauri/Cargo.toml
```

手工清单：

- [ ] 30 个 provider 每类至少抽样 1 个：扫描/读取/导出/删除。
- [ ] 索引：构建、取消、关闭开关、损坏重建。
- [ ] 导出：两种格式、5 个选项、工具输出全文/超限回退。
- [ ] 阅读器：分栏、极简、outline、find、图片灯箱、diff、injected 显隐。
- [ ] 缺失/损坏/空会话源不崩溃、不 panic。
- [ ] 无会话内容/凭据日志；不写 provider 配置（DSH 只删会话目录）。

---

## 9. 风险与检查点

| 风险 | 检查点 |
|---|---|
| 未注册 `provider_roots` 导致整类会话读不了 | P2/P4 每加一个 provider 先跑 `validate_source` 冒烟 |
| `content` 在 blocks 非空时不下发 | P5 同步删除旧字段读取；typecheck 把关 |
| 索引与 CC Switch 共用文件 | P1 改路径后确认不写 `~/.cc-switch` |
| Tauri 2.8.2 的 Channel/Response 不兼容 | P1 先写最小 stream 命令编译验证 |
| 设计 token 缺失导致 reader 样式崩 | P5 先做 token 映射再搬组件 |
| 本地 12 个 provider 长期“只读文本”体验退化 | P4 分批补 blocks，P6 前至少工具配对/diff |
| DSH 删除残留账目 | 弹窗离线警告 + README 更新，不做 workspace 清理 |
| Windows/WSL 路径/删除顺序 | 保留 `hermes_wsl`、`INDEX_LIFETIME`、`sqlite_unsupported_in_temp_dir` |

**粗略规模**：P1 2–4 天、P2 3–5 天、P3 2–3 天、P4 4–6 天、P5 8–12 天、P6 2–3 天，单人约 4–6 周；P3/P4 可与 P5 的类型/API 工作并行。

---

## 10. 明确的非目标

- 不整体 merge `upstream/main`，不恢复 CC Switch 的 provider/账号/MCP/代理模块。
- 不移植终端启动（D9b）、不移植 usage 采集（D9c）。
- 不做 `antigravity` 设置迁移（D2b）。
- 不保留本地高级搜索、`renderMarkdown`、`show_message_model`、`default_expand_*`（D3/D7）。
- 不修改 DSH 的 `workspace.json`/投影缓存；不追求 DSH 侧删除事务。
- 不在本阶段提交/发布；本文件仅为计划和验收基线。