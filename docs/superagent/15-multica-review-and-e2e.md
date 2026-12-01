# 15 · Multica 对照复核与真实模型验收（0.3.2）

## 前端：参考的是交互，不是外观或代码

参考固定在 Multica [`1420ee9`](https://github.com/multica-ai/multica/commit/1420ee9699c4129bd91fbd89fa22d2b2f7c3e8e7)。查阅公开仓库和项目发布的[看板](https://github.com/multica-ai/multica/blob/1420ee9699c4129bd91fbd89fa22d2b2f7c3e8e7/apps/docs/public/images/docs/workspace-overview.webp)、[工单](https://github.com/multica-ai/multica/blob/1420ee9699c4129bd91fbd89fa22d2b2f7c3e8e7/docs/assets/readme/issue.webp)、[执行转录](https://github.com/multica-ai/multica/blob/1420ee9699c4129bd91fbd89fa22d2b2f7c3e8e7/docs/assets/readme/run.webp) 屏幕资料，未运行上游代码、未登录上游产品。

| 参考 | SuperAgent 的实现 |
| --- | --- |
| [工单非模态右侧预览](https://github.com/multica-ai/multica/blob/1420ee9699c4129bd91fbd89fa22d2b2f7c3e8e7/packages/views/issues/components/issue-peek.tsx#L194-L265)与[完整打开/关闭动作](https://github.com/multica-ai/multica/blob/1420ee9699c4129bd91fbd89fa22d2b2f7c3e8e7/packages/views/issues/components/issue-peek.tsx#L481-L520) | 旧版进详情会替换列表。现在每行有独立预览按钮；宽区并排，窄区 CSS 放在列表上方，保留队列和筛选。显示当前问题、报告或目标，逐级打开完整工单或该工单的执行状况；Escape 关闭并归还焦点。不是 Kanban 或拖动改状态。 |
| [活跃执行保留、过去记录按预算显示](https://github.com/multica-ai/multica/blob/1420ee9699c4129bd91fbd89fa22d2b2f7c3e8e7/packages/views/issues/components/execution-log-section.tsx#L150-L193) | 执行页在画布前显示当前运行角色和最近确认事件及时间。用现有只读轨迹，不用工单状态填充活动，不用轨迹推断验收。所选记录缺失时明确提示。 |

Multica 使用带附加条件的 [Multica License](https://github.com/multica-ai/multica/blob/1420ee9699c4129bd91fbd89fa22d2b2f7c3e8e7/LICENSE#L1-L70)，不是纯 Apache 2.0。本插件独立实现，没有复用其代码、图标或商品资产，没有增加 GitHub 集成，任务看板和执行状况仍是两个一级页签。

## 验收矩阵

| 路径 | 实际执行与结论 |
| --- | --- |
| 安装版宿主回归 | DSH `0.2.2-rc.5`，56 项自动化测试，无跳过。新增[冷启动用例](../../tests/integration/router-recovery-e2e.test.js)：落盘后模拟通知确认丢失，销毁并重建 Host；拒绝错会话、过期和重复输入；同一 Worker Session、Assignment 与 epoch 续跑；拒绝非浏览器身份、不合法参数和写方法；轨迹逐点对照原生日志，日志丢失不补造。 |
| 双工单 Web | 同一任务看板同时显示「灯塔市集／等你答复」和「纸鸢工坊／待验收」。打开预览仍看到列表与筛选；Esc 关闭并回到对应行的按钮；搜索「纸鸢」只剩匹配行。确定性客户端初测于 0.3.1，最终 0.3.2 客户端制品逐字节相同。 |
| **独立 Web 进程重启** | 在灯塔工单等答复时停止进程，保留 profile 和 SQLite，升级到 0.3.2 后启动不同进程、重新认证测试页。两张工单 ID 不变，从原 Router 会话答复，只续跑灯塔单、纸鸢单始终待验收。 |
| **真实 DeepSeek 负例** | 0.3.1 首次 Router 选择自己澄清；显式要求派发后，Worker 发出追问，答复送达同一个 Worker，但报告 JSON 字符串含未转义换行，安全地落入「需要处理」而不是假交付。0.3.2 狭义修复：只转义字符串内的 LF、CR、Tab 后再校验同样的精确 schema；无法恢复依旧拒绝；增加[模型格式回归](../../tests/integration/worker-format.test.js)。Router 也显式区分「任务指令不清」与「报告素材需要 Worker 追问」。 |
| **真实 DeepSeek 正例** | 0.3.2 原版合成提示首次成功派发。真实 `deepseek-account/deepseek-flash`、High：Router 仅调用一次派发工具；Worker 首轮仅问交接人；先发修订 2（应为 3），记录一次拒绝；发修订 3，记录一次答复入队。同一无工具的 Worker Session 两个实际模型回合；Router 两条回复命令均不增加模型调用。原会话一次报告通知，工单第 6 版待验收，含「交接人林羽、周六 18:20、归还架 4 册」，输入标记 Worker 已回应。浏览器整页重载后原通知仍在，执行页有实际回合与回执。 |

产物：[SuperAgent 0.3.2](../../local-dsh-superagent-0.3.2.tgz) SHA-256 `7D4AC328A0AFB6A61E09E15BE3D635EAD88413281E7F9A925ABC6965247EF020`。安装比对涵盖包元数据、客户端、插件 patch、Host、Router、Worker。

截图：[双工单预览](evidence/v032-board-preview.png) · [真实 Worker 追问](evidence/v032-real-question.png) · [真实执行摘要和轨迹](evidence/v032-real-execution.png)。真实会话截图裁掉了账号侧栏。两个测试实例均已停止并删除其临时配置、模型授权副本与测试数据；日常 DSH 配置未改动。未验证移动端、200% 浏览器缩放、上游登录后页面及多模型统计；真实模型单样本通过不代表所有输出都通过，也没有自动验收或给旧失败单自动补报。
