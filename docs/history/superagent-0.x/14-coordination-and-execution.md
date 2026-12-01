# 14 · Router 同单协调与执行状况（0.3.0）

## 参考和取舍

| 来源 | 核对结果 | 在本插件中的取舍 |
| --- | --- | --- |
| DeepSeek Harness 团队发布的 [SuperAgent 研究原型](<D:/projects/dsh-superagent-prototype/README.md#L1-L9>) | [Intake](<D:/projects/dsh-superagent-prototype/src/core/intake.ts#L19-L60>) 按来源、会话和稳定触发 ID 去重并分派；[Engine](<D:/projects/dsh-superagent-prototype/src/core/engine.ts#L89-L120>) 区分路由决定和同单绑定；[Outbox](<D:/projects/dsh-superagent-prototype/src/app/outbox.ts#L22-L50>) 区分事务接纳、后续外部投递和回执。原型说明它不是官方产品，也不等同文章中的内部系统。 | 复用单 Host 与现有 SQLite 工单状态；同单答复精确绑定，不把所有对话监听当路由。通知跟业务状态一起登记，另经原生 Session 送达。 |
| 第三方 [Windows SuperAgent](<D:/projects/dsh-windows-superagent/README.en.md#L27-L63>) | [看板投影](<D:/projects/dsh-windows-superagent/packages/dsh-windows-superagent/src/app/board.ts#L17-L38>) 独立概要数据；[真实动效](<D:/projects/dsh-windows-superagent/packages/dsh-windows-superagent-board/src/web/tokens.css#L782-L853>) 用曲线和运行高光；其 [看板路由](<D:/projects/dsh-windows-superagent/packages/dsh-windows-superagent-board/src/index.ts#L150-L179>) 另有写操作，部分状态被合并。 | 借鉴动效和工作台布局，不移植按钮、合并状态、桌面专用工具或插件代理。 |
| [Temporal Event History](https://docs.temporal.io/encyclopedia/event-history) | 持久历史记录确认的事实；命令与事件不是同一种对象。 | 从 DSH 原生回合和通知投影执行状况；不复制原生会话，不用读模型驱动业务重放。 |
| [LangGraph Interrupts](https://docs.langchain.com/oss/javascript/langgraph/interrupts.md) | 暂停后恢复须定位同一持久线程及问题，恢复可能重跑副作用。 | 已提交的问题 ID、修订版和原 Router 会话是续跑边界，复用已有 Worker 投递、版本与幂等机制，不增加第二个 checkpoint 存储。 |

## 功能与边界

- **任务看板**：按待处理、处理中、已结束和全部筛选，只读查看报告、历史和凭据之外的执行信息。
- **执行状况**：显示 Router 与 Worker 的原生回合以及确认派发、追问通知、答复登记和交付通知。当前有可证实的活回合才动；冷态未关闭的尾部、过期快照和丢失轨迹不会闪动。时间线是有限的原生历史投影，不是全量日志、思维过程、工作流编辑器或外部模型的运行保证；最多返回最近 16 条执行记录，每条最近 32 个点。旧单没有原 Router 绑定时，保留可证实的 Worker 历史，不补造 Router 历史。
- **Router**：接收明确报告请求；当 Worker 追问，宿主把问题与专用答复指令投到原 Router 会话。按提示在原会话使用 `SA-ANSWER <工单 ID> <问题 ID> <问题版本> -- <答案>`；错会话、错问题和过期版本不续跑。Worker 回写后在原会话提示报告待验收。执行状况和任务看板浏览器接口都只读。没有自动验收、外部通知、来源监控、多人授权或新的 Worker 工具。

## 验证

- `npm test` **54/54**、零跳过，含 [安装版原生 Router 闭环](../../tests/integration/router.test.js)、[活动投影](../../tests/integration/activity.test.js)、数据库 v1→v2 迁移、通知 flush 回执丢失后不重复、过期与错会话答复拒绝。测试确认不增加 Router 模型调用，同一 Worker、Assignment 和代次续跑。
- 装包后，在独立的真实 DSH Web `0.2.2-rc.5` 中，用本地确定性模型实测虚构市集：从原生标准模式切到 Router，发起工单；原 Router 会话出现第 3 版问题通知，展开原生通知可见命令；发出 `SA-ANSWER` 后仅一张原工单进入第 6 版待验收，正文含答复，输入回执标记「Worker 已回应」，原会话显示报告待审。执行页观察到 Worker 动画与双方退出运行后的静态历史，能跳转关联工单并返回恢复焦点。已有原生通知折叠，完整问题及命令需展开；原生无模型答复回合部分元数据可能单列为未关联活动，已确认的答复事件仍绑定原工单。
- [任务看板](evidence/workbench-v030-task-board.png) · [运行实时画布](evidence/execution-v030-running.png) · [原生 Router 追问](evidence/router-v030-question.png) · [完成后的双角色轨迹](evidence/execution-v030-history.png)。
- [0.3.0 安装包](../../local-dsh-superagent-0.3.0.tgz) SHA-256：`754496FDACE32049E3D7D2345E986DD48278FAF70DA7A3D3FCDFB2878D576837`。实际安装的 Client、Host、Router、活动与领域存储文件均与发布构建内容相同。临时 Web 和数据已清理，未改常用配置。
- 本版本没有使用外部真实模型重新测试新增的问答回合；[0.2.0 DeepSeek 实测](13-router-real-model-e2e.md)只证明当时的派发和交付。0.3.0 也未实测移动窄屏和 200% 缩放。冷态原 Router 若未加载，通知保持待投递；不会转投、隐式启动 Router 或向外发消息。
