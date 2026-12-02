# dsh-superagent

> **Research prototype for reference only, not an official DeepSeek product.** This code grew out of our team's day-to-day development work, with much of the engineering done by coding agents. Treat it as research code, not production-ready software. It may still contain bugs, and its coding style and engineering practices may be inconsistent. Review and adapt it before using it in your own environment.
>
> We have adapted it for publication, so it is not identical to our internal version or the implementation described in *Exploring Super-agent Design: Towards a More Autonomous Agent System*. Some designs discussed in the article are directions for future development and are not implemented in this prototype.

dsh-superagent is an autonomous multi-ticket coding agent packaged as a bundle for [DeepSeek Harness](https://www.deepseek.com/en/harness/). Users select the **Superagent Router** preset directly in any DeepSeek Harness chat conversation (`dsh`) to submit tasks and follow up naturally. When a request is accepted, the Router opens a Ticket, dispatches an isolated Executor Session (`worker-<ticketId>`) in its own working directory, and relays questions and results back into that same Router conversation. Opening **Superagent** in the sidebar provides a slim single-layer 3-Tab panel (**Task Board**, **Project Memory**, **Personal Profile**) for supervising 5-column Ticket progress, jumping into Router or Executor Sessions, and managing scoped collaboration preferences.

It is also a way of working with an agent: **take as little human attention as possible, and give as much value as possible.** [docs/000-philosophy.md](docs/000-philosophy.md) explains the principle and what it asks of the operator.

## Setup

Setup has only a few steps, and an agent can run it with you. Ask your coding agent:

> Read SETUP.md in this repository and set up dsh-superagent with me.

[SETUP.md](SETUP.md) describes how to create the `superagent` profile, install the bundle, and start the Web server.

## Documentation

Read the numbered documents in order; each builds only on the ones before it.

- [000 Philosophy](docs/000-philosophy.md)
- [001 Domain model](docs/001-domain.md)
- [002 Authorization](docs/002-authorization.md)
- [003 Execution](docs/003-execution.md)
- [004 Prompts](docs/004-prompts.md)
- [005 Panel](docs/005-panel.md)
- [006 Deployment](docs/006-deployment.md): manual setup, upgrades and troubleshooting
- [007 Architecture](docs/007-architecture.md)

## Development

`npm run check` runs the typecheck, the tests, the build, and `npm pack --dry-run`.

## License

[MIT](LICENSE)

### Router 与 Worker 对话

在来源工作区的 Superagent Router 中发起任务、补充要求、回答工单问题或要求停工。同一 Router 可管理多个项目。独立需求分条发送；跟进或停止时写明项目、任务名称或工单号。Git 项目可启用 DSH 的“变更请求与工作树”，Worker 从已提交基线创建独立工作树；已有自定义准备命令的部署沿用原方式。看板可查看不同工作区的工单，每个 Worker 在自己的执行目录工作。直接发给 Worker 的消息属于现场沟通，正式跟进和停工请发给来源 Router。中断 Worker 当前轮次后，工单仍可继续跟进。
