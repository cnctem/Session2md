# Session2md 性能静态排查报告

> 调查对象：`sync/upstream-session-4.0.51`（调查时 HEAD `4f551ded6`，阶段 A 在后续工作区落地）
> 上游基线：`upstream/main` @ `4dc4bdc63`（cc-switch 4.0.51）
> 调查方式：以静态代码路径为主，辅以本次调查中已完成的 release 构建计时/渲染探针校验
> 范围：启动加载、会话列表、筛选/分组/布局切换、打开会话、正文索引、删除与刷新
> 说明：调查期间 `src/components/sessions/reader/` 有并行的目录面板改动；阶段 A 没有触碰该目录，列表页与后端结论不受影响。
>
> **实施状态（2026-12-11）：阶段 A、B、C 已落地。** 阶段 A：列表改为 `SessionList` 虚拟化，`SessionItem` 加 `memo` + 稳定回调，页面改用 `useSessionsQuery`（30s staleTime、关闭窗口获焦重扫），并移除了页面层常驻的 `buildTurns`。阶段 B：索引同步等列表成功后再空闲启动；DSH/Pi 列表元数据接入 `FileParseCache`；隐藏 provider 在扫描前剔除；删除成功后先局部更新列表缓存。阶段 C：DSH 改为前缀元数据扫描，`FileParseCache` 增加跨进程快照，页面/阅读器/语言包拆包，索引进度节流。
>
> 下文的代码行号以阶段 A 之前的快照为准；阶段 A 之后列表渲染已迁到 `src/components/sessions/SessionList.tsx`。

## 0. 结论速览

按「投入产出比」排序，最值得先做的五件事：

| # | 问题 | 位置 | 直接后果 | 上游对照 |
|---|---|---|---|---|
| P0-1 | 会话列表完全没有虚拟化，且 `SessionItem` 没有 `memo`，每行都用内联回调 | [SessionManagerPage.tsx:710](../src/components/sessions/SessionManagerPage.tsx#L710)、[SessionItem.tsx:29](../src/components/sessions/SessionItem.tsx#L29) | 本机 1972 个会话时，点一次选中/勾选/换分组会重渲染全部行；2000 行探针首次渲染约 502ms、再次选中约 244ms（jsdom） | 上游已把列表拍平成行并用 `useVirtualizer`，只渲染可视区 + overscan |
| P0-2 | 正文索引同步和列表扫描同时启动，启动时做两遍全量扫描 | [SessionManagerPage.tsx:186](../src/components/sessions/SessionManagerPage.tsx#L186)、[search.rs:1071](../src-tauri/src/session_manager/search.rs#L1071) | 实测两遍扫描各 30 个 provider；DSH 单遍约 1.7s，并发时两遍各约 2.8s | 上游等列表成功后才同步索引（`listUpdatedAt`），并复用这次扫描结果 |
| P0-3 | DSH 扫描每次把每个会话完整解压并解析成消息，只为取标题/时间；没有 `FileParseCache` | [dsh.rs:100](../src-tauri/src/session_manager/providers/dsh.rs#L100) | DSH 198 个会话单次扫描约 1.7s，成为启动和每次刷新的关键路径；重启后缓存全冷 | 上游同样有 DSH 全量解析，但会话页不是启动页；本项目应补元数据缓存/轻量扫描 |
| P1-1 | 列表查询没有 `staleTime`，继承全局 `staleTime: 0` + `refetchOnWindowFocus: true`；现成的 30s 缓存 hook 没被使用 | [SessionManagerPage.tsx:140](../src/components/sessions/SessionManagerPage.tsx#L140)、[queryClient.ts:7](../src/lib/query/queryClient.ts#L7)、[queries.ts:307](../src/lib/query/queries.ts#L307) | 每次窗口获焦、从设置页返回、重新挂载都会再扫一遍 1.7s | 上游 `useSessionsQuery` 固定 `staleTime: 30s` |
| P1-2 | 页面层订阅流式 transcript，并为「导出」在页面层重复 `buildTurns` | [SessionManagerPage.tsx:293](../src/components/sessions/SessionManagerPage.tsx#L293)、[:450](../src/components/sessions/SessionManagerPage.tsx#L450) | 每收到 256KB/150 条消息就整页重渲染，列表全部行跟着重渲染；页面和 Reader 各构建一次 turns | 上游把数据层和列表/阅读器拆开，列表不随流式消息重渲染 |

此外，前端首包是单个 1.77MB chunk（gzip 558KB），4 套 locale 全部静态打进首包；上游按语言动态加载、按页面拆包。这一项影响冷启动，但小于 P0-2/P0-3。

---

## 1. 启动链路拆解

### 1.1 实际时序（静态推导）

1. `main.tsx` 同步 import `./i18n`，而 [i18n/index.ts:4](../src/i18n/index.ts#L4) 静态 import 了 en/ja/zh/zh-TW 四套完整 locale；随后同步 import [App.tsx:4](../src/App.tsx#L4)，`SessionManagerPage` 又是静态 import，连带把 `SessionReader`、CodeMirror Markdown parser、导出对话框等全部放进首包。
2. `App` 在首屏同时发起 settings 查询和会话页的 `list_sessions`。
3. `list_sessions` → `scan_sessions_with_status()` 起 30 个线程扫全部 provider（[mod.rs:101](../src-tauri/src/session_manager/mod.rs#L101)），扫完才按隐藏 provider 过滤（[session_manager.rs:30](../src-tauri/src/commands/session_manager.rs#L30)）。
4. settings 返回后，[SessionManagerPage.tsx:186](../src/components/sessions/SessionManagerPage.tsx#L186) 的 effect 调 `sync_session_index`；此时第 3 步的扫瞄很可能还没结束，`scan_for_index()` 拿不到 `RECENT_SCAN`，于是再起一遍 30 provider 扫描（[mod.rs:82](../src-tauri/src/session_manager/mod.rs#L82)）。
5. 两遍扫描结束后，列表才拿到数据；窗口在 `PageLoad Finished` + 两次 RAF 后才显示（[MainWindowRevealer.tsx](../src/components/MainWindowRevealer.tsx)），用户在这之前看到的是「加载中…」。
6. 索引线程随后逐会话 `load_messages` + 写 FTS；每 25 个会话通过 `session-index-status` 事件回传进度，页面 `setIndexStatus` 触发整页重渲染。

关键点：**`list_sessions` 每次都重新扫，没有跨进程元数据缓存；索引同步又在首次扫描未完成时重复扫一遍。** 启动慢主要不是 React 首包，而是这两个 Rust 扫描。

### 1.2 P0：DSH 扫描是全量解析，成为每次扫描的关键路径

[dsh.rs:100](../src-tauri/src/session_manager/providers/dsh.rs#L100) 的 `scan()`：

```rust
let data = read_session(&path).ok()?;          // 读文件 + 解压所有 zstd frame
let header: Value = ...;
let messages = parse_messages(&data).ok()?;    // 把整个会话解析成 SessionMessage
let title = messages.iter().find(...)          // 只为了标题
let last_active_at = messages.iter().filter_map(|m| m.ts).max() // 只为了最后活跃时间
```

`read_session` 会 `fs::read` 整个文件并逐 frame 解压（[dsh.rs:31](../src-tauri/src/session_manager/providers/dsh.rs#L31)）；`parse_messages` 为每条记录分配消息结构。扫完只保留 `SessionMeta`，其余全部丢弃。DSH 会话是追加式文件，`(mtime, len)` 完全够做失效判断，但目前没有接入 [FileParseCache](../src-tauri/src/session_manager/providers/utils.rs#L67)。

本机实测（release，1972 个会话）：

| provider | 会话数 | 冷扫描耗时 | 进程内第二次扫描 |
|---|---:|---:|---:|
| dsh | 198 | **1732ms** | **1641ms** |
| codex | 1119 | 775ms | 17ms（FileParseCache 命中） |
| pi | 303 | 346ms | 166ms |
| opencode | 165 | 67ms | 6ms |
| kimi | 179 | 44ms | 9ms |
| 其他 25 个 | 0–49 | ≤19ms | ≤11ms |

结论：
- DSH 是唯一一个「每次扫描都稳定 1.6s+」的 provider；只它一项就决定了列表/刷新/索引的延迟下限。
- Codex 冷扫 775ms 但热扫 17ms，说明 `FileParseCache` 很有效；问题是缓存只在进程内，重启后全冷，且 DSH/Pi/Gemini/OpenCode 等没有接入。
- Pi 每次 166ms 也是全量读文件（[pi.rs:469](../src-tauri/src/session_manager/providers/pi.rs#L469) 的 `read_tree_with_status` 逐行读完整个会话），同样可以按 `(mtime,len)` 缓存 `SessionMeta`。

优化方向（按改动量）：
1. **最小改动**：把 DSH/Pi/Gemini/OpenCode 等扫描结果接入 `FileParseCache`（缓存 `SessionMeta`，不缓存正文）。首次扫描仍慢，但同一进程内的刷新、获焦、设置页返回、索引同步都会从 1.6s 降到毫秒级。
2. **DSH 元数据专用扫描**：只解压到第一个 header 和第一条真正 user 消息，`lastActiveAt` 用文件 mtime 或 tail 记录；不要构建完整 `SessionMessage`。DSH 的文件可能很大，但元数据只需要首尾。
3. **跨进程缓存**：扫描成功后将 `SessionMeta` 列表及每个源的 `(mtime,len)` 写入配置目录；启动先返回上次快照并后台校验刷新。这是让「启动先出列表」最直接的办法。
4. **先过滤隐藏 provider**：目前是扫完 30 个再 `filter_hidden`（[session_manager.rs:35](../src-tauri/src/commands/session_manager.rs#L35)）。虽然默认隐藏列表为空，但用户一旦隐藏大 provider，当前实现仍要付全量扫描成本。可以把 settings 读在扫描前，扫描表只保留可见 provider（索引清理语义需同步调整）。

### 1.3 P0：列表扫描和正文索引同步重复

[SessionManagerPage.tsx:186](../src/components/sessions/SessionManagerPage.tsx#L186)：

```ts
useEffect(() => {
  if (indexSyncStarted.current || !settings) return;
  if (settings.sessionContentSearchEnabled === false) return;
  indexSyncStarted.current = true;
  void sessionsApi.syncContentIndex().then(setIndexStatus).catch(...);
}, [settings]);
```

它只判断「设置已加载」，没有判断「列表扫描已完成」。`sync_session_index` 的 `run_sync` 第一步就是 `scan_for_index()`（[search.rs:1103](../src-tauri/src/session_manager/search.rs#L1103)），而 `RECENT_SCAN` 只在 `scan_sessions()` 返回后才写入（[mod.rs:69](../src-tauri/src/session_manager/mod.rs#L69)）。于是首屏是两次全量扫描。

本次调查用 release dev-bridge 同时触发 `list_sessions` 和 `sync_session_index` 复现到：**两遍完整 60 条 provider 扫描**，DSH 两遍分别约 2791ms / 2908ms（互抢磁盘/CPU 时比单遍更慢）。这也解释了为什么「启动后一段时间内点什么都有点卡」。

此外 `sessionContentSearchEnabled` 默认是 `true`（[session2md_settings.rs:64](../src-tauri/src/session2md_settings.rs#L64)），所以即使用户从不使用正文搜索，启动也会自动同步索引。上游默认是 `false`（`upstream/main:src-tauri/src/settings.rs:842`），且只在用户开启后才同步；`useSessionContentSearch` 还要等 `listIsSuccess` / `listUpdatedAt` 才 sync（`upstream/main:src/hooks/useSessionContentSearch.ts`）。

建议：
- 同步 effect 改为依赖 `sessionsQuery.isSuccess`（或 `dataUpdatedAt`），保证列表扫描已完成并写入 `RECENT_SCAN`，`scan_for_index` 直接复用，不再重扫。
- 只在「正文搜索开关为 true」且「用户真正需要索引」时同步：至少延迟到 `requestIdleCallback`；更激进的做法是默认关闭，用户打开正文搜索时再构建。
- 如果保留默认开启，首次启动应显示索引进度但不阻塞列表；索引线程降优先级，并避免在首屏渲染/首次交互期间 `setIndexStatus` 整页重渲染。

### 1.4 P1：会话列表查询没有缓存，获焦/返回设置页就重扫

页面自己定义查询：

```ts
// SessionManagerPage.tsx:140
const sessionsQuery = useQuery({
  queryKey: SESSION_QUERY_KEY,
  queryFn: sessionsApi.list,
});
```

没有 `staleTime`，继承 [queryClient.ts:7](../src/lib/query/queryClient.ts#L7) 的 `staleTime: 0` 和 `refetchOnWindowFocus: true`。因此：
- 窗口从后台回到前台 → `list_sessions` 全量扫描（本机约 1.7s）；
- 打开设置页再返回 → 页面重新挂载 → 再扫；
- 任何 `invalidateQueries(["sessions"])` → 再扫。

仓库里已有 [useSessionsQuery](../src/lib/query/queries.ts#L307)（`staleTime: 30 * 1000`），但页面没有使用它，而是复制了一份无缓存配置。上游的 `SessionManagerPage` 正是用这个 hook。

建议：直接复用 `useSessionsQuery`（或给页面查询补 `staleTime: 30s`、`refetchOnWindowFocus: false`），并在删除后做局部缓存更新而不是让整个列表重扫。

### 1.5 P1：首页没有拆包，4 套 locale 全量进首包

本次 `vite build`：2214 个模块打成一个 `index-*.js`，**1,767.76 kB（gzip 558.71 kB）**，另有 102KB CSS。首包主要来源（source map 归因）：

| 模块 | 约占比 |
|---|---:|
| `@codemirror/view` | 140KB（13.0%） |
| `react-dom` | 128KB（11.9%） |
| `i18next` | 55KB（5.1%） |
| `@codemirror/state` | 44KB（4.1%） |
| `@lezer/markdown` + common | 54KB |
| `sonner` | 33KB |
| 4 套 locale JSON 字符串 | 约 500KB（字符串合计，散落在 bundle 尾部） |

静态 import 链：
- [i18n/index.ts:4](../src/i18n/index.ts#L4)–[:7](../src/i18n/index.ts#L7) 导入全部 4 套 locale；
- [App.tsx:4](../src/App.tsx#L4) 静态导入 `SessionManagerPage`，[SessionManagerPage.tsx:64](../src/components/sessions/SessionManagerPage.tsx#L64) 又静态导入 `SessionReader`；
- `SessionReader`/`SessionMarkdown` 才能用到 CodeMirror parser。

上游做法：
- `App.tsx` 用 `lazy(() => import("@/components/sessions/SessionManagerPage"))` + `Suspense`；
- `i18n/index.ts` 用 `LOCALE_LOADERS` 动态 import，只加载当前语言和 fallback，`i18nReady` 后渲染；
- 重表单/编辑器再用 `preloadOnIdle` 在空闲时预取。

建议：
- 至少把 `SessionReader`（或整个 SessionManagerPage）改成 `React.lazy`，阅读器 chunk 在用户第一次选中会话时加载；列表首屏不再需要 CodeMirror 和 Markdown 渲染栈。
- locale 按语言动态 import，初始只加载当前语言 + en fallback；能砍掉约 3/4 的 locale 字符串。
- `rollupOptions.output.manualChunks` 把 React、locale、reader 分开，避免单个 1.7MB chunk 的解析/编译都压在第一帧。
- 注意：仅把页面 lazy 化不会减少总加载时间；它改善的是首帧和窗口显示时机。真正要缩短「启动到有列表」还是 P0-2/P0-3。

### 1.6 P2：窗口显示策略不是主因，但会放大「加载慢」的感知

窗口在 `PageLoad Finished` 后 `show()`（[lib.rs:78](../src-tauri/src/lib.rs#L78) 附近的 `on_page_load`），`MainWindowRevealer` 又在两次 RAF 后 invoke `show_main_window`。此时 React 已经挂载，但列表查询仍在扫。用户看到的是有壳的「加载中…」，不是白屏；感知上的等待主要来自列表扫描，不是窗口显示延迟。若后续做「先返回磁盘缓存、后台刷新」，窗口显示逻辑不用大改。

---

## 2. 列表、筛选与布局

### 2.1 P0：列表没有虚拟化，2000 行全部挂载

[SessionManagerPage.tsx:697](../src/components/sessions/SessionManagerPage.tsx#L697) 的列表容器是普通 `overflow-y-auto`，下面直接 `groups.map`，每个 `group.sessions.map` 都返回真实 `<SessionItem>`。默认 `groupMode` 是 `time`（[SessionManagerPage.tsx:156](../src/components/sessions/SessionManagerPage.tsx#L156)），所以默认就把所有会话全部挂载。

本机 1972 个会话意味着：
- 首屏一次性创建约 2000 个会话行 DOM；
- 每行至少 1 个 `SessionProviderIcon`（`dangerouslySetInnerHTML` 内联 SVG），紧凑布局下第二排还有 1 个（[SessionItem.tsx:79](../src/components/sessions/SessionItem.tsx#L79)、[:105](../src/components/sessions/SessionItem.tsx#L105)）；
- 时间分组标题、项目分组标题、每行文本/相对时间全部参与布局。

用一段临时 jsdom 探针渲染 2000 行（实际 `SessionItem`，结构接近页面）得到：

| 指标 | 耗时（jsdom） |
|---|---:|
| 首次渲染 2000 行 | 约 502ms |
| 改变选中项（全部行重渲染） | 约 244ms |

jsdom 没有布局/绘制，真实 WebView 的绝对数字会不同，但「每次交互 O(会话数)」这个量级是确定的。用户感知到的「点一下卡一下」「切换分组卡一下」与这个一致。

上游 [SessionManagerPage.tsx](https://github.com/farion1231/cc-switch/blob/4dc4bdc63/src/components/sessions/SessionManagerPage.tsx) 的做法（commit `57b1eff1d`）：
- 把时间分组标题、项目分组标题、会话行拍平成一个 `SessionListRow[]`；
- `useVirtualizer({ count, estimateSize, getItemKey, overscan: 10, rangeExtractor })`，只渲染可视区；
- 行高常量：时间标题 28、项目标题 36、会话行 56；正文命中行高按额外摘录动态计算，并在 `contentHits/selectionMode/trimmedQuery` 变化后 `measure()`；
- 项目标题通过 `rangeExtractor` 固定进渲染范围实现吸顶；
- `observeElementRect` 忽略 0×0，避免列表被 `display:none` 时虚拟列表把行全部卸掉（commit `416cc1179`）。

本项目是左右分栏，不存在 `display:none` 的 0×0 问题，但其余部分可以直接借鉴。移植时要保留：
- 现有「按时间 / 按项目」两种分组和项目折叠；
- 正文搜索命中行下方的摘录（行高可变）；
- 多选模式、键盘 Enter/Space、选中态；
- 滚动位置和分组展开状态。

### 2.2 P0：`SessionItem` 没有 memo，回调每行都是新闭包

[SessionItem.tsx:29](../src/components/sessions/SessionItem.tsx#L29) 是普通函数组件，没有 `React.memo`；页面在 [SessionManagerPage.tsx:719](../src/components/sessions/SessionManagerPage.tsx#L719) 每次渲染都传：

```tsx
onSelect={() => setSelectedKey(key)}
onToggleChecked={() => toggleChecked(key)}
```

这两点叠加，父组件任何 state 变化都会让 2000 个 `SessionItem` 全部重新执行：
- 点选中一行（`selectedKey` 变）；
- 勾选一个会话（`checkedKeys` 变）；
- 切换多选模式（`selectionMode` 变）；
- 改搜索词（`deferredQuery` 更新后 visibleSessions 变）；
- 切换来源筛选、分组方式、时间/项目；
- 窗口跨过 1024px 触发 `compact` 变化（[useCompactLayout.ts](../src/hooks/useCompactLayout.ts)）；
- 打开会话后每收到一批流式消息（见 2.4）。

每次还要为每行调用 `formatSessionTitle`、`getProviderLabel`、`formatRelativeTime`，并创建新的内联 SVG/图标。

最小修复（不改视觉、不引虚拟化也能立刻见效）：
1. `SessionItem` 用 `memo` 包起来；
2. 父组件传稳定回调，例如 `onSelect: (key: string) => void`、`onToggleChecked: (key: string) => void`，在页面里 `useCallback` 一次；
3. 如果暂时不虚拟化，至少把整块列表抽成 `SessionList` 并用 `memo`，让 `selectedKey`、`checkedKeys` 之外的变化不重渲染行。

长期仍应虚拟化；memo 只能避免每行组件函数重复执行，React 仍要 reconcile 全部 2000 个元素，首屏 DOM/布局成本和大量内联 SVG 也都还在。虚拟化才能把这三项一起降到可视行量级。

### 2.3 筛选/搜索本身不慢，慢在结果重渲染

`visibleSessions`（[SessionManagerPage.tsx:263](../src/components/sessions/SessionManagerPage.tsx#L263)）每次对最多 1972 个会话做 6 个字段的 `toLowerCase().includes()`，然后排序。用本机真实数据分离测量：

| 操作 | 1972 个会话耗时 |
|---|---:|
| 每次按键的 filter + sort | 约 0.4–1.0ms |
| 预先把文本小写并拼接后 filter | 约 0.04–0.24ms |

差异只有 1ms 以内。也就是说，加 FlexSearch/预计算索引不会解决「筛选卡」；真正的成本是命中结果集变化后重新渲染所有行。上游在 `useSessionSearch`（commit `52f78ba1d`）里也只是「第一次非空搜索时惰性构造每行的拼接文本」，并没有把它当成主要瓶颈。

可以顺手做（低优先级）：
- 预计算 `{session, text}` 缓存（参考上游 `useSessionSearch`），让每次按键少一点 GC；
- 支持多词 `terms.every(term => text.includes(term))`（上游行为），当前只做整串子串匹配。

### 2.4 P1：打开会话时，每 256KB 消息都把整个列表拖着重渲染

`SessionManagerPage` 在页面层调用 `useSessionTranscript(selected?.providerId, selected?.sourcePath)`（[SessionManagerPage.tsx:293](../src/components/sessions/SessionManagerPage.tsx#L293)）。`useSessionTranscript` 每收到一个 chunk 就 `queryClient.setQueryData`（[sessions.ts:182](../src/lib/query/sessions.ts#L182)）；后端的 chunk 上限是 256KB 或 150 条消息（[cache.rs:322](../src-tauri/src/session_manager/cache.rs#L322)）。

于是打开一个长会话时：
1. 每个 chunk 到达，页面组件因订阅 transcript 而重渲染；
2. `groups.map` 重新创建全部行元素，`SessionItem` 全部重渲染；
3. 页面层 [SessionManagerPage.tsx:450](../src/components/sessions/SessionManagerPage.tsx#L450) 的 `turns = useMemo(() => buildTurns(transcript.messages), [transcript.messages])` 也每个 chunk 重算一次；
4. 同时 `SessionReader` 内部又用 `useDeferredValue(transcript.messages)` 和 `buildTurns` 再算一遍（[SessionReader.tsx:217](../src/components/sessions/reader/SessionReader.tsx#L217) 附近）。

一个 5MB 的 transcript 约 20 个 chunk；按 jsdom 的 244ms/次量级，打开会话会有数秒的持续重渲染，真实 WebView 会好一些但仍明显。这很可能是「打开列表里的会话、阅读/滚动时卡顿」的主因之一。

页面层的 `turns` 只被 `buildExport` 使用（导出对话框），会话未导出时完全不需要。建议：
- 删掉页面层 `buildTurns`，改为点击导出时再构建（或让 `SessionExportDialog` 自己持有 turns / 从 queryClient 读）；
- 把列表抽成 memo 组件，或把 transcript 订阅下移到 `SessionReader`，让流式 chunk 不再触发列表重渲染；
- 如果导出需要当前数据，传 `selected` + `sourcePath`，导出时调用 `getSessionMessages`/`loadTranscript` 现取，避免页面常驻订阅。

### 2.5 P1：布局切换的所有路径最终都是「整页 + 全部行重渲染」

当前会触发列表全量重渲染的入口：

| 操作 | 状态变化 | 路径 |
|---|---|---|
| 顶部「全部 / 对话 / 改动」 | `App.filter` | [App.tsx:66](../src/App.tsx#L66) → 整个 `SessionManagerPage` 重渲染 |
| 顶部「展开全部过程」 | `App.expandAll` | [App.tsx:67](../src/App.tsx#L67) → 页面 + Reader 重渲染，Reader 还会 `setTurnOverrides` 再渲染一次 |
| 顶部「显示注入」 | `App.showInjected` | 同上 |
| 来源筛选 | `providerFilter` | `visibleSessions` 变 → 全部行重建 |
| 分组方式 | `groupMode` | 时间模式会挂载全部行；项目模式全部重建 |
| 项目展开/收起 | `expandedProjectGroups` | `Collapsible` + 页面重渲染；即使收起，`rows` 也在渲染期间先为所有会话创建了元素（[SessionManagerPage.tsx:711](../src/components/sessions/SessionManagerPage.tsx#L711)） |
| 紧凑布局 | `compact` | 跨 1024px 时全部行重渲染，图标位置变化 |
| 正文搜索命中 | `contentHits` | 全部行重建，且每行可能多一行摘录 |

这些操作单次就是 2000 行的重渲染；如果用户快速切换筛选/分组，会连续掉帧。虚拟化后这些路径的成本会降到可视区行数；memo 化是过渡方案。

另外，App 顶栏的三个视图偏好放在了 App 级 state（[App.tsx:66](../src/App.tsx#L66)），这意味着改一个偏好会重渲染整个 App 树。虚拟化后影响不大；如果短期不虚拟化，可以把它们放进 context/外部 store，或只让 Reader 订阅。

### 2.6 P2：设置页会卸载会话页，状态和缓存都丢

[App.tsx:189](../src/App.tsx#L189) 是条件渲染：`isSettingsPage ? <Session2mdSettingsPage/> : <SessionManagerPage/>`。切到设置页时会话页卸载，返回时重新挂载：
- 搜索词、选中会话、滚动位置、项目展开状态、多选状态全部重置；
- 由于 `staleTime: 0`，重新挂载立刻再扫一遍（1.7s）；
- `indexSyncStarted` 是组件内 ref，重新挂载后 effect 还会再调一次 `sync_session_index`；后端 `RUNNING` 时会 `RERUN=true`，等于再排队一次索引同步。

建议：
- 至少给 sessions query 加 `staleTime`，避免返回设置页就重扫；
- 更好的是用 `hidden`/keep-alive 或把页面状态提升，保留列表滚动和选中；
- 索引同步 effect 对「已同步过」做持久化/全局标记，而不是每次挂载都请求。

---

## 3. 阅读页与其他操作

### 3.1 P1：索引进度事件每 25 个会话整页重渲染

[SessionManagerPage.tsx:196](../src/components/sessions/SessionManagerPage.tsx#L196) 监听 `session-index-status` 后直接 `setIndexStatus(event.payload)`。后端每处理 25 个会话发一次（[search.rs:1142](../src-tauri/src/session_manager/search.rs#L1142)）。1972 个会话就是约 79 次页面重渲染，且都在启动扫描/索引期间发生，和用户点列表、选中会话重叠。

修复：
- 把进度显示抽成独立组件，只让它订阅事件；页面主体不因进度变化重渲染；
- 或者把 `setIndexStatus` 节流到 250–500ms，并只在「正文搜索模式」显示时更新；
- 索引完成时再 invalidate 内容搜索查询，而不是每条进度都触发 UI 更新。

### 3.2 P2：正文搜索没有查询缓存，重复输入会重复打后端

[SessionManagerPage.tsx:207](../src/components/sessions/SessionManagerPage.tsx#L207) 的 effect 用 `setTimeout(250)` + `AbortController` 调 `searchContent`，结果放到组件 state。相同 query 再次输入（删除再输入、切回同一词）会重新查一遍；上游的 `useSessionContentSearch` 用 React Query 按 `(query, providerIds)` 缓存，并在 abort 时取消 IPC。

影响没有列表渲染大，但搜索大索引时会有可感知延迟。建议迁移到 `useQuery`，`enabled` 由 debounce 后的 query 控制，`AbortSignal` 已由 API 支持。

### 3.3 P1：删除后让整个列表重扫，而不是局部更新缓存

[SessionManagerPage.tsx:427](../src/components/sessions/SessionManagerPage.tsx#L427) 删除成功后 `invalidateQueries(["sessions"])`。由于没有持久化缓存，这会触发完整 `list_sessions`（本机约 1.7s），删除的行在扫描完成前仍留在 UI 里。

建议：
- 删除成功后 `queryClient.setQueryData(["sessions"], old => old.filter(...))` 立即移除；
- 后台 `refetchQueries` 做一致性校正（或等下次窗口获焦/手动刷新）；
- 批量删除时同样先局部移除，失败项再回滚/提示。

### 3.4 P2：导出全文是串行分页读取

`buildSession2mdMarkdown`（[SessionManagerPage.tsx:965](../src/components/sessions/SessionManagerPage.tsx#L965)）对每个 `truncated` 的 tool_result 依次 `getBlockContent`，每个 block 最多 8 页、每页 512K 字符（[sessions.ts:208](../src/lib/query/sessions.ts#L208)）。一个会话若有几十个大工具输出，导出会是多轮串行 IPC + 字符串拼接，用户会感觉「点了导出没反应」。

建议：导出过程显示进度；对多个 block 的全文读取做有界并发（例如 2–4 个）；超过 2MB 总上限时按现有规则回退 preview，并提示。

### 3.5 P2：流式读取仍要等整份会话解析完才发 Header

`stream_session_messages` 先 `load_transcript`（完整解析 + 构建 turns + 序列化长度），然后才发 `Header`（[commands/session_manager.rs:128](../src-tauri/src/commands/session_manager.rs#L128)）。「流式」优化的是 IPC 传输/首包渲染，不是后端解析时间。对于超大会话，用户仍会先看到一段「加载会话内容中…」。

如果后续还要抠打开大会话的延迟，可以：
- 先发 header（总条数/缓存状态可先不算），解析完再发 messages；
- 或把解析放到流式迭代里，边读边发；
- 但这项优先级低于列表虚拟化和扫描缓存。

---

## 4. 上游 `upstream/main` 对照

上游是 cc-switch，会话页是二级页，因此它的性能取舍和 Session2md 不完全相同；但下列模式可以直接借鉴。

| 上游做法 | 证据 | 对当前项目的适用性 |
|---|---|---|
| 列表虚拟化 + 吸顶分组 | `SessionManagerPage.tsx`（`57b1eff1d`）：`SessionListRow[]`、`useVirtualizer`、`estimateSize`、`rangeExtractor`、`overscan: 10` | **直接适用**，最高优先级 |
| 忽略 0×0 测量 | `416cc1179`：`observeElementRect` 包一层 | 左右分栏下暂不需要；若未来列表 `display:none` 需要 |
| 会话查询 30s 缓存 | `useSessionsQuery` `staleTime: 30 * 1000` | **直接适用**，当前页面自己写了无缓存查询 |
| 正文索引等列表成功后再同步 | `useSessionContentSearch` 依赖 `listIsSuccess` / `listUpdatedAt`，并复用最近扫描 | **直接适用**，解决双扫描 |
| 正文搜索默认关闭 | 上游 `settings.rs:842` 默认 `false` | 需产品决策；Session2md 现在默认 `true`，启动成本明显 |
| 搜索用 React Query + AbortSignal | `useSessionContentSearch` 的 `useQuery({ signal })` | 适用，替换当前 effect + state |
| 元数据搜索惰性预计算 | `useSessionSearch`（`52f78ba1d`）第一次非空搜索时构造 `{session,text}` | 可顺手做，收益 1ms 级 |
| 页面 lazy + Suspense；语言按需加载 | 上游 `App.tsx` 的 `lazy(() => import(SessionManagerPage))`；`i18n/index.ts` 的 `LOCALE_LOADERS` + `i18nReady` | **适用**，可砍首包约 500KB locale + reader/CodeMirror |
| 未变化文件复用解析结果 | `22620c18a` 引入 `FileParseCache`；阶段 B 前只覆盖 claude/codex/copilot/qoder，阶段 B 已扩展到 DSH/Pi | **适用且关键**：扩展到 DSH/Pi/Gemini/OpenCode |
| 取消过期正文搜索 | `2372b1134`：请求 ID + 后端取消；当前 API 已有 `requestId`/AbortSignal | 已基本对齐，可迁移到 React Query |
| 列表行常驻（阅读页打开时） | `416cc1179` | 不适用（当前是分栏） |
| transcript 瘦身/避免拷贝 | `1a06ce405`、`cc4ce0386` | 当前后端已从 4.0.51 移植，属于「已对齐」项 |
| 长消息折叠/消息列表虚拟化 | `0383c13e6`、`7ae89e910` | 当前 Reader 已有虚拟化/折叠，属于「已对齐」项 |

关键事实：本项目的会话后端/Reader 已经移植到 4.0.51（[upstream-session-sync-plan.md](upstream-session-sync-plan.md)），但列表页是本地保留的（该文件第 309 行明确「保留本地列表」）。**上游最值钱的列表虚拟化因此没有跟过来**，这是当前 UI 卡顿的最大结构性缺口。

---

## 5. 建议的实施顺序

### 阶段 A（1–2 天，立刻见效）

1. 列表虚拟化：按上游 `SessionListRow` + `useVirtualizer` 改 `SessionManagerPage`，保留时间/项目分组、折叠、多选、滚动位置。正文命中摘录高度可变，记得 `measure()`。
2. `SessionItem` memo + 稳定回调；把列表抽成 memo 组件。
3. 删除页面层 `buildTurns`（导出时再算），或至少把它移出流式路径。
4. 列表查询改用 `useSessionsQuery` / 补 `staleTime: 30s` + `refetchOnWindowFocus: false`。

验收：1972 个会话下，点选中/勾选/切筛选的 React commit 时间 < 16ms；打开 5MB 会话时列表不再随 chunk 重渲染。

### 阶段 B（已完成，2026-12-11）

1. 索引同步 effect 等 `sessionsQuery.isSuccess` 且不在拉取中后再触发，并放到 `requestIdleCallback`（不支持时 `setTimeout(0)`），确保复用 `RECENT_SCAN`。
2. DSH/Pi 接入 `FileParseCache`；首次扫描仍要读文件，同进程后续扫描只比对 `(mtime, len)`，不再解压/解析未变化会话。
3. 隐藏 provider 在扫描前剔除：`list_sessions` 先读设置，将 hidden 集合传给扫描器；索引扫描同样跳过 hidden provider 并清理其旧索引。
4. 删除成功后先 `setQueryData` 移除成功的行，再后台 `invalidateQueries` 与文件系统对齐。

验收结果：本机 1973 个会话，`list_sessions` 冷扫描约 1699ms，进程内第二次约 16ms（阶段 B 前约 1.66s）；启动不再出现两遍扫描；删除后行立即消失。冷启动首次扫描仍需等首次解析；这一点已由阶段 C 的跨进程缓存和 DSH 前缀扫描继续压低。

### 阶段 C（已完成，2026-12-11）

1. **DSH 前缀元数据扫描**：只解压/读取开头 1MB（`METADATA_PREFIX_BYTES`），取 header、首条真人提问和文件 mtime；不再为列表构建完整消息。首条提问不在前缀内时才回退整份解析。
2. **跨进程 `SessionMeta` 快照**：`FileParseCache` 可持久化到 `<app config>/session-scan-cache/<provider>.json`，按 `(mtime, len)` 命中；DSH/Pi/Codex/Claude/Copilot/Qoder 均已接入，Pi/OMP 分开存储。快照带版本号，损坏/旧版本自动丢弃；测试环境不写真实配置目录。
3. **首包拆分**：App 页面、设置页、更新弹窗、`SessionReader` 均改为 `lazy` + `Suspense`；阅读器导出依赖在使用时动态加载；四套 locale 改为按语言动态加载，首屏只加载当前语言。
4. **索引进度节流**：`session-index-status` 事件最多每 500ms 触发一次页面状态更新；列表本身已 memo 化，不再随进度重渲染。

验收结果：本机 1973 个会话，持久化缓存命中时 `list_sessions` 约 **25ms**（重启进程后）；无缓存首次扫描约 **0.76s**（阶段 C 前约 1.70s）。首屏 JS 约 **694KB / gzip 230KB**（主 chunk 394.69KB、列表 chunk 90.95KB、中文语言包 155.01KB、图标 chunk 53.52KB），均低于目标；阅读器/导出/其他语言包按需加载。

### 阶段 D（可选）

- 正文搜索迁移 React Query；
- 导出并发/进度；
- Reader 的 Markdown 解析缓存从单条改为小型 LRU（如果滚动长会话仍觉得卡）。

---

## 6. 验收与测试建议

静态修复也需要可重复的验收，否则容易回退：

1. **前端渲染探针**：保留一个测试，用 2000 条 fixture 渲染列表，断言「初始 mounts 的 `SessionItem` 数量 ≈ 可视行 + overscan」而不是 2000；再触发一次选中，断言行渲染次数不随会话总数增长。
2. **React Profiler**：在开发构建里包 `Profiler`，记录「选中一行」「输入搜索词」「切换分组」的 commit 时间。
3. **Rust 扫描计时**：给 `scan_sessions_with_status` 加可选 tracing（`tracing`/`log`），按 provider 输出会话数和耗时；本次调查用临时 eprintln 得到的数据可以复现。
4. **并发扫描断言**：在 dev-bridge/测试里同时触发 `list_sessions` 和 `sync_session_index`，断言只发生一次 provider 扫描，或断言 `scan_for_index` 命中 `RECENT_SCAN`。
5. **缓存新鲜度**：修改一个会话文件 mtime/内容后，确认列表会更新；不修改时确认第二次扫描不读全文（DSH 可用计数器/测试 spy）。
6. **回归**：虚拟化后重点手测——项目折叠、滚动到分组边界、键盘 Enter/Space、多选、正文命中行高、窗口缩放跨 1024px、从设置页返回。
7. 按 AGENTS.md 跑 `pnpm format:check`、`pnpm typecheck`、`pnpm test:unit`；改到 Rust 时再跑 `cargo fmt --check`、`cargo check`、`cargo test --lib session_manager`。

---

## 7. 附录：本次调查用到的补充实测

> 这部分不是静态结论，仅用于验证上面的静态判断；测量来自 release 构建的 headless dev-bridge 和一次性 jsdom 探针，探针文件已删除。

- 本机会话总数：1972（dsh 198、pi 303、codex 1119、kimi 179、opencode 165、claude 9、其他 0–49）。
- `list_sessions` 连续调用：约 1.54–1.69s，返回 1.26MB；其中 DSH 单次约 1.64–1.73s。
- 并发 `list_sessions` + `sync_session_index`：60 条 provider 扫描记录（两遍完整扫描），DSH 两遍各约 2.79s / 2.91s。
- 2000 行 `SessionItem` jsdom 探针：首次 502ms，选中重渲染 244ms（第二次相同值 85ms，属于 React bail-out）。
- 阶段 A 后同类探针（`SessionList` 虚拟化，mock 只返回 20 个可视行）：2000 个会话首次渲染约 100ms，选中重渲染约 26ms。
- 阶段 B 后 `list_sessions`：冷扫描约 1699ms，进程内第二次约 16ms、第三次约 17ms（1973 个会话）。
- 阶段 C 后 `list_sessions`：无持久化快照时约 763ms（DSH 前缀扫描）；用临时 HOME + 真实会话目录符号链接测跨进程快照，首次约 566ms、重启进程后约 25ms、再次约 17ms。
- 阶段 C 构建：首屏 JS 主 chunk 394.69KB（gzip 126.86KB）+ 列表 chunk 90.95KB（gzip 31.03KB）+ 当前语言 block 155.01KB（gzip 53.17KB）+ 图标 chunk 53.52KB（gzip 18.44KB），合计约 693.5KB / gzip 230.1KB；阅读器/导出/其他语言包为按需 chunk。
- `vite build`：单 chunk 1,767.76KB（gzip 558.71KB），2214 modules；4 套 locale 字符串约 500KB。
- 本机正文索引文件：`~/Library/Application Support/session2md/session-index.db`，约 146MB（这是构建后的结果，不是启动时必建，但说明索引维护的磁盘成本）。

---

## 8. 调查边界

- 阶段 A、B、C 的性能补丁已落地。
- 阶段 A、B 未触碰 `reader/` 目录；下文的调查时行号以当时快照为准，最新实现见 `SessionList.tsx` 等文件。
- 未在真实 WebView 上做 DevTools Performance 采样；真实布局/绘制数字会与 jsdom/headless 有差异，但静态路径和 O(n) 结论不依赖具体毫秒数。
- `upstream/main` 只作为设计参考；它是 cc-switch 的会话二级页，不能整体 merge，移植时应按本项目的左右分栏和 30 provider 产品形态裁剪。