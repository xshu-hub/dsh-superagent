# 11 · 一级工单标签与画布动效（0.1.3）

- 拆除「看板」二级入口和每栏五条预览。一级标签为「待我处理／处理中／已结束／全部工单」，直接显示该组完整工单列表和计数。搜索和工作区筛选可跨标签保留；状态过滤切标签时归零。状态变更按原领域规则移动分组，返回同一标签恢复可见行焦点。新未知状态保留「其他工单」入口。保留原生 DSH 侧栏、主题和独立工单详情，无新依赖。
- 动效使用本机 Windows SuperAgent [运行卡片实际覆盖样式](<D:/projects/dsh-windows-superagent/packages/dsh-windows-superagent-board/src/web/tokens.css#L782-L853>)、[曲线路径实现](<D:/projects/dsh-windows-superagent/packages/dsh-windows-superagent-board/src/web/app.js#L277-L427>)与[截图](<D:/projects/dsh-windows-superagent/docs/screenshots/board-teammates.png>)为参考：移除上一版点阵和闪点；运行节点周围缓慢旋转柔和彩光与微幅呼吸，活动连线用暖金色 Bézier 曲线与轻扫高光。没有引入参考里的成员、拖拽或其他业务。等待、完成、未知、断线不冒充执行；宽屏执行中可暂停，窄区与系统减弱动画使用静态版。
- [标签导航](../../src/client/index.js) · [画布](../../src/client/canvas.js) · [动效样式](../../src/client/canvas-styles.js) · [动效回归](../../tests/client/canvas.test.js)。与 0.1.2 的后端、RPC 和组合 patch 共 9 文件逐项比对，内容完全相同。

## 验证

Windows、Chrome、DSH Web `0.2.2-rc.5`，CLI 安装 [0.1.3 制品](../../local-dsh-superagent-0.1.3.tgz) 至独立临时 profile，本地确定性模型，未更动常用 DSH 配置。测试服务和临时数据已清理。产物包 SHA-256 `026B1251FFC986D55D341093E7021141D716C38CEBE8C79F10AB92BF89B219D2`；实装 Client SHA-256 `6B6182B8C48EDB0DF2119614CCC6F345D626AE9F9193EA585EF1A261206EFA7A` 与构建结果相同。

- `npm test` **41/41**、无跳过。包含超过五条的分组与计数、动画开关、静态条件和原生后端回归。
- 浏览器实测：从一级标签直接查看运行工单，搜索与清除筛选，状态从「处理中」转入「待我处理」时计数更新；打开工单、切入画布确认当前是人工答复分支且无暂停键、返回原标签恢复原行焦点。
- 实拍（1264×805）：[一级标签与列表](evidence/workbench-v013-primary-tabs.png) · [运行画布](evidence/canvas-v013-running.png) · [暂停帧 A](evidence/canvas-v013-paused-a.png) · [暂停帧 B](evidence/canvas-v013-paused-b.png) · [继续动画](evidence/canvas-v013-resumed.png)。在相同图形范围 `(340,454)–(1180,670)` 对比，暂停期间两帧像素完全一致，继续后变化 24,493 像素。
- 本轮未实测深色、窄窗口、系统减弱动画设置或非 Windows 环境；不把样式实现当作这些场景的实际验收。
