# 05 · G0 最小宿主验证记录

结论：**底层关键路径部分通过，G0 未全部通过。** 真实加载器与 Node 客户端 Remote 单次读写、顶层会话跨进程精确续接、普通目录与文件 API 写围栏均有动态证据；本机 Windows 子进程 `workspace-write` 未通过。真实工作台与业务权限联调尚未运行。对照[实施工作包与验收矩阵](04-validation.md#L16-L38)。

## 环境和隔离

Windows x64，build 22631；安装版 DSH `0.2.2-rc.5`，Desktop Electron `44.7.0` 以 `ELECTRON_RUN_AS_NODE=1` 启动，Node `v24.21.0`。Remote、会话、目录分别使用独立 Cordis Context／一次性夹具，不加载当前 profile、用户会话或凭据，不起服务器、不调用模型、不安装 bundle。用于验证的包只是短生命周期夹具，不是 SuperAgent 实现。临时文件已清理；当前 GUI 仅做只读 Inspect。

## R1 · 外部包和 DSH 原生 Remote（通过：进程内 Host＋Node Client）

- 使用带 `./typert`、`./remote` 的外部包目录。Host 插件由实际 Cordis Loader 加载；实际 Typert Loader 在 `packages=[]` 下自动发现并安装严格描述符，Client 用真实 `$mount`。描述符用安装包公开 `createTypertRemoteInfo` 手工构造；**没有验证生成器产物或 DSH 浏览器模块加载**。当前安装锚点无法解析 `@deepseek-ai/dsh-typert-generator`（`MODULE_NOT_FOUND`），这不证明不能用外部开发工具生成。参见[自动发现和启动就绪约束](<D:/Program Files (x86)/DeepSeek Harness/resources/app/dsh/node_modules/@deepseek-ai/dsh-typert-loader/README.md#L45-L53>)、[严格贡献的挂载与撤销](<D:/Program Files (x86)/DeepSeek Harness/resources/app/dsh/node_modules/@deepseek-ai/dsh-api-gateway/README.md#L54-L62>)。
- 数据路径为 Node Client → DSH Client Connection 序列化 JSON → 本进程 `Request/Response` 转给 **DSH Host Connection 的 `/api` Fetch handler** → 真实 Gateway、Access 与业务 Service。不是直接调用业务函数，也没有开端口、测试登录/Cookie、WebSocket 或浏览器工作台。
- 成功读取初始值、成功写入测试值。数值入参被严格 codec 拒绝 `gateway/input-invalid`；owner 请求违反探针业务条件被业务层拒绝 `sa-g0/refused`；非 owner 无授权被宿主拒绝 `remote-access/denied`。三个拒绝均未写数据。撤销 Host 的 Loader entry 后，严格描述符消失但 `hasSeen` 保留，调用返回 `gateway/definition-unavailable` 而非降级到 SRC；撤销 Client 贡献后，之前拿到的方法也不能继续改写。最终命令退出 `0`。早期非零来自夹具的 Cordis 生命周期、注入声明、查询形状与 config-tree `baseUrl`，更正后重跑最终断言。
- 已从当前 Client Inspect 读到 `sidebar.panellist`；**没有安装工作台或证明它可从真正浏览器发请求**。Host/Browser 制品生成、装包、身份与重连仍是显式验收项。

**授权设计注意**：探针证明 `PeerScope.principal` 可用于访问判断，但不能把 `principal.kind === 'owner'` 直接解读成“人已点击确认”。[宿主连接契约](<D:/Program Files (x86)/DeepSeek Harness/resources/app/dsh/node_modules/@deepseek-ai/dsh-client-connection/README.md#L39-L53>)说明浏览器和 API Peer 均可拥有 owner。产品需单独验证访问权与明确的人类决定；在可信确认入口和版本绑定未验证前，不开放“仅凭 owner RPC 便通过验收／授权扩大”的行为。Worker 工具不暴露这些决定。

## S1 · 顶层 Agent 和持久 ID（通过：独立三进程，其中一次同进程竞态）

- 使用安装版 AgentLoop、SessionStore、JSONL。第一个进程创建顶层 Agent：预留 ID = Agent ID = Session ID = header ID；无 `parentSession/origin`，保存普通目录 cwd 与 preset 标识；`setup` 先于 Agent 发布。重复创建活 ID 和持久 ID 均拒绝，不派生替代 ID。
- 第二个进程以同 ID 并发发出两个恢复请求：一成功、一因 `SessionAlreadyOwnedError` 拒绝；`setup` 执行一次。预置未完结的 turn/step 尾部，恢复补 `step/end`、`turn/end(reason=interrupted)` 和正常 `session/end-seed` 并刷盘。第三个进程再开同 ID 不重复补尾。修正初次夹具漏算正常 marker 的断言后，三阶段均退出 `0`。参见[Agent 初始化](<D:/Program Files (x86)/DeepSeek Harness/resources/app/dsh/node_modules/@deepseek-ai/dsh-agent-loop/src/index.ts#L616-L646>)、[冷恢复路径](<D:/Program Files (x86)/DeepSeek Harness/resources/app/dsh/node_modules/@deepseek-ai/dsh-agent-loop/src/index.ts#L755-L826>)。
- 未运行双 Host 同时抢同一存储、真实强杀宿主、原生 UI 冷开／fork／权限切换、工单绑定写前验证和真实执行 preset。合成中断历史不是实际故障注入测试。

## E1 · 普通目录与执行约束（文件 API 通过，子进程部分通过）

| 验证项目 | 实际结果 |
|---|---|
| DSH `WorkingDirectory` | 含中文和空格的普通非 Git 目录可 `ensure`、相对切换；不存在目录被拒，删掉当前子目录能回原目录。Session header 原始 cwd 和策略写根不随有效 cwd 改变。 |
| DSH 文件 API `workspace-write` | 工作区内可写，工作区及 temp 外的兄弟路径被 `FS_SANDBOX_DENIED` 拒绝，原内容不变。平台临时区可写。 |
| DSH 文件 API `read-only` | 工作区内写被拒；工作区外测试文件仍可读取、`stat`。**写围栏不等于读取隔离，工作区写也不等于仅允许写产物目录。** 参见[文件沙箱契约](<D:/Program Files (x86)/DeepSeek Harness/resources/app/dsh/node_modules/@deepseek-ai/dsh-fs-sandbox/README.md#L26-L52>)。 |
| Windows ACL 子进程 `workspace-write` | **未通过。** `SetNamedSecurityInfoW` 返回 Win32 5，provider 返回 `SANDBOX_PREPARATION_FAILED`，子命令未启动。未修 ACL、未提权或回退裸执行；只证明了该次失败即拒绝，未证明所有 Windows 环境都无法使用。 |
| Windows ACL 子进程 `read-only` | 观测到 `enforcement=partial`；子程序退出 `0`，两处写返回 `EPERM`，父进程复查无新文件，外部哨兵可读。子智能体探针总退出 `1`（另有上面的 workspace-write 失败，且 read-only 断言最初只接收 `EACCES`）；故报告具体观察，不写整组通过。参见[Windows 约束](<D:/Program Files (x86)/DeepSeek Harness/resources/app/dsh/node_modules/@deepseek-ai/dsh-sandbox-local/README.md#L51-L59>)及[拒绝错误码](<D:/Program Files (x86)/DeepSeek Harness/resources/app/dsh/node_modules/@deepseek-ai/dsh-sandbox-local/src/index.ts#L224-L232>)。 |

## 由验证结果确定的下一步

1. 原生 Remote 路线可继续：做最小的真实隔离 profile bundle，验证生产描述符的构建来源、Browser factory、真实原生主面板和一读一写。先设计并验证人类确认来源，再开放验收写操作。
2. 顶层 Session 采用已验证的精确 ID 创建／恢复路线；用真正的 Worker preset 验证原生入口、权限变更、持久消息回执和重启对账。未验过的旁路能力不应开放。
3. 本机首条流程用报告与受控文件产物，不依赖子进程 `workspace-write`。产品层仍必须测试对**指定读材料／工单产物目录**的独立限制；出错时不得把整目录或宿主权限当替代。Windows 写子进程及其他平台另验。
4. **未跑产品端到端**：没创建正式工单、打开 SuperAgent 工作台、从建单走到指定版本验收，也未验证深浅色、窄窗、重连与发布矩阵。不能把本记录作为 [AT-01～AT-09](04-validation.md#L24-L38) 的通过证书。
