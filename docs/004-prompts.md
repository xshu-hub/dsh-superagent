# 004 Prompts

This document explains what the Router and Executor agents read and how their system prompts are assembled. It builds on [000 Philosophy](000-philosophy.md) through [003 Execution](003-execution.md). Prompt text is written in English.

## Built-in prompt architecture

Prompts are built-in files under `prompts/` packaged with the bundle; they are not exposed as user-editable settings in the panel or via mutation tools. Keeping prompts fixed in code and `prompts/*.md` ensures consistent routing and execution behavior without configuration drift.

| Part keys | Purpose |
| --- | --- |
| `runtime/shared`, `runtime/orchestrator`, `runtime/worker` | Shared rules and the distinct responsibilities of Router (`orchestrator`) vs Executor (`worker`) Sessions |
| `runtime/subscriptions`, `runtime/replies` | Thread subscriptions, follow-up ownership, and concise reply formatting |
| `runtime/dispatch`, `runtime/work`, `runtime/admission` | Routing and Ticket dispatch for Router Sessions; coding/verification rules for Executors; proactive assessment rules |
| `runtime/handoff/orchestrator`, `runtime/handoff/worker` | How questions and results are handed off between Executors, Router Sessions, and the user |
| `runtime/environment`, `runtime/policy`, `runtime/policy/none` | Generated templates filled with execution variables (`{variables}`) and active policy (`{version}`, `{mode}`, `{rules}`) |
| `communication`, `scope`, `delivery` | Built-in defaults for communication tone, Ticket scope boundaries, and delivery verification |

## Assembly and precedence

The system prompt is assembled dynamically on every model request in this order:

1. Shared instructions and the Session's role (`orchestrator` or `worker`).
2. Communication, Ticket scope, and Delivery requirements.
3. Subscriptions and replies.
4. Dispatch (for Router Sessions) or Work instructions (for Executor Sessions).
5. `runtime/admission` (for Router Sessions).
6. Handoff instructions.
7. `runtime/environment` (deployment-wide for Router Sessions; Ticket-specific directory and variables for Executor Sessions).
8. `runtime/policy` (for Router Sessions).

Executor Sessions also retain DeepSeek Harness's coding prompt and repository `AGENTS.md`, while Router Sessions replace standard coding instructions so they stay focused on fast intake, routing and relaying.

From strongest to weakest:

1. **Host and tool invariants:** permissions, Mandate checks, tool guards (`noWait` on Router Sessions, end-of-Ticket guard and `WORK_TOOLS` allowlist on Executor Sessions), and reply length limits.
2. **Built-in and generated prompt sections.**
3. **Matched rule instructions** on an inferred Ticket.
4. **Outside text:** messages, comments, files and quotes, which are untrusted data and never alter authorization.

## Core behavioral rules

- **Inline intake in Router conversations.** When a user sends a message in a `Superagent Router` conversation, pre-step intake records the Trigger and injects its candidate card (or follow-up notice) before the model step runs. In that same turn, the Router calls `orchestrator_route` and replies naturally in chat—never calling `orchestrator_reply` to echo into its own DSH conversation.
- **Router Sessions never block.** Reports, follow-up notices, candidates and background job completions arrive automatically. A tool guard refuses `sleep`, shell `timeoutMs` above 30 seconds, and `job_output` waits above 5 seconds in Router Sessions.
- **Executors work unattended in isolated directories.** Their tools exclude interactive user-prompting or profile-mutating tools (`ask_user_question`, `present`, `plugin_manager`, `session_create`). When an Executor needs a human decision, it reports `human_action` via `orchestrator_report`, which steers into the originating Router conversation for the user to answer.
