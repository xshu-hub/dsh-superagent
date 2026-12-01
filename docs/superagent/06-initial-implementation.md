# 06 · 首次实现与验证：报告工单

首轮状态：报告型纵切已实现并打包；本记录保留首次隔离验证。当时指定 Web 实例不可达，后续已自启临时实例并完成[真实浏览器联调](07-web-smoke.md)。这不等于通过[完整 P0 验收](04-validation.md#L24-L38)。不做 GitHub。

## 这次交付

- [原生工作台](../../src/client/index.js)：DSH 侧栏/主区插槽、概览/工单、过滤与创建、候选报告、定向补充/答复、人工通过或退回、停止/重试。资料只作为自然语言输入，明示何时等待、何时结果尚不明确；同次请求复用请求 ID，陈旧问题/交付不得覆盖当前版本。
- [持久领域](../../src/domain/index.js)与 [SQLite Store](../../src/domain/store.js)：同一事务提交工单与 effects，持久请求回执和当前执行代次，一个运行通道加独立停止通道，人工确认与指定候选版本绑定。固定官方研究原型的事务／效果逻辑取舍和许可见[第三方说明](../../THIRD-PARTY-NOTICES.md)，并非整体移植 Engine。
- [Host](../../src/host/index.js)与[操作协调](../../src/host/workbench.js)：单 profile 状态目录锁、工作区核查、DSH Typert 严格调用；只接纳真实 `connection.browserPeer`，另建的普通 API owner 同样被拒。浏览器 Peer 是认证渠道，不是密码学上的真人证明；Worker 没有验收接口。
- [报告 Worker](../../src/worker/index.js)：固定原生顶层 Session、无工具，输入和模型调用前后检查持久提交；确认过的会话丢失不换 ID 重建；已完成 effect 复用持久候选，疑义交给停止/复核。只用提供给工单和跟进的文字，不读取工作区文件、不运行命令或对外发送任务结果。模型请求使用宿主所选模型。

## 可复现实测

| 层次 | 环境与结果 |
|---|---|
| 项目测试 | `npm test` 在 npm CLI 所安装的 DSH `0.2.2-rc.5` + Node 24.22.3：**21/21**；用 Desktop 自带 Electron 44.7.0 / Node 24.21.0 + 该安装版 DSH 运行同一套用例：**21/21**。均为 Windows x64。 |
| 真实 Host 纵切 | [生产入口集成用例](../../tests/integration/native.test.js)：真实 Cordis Loader 发现本插件及其严格 Typert 描述符，生产 Host 服务在普通中文目录工单上运行原生 AgentLoop/Session JSONL/Tools；用确定性测试模型生成初版和补充后的二版，复用 Session ID，拒绝第一版验收，同意当前版后持久完成。没有真正向配置的模型服务发请求。 |
| 权限及异常状态 | [原生 Remote/Connection 用例](../../tests/integration/remote.test.js)覆盖独立 API owner 拒绝、严格结构校验与描述符撤销；[协调层用例](../../tests/integration/workbench.test.js)覆盖重复接单、同名定向、停止后迟到回报、答复版本；[Worker 用例](../../tests/worker/installed.test.js)覆盖无工具、原生入口拒绝、回放与续接。 |
| 制品 | `npm run build` 和实际 `npm pack` 成功。检查 21 个文件的 tarball 包含 Host、Client、Typert、Worker、patch、语言和许可。SHA-256：`DAD6EC2429FAEFBE0F93D806FE6806C963D276F6E5452FE0858F197757245AF5`。 |
| 指定 `127.0.0.1:3080` | 多次仅探测该本机 TCP 端口：无监听/连接被拒绝。未启动替代服务、未使用当前 Desktop GUI 代替、未改变任何 profile。未把启动凭据写入文件、脚本、归档或制品。 |

## 还没有验收的内容

- 指定 DSH Web 的真实插件安装、Browser factory 通过模块加载器挂载、浏览器鉴权与页面交互；浅/深、窄宽、200% 缩放、长报告及失联后的视觉/真键盘体验。做过独立源码复核并修改错误提示、停止待确认、语义主题色和焦点；**无真实截图，不能算通过**。
- 启用真实 model/provider 后的行为、用户 Desktop/其他平台的授权渠道与限制、禁用或卸载后旧 Worker Session 的行为；未测生产 profile 热卸载和多 Host 竞争。
- 工单文件读取/交付原生文件预览、打开原 Worker 会话的导航、外部来源/独立 Watchdog/通用自动路由都不在此次报告纵切。完整 P0 按后续验证矩阵推进。

## 继续联调

启动所需 `dsh web` 并保持终端运行，只在该实例装入本机发布候选。无须把启动 token 粘贴进对话；它是登录凭据，重启后使用新实例提供的授权入口。使用新注册的普通测试目录以及不含私有信息的示例目标，走建单、候选、补充、指定版本验收、刷新复查。具体安装位置和本地构建步骤见[使用说明](../../README.md)。
