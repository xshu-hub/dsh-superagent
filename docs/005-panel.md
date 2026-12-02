# 005 · Read-Only Multica-Aligned Kanban Panel

The browser panel (`src/client/*`) is a **pure read-only Kanban board** aligned with `multica-ai/multica`'s board surface and `OrchestratorInc/agent-orchestrator`'s automatic runtime telemetry. Users start and follow up on work directly in DSH chat by choosing the **Superagent Router** preset; the panel automatically projects parallel execution state across 5 Kanban columns with zero manual fields.

## Profile and memory

Open **画像与记忆 / Profile & memory** from the board toolbar. Choose personal, current project, or both scopes. Workspace selection uses the registered repository, and a project override is reflected in the selected workspace's effective status. The panel groups records by dimension and supports filtering by status and text. Open a record's evidence to read the user's original message, inspect available prior context, or jump to the source session. Excerpt search matches evidence that has been loaded. Corrections and confirmed forget operations use the same SQLite records as Router and Worker. Concurrent edits return a conflict and let the user reload.

DSH peers reviewed for this surface include [dsh-memory-manager](https://github.com/MoonlitDropOfBlood/dsh-memory-manager), [dsh-hermes-memory](https://github.com/isheng-eqi/dsh-hermes-memory), and [dsh-memoir's source-turn navigation](https://github.com/Qinling-Melon-Farmers/dsh-memoir/blob/d12e514/src/client/panel.tsx). Agent and chat memory references include [Hermes](https://hermes-agent.nousresearch.com/docs/user-guide/features/memory/), [LibreChat User Memory](https://www.librechat.ai/docs/features/memory), and [Open WebUI personalization](https://github.com/open-webui/open-webui/blob/main/src/lib/components/chat/Settings/Personalization.svelte).

## Pure Kanban Surface

1. **Slim 48px Board Bar (No Title or Search Clutter)**:
   - Left: View scope menu (`全部任务` · `未完成任务` · `智能体正在运行`), Multica-style filter popover (`状态` checkboxes with `StatusIcon` + `智能体状态` `运行中` / `空闲`), and inline dismissible filter chips when active.
   - Right: Live `WorkingChip` (overlapping circular agent avatar stack with `+N` overflow + active agent count) and the bilingual `?` glossary trigger.
   - No `0 / 3` concurrency cap meter, no list/table view toggle, and no settings/source configuration forms.
2. **5 Full-Height Status Columns (`src/app/views/records.ts`, `src/client/board.tsx`)**:
   - **`待办` (`todo`)**: Accepted tickets preparing their workspace or awaiting initial worker turn (`starting`).
   - **`进行中` (`in_progress`)**: Actively running turns, background shell jobs/subagents, or transient retries (`working`, `background_running`, `retrying`), displaying a live shimmering `运行中` (`Working`) badge on cards.
   - **`审核中` (`in_review`)**: Ready deliverables, open review threads, or idle workers awaiting inspection or follow-ups (`awaiting_review`, `idle`).
   - **`已阻塞` (`blocked`)**: Questions needing a user reply in Router chat, blocked runs, failed runs, or undelivered inputs (`needs_input`, `blocked`, `failed`, `delivery_failed`).
   - **`已完成` (`done`)**: Archived tickets (`completed`, `merged`, `dropped`, `stopped`).
3. **Floating `IssuePeek` Side Drawer & Full Detail Route**:
   - Clicking any card opens the floating right-edge `IssuePeek` drawer (`J` / `K` card stepping, `Escape` close with focus restoration) with 4 tabs (`概览` · `代码变更` · `后台与子代理` · `时间线`), one-click jumps to the originating **Router Session** and **Executor Session** (`worker-<ticketId>`), and an expand action to the full two-column `TicketPage` (`src/client/ticket.tsx`).

## Loopback Read-Only HTTP Surface

`src/app/http.ts` registers `/orchestrator/api` exclusively on loopback (`127.0.0.1` / `localhost` / `::1`) with same-origin + `X-Orchestrator-Request: 1` enforcement and exposes only four `GET` endpoints:

- `GET /orchestrator/api/state` — setup health, 5-column counts, active agent count, and background task count.
- `GET /orchestrator/api/search?q=...` — ticket search by `SA-#` number, title, prompt, summary, worktree, ID, or Session.
- `GET /orchestrator/api/tickets?state=...&offset=...&limit=...` — paginated ticket list across all or per-lane states.
- `GET /orchestrator/api/tickets/:id` — full read-only ticket detail enriched with Git diff telemetry, live background jobs/subagents, token/step/tool telemetry, and unified timeline.
