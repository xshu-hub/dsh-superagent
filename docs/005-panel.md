# 005 · Single-Layer 3-Tab Panel

The browser panel (`src/client/*`) uses a slim `48px` single-layer 3-Tab header (**`任务看板` / `Task Board`** · **`项目记忆` / `Project Memory`** · **`个人画像` / `Personal Profile`**) with no redundant brand header, no secondary tabs, and no separate back-button routes. Users submit and follow up on work directly in DSH chat by choosing the **Superagent Router** preset; the panel automatically projects parallel execution state and lets the user curate scoped memories alongside it.

## Primary Tabs

1. **`任务看板` (`Task Board`)**:
   - **Single-Row `48px` Header Controls**: Compact inline filter pills (`全部` · `进行中` · `待你处理`) and a ticket search input live on the right of the same `48px` bar next to the bilingual `?` glossary trigger.
   - **5 Full-Height Status Columns (`src/app/views/records.ts`, `src/client/board.tsx`)** (always displayed even when a lane or the whole board has `0` tickets):
     - **`待办` (`todo`)**: Accepted tickets preparing their workspace or awaiting initial worker turn (`starting`).
     - **`进行中` (`in_progress`)**: Actively running turns, background shell jobs/subagents, or transient retries (`working`, `background_running`, `retrying`), displaying a live shimmering `运行中` badge on cards.
     - **`审核中` (`in_review`)**: Ready deliverables, open review threads, or idle workers awaiting inspection or follow-ups (`awaiting_review`, `idle`).
     - **`已阻塞` (`blocked`)**: Questions needing a user reply in Router chat, blocked runs, failed runs, or undelivered inputs (`needs_input`, `blocked`, `failed`, `delivery_failed`).
     - **`已完成` (`done`)**: Archived tickets (`completed`, `merged`, `dropped`, `stopped`).
   - **Floating `IssuePeek` Side Drawer (Unique Ticket Detail Surface)**:
     - Clicking any card opens the floating right-edge `IssuePeek` drawer (`J` / `K` card stepping, `Escape` close with focus restoration) with vertical collapsible disclosure sections (`原始需求与进展摘要`, `代码变更`, `后台与子代理`, `活动时间线` — zero secondary tabs), an applied-memory strip linking to `项目记忆`, a primary **Router** follow-up/answer CTA, and a secondary view-only **Worker** inspection link.

2. **`项目记忆` (`Project Memory`)**:
   - Manages rules and conventions scoped to the selected registered Git repository (automatically excluding temporary `worker-*` execution directories and sharing across worktrees).
   - Provides a one-line quick-add form, an auto-learning pause/resume control, a top AI-candidate adopt/dismiss banner, inline editing, version-checked deletion confirmation (`HTTP 409` on concurrent edits), and expandable original user message quotes with one-click jump back to the source chat.

3. **`个人画像` (`Personal Profile`)**:
   - Manages cross-project personal background and default working habits without any project-selector clutter.
   - Supports the same quick-add, inline edit, version-checked delete, original message provenance, and auto-learning pause/resume controls, while gently indicating when an item is overridden by a rule in `项目记忆`.

DSH peers reviewed for this surface include [dsh-memory-manager](https://github.com/MoonlitDropOfBlood/dsh-memory-manager), [dsh-hermes-memory](https://github.com/isheng-eqi/dsh-hermes-memory), and [dsh-memoir's source-turn navigation](https://github.com/Qinling-Melon-Farmers/dsh-memoir/blob/d12e514/src/client/panel.tsx). Agent and chat memory references include [Hermes](https://hermes-agent.nousresearch.com/docs/user-guide/features/memory/), [LibreChat User Memory](https://www.librechat.ai/docs/features/memory), and [Open WebUI personalization](https://github.com/open-webui/open-webui/blob/main/src/lib/components/chat/Settings/Personalization.svelte).

## Loopback HTTP Surface

`src/app/http.ts` registers `/orchestrator/api` exclusively on loopback (`127.0.0.1` / `localhost` / `::1`) with same-origin + `X-Orchestrator-Request: 1` enforcement:

- `GET /orchestrator/api/state` — setup health, 5-column counts, active agent count, and background task count.
- `GET /orchestrator/api/search?q=...` — ticket search by `SA-#` number, title, prompt, summary, worktree, ID, or Session.
- `GET /orchestrator/api/tickets?state=...&offset=...&limit=...` — paginated ticket list across all or per-lane states.
- `GET /orchestrator/api/tickets/:id` — full read-only ticket detail enriched with Git diff telemetry, live background jobs/subagents, token/step/tool telemetry, and unified timeline.
- `GET / POST /orchestrator/api/memory` — authenticated local-browser memory listing (with worker-filtered workspaces), evidence quote lookup, and `create` / `correct` / `forget` / `pause` / `resume` operations.
