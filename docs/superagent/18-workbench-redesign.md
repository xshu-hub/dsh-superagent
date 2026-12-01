# SuperAgent 0.6.0 — 工作台前端重构

## 对照与取舍

| 参考 | 观察 | 转为本版验收项 |
| --- | --- | --- |
| [Multica 的真实任务看板](https://raw.githubusercontent.com/multica-ai/multica/47f6e970/docs/assets/hero-board.png)、[运行文档](https://multica.ai/docs/zh/tasks) | 等高浅色状态列先建立扫描框架，卡片按编号、标题、摘要和底部信息组织；工单和一次执行是两件事。 | 默认四列且有明确空列，异常单独呈现；卡片只展示已有工单字段，无新建、拖动、代理头像或伪造人员。窄内容区两列再一列，不照搬横向滚动。 |
| [Linear 工作视图和 Peek](https://linear.app/docs/custom-views.md) | 过滤和工单浏览是不同层级；临时阅读不必离开列表。 | 列表保留查询/分组及分栏预览；预览、完整工单、原生会话各自分工。返回工单列表恢复位置和焦点；窄窗口优先单列。 |
| [Langfuse 轨迹示例](https://langfuse.com/docs/observability/overview) | 所选记录与右边的执行证据同屏，事件结构比装饰图更有用。 | 左边按实际运行记录导航；右侧以时间、角色、事件表为主，状态图降为辅助。没有时间跨度、指标和工具级明细的证据就不画假图。 |

对照旧版同一 DSH 宿主的 [任务看板](<evidence/v040-task-board.png>)、[运行路由](<evidence/v040-run-routing.png>) 和 [报告详情](<evidence/v050-same-worker-report.png>)：旧版三页视图都有近似的线框容器，空列没有稳定形态，列表预览存在但视觉上主次不足，角色发光图比历史证据更抢眼。本次借鉴界面结构，不移植参考项目代码或资产，也不追求像素复制；继续使用 DSH 浅色/深色主题变量。

### 实施边界

- 沿用 DSH 侧栏；三个页签不变，Router 入口仍在页头并跳转唯一原生聊天。工单只能由 Router 创建，工作台仍然不派单、不编辑、不自动发送。
- 使用统一的蓝色交互强调、少层级的中性色面和语义状态色。详情页顶部标明真实工作区与工单编号，正文优先展现当前问题或交付结果，之后保留工单目标与验收条件。运行页只展示 Host 已确认的角色快照和历史，保留暂停及系统减少动态模式。
- 不改 Host/DB/RPC 权限，不引入 UI 库或网络字体。验证使用隔离 profile 和本地确定性模型。

## 实装验证

- 安装 [0.6.0 制品](<../../local-dsh-superagent-0.6.0.tgz>) 至隔离 DSH `0.2.2-rc.5` Web profile；安装后的 Client bundle 散列与构建目录一致。全量 **81/81** 自动测试通过，无跳过。
- 对照旧版截图检查实际页面。在独立 Chrome Chromium 实测 `1264×805` 桌面、`680×780` 窄窗、`390×844` 手机宽度（浏览器模拟，不是实体手机），三种尺寸未检测到横向溢出；深色检查了报告详情。运行中样例经过实际 Router/Worker 链路，动画暂停与系统减少动态策略在浏览器验证，未做动画录像或跨浏览器验证。
- 交互回归：跨工作区筛选；方向键切页签；打开预览、Escape 关预览并返回原行焦点；搜索无结果及清除；Router 工作区选择面板位置；原生答复准确预填，未发送，回工作台恢复原问题。
- 实装校正：避免工作区下拉撑满并挤走计数；待验收从低辨识度灰色改为与运行蓝区分的柔和紫；Router 选项展开在固定入口下面，而不是挤在品牌标题同一行。保留 DSH 原生侧栏和其窄屏折叠行为。
- 没有给日常 profile 安装或升级插件。准备时一次 `dsh web --help` 探测触发 DSH 刷新了独立 Web profile 的[生成根配置占位文件](<C:/Users/59535/.dsh/profiles/web/cordis.yml>)；没有改其用户补丁、账号配置或插件清单。后续安装、浏览和验证均用隔离目录。

## 真实截图

[桌面任务看板](<evidence/v060-task-board.png>) · [工单列表和预览](<evidence/v060-ticket-list.png>) · [运行路由](<evidence/v060-run-routing.png>) · [Router 入口](<evidence/v060-router-handoff.png>)

[答复详情](<evidence/v060-question-detail.png>) · [报告详情](<evidence/v060-report-detail.png>) · [深色报告](<evidence/v060-report-dark.png>) · [窄窗轨迹](<evidence/v060-routing-compact.png>) · [手机宽度看板](<evidence/v060-board-mobile.png>) · [手机宽度工单](<evidence/v060-question-mobile.png>)

[视觉验证记录与 SHA-256](<evidence/v060-visual-evidence.json>)
