# 02 · 模块方案与复用

状态：设计评审稿 v0.1。这里给出拟议业务契约，代码标识不是对 DSH 已有 API 的声明。需求见[需求清单](01-requirements.md)，边界用例见[验证矩阵](04-validation.md)。

## 0. 架构基线：只在已有能力之间补业务逻辑

官方[设计文章的可读转载](http://www.uml.org.cn/ai/202611023.asp?artid=27640)描述双层、事件驱动、交互、执行环境分离、外部 Watchdog；[研究原型 README](<D:/projects/dsh-superagent-prototype/README.md#L3-L9>)明确未实现文章中的全部设想。通用版保持这些边界，不照搬专用仓库业务。固定原型 `8c32a9d`、HiSeax `2f3dd46`、LittleChenLiya `6505eb3`，参考 DSH `0.2.2-rc.5`。单 bundle 内模块化：`core`、`store`、`dsh-host`、`client`，来源和部署适配器先作为明晰边界，不预先拆公开 SDK 或大型包。

```text
DSH 工作台 / 已注册 Source
  → 可信来源映射、准入、幂等
  → 原型 Engine（Intake / Eval / Ticket / Assignment / Reply）
  → SQLite 事务（业务记录 + 待执行效果）
  → 原型 Effects / Passes / Outbox
  → DSH Session / Jobs / Execution providers
  → 宿主事实与回报 → Engine / 工作台读模型
```

| 事实 | 唯一所有者 | 禁止替代 |
|---|---|---|
| 工单、授权、订阅、执行尝试、审核、待执行意图 | SuperAgent Engine / SQLite | 不由前端、Session 的一次完成消息或 Agent Teams 任务板推断 |
| Worker 实际接收的消息、会话轨迹、宿主生命周期 | DSH Session 与其持久事件 | 不复制第二套对话库；业务库引用已观察的事件位置 |
| 已启动进程／后台作业的运行与结算 | DSH Jobs / 已绑定的执行提供方 | Effects 不是进程表；Job 消失不是成功 |
| 时间触发计划 | DSH Schedule 或部署已有定时器 | 不自建业务 Cron；Passes 只推进内部到期效果与 Eval |
| 产物字节及其可访问性 | DSH 原生引用／对应环境的文件能力 | 工单记版本、引用和验证证据，不复制所有文件 |

## 1. 领域、来源和路由（DOM-01…04）

**复用** [core 入口](<D:/projects/dsh-superagent-prototype/src/core/index.ts#L1-L10>)、[事务及角色分面](<D:/projects/dsh-superagent-prototype/src/core/engine.ts#L19-L48>)、[核心 ports](<D:/projects/dsh-superagent-prototype/src/core/ports.ts#L12-L83>)与[订阅扇出](<D:/projects/dsh-superagent-prototype/src/core/intake.ts#L19-L61>)。抽取原型 `src/core` 和内存测试，不安装原型根包，不复制专用部署入口、旧数据迁移、硬编码工具或恢复话术。默认规则从明确 DSH 请求起步，未注册或禁用的来源拒绝。保留 `off / observe / auto` 的领域含义，但 P0 不提供面向用户的自动接单实现或开关。

- `submitTicket(requestId, workspaceRef, title, objective, allowedScope, deliverable, acceptance)`：仅可信 DSH 人类操作；存 `(实例, 来源实例, 可信主体, requestId)` 与包含操作和目标的规范化载荷摘要。每次重放仍核对调用者，避免借回执泄露已失权的资源。同号同载荷回原收据；异载荷冲突。提交成功表示已记录，不承诺 Worker 已启动。显式请求信息齐备则走原型显式准入与决定入口，无需启动 Router 模型；在一个事务保存 Trigger/Decision/Ticket/Mandate/首个 Assignment/启动 effect。模棱两可的来源走持久候选，模型判定在事务外，结果在事务内校验当前 Eval 与策略版本再提交。
- `addInput(requestId, ticketId, text, deliveryMode)`：从选中工单、显式结构化引用或已授权来源获得目标，不能按字符串标题猜测。先确认当前主体对目标工单的操作权与 Mandate 状态；合格输入按 `inputId` 落盘并直通，不等 Router。有明确跨项目／范围扩大时不批准额外能力；自然语言语义不确定时可要求澄清或由 Worker 交回，**强制权限靠工具／路径／环境检查，不靠文本分类保证**。来源身份用来源实例内的稳定 ID，`user/message` 类型本身不是认证凭证。
- `Subscription` 仅决定候选送达；普通对话订阅与仅上下文订阅有别。多线程命中同一工单时只投一次；仅上下文不会复开；在授权范围内按当前规则复开普通已结束单，明确人工停止后的单不能靠外部消息自动复活。先验证全部负责工单均交回／释放，再重新 Eval，记录已交回对象与产生日志，防循环。
- 手动起单使用独立 Thread，不绑定整个 Router 会话。定向输入复用 `Tickets.addInput` 与处分记录，不直接调用会额外订阅该 Trigger 全部 Thread 的 `Engine.attach`。定向跟进交回后只允许澄清或建议另开工单；新单要有新确认、新 Trigger 和新 Mandate。复用原型从候选送达到模型超时的计时规则，同时给投递失败单独设预算，不让“未送达”永久等候。见[原型 attach](<D:/projects/dsh-superagent-prototype/src/core/engine.ts#L101-L120>)和[评估期限](<D:/projects/dsh-superagent-prototype/src/core/evals.ts#L30-L63>)。
- 工单状态、尝试状态、输入回执和交付状态分开。原型 `ready` 不能无条件保留为工单终态；通用版通过规则选择自动交付或待人工验收。后续投机执行用测试过的现有执行／产物流，不因预分析授权而自动发布或扩大写能力。

## 2. DSH 会话、执行环境和停止（EXE-01…03）

**复用**普通顶层 Session、角色 preset、Workspace 登记、Agent inbox、Session 查询与持久化、Jobs、宿主 `fs/subprocess/sandbox`。保留原型 [AgentDelivery](<D:/projects/dsh-superagent-prototype/src/app/delivery.ts#L40-L85>)的消息 ID 和查重逻辑，校准当前 DSH API，不移植原型的默认全权限、环境脚本、全局 PATH 或专用账号。先明确三个 ID：`ticketId`（业务）、`sessionId`（DSH 会话）、`assignmentId + epoch`（本次执行围栏）。

1. **开工**：事务先预留会话绑定与 Assignment，后台核对环境和当前授权，再尝试恢复已知 ID。首次创建时核对返回 Session ID、真实目录和角色；不允许 DSH 分配了替代 ID 还按原绑定认领。DSH [同名创建可能另分配 ID](<D:/Program Files (x86)/DeepSeek Harness/resources/app/dsh/node_modules/@deepseek-ai/dsh-api-session-controller/src/agent.ts#L212-L232>)；写竞争先重新查询原绑定，不能用新 Session 掩盖。会话缺失、归档、工作区不同或权限能力不齐返回明确阻塞。
2. **运行**：Router 顶层 Session 只负责判断和解释；每单一个主 Worker 顶层 Session，不依赖 Router 活体。`queue`/`steer` 借用原生 `followup`/`steer`；`inject` 不负责启动。回执绑定目标 Session、消息 ID 和当前 Assignment；普通直接聊天、fork、角色/权限切换不应获得写工单或额外权力。尚未验证原生聊天边界前，P0 只从工作台定向写入，打开原会话用于查看。可选子智能体只做单内工作，不继承超出 Mandate 的权限。
3. **环境**：首版普通目录可开工，无 Git 前置；按实际 provider 做能力发现和策略组合。工作目录不是沙箱，限制工具名也不是限制语义。首发只启用可证明的最小工具许可；命令、提权、网络、浏览器/桌面等不由通用 preset 默认开放。目标规范化与校验必须在执行世界，文件能力、进程和沙箱对同一执行世界生效，拒绝越界或能力缺失；不能拿平台“部分约束”当读取隔离。Git worktree 和 SSH 不在本轮搭建，未来优先复用宿主提供方。
4. **停止与重试**：先把停止意图持久化并禁止新调用/派发，再请求取消 Worker 轮次及授权范围内的相关 Jobs；直到观测结算，事实仍是“停止已请求”或“无法确认”。新 Assignment 只能在旧一轮已对账、不再使用相冲突资源后启动；迟到报告/旧交付无权变更现态。

- **宿主接线候选**：先验证 [Agent 工厂的确切身份、`setup` 与冷恢复](<D:/Program Files (x86)/DeepSeek Harness/resources/app/dsh/node_modules/@deepseek-ai/dsh-agent/src/index.ts#L401-L435>)；Session ID 串行和宿主持久写句柄两道防线。使用 Session Controller 时，工作区挂接失败不得重开会话。写围栏以持久 Session header 的 cwd 为根，不是临时 cwd；[宿主文件写围栏不等于读取围栏](<D:/Program Files (x86)/DeepSeek Harness/resources/app/dsh/node_modules/@deepseek-ai/dsh-fs-sandbox/README.md#L26-L52>)。
- **可选生命周期细节**：区分停止活动、结束工单和归档会话。[DSH 强制归档](<D:/Program Files (x86)/DeepSeek Harness/resources/app/dsh/node_modules/@deepseek-ai/dsh-workspace/src/index.ts#L365-L430>)先落归档再请求停止，不能作为停止结算；解归档不自动复开。启用内部子智能体时，[整树 `drainDescendants`](<D:/Program Files (x86)/DeepSeek Harness/resources/app/dsh/node_modules/@deepseek-ai/dsh-subagent/src/manager.ts#L285-L297>)会封住当前活根实例，因此只用于退场；恢复时仍用同一持久 Session ID。若不能确认在途子级已停止，阻塞下一尝试，不默默放行。

宿主证据：[Agent 投递与取消](<D:/Program Files (x86)/DeepSeek Harness/resources/app/dsh/node_modules/@deepseek-ai/dsh-agent-loop/src/agent.ts#L171-L202>)、[Job 所有权及重启边界](<D:/Program Files (x86)/DeepSeek Harness/resources/app/dsh/node_modules/@deepseek-ai/dsh-jobs/README.md#L26-L57>)、[共享执行世界与沙箱](<D:/Program Files (x86)/DeepSeek Harness/resources/app/dsh/node_modules/@deepseek-ai/dsh-sandbox/README.md#L52-L86>)。当前版关停/并发重开、native chat 旁路与三平台约束仍需真实验收。

## 3. 存储、Outbox、恢复和 Watchdog（DAT-01…03）

**复用**原型的 [事务与 afterCommit](<D:/projects/dsh-superagent-prototype/src/app/store.ts#L133-L162>)、[Effects](<D:/projects/dsh-superagent-prototype/src/app/effects.ts#L57-L88>)、[Passes](<D:/projects/dsh-superagent-prototype/src/app/passes.ts#L22-L68>)与 [Outbox](<D:/projects/dsh-superagent-prototype/src/app/outbox.ts#L26-L50>)。单 Host 复用 SQLite 同连接与单写者，新的专用状态目录、schema 版本与备份；可先用原型 JSON 行与索引，不新造队列。工单/效果/回执的一次事务之后才运行 handler；后提交通知不是可跨重启的存储。DSH Storage Domain [没有跨表事务](<D:/Program Files (x86)/DeepSeek Harness/resources/app/dsh/node_modules/@deepseek-ai/dsh-storage-domain/README.zh.md#L139-L148>)，不作为这条事务链的直接替换。

| 断点 | 重启时先查 | 处理 |
|---|---|---|
| 工单事务提交前 | 业务行与 effect 都不存在 | 同号可重新提交，不会留幽灵工单。 |
| 事务提交后、Worker 首次唤醒前后 | 持久绑定、实际 Session 与 inbox/记录 | 用预留 ID 对账；无证据且安全才重试，否则阻塞。 |
| 跟进已进收件箱，结果尚未落库 | 相同 `messageId` 的待处理 inbox 与持久历史 | 补投仍用原 ID；已进入历史不再发成新的业务请求；没有明确响应时不显示“已读”。 |
| 工具、外发或产物操作已发起，结算记录缺失 | Job/执行世界、外部幂等键和效果后置事实 | 已完成补收据；可安全重复的才重试；不可判定时等待人工处理，不能自动重做。 |
| 停止后或旧 Assignment 迟到，最新候选已变化 | 当前 epoch、工单版本和候选版本 | 只保留审计；不能复活或验收过期交付。 |

恢复顺序：先独占状态目录、暂缓派发，按已知 Session ID 查角色和目录，然后从最后确认的 `seq` 分页回放，以持久事件和恢复后 inbox 对账同一 `messageId`。回执和游标同事务推进；日志缺口或不可读不是“尚未发送”的证据。需要持久确认时对确切 Session 验证 `session/flush` 和持久后端；实时事件、inbox 认领和写入历史都不证明模型已应答。先按目标查询后置事实，再恢复安全效果。参见 [DSH Session 持久契约](<D:/Program Files (x86)/DeepSeek Harness/resources/app/dsh/node_modules/@deepseek-ai/dsh-session-persistence/README.md#L36-L67>)、[宿主入历史先于请求模型](<D:/Program Files (x86)/DeepSeek Harness/resources/app/dsh/node_modules/@deepseek-ai/dsh-agent-loop/src/agent.ts#L468-L499>)。

效果执行是至少一次尝试，不是任意副作用恰好一次。原型 `seq + generation` 保护队列行，并不代表业务 `epoch` 已保护；两者各用各的。可重试要有持久预算；等容量/环境的延期不计失败；永久错误和未知结果不盲目重试。Outbox 同目标的普通通知可在前项数次失败后放行，顺序依赖的操作不能越过未知前项；撤回不能取消已出站副作用。

内部健康呈现存储可写性、队列最老等待、最近成功对账、未结算停止与未知效果；正常等人/等设备不算进展故障。独立 Watchdog 后续在不同失效域只读健康摘要，不打开主库、不成为第二写者，连续失败才去重通知，尊重人工停机；主 Host 不可达不能擅判工单卡死。同 Host 的 DSH Schedule 不能监控其自身宕机。

## 4. 追溯、交付、授权入口（DEL-01 / UI-01…02）

- **复用上下文**：原型[评估上下文读取器](<D:/projects/dsh-superagent-prototype/src/app/assessment.ts#L89-L129>)可保留分页/限额和引用模式；DSH [Session Reference](<D:/Program Files (x86)/DeepSeek Harness/resources/app/dsh/node_modules/@deepseek-ai/dsh-session-reference/README.md#L26-L42>)用于有界、非授权上下文。插件只给 `Trigger → Thread → Ticket → 产物/会话` 的关系和逐跳授权，不做第二套全文库。大内容引用不泄露超范围路径或会话存在性。
- **交付**：`ready` 记录候选 revision、产物类型与宿主引用、验收规则版本和独立证据。Worker 带当前执行绑定报告，人工只对指定 `candidateRev` 与 `expectedVersion` 审核；已更新即 `version-conflict`，返回最新快照摘要供复核，不隐式通过。P0 主要是报告和文件，原生显示/预览优先，不将文件链接当验收证明。
- **问题与原生接线**：Engine 持久保存 `questionId + questionRev + assignmentId/epoch`；人类答复只改这一个当前等待项。可选复用顶层 Session 的[原生问答](<D:/Program Files (x86)/DeepSeek Harness/resources/app/dsh/node_modules/@deepseek-ai/dsh-user-questions/README.md#L25-L40>)；进行中只能走原请求入口，continued 才走原生 `answer`。原生计划批准不是工单验收。首版不自建附件上传：如启用宿主输入附件，暂存回执只对绑定的 Session 生效，不能直接跨 Router/Worker；出站候选优先复用 [DSH 产物查看](<D:/Program Files (x86)/DeepSeek Harness/resources/app/dsh/node_modules/@deepseek-ai/dsh-client-ui-deliverables/README.md#L32-L39>)，不依赖执行轮次尾部卡片一定已出现。原生引用必须绑定不可变版本或再次核对摘要；不接受客户端任意绝对路径。
- **Remote**：拟议 `listTickets/getTicket/health/observe` 只读，`submitTicket/addInput/answer/stop/retry/reopen/review` 改写；P0 缺乏业务需求时，可先用分页读 + 可取消的可见页刷新，已用宿主推送的地方不再轮询。每次动作须经共同的 Host 授权服务，校验真实 invocation 主体与资源，而非 UI 参数；前端发 `requestId` / `expectedVersion` 用于幂等及防陈旧。高权确认、策略编辑与验收只由有权人触发，Worker 的报告接口不执行这些动作。原生传输优先 [Typert Gateway](<D:/Program Files (x86)/DeepSeek Harness/resources/app/dsh/node_modules/@deepseek-ai/dsh-api-gateway/README.md#L25-L39>)；外部 bundle 的生成描述符接线仍列为联调风险，不为此引入 iframe、token 代理或独立服务器。
- **可迁移测试**：从 HiSeax 借本地来源去重/防环测试，从 LittleChenLiya 借候选摘要绑定、缺证据不能通过、装包闭包测试；不把它们的二套 Run/子任务引擎带入。工作台反馈细节见[UI 规范](03-workbench-ui.md)。
