# 003 Execution

This document follows an accepted Ticket through execution, delivery and recovery. It builds on [001 Domain model](001-domain.md) and [002 Authorization](002-authorization.md).

## Ticket stages

Each open Ticket has one stage, determined by what it is waiting for. Read the table from top to bottom; the first matching row wins.

| Stage | Condition | Attention lane / status |
| --- | --- | --- |
| person / delivery | Delivering an Input to the Executor Session failed; retried automatically with exponential backoff | Needs you (`需要你处理`) · Delivery failed |
| person / answer | It has an Attention question waiting for a person | Needs you (`需要你处理`) · Needs input |
| person / review | The latest Report is `ready` while a bound Thread remains open | In review (`待检阅 / 空闲`) · Awaiting review |
| person / blocked, failed | The latest Report is `blocked` or `failed`, and no person's message reached the Ticket since | Needs you (`需要你处理`) · Blocked / Failed |
| idle | The latest Report is `waiting`, or the Assignment ended its turn without a report | In review (`待检阅 / 空闲`) · Idle |
| working | Everything else (including newly created `pending` Assignments launching immediately) | Working (`执行中`) |

Ended Tickets appear in the fourth lane (`已归档 / Archive`), showing their outcome (`completed`, `merged`, `closed`, `dropped`, or `stopped`).

## Parallel Execution Without Queueing

Each Ticket gets an Executor Session named `worker-<ticket id>` and a directory named after the Ticket's short name under `<stateDir>/work`. There is **no concurrency slot cap or launch queue**: accepted Tickets, follow-up deliveries, and proactive candidate assessments dispatch immediately in parallel.

Executor Sessions run commands without approval as the operator's OS user. Their `dsh-superagent-worker` preset contains the work tools and moves foreground shell commands to background jobs after 5 seconds so workers can receive new Inputs at the next step.

User-facing Router conversations use the `Superagent Router` (`dsh-superagent-router`) preset, with 5-second shell and job-wait limits and the routing toolset. Multiple Router conversations may exist simultaneously; each Ticket remembers the Router conversation (`routerSessionId`) that created it so worker questions, reports and follow-up notices return to that exact conversation. Worker subagents use DeepSeek Harness's `standard` preset with the worker's tool restrictions.

New DSH tickets bind the selected registered project independently of their source conversation. In a Git project the executor pins the local base commit and provisions a Worker-owned checkout with the optional **Change requests & worktrees** bundle before delivering work. Enable the bundle in the DSH profile for these tickets. Uncommitted source changes are not copied. Existing ticket directories, configured prepare commands, and non-Git project tasks retain their directory-based workflow. Inspect the Worker Session for the native Forge review panel.

### Background work

When a turn ends with shell jobs or subagents still running, the Ticket stays `working` (`background_running`) without reporting `waiting` prematurely. Once all background work settles, the Executor reports `waiting`. Background work has at most 30 minutes per turn before shell jobs are killed and reported.

A handoff to a person (`ready`, `blocked`, `failed`, or a question in `human_action`) stops subagents immediately while keeping shell jobs (such as a dev server for review) until the Assignment ends.

### Execution variables

Executor Sessions receive Ticket-specific environment variables in their shell and prompt:

| Variable | Registered by | Value |
| --- | --- | --- |
| `DSH_SUPERAGENT_DIR`, `DSH_SUPERAGENT_NAME`, `DSH_SUPERAGENT_TICKET` | Executor | The Ticket's directory, short name and id |
| `DSH_SUPERAGENT_BLOCKED_COMMANDS` | Executor | Blocked command names, when configured |
| `DSH_SUPERAGENT_DSH_WORKSPACE` | DSH Source | The workspace path of the Router conversation that started the Ticket, when bound |

## How a Ticket ends

- **Ready without a bound review Thread:** a `ready` Report ends the Ticket as `completed`, and its summary is relayed back to the Router conversation so the Router can present the result to the user.
- **Nothing to do:** a `dropped` Report ends the Ticket when no work is needed; a later human message on its Thread can still resume it.
- **Bound Threads:** if a Source binds external Threads to a Ticket, the Ticket ends once all opened or followed bound Threads close.
- **Stopped by a person:** asking the Router to stop a Ticket withdraws its Mandate and ends it as `stopped`.

## Failure and recovery

### Executor blocked or failed

Transient provider or network errors (HTTP 408, 429, 5xx, or connection resets/timeouts) retry automatically up to three times with backoff. Once an Assignment reports `blocked` or `failed`, automatic Inputs are held until a person replies in the Router conversation (or asks the Router to retry via `orchestrator_ticket_retry`).

### Restart and durable effects

Running Assignments interrupted by a host restart are resumed with a recovery note telling the Executor to inspect its directory and git history before repeating external actions. All relays, notices, launches, deliveries and channel replies are persisted in the SQLite `effect` queue before execution and retried with exponential backoff across restarts.
