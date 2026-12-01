# 04 · 决策、实施与验证

设计评审稿 v0.1。范围见[需求](01-requirements.md)，实现见[模块方案](02-architecture.md)，界面见[工作台规范](03-workbench-ui.md)。

## 已定取舍

| 决策 | 选择 | 否决的替代／何时重开 |
|---|---|---|
| D01 核心与许可 | 固定官方原型 `8c32a9d`，抽领域核心、事务共享部分与测试；记录来源、保留 MIT 版权和许可。 | 不运行完整原型，不拼入 LittleChenLiya Run/DAG。仅在有实际复用者时再开放 SDK。见[原型 Core 入口](<D:/projects/dsh-superagent-prototype/src/core/index.ts#L1-L10>)和[许可证](<D:/projects/dsh-superagent-prototype/LICENSE#L1-L15>)。 |
| D02 业务范围 | 多平台通用；首个来源 DSH；普通目录、文件与报告跑通。不做 GitHub 集成。 | 不把关闭 Watcher 当成移除依赖，也不为被排除的平台业务保留设置或专用插件。环境提供方的额外能力需真实验证。 |
| D03 运行拓扑 | 单 Host、独立顶层 Router/Worker、单写者 SQLite + Effects。 | 不开并行的工单库和会话库，也不引入分布式租约/队列。只有第二个真实运行环境提出需求后设计租约等。 |
| D04 前端 | DSH 原生 Slot；复用原型骨架、宿主主题/文件预览；按用户注意力组织。 | 不做 iframe、独立 SPA、无业务效果的仪表盘。Typed Remote 的外部 bundle 接线未验证，先做最小真实读写探针，不以自制 HTTP 绕过权限。 |
| D05 接受与恢复 | 宿主业务与执行两道授权；一次只认可当前尝试，等待确定证据后恢复。 | 不把 UI 客户端状态、模型提示、目录存在、`idle` 或 Job 缺失当作结算证据。 |
| D06 UI/数据 | 证据、业务状态同步推进，不先做看起来完整却不能操作的假后台。 | 先落最小真实链路；生产工作台不带 mock 状态或虚构数字。 |

## 实施工作包（未来，不是本轮已做）

1. **G0 宿主探针**：在隔离测试 profile 验证外部 bundle Remote 严格描述符（Host/Browser）、可信身份、原生会话打开和权限变化、顶层 Worker 持久绑定、Session 并发冷恢复、普通目录能力。出现缺失须映射成“不可用”，不能降低授权。依据 [DSH Gateway](<D:/Program Files (x86)/DeepSeek Harness/resources/app/dsh/node_modules/@deepseek-ai/dsh-api-gateway/README.md#L25-L39>)。
2. **G1 领域与持久化**：保留原型核心测试和 SQLite/Effects 测试的行为，补手动直派、定向输入、交回、条件验收与故障注入。命令入口、效果和工作台投影只在此之后使用；不另建调度器。可移植[核心测试](<D:/projects/dsh-superagent-prototype/tests/core-engine.spec.ts#L74-L88>)、[Effects 测试](<D:/projects/dsh-superagent-prototype/tests/effects.spec.ts#L85-L147>)和[投递持久屏障测试](<D:/projects/dsh-superagent-prototype/tests/delivery.spec.ts#L89-L117>)。
3. **G2 UI＋真实纵切**：工作台建单 → 原 Worker → 跟进回执 → 文件/报告 → 候选版本验收。用受限工作区、确定性模型替身复现竞态，再用真实模型做一次易于回退的默认流程。UI 与真实 Host 共同验收；不使用预览页面代替真实插件。
4. **G3 打包／跨平台**：锁定依赖、类型检查、单测、构建和装包闭包；验证 `engines.dsh` 与实际预发布兼容性、patch/locale/icon/许可、Host 和浏览器入口、Remote 描述一致。只在确有验证的版本和平台宣称支持。参考[官方装包清单](<D:/Program Files (x86)/DeepSeek Harness/resources/app/dsh/node_modules/@deepseek-ai/dsh-agent-preset/skills/dsh-doc/references/host-plugin.md#L29-L54>)及[迁移友好的闭包测试](<D:/projects/dsh-superagent/test/pack.test.mjs#L10-L33>)。
5. **后续另立验收**：第二事件来源、观察模式、远程执行、外部 Watchdog。按稳定性及实际需求开发，不进入基础包强依赖。

## 需求追踪与验收矩阵

产品场景状态统一为 **待实施/待验证**。隔离环境的 G0 底层动态证据、Windows 子进程阻断与仍待联调的事项另见[宿主验证记录](05-g0-host-verification.md)；不替代下面的产品测试。

| 测试 | 覆盖需求 | 场景与可验收结果 |
|---|---|---|
| AT-01 明确派活与幂等 | DOM-01/02、DAT-01 | Router 忙/模型未就绪时，合法直接提交仍持久接纳；同键同载荷一单一首派，同键异载荷冲突；事务前中断零效果。 |
| AT-02 定向与权限 | DOM-02/03/04 | 两张同名工单，只给指定单投一次，不开 Eval；未授权人、禁用来源、引用文档伪指令不投；过期候选、仅上下文订阅不复开；交回不得自动开新单。 |
| AT-03 绑定与门禁 | EXE-01/02、DOM-03 | 两处并发恢复、有归档／角色／cwd 冲突时只有一个正确写者；直接对话、fork、改权限等不能绕过已绑定工单。普通目录运行、中文/空格路径、符号链接或重解析点越界需各平台确认。 |
| AT-04 运行与停止 | EXE-03、DAT-02 | Agent idle 仍有 Job 不结算，接受停止请求不提前写已停止；旧 epoch 迟到回报只留审计，不更新本轮；Host 重启不复活人工停止。 |
| AT-05 恢复与外部未知 | DAT-01/02/03 | 注入故障点：事务前后、目录创建、入队、认领、入历史、产生回报后；两次重启期间对账无重复建单/历史。假外部服务收件后丢回执：可幂等目标按同键查询／重试，不可判定的动作停在需人工。 |
| AT-06 证据与权限 | DEL-01、DOM-03、UI-02 | 旧问答/候选版本拒绝；机器证据缺失或失效不能通过机器检查；文件不存在/越界/无桌面给准确反馈，不泄露路径或凭据；人工通过不能被 Worker 工具模拟。 |
| AT-07 真实工作台 | UI-01/02、DEL-01 | 从左栏打开，在不用 Worker 会话的情况下建单、补充、答复、读产物、验收；同名不误投，Back 保留筛选/滚动/焦点。深浅色、窄宽、200% 缩放与键盘可达；离线及过期回执不作伪。 |
| AT-08 发布闭包 | REL-01 | Windows/macOS/Linux 独立矩阵用打包制品通过已声明能力；无 GitHub 组件、`gh`、Git 仓库或网络集成凭据仍能开工。记录实际测试 DSH 版、provider、制品摘要和结果。 |
| AT-09 外部 Watchdog（后续） | DAT-03 延伸 | 主 Host 停止时外部观察者仍运行，能区别人工停机、单次异常、连续故障和正常等待；不靠模型判定真实完成，不写第二份工单账本。 |

## 本次归档证据与边界

| 工作线 | 子智能体 | 归档位置 | 证据类型 |
|---|---|---|---|
| 工单、事件与授权 | `domain-events` | [模块方案](02-architecture.md) §1 | 固定原型源码与领域契约；无实现运行 |
| 宿主、跨平台与取消 | `host-execution` | [模块方案](02-architecture.md) §2 | 当前 DSH 安装源码与 Inspect；无宿主业务调用 |
| 持久化、恢复、健康 | `storage-watchdog` | [模块方案](02-architecture.md) §3 | Store / Effects 等源码、DSH 持久化契约 |
| UI 参考与交互 | `workbench-ux` | [工作台规范](03-workbench-ui.md) | 官方参考文档；主智能体补看官方示意图和 DSH 浅色界面。独立复核补了旧问题冲突、人工验收与机器检查解耦、移除列表项后的回焦。 |
| 业务操作、交付及验收 | `delivery-validation` | [模块方案](02-architecture.md) §4、本页 | Host Remote、宿主交付、发布/验收证据源 |

**尚未证实**：外部 bundle 的 strict Remote 构建接线、原生会话绕行防护、三平台实际约束、候选证据生产、产品的浅/深色/响应式及端到端体验。没有实现、安装、启动新宿主、修改 profile、运行项目测试或建立自动化计划；两张现代产品图与 DSH Shell 仅作为设计观察。
