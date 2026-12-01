# Stage 4: Frontend Workbench Visual, Interaction & Motion Redesign

## 1. Design Synthesis & Constraints

The Superagent panel (`src/client/*`) was redesigned by synthesizing patterns from modern engineering workbenches while preserving the official 6-stage domain structure (`Overview`, `Source`, `Trigger`, `Eval`, `Execution`, `Settings`) and staying 100% native to DeepSeek Harness `--dsw-alias-*` light/dark design tokens with zero external UI dependencies:

- **Command Header & Quick Launch (`src/client/app.tsx`)**: Added Superagent brand glyph (`spark`), live status indicator (`StateDot`), and a global **发起对话 / Start chat** (`quickChat`) button right beside **打开主 Session** that creates a new DSH Superagent conversation (`POST /orchestrator/api/sources/dsh/conversations`) from any tab.
- **Geist Telemetry Tiles & Elevated Action Cards (`src/client/client.css`, `src/client/overview.tsx`)**: Upgraded `.dt-stats` into a responsive grid of tabular-nums metric tiles (`20px` bold figures, interactive hover states) and elevated Overview `待处理工单` / `系统问题` rows into crisp hairline cards with semantic accent bars.
- **Multica 4-Column Stage Kanban (`src/client/board.tsx`, `src/client/execution.tsx`)**: Added a `列表 / 看板` (`List / Board`) `<Pill>` view switcher (preserving top-level `[role="tab"]` strictly to the 6 main tabs) and `ExecutionBoard` grouping Tickets into the 4 canonical domain stages (`待处理` `person`, `执行中` `working`, `等待新触发` `idle`, `已结束` `ended`), with an elevated Executor control bar and visual slot utilization meter.
- **Linear Split-Peek Inspector (`src/client/board.tsx`, `src/client/rows.tsx`)**: Added an icon-only preview trigger (`dt-peek-btn`) on both Execution list rows and Kanban cards that opens `TicketPeek` (`<aside class="dt-peek">`) with semantic stage badge, Mandate strength, attention question banner, Markdown report summary, thread chips, direct actions (`打开完整工单`, `打开 Session`, `重试`, `停止`), and `Escape` dismissal with keyboard focus restoration.
- **Semantic Stage Pills, Langfuse Timeline Rail & Motion Choreography (`src/client/client.css`)**: Upgraded `.dt-stage` into semantic tinted pills (`done`, `ongoing`, `warning`, `error`, `idle`), added a vertical timeline rail with node markers on Thread timelines (`.dt-timeline` / `.dt-event`), widened `.dt-column` smoothly (`960px` → `1200px`) when Kanban or Split-Peek is active, and gated all entrance/hover transitions behind `@media (prefers-reduced-motion: reduce)`.

## 2. Automated Contract Verification

- `tests/panel-workbench.spec.tsx` (3 tests): verifies Header `发起对话`, Execution 4-column `看板` grouping & card navigation, and `TicketPeek` open/switch/`Escape`-focus-restore/`打开完整工单` across both List and Board modes.
- `tests/styles.spec.ts`: confirms zero unused `.dt-*` classes, one rule per line, unique selectors per block, and single-line `@keyframes`.
- `tests/controls.spec.tsx`: confirms zero runtime `@deepseek-ai/*` client imports and an acyclic client module graph.
- `tests/locales.spec.ts` & `tests/docs.spec.ts`: confirms complete bilingual copy parity and full `docs/007-architecture.md` module/test coverage.

## 3. Live Multi-Theme & Multi-Viewport Browser Verification

Verified live in `dsh web` (`0.2.2-rc.5`) with real DeepSeek V4.1 Flash (`deepseek-official/deepseek-flash`) tickets (`#bc7bdb` completed `ui-check.txt` + `#e6475f` awaiting human answer for `app-config.json`):

- **Console / Page Errors**: `0` across all 60 browser steps.
- **Responsive Fit (Zero Horizontal Overflow)**:
  - Desktop `1280×820`: `html`/`body` `1280×820`; 4-column Kanban renders side-by-side (`step_58`).
  - Compact `680×780`: `html`/`body` `680×780`, `.dt-board` `620.6px` (clean 2-column collapse).
  - Mobile `390×844`: `html`/`body` `390×844`, `.dt-board` `337px` (clean 1-column collapse).

### Visual Evidence

- Overview (Light, `1280×820`): [ui-overview-light.png](evidence/ui-overview-light.png)
- Overview (Dark, `1280×820`): [ui-overview-dark.png](evidence/ui-overview-dark.png)
- Execution 4-Column Kanban Board (Light, `1280×820`): [ui-board-light.png](evidence/ui-board-light.png)
- Execution 4-Column Kanban Board (Dark, `1280×820`): [ui-board-dark.png](evidence/ui-board-dark.png)
- Execution List + Split-Peek Inspector (Light): [ui-peek-light.png](evidence/ui-peek-light.png)
- Ticket Detail Page (Light): [ui-ticket-detail-light.png](evidence/ui-ticket-detail-light.png)
- Execution Kanban Board (Compact `680×780`, Dark): [ui-board-compact.png](evidence/ui-board-compact.png)
- Execution Kanban Board (Mobile `390×844`, Dark): [ui-board-mobile.png](evidence/ui-board-mobile.png)
