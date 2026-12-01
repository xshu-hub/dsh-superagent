# 07 · SuperAgent 真实 DSH Web 验证

日期：2026-11-30（Asia/Shanghai）。运行：Windows x64，npm 安装版 DSH `0.2.2-rc.5`，Node 24.22.3，独立临时 DSH home 和从 Web 模板创建的 profile，`127.0.0.1:3080`，真实 Chrome 浏览器页。未修改平常使用的 Desktop/Web profile；验证结束后停止自建服务并删除临时 profile 和启动日志。

## 验证与发现

1. **安装**：通过 DSH CLI 安装实际 tarball，关闭依赖安装脚本。系统 PATH 缺 pnpm，测试进程临时使用已安装的捆绑 pnpm；未修改全局 PATH。所测 tarball 的 Client 字节与项目构建产物相符。
2. **修复实际浏览器故障**：原始制品能够显示原生侧栏入口，但主面板报“无法加载工单”；同一宿主的认证只读 HTTP 调用正常。参照 DSH 原生动态 Remote 注入，将主面板注册移入明确依赖 `remote.superAgent` 的 Cordis 子上下文，修复了真实浏览器的读写链路，并补充了[客户端回归断言](../../tests/client/workbench.test.js#L74-L100)。修复后的 [客户端](../../src/client/index.js#L507-L526) 从真实 Web 页面重新加载并验证。
3. **走完流程**：从侧栏打开工作台；在临时普通目录的工作区建「交接清单 · 浏览器测试」；初版候选（界面版本 3）进入待验收；在原工单追加关于交接负责人的要求，界面显示登记、执行中和后续“Worker 已回应”，初版被替换；新版（界面版本 6）确认窗明确显示版本号，操作后列表和详情均为“已验收”。完整浏览器刷新、重新打开面板和详情后，新版正文和验收状态仍在；实际终止并冷重启同一 Web profile 后，浏览器再次读到同一张工单、版本 6 正文和「已验收」。
4. **视觉**：从 DSH 内置设置切换浅／深色 1264×805，在两种模式观察同一条已验收工单，工作台跟随宿主主题。证据：[浅色](evidence/web-accepted-light.png) · [深色](evidence/web-accepted-dark.png)。这不是所有可访问性场景的通过证明。
5. **回归**：修复后 `npm test` **21/21**，包括旧候选拒绝、定向跟进、原生 Worker 持久会话及停止门禁。浏览器实际使用确定性测试模型，没有调用外部模型服务或复用客户凭据。

## 运行注意

测试中有一次强制终止进程并立即启动，宿主 Web 能监听但工作台因旧的 `proper-lockfile` 独占锁未到 30 秒陈旧期而不能激活。等待陈旧期后重新启动恢复，不手工移除正在使用的状态锁。发布候选目前不在本地锁仍新鲜时自动等待重试。

## 实测制品

- [安装包](../../local-dsh-superagent-0.1.0.tgz) `@local/dsh-superagent@0.1.0`；SHA-256 `A7E919C8281AEDC2066AB47CB2F9EC5C556BC267BA31F3B4BF82FDFEF05DDF0E`。
- [浏览器制品](../../dist/client.js) SHA-256 `6B288EE718A62BC0EC08E8D5AED25AAC40B68416BE431BF2FC34A5320E8AAFA3`。
- 未覆盖：真实外部模型、跨平台、窄窗口和 200% 缩放、网络断连和多用户；本轮未在生产 profile 安装插件。报告 Worker 的无工具限制不变，不含 GitHub 集成。
