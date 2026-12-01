# 001 Domain model

This document names the concepts of dsh-superagent and the rules each one keeps. The code, the tools the agents call, the Kanban board and the other documents use these terms and no others. Following [000 Philosophy](000-philosophy.md), the model holds only concepts the work needs.

## Flow

Work moves from Trigger to Eval to execution. A Source produces Triggers (in DeepSeek Harness, each user turn in a **Superagent Router** conversation becomes a `dsh` Trigger). A Trigger fans out as context to the Tickets subscribed to its Threads. A person's message that reached a Ticket this way stays with that Ticket; every other Trigger enters Eval, which decides whether it asks for new work. When Eval accepts, it creates a Ticket with a Mandate. An Assignment hands the Ticket to an Executor, and relays and replies return to the originating Router conversation.

```mermaid
flowchart LR
  S[Source] -->|Trigger| T[Thread]
  T -->|batch| E[Eval]
  T -->|Subscription fan-out| K[Ticket]
  E -->|accept with Mandate / stop| K
  E -->|ignore / unavailable| X[recorded]
  K -->|Assignment| W[Executor]
  K -->|Channel / Relay| S
```

## Concepts

Source, Thread, Eval, Mandate and Subscription form the core domain; the rest supports them.

| Concept | Definition | Rules it keeps | Why it exists |
| --- | --- | --- | --- |
| Source | A stream of events implemented as a `SourceKind` | Holds its read position. Translates each event into an immutable Trigger, the Threads it belongs to, and the Channel addresses for replies | A restart must not replay events |
| Trigger | One immutable event with the Source's metadata, such as its actor and originating Router session | Belongs to one or more Threads. Accepting a Trigger twice creates one Ticket | The unit of audit and of idempotence |
| Thread | Triggers in time order; the Source defines which Triggers form one Thread (for `dsh`, `dsh:<sessionId>`) | At most one Eval runs on it at a time. It may have several Tickets. It holds its Subscriptions, the running Eval and its Decision history | Gives Eval a consistent view and its context |
| Correlation | The relation between Threads that one Trigger belongs to | Adds context; never routes | Lets Eval follow related evidence |
| Channel | The write side of a Thread; the Source defines its addresses | A Thread may have several Channels; a Ticket holds a set of them | Acknowledgements, answers and results are tracked idempotently |
| Policy | The versioned assessment rules and each Source's allowed-sender and admission rules | The Policy version covers the rules, the accept mode and the Source parts. Identities on different Sources are never mapped to each other | Keeps authorization deterministic and auditable |
| Eval | The judgement on a batch of Triggers, in two layers: gate and assessment | Input: the Trigger batch, a Thread snapshot, every Ticket on the Thread including ended ones, and the current Policy. Output: a Decision. Holds no state | Decides whether new work starts, goes on or stops |
| Mandate | What an accept grants: the Policy version, the scope, the strength, the matched rules, the sender's identity on that Source and how the Source received the Trigger | Immutable; wider scope means a new Ticket. A Ticket's end does not end it: only a person's stop withdraws it, and a Policy that no longer holds it revokes it. Revalidated against the current Policy before an ended Ticket resumes | States why the work may be done, and how far it may go |
| Ticket | A unit of authorized work | Only Eval creates one. Refers to its Mandate; holds its Channels and Inputs. Goes open → ended, and back to open when a person's message on one of its Threads resumes it, unless a person stopped it. Defines its own state instead of following the Executor's | Owns the execution and its reports |
| Assignment | The binding of a Ticket to one Executor instance | A Ticket has several over time. Goes pending → running → ended independently of the Ticket. Only its final report may end the Ticket on the Executor's side | The Executor is outside the domain, but who executes must be inside it |
| Subscription | A many-to-many relation between Tickets and Threads, held by the Thread | A matching Trigger fans out to every live subscribed Ticket; a person's message that reaches a Ticket this way takes no Eval. An ended Ticket keeps its Subscriptions so a person's follow-up resumes it under the same Mandate unless a person stopped it. A Router Session attaches a Thread to an existing Ticket only when its message points at that Ticket explicitly | Later discussion reaches the Executor without re-creating Tickets |

## Rejected concepts

| Rejected | Reason |
| --- | --- |
| Principal or Membership as an entity, or mapping identities across Sources | A person is Trigger metadata; an allowed list is a Source's part of the Policy |
| Eval scheduling its own delayed Triggers | Waiting belongs to Sources; Eval never depends back on Sources |
| Waiting or revoked Eval states | An Eval that runs out of time queues its Triggers again, or ends `unavailable` |
| At most one live Ticket per Thread | One Router conversation can carry several independent Tickets |
| An "append to Ticket" Decision | Appending is Subscription fan-out and needs no Eval |
| Ticket state that follows the DSH Session | A Ticket can be handed off, resumed, or retried across Assignments, so it defines its own state |
| An Executor declaring that a person asked it to stop | Only Eval / Router decides the strength of a human stop |
| Inferring "waiting on a person" from a report's free text | The classification needs structured facts; the Executor asks through `human_action` |

## What is in this bundle

| Part | In this repository |
| --- | --- |
| Source | `dsh`: user turns in DeepSeek Harness conversations using the `Superagent Router` (`dsh-superagent-router`) preset |
| Policy | Built-in rules and `dsh` sender policy (`local` seeded automatically) |
| Executor | One DSH Executor Session (`worker-<ticketId>`) and working directory per Ticket |
| Panel | Pure read-only 4-column stage Kanban board (`Pending`, `Working`, `Waiting for a Trigger`, `Ended`) with split-pane peek and Session navigation |

## Glossary

A reference list of the terms this and the later documents use, with their Chinese names. The Kanban board's `(?)` button opens this glossary in both languages.

| Term | 中文 | Meaning |
| --- | --- | --- |
| Agent | 智能体 | The autonomous system dsh-superagent runs across Router and Executor Sessions |
| Router Session | 路由对话 | A user-selected `Superagent Router` (`dsh-superagent-router`) conversation that routes Triggers, dispatches Tickets, and relays worker updates; `orchestrator` in code and prompts |
| Executor Session | 执行器 Session | The DSH Session an Executor runs for one Ticket (`worker-<ticketId>`); `worker` in code and prompts |
| Source | 来源 | A stream of events implemented as a `SourceKind` |
| Trigger | 触发 | One immutable event from a Source |
| Thread | 线程 | Triggers in time order; the unit within which Evals run one at a time |
| Correlation | 关联 | The relation between Threads that share a Trigger; it adds context only |
| Channel | 渠道 | The write side of a Thread |
| Policy | 策略 | The versioned rules for accepting work, and each Source's allowed-sender and admission rules |
| Policy version | 策略版本 | The identifier of one combination of rules, Source parts and accept mode; every Mandate records it |
| Eval | 评估 | The process that turns a batch of Triggers into a Decision |
| Gate | 准入 | The deterministic first layer of Eval: who may originate work, and with what strength |
| Assessment | 研判 | The model's judgement during Eval |
| Decision | 决定 | The result of Eval |
| Mandate | 授权 | What an accept grants: strength, scope and the Policy version it relied on |
| Ticket | 工单 | A unit of authorized work |
| Assignment | 派工 | The binding of a Ticket to one Executor instance |
| Subscription | 订阅 | The relation between a Ticket and a Thread |
| Fan-out | 扇出 | Delivering Triggers of a subscribed Thread to a Ticket as context |
| Executor | 执行器 | The port that runs Assignments: one Executor Session and one directory per Ticket |
| Execution environment | 执行环境 | Where Executor Sessions run: variables registered by the Executor and Sources |
| Report | 报告 | The state an Assignment reports to its Ticket |
| Attention | 待人工决定 | A question on a Ticket that waits for a person's answer |
| Disposition | 去向 | The record of a Trigger being filtered, evaluated or fanned out |
| Input | 输入 | Context delivered to a Ticket: fanned-out Triggers, Policy changes, resumes and text |
| Scope | 范围 | The work a Mandate allows |
| Strength | 强度 | How strong the basis of a Mandate or an Eval is |

| Group | Values |
| --- | --- |
| Decision | accept 接单 · stop 停止 · ignore 忽略 · unavailable 未完成 |
| Strength | explicit 明确 · inferred 推断 |
| Assignment | pending 待启动 · running 执行中 · ended 已结束 |
| Report | progress 进展 · waiting 等待 · ready 就绪 · blocked 受阻 · failed 失败 · dropped 无需处理 |
