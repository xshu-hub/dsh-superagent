# 00 · Stage 0 可行性验证报告（DSH `0.2.2-rc.5` + Windows + DSH Source 探针）

日期：2026-11-30  
基线留存：轻量标签 `baseline-0.6.0`（tree `91f32142f8413f39b3f39b822263a2fe159c135a`）；0.x 设计文档已归档至 `docs/history/superagent-0.x/`。

---

## 1. 环境与版本

| 项目 | 实际版本 / 路径 |
|---|---|
| OS | Windows x64 |
| Node.js / npm | Node `v24.22.3` / npm `11.19.1` |
| DSH CLI & 运行时 | `@deepseek-ai/dsh@0.2.2-rc.5`（全局 `D:\devTool\cache\npm-global\dsh.ps1`） |
| Cordis / Schemastery | `@deepseek-ai/cordis@4.1.0` / `@deepseek-ai/schemastery@3.19.0` |
| 官方原型来源 | `D:\projects\dsh-superagent-prototype`（commit `8c32a9d`） |
| 目标包名 / 版本 | `@local/dsh-superagent@0.7.0` |
| 构建工具链 | `typescript@6.0.3` / `tsdown@0.22.14` / `vitest@4.1.8`（npm 管理） |
| 依赖安装 | `npm install` 成功（254 个包）；`@deepseek-ai/dsh-client-ui-slots@0.2.2-rc.5` 在 npmmirror 存在并已安装 |

> **说明（`dsh web --help` 副作用）**：在定位 `DSH_HOME` 隔离变量前，曾执行过一次未设 `DSH_HOME` 的 `dsh web --help`（卡住约 25s 后已中止）。按 0.6.0 文档记录，该调用可能刷新过用户默认目录 `~/.dsh/profiles/web/cordis.yml` 的自动生成占位文件；未触碰账号配置、补丁或 Desktop profile。后续所有 `dsh` 命令均严格在隔离目录 `DSH_HOME=D:\devTool\cache\temp\dsh-sa-spike` 下运行，测试结束后该临时目录已完全删除。

---

## 2. `npm run typecheck` 错误清单（按漂移归类）

在未删 GitHub、未做适配的原型基线上运行 `tsc --noEmit`，共 **10 处类型错误**（远低于 150 处重规划阈值），全部来自 DSH `0.2.1-alpha.2` → `0.2.2-rc.5` 的 4 项小范围 API 漂移：

| 归类 | 文件与位置 | 错误信息 | rc.5 实测定义与建议替换 |
|---|---|---|---|
| **1. `webServer.port` 可空** | `src/app/http.ts(237,28)` | `TS2345`: `number \| undefined` 不能赋给 `number` | `WebServer.port` 变为 `number \| undefined`（绑定前为 `undefined`）。在 `sameOrigin` 调用前断言/判空 `ctx.webServer.port === undefined`。 |
| **2. `SessionController.inspect` 移除** | `src/app/resources.ts(115,48)` 及连带 3 处 `TS7006` (`284,52`, `284,59`, `289,24`) | `TS2339`: `Property 'inspect' does not exist on type 'SessionController'` | rc.5 中 `SessionController` 移除了 `inspect`，提供冷安全分页方法 `events(request, signal)` / `page(request, signal)` 或直接通过 `ctx.sessionPersistence.open(id, 'read')` 分页读取原始 `SessionEvent`（后者与 `src/app/delivery.ts` 一致，直接返回原始事件）。 |
| **3. `ConfigFormSnapshot.mode` 移除** | `src/client/deployment.tsx(49,67)`、`tests/fixtures/panel-server.ts(461,5)`、`tests/panel-deployment.spec.tsx(108,37)` | `TS2339` / `TS2353`: `mode` 不存在于 `ConfigFormSnapshot` | rc.5 的 `ConfigFormSnapshot` 只保留 `status / value / base / user / revision / writable`，不再暴露 `mode: 'memory'`；只读判定改由 `!snapshot.writable` 处理。 |
| **4. `ModelSelectionRef` / `installModelSelection` 签名变更** | `tests/role-models.spec.ts(4,84)` & `(19,30)` | `TS2724`: 无 `ModelSelectionRef`；`TS2554`: 期望 1 个参数实际传 2 个 | rc.5 中 `Agent` 内置 `agent.model` (`AgentModel`)，`installModelSelection(agentCtx)` 仅接受 1 个参数。需在 Stage 1/3 核对 `src/app/role-models.ts` 与 rc.5 `agent.model.select()` 的交互并更新测试夹具。 |

`npm run build`（`tsdown`）：**0 错误通过**，产出 `lib/index.js`、`lib/client.js`、`lib/github-watch.js`、`lib/feishu-watch.js` 及 `.d.ts`。

---

## 3. `npm test` 观测结果（pull-forward 前 / 后）

### 3.1 Pull-forward 前（直接拷贝原型 + 改写 `package.json`）
- 结果：**20 文件通过（296 tests passed） / 39 文件失败（37 tests failed，17 uncaught errors）**。
- **核心领域全绿**：`tests/core-engine.spec.ts`（113/113）、`registry.spec.ts`（10/10）、`retry-health.spec.ts`（29/29）、`stage.spec.ts`（31/31）、`delivery.spec.ts`（15/15）、`feishu-read.spec.ts`（8/8）、`feishu-image.spec.ts`（4/4）、`client.spec.tsx`（5/5）、`controls.spec.tsx`（6/6）、`navigation.spec.ts`（7/7）等全部通过。

### 3.2 允许的 3 项 Pull-forward 后
已提前应用：
1. `src/infra/paths.ts`：包名检查改为 `@local/dsh-superagent`。
2. `tsdown.config.ts` & `cordis.patch.yml`：client banner `id` 改为 `"@local/dsh-superagent"`，插件 `name` 改为 `@local/dsh-superagent` / `@local/dsh-superagent/github-watch` / `@local/dsh-superagent/feishu-watch`。
3. `src/deployment.ts`：`stateDir` 校验放宽为支持 POSIX / Windows 盘符 / UNC 绝对路径（`/^(?:\/|[A-Za-z]:[\\/]|\\\\[^\\])/` + `path.isAbsolute`），暂不加默认目录。

重新运行 `npm test`：**20 文件通过（296 passed） / 39 文件失败（37 failed，17 errors）**。失败按根因归类：

| 归类 | 数量 | 详情 |
|---|---|---|
| **包名变更（已解除）→ 缺 GitHub skill 文件** | 33 个文件（import 阶段失败） | Pull-forward 前全因 `paths.ts` 查 `name === 'dsh-superagent'`；改完包名后全部推进到 `src/app/skill-files.ts:24` 顶层同步读取 `skills/dsh-superagent-github/SKILL.md` 报错（Stage 0 未拷贝该目录）。注：加载测试阶段已**临时拷回** `skills/dsh-superagent-github/`，Stage 1 删除 GitHub 代码时一并移除。 |
| **Windows / POSIX 夹具不兼容** | 4 个文件（28 failed + 17 uncaught errors） | `tests/commands.spec.ts`（4：直接 spawn `env`/`sh`/`sleep`/`echo` 报 ENOENT）；`tests/deployment.spec.ts`（5：`symlinkSync` 在 Windows 非提权环境报 `EPERM`）；`tests/environment.spec.ts`（7：`symlinkSync` `EPERM`、`sh`/`gh` ENOENT、POSIX shim 无 `.cmd`、git `file:` 引号格式差异）；`tests/service-script.spec.ts`（15：POSIX bash/tmux 脚本在 Windows 退出码 9009 / `sleep` ENOENT）。 |
| **DSH rc.5 API 漂移** | 1 个文件（3 failed） | `tests/role-models.spec.ts`（3：`installModelSelection` 签名与 `agent.model` 行为变更）。 |
| **文档校验测试** | 1 个文件（3 failed） | `tests/docs.spec.ts`（Windows 路径分隔符 `\` 导致 `src\admission.ts` 匹配失败，以及归档文档路径）。 |

---

## 4. 隔离 DSH Web 加载测试结果

- 隔离环境：`DSH_HOME=D:\devTool\cache\temp\dsh-sa-spike`，使用 DSH 捆绑 pnpm（仅加入当前命令 PATH）通过 `dsh plugin --profile web add local-dsh-superagent-0.7.0.tgz --ignore-scripts` 安装，配置 `webserver` (`127.0.0.1:3080`) 与 `dsh-superagent.stateDir`。
- **首轮加载（无 `skills/dsh-superagent-github`）**：
  - Host 启动报错仅 1 条：`dsh-superagent (@local/dsh-superagent): failed to import: Error: Missing packaged file: ...\skills\dsh-superagent-github\SKILL.md`。
  - 因主插件未激活，`dsh-client-modules` 未注入 `./client`（侧栏无入口）；但两个 preset 组件（`dsh-superagent-worker-preset`、`dsh-superagent-router-preset`）均正常 `运行中` 并出现在新建会话预设选择器中。
- **临时拷回 `skills/dsh-superagent-github` 后重测**：
  - `dsh web --no-open` 启动 **0 警告、0 报错**。
  - **Client loader ID 确认**：`window.__ModuleLoader__.load({ id: "@local/dsh-superagent", ... })` 与 `dsh-client-modules` 期望完全匹配。
  - **浏览器实测**（[spike-panel-loaded.png](evidence/spike-panel-loaded.png)）：
    - 左侧全局面板出现 **Superagent** 入口。
    - 面板完整渲染 6 个一级页签（`概览` / `来源` / `触发` / `评估` / `执行` / `设置`），中文词典生效。
    - `GET /orchestrator/api/overview` 与 `GET /orchestrator/api/state` 均返回 **HTTP 200**，证明 `ctx.webServer.register({ kind: 'prefix', path: '/orchestrator', ... })` 在 rc.5 下**可用**（无需改写为 Typert Remote）。
    - `概览` 显示预期提示：「部署检查未通过，dsh-superagent 暂不接单 — GitHub 来源没有设置监听的仓库」。
    - 插件详情页显示 `dsh-superagent`、`dsh-superagent-github`、`dsh-superagent-worker-preset`、`dsh-superagent-router-preset` 全部 `运行中`（`feishu-watch` 已关闭）。
    - 浏览器控制台错误：**0**。

---

## 5. DSH Source 探针结果（`scratch/dsh-source-probe/`）

在临时探针插件 `sa-chat-probe`（独立 preset `sa-chat-probe`，无工具）上完成了浏览器端到端实测与冷重启核验。

### 5.1 三项探针结论

| 探针项 | 结论 | 实测证据 |
|---|---|---|
| **(a) 监听指定 preset 会话的用户消息（id / text / seq）** | **可行（Yes）** | 经 `agent/inbox/claimed` 与 `session/event` (`agent/inbox/spliced`) 均可拿到稳定的 `message.id`、文本、原始 `spliceSeq` 与 `source.rpcId`（如 `probe.jsonl`：`seq: 7`, `messageId: 2e1d8df8-...`, `text: "probe 1"`）。 |
| **(b) 阻止模型 step、保留用户消息持久化、会话回到 idle** | **可行（Yes，需显式写回 `user/message`）** | `agent/pre-step` 返回 `{ kind: 'reject' }`（`turn/end` 为 `blocked`）或 `{ ...entered, messages: [] }`（`turn/end` 为 `completed`）均可阻止模型调用并让会话在 ~10ms 内回到 `idle`，且 UI 无报错横幅。**关键细节**：`dsh-agent-loop` 在拦截/空消息时不自动将用户消息写入 surface，插件必须主动调用 `session.append('user/message', msg, { surfaceOp: 'append' })` + `flush()`，用户消息才会落盘并渲染为右侧气泡。 |
| **(c) 追加可见回复并 flush、UI 渲染形式与冷重启解析** | **可行（Yes，但必须遵守 format v4 步级语法）** | 实测对比了两种写入方式（[spike-probe-live-reload.png](evidence/spike-probe-live-reload.png)）：<br>1. `user/message` (`form: 'notice'`)：落盘与热重载均正常，但在 UI 中折叠在「已完成，用时 1 秒 → 已注入上下文」两层折叠内，**不会直接展示为回复气泡**。<br>2. `assistant/message`（包裹在 `step/start` + `step/end` 内，且 `step >= 1`）：**实时渲染为左侧标准助手回复**（无需刷新），热重载保留，0 报错。<br>**冷重启踩坑与根因**（[spike-cold-parse-error.png](evidence/spike-cold-parse-error.png)）：首次实测冷重启后打开 `probe 1` 会话报 `SessionFormatError: system/message does not match an open turn and step`。查阅 `dsh-session-format-v3-to-v4` 校验源码（`lib/index.js:492-624, 742-760`）确认：format v4 强制要求 `system/message`、`developer/message`、`assistant/attempt`、`assistant/message` 必须位于已打开的 `step/start`..`step/end` 内且 `turn >= 1, step >= 1`；而探针在 Turn 1 把 `system/message` 写在了 `step/start` 之外。Turn 2/3 包裹在 `step/start`/`step/end` 内的 `assistant/message` 完全符合 format v4 语法；同时 **`user/message` 不要求 `turn`/`step`，也不强制节点 0 必须是 `system/message`**（`protectedHead` 仅在节点 0 为 `system/message` 时激活）。 |

### 5.2 rc.5 关键宿主行为（实测确认）
1. **Preset 识别**：从 Web 新建空白会话再切换预设时，`session.header.agentPreset` 保持创建时的 `'standard'` 不变，切换记录在 `agent-preset/selected` 事件中；必须用 `ctx.agentPresets.presetForSession(session)`（或回溯 `agent-preset/selected` 事件）判断会话当前 preset。
2. **无 API Key 时的输入框与默认模型**：未配置任何 API Key 时，Web 端输入框仍可编辑、发送按钮可用，`agent.model.current()` 默认回退到 `{ provider: 'deepseek-official', model: 'deepseek-flash' }`，因此 `dsh-agent-loop` 的 `preStep()` 不会因缺少模型而阻塞 `agent/pre-step`。
3. **空白会话与工作区**：Web UI 始终自动绑定 `默认工作区`（无“无工作区会话”选项），可保证 DSH Source 会话始终具备有效的 `session.header.cwd` / 工作区路径。
4. **`proper-lockfile` 提示**：强杀进程后 `stateDir.lock` 有 30s 陈旧期，属已知行为（与 0.x 文档一致）。

### 5.3 Stage 2 DSH Source 落地建议
- 会话 preset：`dsh-superagent-chat`（无工具，通过 `ctx.agentPresets.presetForSession(session)` 与 `session.header.agentPreset` 共同识别）。
- 拦截用户消息（入站 Trigger）：在 `agent/pre-step`（`step === 1`）中捕获 `msg.source.kind === 'user'`，**不写入多余的 `system/message`**（因该会话永不调用模型，无需系统提示头），直接 `session.append('user/message', msg, { surfaceOp: 'append' })` + `ctx.sessions.flush(session)`，随后返回 `{ ...entered, messages: [] }`（使 `turn/end` 为干净的 `completed` 而非 `blocked`），并交给 `Engine.receive(trigger)`。
- 回写回复（出站 Channel）：
  - **推荐方案 A（最干净的用户体验 — 左侧助手回复）**：对异步到达的 Outbox 回复，当会话空闲时开启一次合成短回合：`turn/start { turn: nextTurn }` → `step/start { turn: nextTurn, step: 1 }` → `assistant/message { turn: nextTurn, step: 1, message: ..., stream: [...] }` → `step/end` → `turn/end { reason: { kind: 'completed' } }` → `flush()`。注意需通过 `agent.runMaintenance(...)` 或从 `turnBoundary` 投影读取/推进 `nextTurn` 并确认不与 `dsh-agent-loop` 内存中的 `phase.lastTurn` 冲突（Stage 2 需为此写冷重启集成单测）。
  - **备选方案 B（零回合协调风险）**：若实测发现外部写入 `turn/start` 会导致活跃 `Agent` 内存 `phase.lastTurn` 与日志脱节，则退回仅追加 `user/message`（普通/带自定义 `source`）或让 `dsh-superagent-chat` 仅在 `agent/pre-step` 回合内写 `step/start` + `assistant/message` + `step/end` 回执、异步回复通过 `agent.followup` 触发一次受控合成回合（由 `pre-step` 识别内部 Channel 投递并直接写 `step/start` + `assistant/message` + `step/end` 后结束回合，从而完全复用 `dsh-agent-loop` 自身的 `turn` 编号与状态机！）。**强烈推荐该「受控 followup 合成回合」方案**——既呈现标准左侧助手气泡，又 100% 由 `dsh-agent-loop` 管理 `turn/start`/`turn/end` 编号，零冷重启风险。

---

## 6. 真实模型连通性测试（DeepSeek V4.1 Flash）

- 凭据方式：仅在隔离 `dsh web` 启动命令的进程环境变量中传入 `DEEPSEEK_API_KEY (user test key, redacted)`，未写入任何文件、配置或凭据库。
- `POST /api/session/modelCatalog`（HTTP 200）返回：
  - `default`: `{"provider": "deepseek-official", "model": "deepseek-flash"}`
  - `routableProviders`: `["deepseek-official"]`
  - 可用模型：`deepseek-flash`（UI 显示 `DeepSeek-V4.1-Flash`，默认推理等级 `High`）、`deepseek-v4-pro`（UI 显示 `DeepSeek-V4-Pro`，默认推理等级 `High`），`failures: []`。
- 实测对话（[spike-real-model-smoke.png](evidence/spike-real-model-smoke.png)）：在 `默认工作区` 新建 `标准模式` 会话，选择 `DeepSeek-V4.1-Flash (High)`，发送 `只回复 OK` → 约 1 秒返回精确回复 `OK`（`1 轮 1 步 · 105 tok/s`，0 错误）。
- 结论：**测试 Key 有效，环境变量注入可用**，可在 Stage 3 端到端测试中直接使用 `provider: "deepseek-official", model: "deepseek-flash"`。

---

## 7. 阶段 1–3 工作量与风险评估

| 阶段 | 主要改动 | 预计工作量与主要风险 |
|---|---|---|
| **Stage 1：删 GitHub + rc.5 与 Windows 适配** | 删除 `github*.ts`、`skills/dsh-superagent-github`、`migration.ts`、GitHub 提示词/设置/测试；修 4 项 rc.5 类型漂移（`http.ts`、`resources.ts`、`deployment.tsx`、`role-models.ts`）；`deployment.ts` 默认 `stateDir`；`infra/environment.ts` & `infra/commands.ts` Windows 分支（`.cmd` shim、`pwsh` prepare 命令、PATHEXT 解析、消除测试 `symlinkSync` `EPERM` 与 POSIX 工具依赖）；处理 `scripts/dsh-superagent` 测试在 Windows 的适配/拆分。 | **中等（约 1–2 个执行轮）**。风险较低：`core` 113 个单测已全绿，rc.5 类型漂移仅 10 处。需重点核对 `src/app/role-models.ts` 与 rc.5 `agent.model` 的实际行为，以及 Windows `pwsh` 引号转义。 |
| **Stage 2：DSH 内部 Source + 常驻主 Session** | 实现 `src/sources/dsh.ts`（`dsh` Source kind、`dsh-superagent-chat` preset、入站 `pre-step` 拦截、出站「受控 followup 合成回合」`assistant/message` Channel 写回、`DSH_SUPERAGENT_DSH_WORKSPACE` 执行变量、Policy allowed 默认本机用户）；补齐单测与冷重启解析测试。 | **中等（约 1 个执行轮）**。采用「受控 followup 合成回合」可避免手写 `turn/start` 导致的 `phase.lastTurn` 脱节，冷重启风险可控。 |
| **Stage 3：执行器 rc.5 实跑 + 真实模型 E2E** | 验证 `executor/dsh.ts`、`background.ts`、`delivery.ts`、`assessment.ts`、`tools/main.ts` 在 rc.5 + Windows `pwsh` 下真实执行（含目录准备、5s 转后台、槽位、暂停、停止、重启恢复）；在隔离 DSH Web 用 `deepseek-official/deepseek-flash` 跑完完整链路并归档 `03-e2e.md` 与截图。 | **中高（约 1–2 个执行轮）**。主要风险在于 Windows `pwsh-sandbox` 5s 转后台与 `background.ts` 对 job 事件的观察在 rc.5 是否有细微差异，需集成实测。 |
