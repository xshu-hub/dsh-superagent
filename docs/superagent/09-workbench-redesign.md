# 09 · SuperAgent 工作台重设计（0.1.1）

## 参考与落地

[0.1.0 浏览器实拍](evidence/web-real-model-accepted.png)的问题是概览与详情在同一屏均分空间、原始工单标识太抢眼、报告长时关键动作容易在屏外。新版保留 DSH 原生侧栏、主题和工作台 Slot，调整的只是信息结构和客户端交互。

| 来源 | 取舍 |
|---|---|
| [Multica 工单详情与运行记录](https://multica.ai/docs/tutorial#the-first-issue-build-the-site) · [官方活动截图](https://multica.ai/docs/_next/static/immutable/media/quickstart-run-result.14pfehv2d_pdy.webp) | 选中工单后离开看板视图，让标题、报告与回执成为主内容；右侧放状态、工作区、目标、验收条件及折叠执行资料。只显示本产品有真实数据的回执，不模拟人员、聊天、时间戳或运行日志。 |
| [Windows SuperAgent 看板实拍](<D:/projects/dsh-windows-superagent/docs/screenshots/board-overview.png>) · [待人工分组](<D:/projects/dsh-windows-superagent/docs/screenshots/board-needs-person.png>) | 借鉴分组和计数，按「待我处理／处理中与排队／最近结束」排序。每栏预览最多 5 单，可跳到同组筛选；不照搬团队关系图、光效、固定宽度和 iframe。 |

- [实现入口](../../src/client/index.js)包含看板、全部工单、创建与导航；[详情组件](../../src/client/detail.js)包含报告、属性、活动和验收入口。工单号仍可搜索，并可在执行详情查到，但不占卡片。右侧栏按实际主区宽度降为单列；主题来自宿主。没有 GitHub 功能、第三方品牌资源或新增依赖；不改 Host 数据和授权合同。
- 两张 **1536×1024** 生成设计目标：[看板](design-targets/board.png) · [详情](design-targets/ticket.png)，均为虚构数据的视觉规格，不是产品截图。实现对比的是主区结构、排版、密度与层级，不主张像素级一致（实拍尺寸、宿主边栏宽度、示例文案均不同）。
- 独立源码和实拍复核后：让新建在详情变为次级操作；输入边界使用更有辨识度的主题标签色；用箭头提示整张卡可开，溢出分组用明文「查看全部」；验收进入时回焦报告，表单放在报告后，决策前并列绑定版本与验收条件。未知提交同时锁住两处取消入口，仍提供原请求重试。

## 实际验证

Windows、Chrome，真实 DSH Web `0.2.2-rc.5`，独立临时 profile 和无凭据的本地确定性模型。通过 DSH CLI 安装打包制品，不使用静态预览或 DOM 模拟代替浏览器。最终安装后的 `dist/client.js` 与发布构建字节一致；未改用户现有配置。测试服务、临时数据和登录入口已清理。

| 观察项 | 证据 |
|---|---|
| 看板六类工单状态与筛选 | 预置的是通过真实宿主创建、派发和结算的工单；观察到待答复、待验收、执行中、排队、已验收和已停止。点击分组计数进入已有筛选的列表，焦点进入搜索；按标题缩小结果，打开详情并返回时观察到焦点回到入口。 |
| 页面操作 | 浏览器新建「海盐读书会」并收到报告；「巡游节」追加要求后，活动显示「Worker 已回应」，从版本 3 更新到版本 6，经明确确认后已验收；另一个「星帆书展」从 Worker 提问进入答复并生成候选，最终打包版在新版表单通过其版本 6。 |
| 实拍与键盘 | 浅／深色的看板、详情实拍均为 **1264×805**。复核了验收表单在报告及条件之后、确认窗标出版本且初始焦点在取消；中间版本实测 Esc 取消并回到确认发起按钮，最终版重新验证报告标题聚焦和验收完成后的回焦。 |
| 回归 | `npm test` **22/22**，含安装版原生 DSH 集成；增加报告／验收条件／决定的呈现顺序和陈旧版本拒绝的回归断言。实际 `npm pack` 生成 23 项安装包。 |

- 浅色：[看板](evidence/workbench-v011-board-light.png) · [全部工单](evidence/workbench-v011-list-light.png) · [详情](evidence/workbench-v011-detail-light.png) · [验收表单](evidence/workbench-v011-review-light.png)
- 深色：[看板](evidence/workbench-v011-board-dark.png) · [详情](evidence/workbench-v011-detail-dark.png)
- [0.1.1 安装包](../../local-dsh-superagent-0.1.1.tgz)：SHA-256 `D40BFE27DBD5BAEC90C9A6F205DA6D159F89143FE8DA9BE8C65D1E06BC908F37`。对应 [浏览器产物](../../dist/client.js) SHA-256 `FBF17295E52858479E9C31A41160A5E11C0915B74869335B8C0B2A70ACC6338E`。

未覆盖：新版的 375px/200% 浏览器实测、完整读屏流程、断网与重连、外部模型复测。此前[真实模型端到端](08-real-model-e2e.md)是 0.1.0 的独立证据，不拿它替代本轮对新版 UI 的验证。
