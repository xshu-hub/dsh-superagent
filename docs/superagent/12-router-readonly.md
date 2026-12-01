# 12 · Router 派单、只读工作台（0.2.0）

此版本在一级标签和 Windows 风格执行画布上调整工单入口。前序文档里的工作台「新建」「答复」「验收」「停止」「重试」是当时的实现，不再是此版本的客户端契约。

- **派单**：在 DSH 已注册的工作区里开启新会话，在发送首条消息前选择 **SuperAgent Router**。直接描述报告需求并给出已知事实；Router 使用原生工具提交，宿主将会话与工作区绑定，并复用现有工单、队列和 Worker，而不是从 Web 表单接受人工填写的字段。
- **查看**：点击 DSH 侧栏 **SuperAgent**，使用「待处理」「处理中」「已结束」「全部工单」。详情保留正文、活动、历史验收、状态、可暂停的执行画布，对工单没有变更动作。浏览器 Typert 契约是 `superAgent/list`；所有旧写方法从契约移除。
- **边界**：Router 只派发文字报告，不是多用途自动化工具；不访问工作区文件，不运行命令，不订阅外部消息。准入检查的是原生 owner 消息、专用会话与已注册工作区，不把 owner RPC 当成独立的人类身份证明。宿主用会话与请求键去重，模型不能指定工作区、覆盖原请求或替 Worker 验收。旧工单和历史记录不迁移、不补造。Router 当前不处理答复、通过或退回、停止或重试。待确认状态会照实保留，模型生成候选报告不会自动验收。

## 验证

- `npm test` **41/41**、零跳过（`DSH_INSTALL_DIR` 指向已安装的 `0.2.2-rc.5`）。[Router 集成](../../tests/integration/router.test.js)覆盖普通会话、引用和调度等来源不能派单、原生模式选择、工作区绑定、重复请求不新开工单、拒绝非派单工具、真实 Worker 回写。浏览器 [strict Gateway 回归](../../tests/integration/native.test.js)确认旧写入方法无法调用。
- 实装测试：在独立 DSH Web profile 中，从默认「标准模式」通过原生模式选择器切到 SuperAgent Router，再发送虚构市集报告需求。本地确定性模型调用真实 Router 工具，返回「已排队」和工单编号；同一工单在工作台「处理中」显示运行，在 Worker 交付第 3 版报告后切换到「待验收」，执行详情的工单 ID 与派单回执一致。未改动常用 profile；测试服务与数据已清理。本轮未调用外部模型。
- [Router 回执](evidence/router-v020-native-receipt.png) · [只读执行画布](evidence/workbench-v020-readonly-canvas.png) · [只读报告详情](evidence/workbench-v020-readonly-report.png)。
- [0.2.0 安装包](../../local-dsh-superagent-0.2.0.tgz) SHA-256：`7335DCC86C66940B8675A80BD181B9B0140032CF28023C865766C2FAD03E5D65`。实装 Client、Host、Router 和 RPC 文件的哈希均与构建源一致；Client SHA-256 `53ED162C4A065A6785AAB7B5893EB3BCE4C52A2997DBCFA621DE62DF1BD96279`。
