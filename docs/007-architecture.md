# 007 Architecture

This is the developer guide to the implementation. It maps the concepts in [001 Domain model](001-domain.md) through [006 Deployment](006-deployment.md) to classes, interfaces and files. Start with the runtime and Engine, then use the module and test tables as a code index.

## Core classes and glue

Core classes own domain concepts and external boundaries behind small interfaces. Glue translates tool arguments, read-only HTTP queries, Source payloads and DeepSeek Harness Session events into calls to those classes, then turns results into cards, views and messages.

```mermaid
flowchart TB
  dsh[DSH Router Intake] -->|SourceContext / pre-step| engine
  tools[Session tools] --> engine
  http[Read-only Kanban API] --> store
  engine[Engine] -->|Repositories| store[Store]
  engine -->|Policy| policy[Policy]
  engine -->|SourceScope| registry[SourceRegistry]
  engine -->|Assessor| assessor[MasterAssessor]
  engine -->|Executor| executor[DshExecutor]
  assessor -->|decide| engine
  engine -->|Outbox| outbox[Outbox]
  executor -->|assignmentStarted, inputsDelivered, report| engine
  assessor & executor & sessions[Sessions] & outbox -->|enqueue| effects[Effects]
  effects --> store
```

`Runtime` (`src/app/runtime.ts`) constructs the application, supplies dependencies, and owns startup and shutdown. `Engine` constructs its own internal parts.

### Runtime

`Runtime` is the composition root; it contains no domain rules. Its constructor locks the state directory, opens the Store, ensures default `dsh` sender policy (`local`), builds each component, registers the built-in DSH Router Source (`createDshKind`) and pre-step intake (`installDshRouterIntake`), and kicks off `initialize()`.

Startup registers the read-only `/orchestrator/api` routes and runs Setup. Once Setup resolves, it installs Session and Executor hooks, resumes interrupted Assignments, and starts passes and durable effects.

| Part | Module | Does |
| --- | --- | --- |
| Setup | `src/app/setup.ts` | Writes and verifies the isolated worker git configuration and `worker-bin` shims, recording any `SetupProblem` |
| Passes | `src/app/passes.ts` | Runs one pass at a time every two seconds and on demand: kicks due effects and runs `Engine.evaluateDue` |
| Outbox | `src/app/outbox.ts` | Implements the Engine's `Outbox` port and owns outbox receipts and `reply` effects through `SourceRegistry.send` |
| Notices | `src/app/notices.ts` | Converts domain events and worker reports into targeted Router Session notices and relays (`eventNotice`, `reportRelay`, `resultRelay`, `followupNotice`) |

### Engine

`Engine` (`src/core/engine.ts`) is the only writer of Triggers, Threads, Decisions, Tickets and Assignments. All Engine methods are synchronous and run inside SQLite transactions on `Store`, delegating to five `EnginePart` (`src/core/part.ts`) modules: `Intake`, `Evals`, `Tickets`, `Assignments` and `Replies`.

### DSH Router Intake & Multi-Session Routing

Users initiate tasks by selecting `Superagent Router` (`dsh-superagent-router`) in any DeepSeek Harness chat conversation:

1. `Sessions` (`src/app/sessions.ts`) decorates `dsh-superagent-router` conversations synchronously on `agent/created` and `agent-preset/selected` with Router system prompts and `mainTools`, and locks `worker-<ticketId>` Sessions to `dsh-superagent-worker` with `executorTools`.
2. On `agent/pre-step` in a `dsh-superagent-router` conversation, `installDshRouterIntake` (`src/sources/dsh.ts`) extracts the new user turn, records a `dsh` Trigger (`thread = dsh:<sessionId>`, `meta.routerSessionId = sessionId`), runs `Engine.receive` and `evaluateDue` synchronously while suppressing duplicate self-notices, and appends the structured candidate card (or follow-up context) directly into the user message before the LLM step begins.
3. The Router LLM calls `orchestrator_route` in that same turn to accept, attach, stop or ignore, and replies directly in chat.
4. `routerSessionOfTicket`, `routerSessionOfTrigger` and `routerSessionOfThread` resolve which Router conversation owns each Ticket or Thread so worker questions (`worker_attention`), completion reports (`worker_report`) and notices are delivered back to the exact Router Session that started the Ticket.

### HTTP API & Single-Layer 3-Tab Client

`registerRoutes` (`src/app/http.ts`) exposes four read-only Kanban `GET` routes defined in `src/app/api.ts` (`GET state`, `GET search`, `GET tickets`, `GET tickets/:id`) plus authenticated local-browser memory management under `/orchestrator/api/memory` (`GET` list/evidence and `POST` create/correct/forget/pause/resume).

The client bundle (`src/client/index.tsx`) registers only the **Superagent** sidebar panel (no Plugin Manager settings component) and renders a slim `48px` single-layer 3-Tab shell (`src/client/app.tsx`: `Task Board`, `Project Memory`, `Personal Profile`) with a 5-column Kanban board and collapsible `IssuePeek` drawer (`src/client/board.tsx`), single-scope memory management (`src/client/memory-panel.tsx`), bilingual glossary, and one-click navigation (`src/navigation.ts`) to Router and Executor Sessions.

## Dependency rules

- **Explicit, narrow dependencies.** Core and glue modules accept narrow `Pick`-based host interfaces (`ExecutorHost`, `AssessorHost`, `SessionsHost`, `SetupHost`, `PassesHost`, `OutboxHost`, `HttpHost`, `MainToolsHost`, `ExecutorToolsHost`, `ResourceHost`, `LinkHost`, `SourceContextDeps`).
- **Layer boundaries.** `src/core` has zero I/O and imports nothing outside itself except `node:crypto`. `src/sources` imports nothing from `src/app`. `src/client` imports only types from backend modules plus shared pure constants (`src/admission.ts`, `src/limits.ts`, `src/setup.ts`, `src/navigation.ts`, `src/sources/host.ts`, `src/core/errors.ts`, `src/core/reasons.ts`, `src/app/api.ts`).
- **One writer per state.** Engine owns Triggers, Threads, Decisions, Tickets and Assignments; Sources own their `kv` cursors and Thread `meta`; Effects owns `effect` rows; Outbox owns `outbox` receipts; each component claims its own `HealthBoard` entry.

## Modules

| Path | Responsibility |
| --- | --- |
| `src/index.ts` | Main plugin entry: parses machine configuration and starts and stops `Runtime` |
| `src/deployment.ts` | Machine `ConfigSchema`, `Machine`, and `resolveDeployment` |
| `src/setup.ts` | `SetupError` codes and problem descriptions shared by logs and the Kanban banner |
| `src/policy.ts` | Policy and settings schemas, default `dsh` policy, gate, Mandate revalidation and `assessmentOutcome` |
| `src/admission.ts` | Admission table cell types and defaults |
| `src/limits.ts` | Numeric bounds for concurrency, timeouts and prompt sizes |
| `src/kv.ts` | Typed `KV` record families and key helpers for `Store` |
| `src/navigation.ts` | Opens Router or Executor DeepSeek Harness Sessions from the Kanban board |
| `src/core/model.ts` | Domain types (`Ticket`, `Trigger`, `Thread`, `Decision`, `Assignment`, `MandateBasis`) and predicates |
| `src/core/ports.ts` | Domain ports (`Repositories`, `Policy`, `SourceScope`, `Assessor`, `Executor`, `Outbox`) and `DomainEvents` |
| `src/core/engine.ts` | `Engine` entry point and role-scoped interfaces |
| `src/core/part.ts` | `EnginePart` base class and `EngineOptions` |
| `src/core/intake.ts` | `Intake`: Trigger deduplication, Thread recording, Subscription fan-out and Eval queueing |
| `src/core/evals.ts` | `Evals`: Thread batching, gate evaluation, deadlines, retries and Decisions |
| `src/core/tickets.ts` | `Tickets`: Ticket creation, Mandates, Subscriptions, Inputs, resume and stop |
| `src/core/assignments.ts` | `Assignments`: Executor lifecycle facts, Reports, handbacks and context follows |
| `src/core/replies.ts` | `Replies`: Outbox channel writes by purpose (`acknowledgement`, `answer`, `result`, `attention`) |
| `src/core/stage.ts` | `ticketStage` and `canRetry`, implementing the stages of [003 Execution](003-execution.md) |
| `src/core/errors.ts` | `UserError` and `USER_ERRORS` |
| `src/core/reasons.ts` | `Reason`, `REASONS` and `reasonText` |
| `src/core/ids.ts` | Deterministic `key` helper |
| `src/core/memory.ts` | `MemoryRepositories` for in-memory domain unit tests |
| `src/core/index.ts` | Core barrel exports |
| `src/app/runtime.ts` | `Runtime` composition root, lifecycle management, and multi-session Router wiring |
| `src/app/setup.ts` | Startup worker environment and git configuration verification |
| `src/app/passes.ts` | `Passes` periodic and on-demand scheduler |
| `src/app/outbox.ts` | `Outbox` durable receipt writer and `reply` effect handler |
| `src/app/notices.ts` | Router Session notices and worker report/follow-up relays |
| `src/app/profile-memory.ts` | Scoped preferences, evidence, suppression and ordering in SQLite |
| `src/app/memory-panel.ts` | Browser owner, worker-filtered workspace scope and version-checked memory create/edit/forget/toggle operations |
| `src/app/session-memory.ts` | Human identity and workspace resolution, session context and shared memory tool |
| `src/app/worker-sandbox.ts` | Native DSH sandbox write boundaries for Worker tools |
| `src/app/store.ts` | SQLite `Store` implementation and schema management |
| `src/app/store-read.ts` | Read-only SQLite queries for Ticket views, timelines and search |
| `src/app/effects.ts` | Durable SQLite `Effects` queue with coalescing, concurrency limits and backoff |
| `src/app/versions.ts` | Numbered `Versions` helper over `KV` |
| `src/app/cache.ts` | Bounded LRU `TextCache` |
| `src/app/prompts.ts` | Built-in prompt assembly, template substitution and Session prompt versioning |
| `src/app/context.ts` | Reads packaged `prompts/*.md` files and formats Session transcript entries |
| `src/app/skill-files.ts` | `promptFile` loader joining one-sentence lines into paragraphs |
| `src/app/sessions.ts` | `Sessions`: preset decoration (`dsh-superagent-router` and `dsh-superagent-worker`), tool guards and targeted delivery |
| `src/app/delivery.ts` | Idempotent `AgentDelivery` into DeepSeek Harness agent inboxes |
| `src/app/retry-health.ts` | `RetryHealth` tracker for model budget retries |
| `src/app/role-models.ts` | Model resolution for Router and Executor Sessions |
| `src/app/assessment.ts` | `MasterAssessor` serving proactive Eval tools |
| `src/app/execution-environment.ts` | Execution environment variables for Tickets and prompt rendering |
| `src/app/source-context.ts` | `sourceContextOf` adapter for registered `SourceKind`s |
| `src/app/links.ts` | `sourceLink`, `repliedTo` and `candidateCard` |
| `src/app/cards.ts` | Compact model-facing cards for Tickets, Triggers, Threads and Decisions |
| `src/app/resources.ts` | `RESOURCES` and `readResource` backing `orchestrator_read` |
| `src/app/tools/tool.ts` | Tool definition types, `readTool`, and `AcknowledgementSchema` |
| `src/app/tools/main.ts` | Router Session tools (`orchestrator_route`, `orchestrator_read`, Ticket/Eval/Thread tools) |
| `src/app/tools/executor.ts` | Executor Session tools (`orchestrator_ack`, `orchestrator_report`, handback and Thread tools) |
| `src/app/http.ts` | Loopback/header checks and read-only `/orchestrator/api` HTTP dispatcher |
| `src/app/api.ts` | Typed contract for the four read-only Kanban API routes (`GET state`, `GET search`, `GET tickets`, `GET tickets/:id`) |
| `src/app/views/text.ts` | Text sanitization and single-line previews for UI views |
| `src/app/views/records.ts` | View row mappers for Tickets, attention lanes, live worker activity, Threads, Triggers and Decisions |
| `src/app/views/tickets.ts` | `ticketList`, `ticketDetail`, `ticketSearch`, `boardCounts` and `buildTicketTimeline` for the task panel API |
| `src/app/views/telemetry.ts` | `inspectWorkspaceGit` and `inspectSessionTelemetry` extracting Git diff facts and Worker Session token/step/tool metrics |
| `src/executor/dsh.ts` | `DshExecutor`, parallel workspace preparation and worker turn lifecycle without concurrency slot caps |
| `src/executor/worktree.ts` | Detects the bound project repository and verifies the Worker Session’s Forge checkout before use |
| `src/executor/background.ts` | Tracks, inspects and stops worker background shell jobs and subagents |
| `src/infra/commands.ts` | Subprocess CLI runner (`run`, `git`) with sanitized environment |
| `src/infra/environment.ts` | Worker gitconfig, blocked-command shims and repository credential checks |
| `src/infra/paths.ts` | Package root path resolution |
| `src/infra/text.ts` | Word counting, template placeholder filling and case-insensitive identifier matching |
| `src/infra/health.ts` | `HealthBoard` single-writer component health registry |
| `src/sources/kind.ts` | `SourceKind` plugin contract |
| `src/sources/registry.ts` | `SourceRegistry` managing registered `SourceKind`s and `SourceScope` |
| `src/sources/host.ts` | `SourceHost`, `SourceContext` and `Health` types |
| `src/sources/dsh.ts` | Built-in `dsh` Router conversation SourceKind, inline pre-step intake and multi-session Router lookup |
| `src/sources/admission-context.ts` | Bounded Thread message window builder for proactive assessments |
| `src/client/index.tsx` | Client plugin entry registering the **Superagent** Kanban sidebar view |
| `src/client/app.tsx` | Top-level single-layer 3-Tab shell (`Task Board`, `Project Memory`, `Personal Profile`), inline board filters/search, and bilingual glossary |
| `src/client/memory-panel.tsx` | Single-scope Project Memory and Personal Profile views with quick-add, inline editing, evidence quotes, and learning toggle |
| `src/client/memory-api.ts` | Authenticated memory listing, evidence, creation, editing, and learning-toggle requests |
| `src/client/provider.tsx` | React context providing localized copy, API polling, and Session navigation |
| `src/client/api.ts` | Typed client fetchers and polling hooks for the Kanban API |
| `src/client/route.ts` | Single-layer primary Tab route state (`board`, `project`, `personal`) persisted in sessionStorage |
| `src/client/board.tsx` | 5-column Kanban board and collapsible single-pane `IssuePeek` drawer |
| `src/client/controls.tsx` | Local UI primitives (`Button`, `Tag`, `Modal`, `DisclosureRow`, `StatusIcon`) matching DSH design tokens |
| `src/client/widgets.tsx` | Shared UI building blocks (`When`, `SetupMessage`, `KeyValues`, `SessionButton`, `StageMark`, `MarkdownLite`) |
| `src/client/rows.tsx` | Ticket and Thread summary chips |
| `src/client/markdown.ts` | Lightweight Markdown block and inline parser for reports and questions |
| `src/client/text.ts` | Localization helpers for stages, outcomes, reasons and relative timestamps |
| `src/client/marks.ts` | Visual stage and outcome indicators (`ticketMark`, `displayStatusMark`, `decisionMark`) |
| `src/client/locales.ts` | Bilingual (`zh` / `en`) copy and domain glossary |
| `src/client/client.css`, `css.d.ts` | Unified single-line stylesheet for the 3-Tab shell, Kanban board, `IssuePeek`, and memory tabs |

## Tests

| Test | Covers |
| --- | --- |
| `tests/core-engine.spec.ts` | Domain rules on in-memory repositories: intake, Eval, fan-out, resume, stop, Assignments, Policy changes, reports, attach and replies |
| `tests/stage.spec.ts` | Ticket stage classification row by row |
| `tests/policy.spec.ts` | Source scope, gate, admission table, Mandate revalidation, Policy version and assessment outcomes |
| `tests/registry.spec.ts` | `SourceRegistry`: instances, validation, Policy parts, Channels and Thread context |
| `tests/sources.spec.ts` | `SourceContext`: setup problem scoping, health claims, atomic Thread meta patching and Ticket Thread binding |
| `tests/dsh-source.spec.ts` | Built-in `dsh` Router Source: inline pre-step intake, follow-up fan-out, multi-session routing and Channel verification |
| `tests/commands.spec.ts` | Subprocess CLI execution and error reporting |
| `tests/admission-context.spec.ts` | Bounded Thread context window for assessments |
| `tests/assessment.spec.ts` | `MasterAssessor` per-Eval state lifecycle |
| `tests/background.spec.ts` | Waiting for and stopping worker shell jobs and subagents |
| `tests/bundle-patch.spec.ts` | `cordis.patch.yml` entries and Router / Executor agent presets |
| `tests/effects.spec.ts` | Durable effect queue: coalescing, concurrency limits, backoff retries, health and drain |
| `tests/passes.spec.ts` | Pass scheduling, coalescing and error reporting |
| `tests/outbox.spec.ts` | Outbox queueing while paused or awaiting Source installation |
| `tests/cache.spec.ts` | `TextCache` LRU eviction |
| `tests/queue.spec.ts` | Notice coalescing per Router Session on the Runtime effect queue |
| `tests/followups.spec.ts` | Human follow-up fan-out, worker handbacks, context follows and Router notes |
| `tests/health.spec.ts` | Component health claims and recovery |
| `tests/delivery.spec.ts` | Idempotent `AgentDelivery` |
| `tests/retry-health.spec.ts`, `tests/role-models.spec.ts` | Model budget retry tracking and role model resolution |
| `tests/runtime.spec.ts` | End-to-end `Runtime` integration on a simulated DeepSeek Harness host across tools, presets and read-only HTTP |
| `tests/tools.spec.ts` | Router and Executor tools (`orchestrator_read`, `orchestrator_route`, candidate cards and report relays) |
| `tests/runtime-concurrency.spec.ts` | Overlapping passes, launches, deliveries, restarts and background jobs |
| `tests/http.spec.ts` | Loopback/origin guards, read-only `GET` enforcement and status codes |
| `tests/views.spec.ts` | Ticket row, detail, search and `routerSessionId` view derivation |
| `tests/timeline.spec.ts` | Cursor-paginated Thread timelines and Trigger neighbours |
| `tests/profile-memory.spec.ts` | Memory provenance, isolation, correction, suppression and shared worktrees |
| `tests/store.spec.ts` | SQLite repositories, generated columns, `KV` invariants and search |
| `tests/prompts.spec.ts` | Built-in prompt assembly, template substitution and Session prompt versions |
| `tests/cards.spec.ts` | Invariants required across built-in `prompts/*.md` files |
| `tests/model-surface.spec.ts` | Prompt, tool and card surface verification within character budgets |
| `tests/deployment.spec.ts`, `tests/environment.spec.ts`, `tests/index.spec.ts` | Machine configuration, isolated worker git environment and plugin entry |
| `tests/client.spec.tsx`, `tests/navigation.spec.ts`, `tests/controls.spec.tsx` | Kanban client registration, polling, Session navigation, UI controls and acyclic client imports |
| `tests/panel-panel.spec.tsx`, `tests/panel-workbench.spec.tsx` | Read-only Kanban board, search, glossary, setup banner, peek drawer and Ticket detail Session jumps |
| `tests/markdown.spec.ts`, `tests/marks.spec.ts` | Markdown parser and stage/outcome visual marks |
| `tests/locales.spec.ts`, `tests/styles.spec.ts` | Bilingual locale parity and CSS class coverage |
| `tests/class-docs.spec.ts` | Verifies every class in `src/` has a JSDoc comment |
| `tests/docs.spec.ts` | Verifies document numbering, link ordering, local link resolution and 1-for-1 Module/Test tables |

## Model-facing interfaces

### Router Session tools (11 tools)

| Purpose | Tools |
| --- | --- |
| Read and route | `orchestrator_read`, `orchestrator_route` |
| Manage Tickets | `orchestrator_ticket_retry`, `orchestrator_ticket_request_status`, `orchestrator_ticket_note` |
| Re-evaluate | `orchestrator_trigger_requeue` |
| Assess proactive work | `orchestrator_eval`, `orchestrator_eval_read`, `orchestrator_eval_decide` |
| Communicate and unsubscribe | `orchestrator_reply`, `orchestrator_thread_unsubscribe` |

### Executor Session tools (6 tools)

| Tool | Purpose |
| --- | --- |
| `orchestrator_read` | Read resources authorized for its own Ticket |
| `orchestrator_ack` | Acknowledge an in-scope follow-up on external Channels |
| `orchestrator_report` | Report progress, readiness, blockage, failure, drop or a `human_action` question |
| `orchestrator_thread_unrelated` | Detach an unrelated attached Thread and hand back owned follow-ups |
| `orchestrator_thread_follow` | Follow a related Thread for context only |
| `orchestrator_trigger_handback` | Hand back an out-of-scope follow-up for Router re-evaluation |
