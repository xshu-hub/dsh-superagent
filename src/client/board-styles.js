export const boardStyles = `
.sa-workbench .sa-lane-board {
  --sa-lane-min: 0px;
  --sa-exceptional-columns: 1;
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  align-items: stretch;
  gap: 12px;
  min-inline-size: 0;
}
.sa-workbench .sa-lane-board > section {
  --sa-lane-tone: var(--sa-muted);
  min-inline-size: 0;
  min-block-size: var(--sa-lane-min);
  border-radius: 12px;
  padding: 12px;
  background: var(--sa-layer);
  background: color-mix(in srgb, var(--sa-lane-tone) 7%, var(--sa-bg));
}
.sa-workbench .sa-lane-board > [data-lane=active] { --sa-lane-tone: var(--sa-live); }
.sa-workbench .sa-lane-board > [data-lane=waiting] { --sa-lane-tone: var(--sa-warn); }
.sa-workbench .sa-lane-board > [data-lane=needs-review] { --sa-lane-tone: var(--sa-review); }
.sa-workbench .sa-lane-board > [data-lane=ended] { --sa-lane-tone: var(--sa-ok); }
.sa-workbench .sa-lane-board > [data-lane=exceptional] {
  --sa-lane-tone: var(--sa-bad);
  grid-column: 1 / -1;
  min-block-size: 0;
}
.sa-workbench .sa-lane-board-heading {
  display: flex;
  align-items: center;
  gap: 8px;
  min-block-size: 24px;
  margin: 0 0 12px;
  padding-inline: 2px;
  font-size: 14px;
  font-weight: 650;
  line-height: 1.35;
}
.sa-workbench .sa-lane-board-heading > svg { flex: none; color: var(--sa-lane-tone); }
.sa-workbench .sa-lane-board-label { min-inline-size: 0; overflow-wrap: anywhere; }
.sa-workbench .sa-lane-board-count {
  flex: none;
  margin-inline-start: auto;
  min-inline-size: 24px;
  padding: 2px 6px;
  border-radius: 6px;
  background: var(--sa-bg);
  color: var(--sa-muted);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
  text-align: center;
}
.sa-workbench .sa-lane-board-stack {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 8px;
  list-style: none;
  padding: 0;
}
.sa-workbench [data-lane=exceptional] .sa-lane-board-stack {
  grid-template-columns: repeat(var(--sa-exceptional-columns), minmax(0, 1fr));
}
.sa-workbench .sa-lane-board-item { min-inline-size: 0; }
.sa-workbench .sa-lane-board-card {
  position: relative;
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  align-content: start;
  gap: 6px;
  inline-size: 100%;
  block-size: 100%;
  min-inline-size: 0;
  min-block-size: 44px;
  padding: 12px;
  border: 1px solid var(--sa-line);
  border-radius: 8px;
  background: var(--sa-bg);
  box-shadow: 0 1px 2px color-mix(in srgb, var(--sa-text) 7%, transparent);
  text-align: start;
  cursor: pointer;
}
@media (hover: hover) {
  .sa-workbench .sa-lane-board-card:hover { border-color: var(--sa-line-strong); background: var(--sa-hover); }
}
.sa-workbench .sa-lane-board-card:active { background: var(--sa-active); }
.sa-workbench .sa-lane-board-card:focus-visible { outline-color: var(--sa-live); outline-offset: 2px; }
.sa-workbench :is(.sa-lane-board-card-head, .sa-lane-board-meta) {
  display: flex;
  align-items: baseline;
  flex-wrap: wrap;
  gap: 4px 8px;
  min-inline-size: 0;
}
.sa-workbench .sa-lane-board-ref {
  min-inline-size: 0;
  margin-inline-end: auto;
  color: var(--sa-muted);
  font-family: var(--dsh-font-family-monospace, monospace);
  font-size: 12px;
  line-height: 1.35;
  overflow-wrap: anywhere;
}
.sa-workbench .sa-lane-board-state { min-inline-size: 0; max-inline-size: 100%; }
.sa-workbench :is(.sa-lane-board-state .sa-status, .sa-lane-board-uncertain) {
  display: inline-block;
  max-inline-size: 100%;
  padding: 1px 6px;
  border-radius: 5px;
  color: var(--sa-text);
  font-size: 12px;
  font-weight: 600;
  line-height: 1.45;
  overflow-wrap: anywhere;
}
.sa-workbench .sa-lane-board-state :is(.sa-status-stopping, .sa-status-stopped) { --sa-state: var(--sa-warn); }
.sa-workbench .sa-lane-board-state .sa-status-uncertain { --sa-state: var(--sa-bad); }
.sa-workbench .sa-lane-board-state .sa-dot { display: none; }
.sa-workbench .sa-lane-board-uncertain { background: color-mix(in srgb, var(--sa-bad) 15%, var(--sa-bg)); }
.sa-workbench :is(.sa-lane-board-title, .sa-lane-board-preview) {
  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
  min-inline-size: 0;
  overflow: hidden;
  overflow-wrap: anywhere;
}
.sa-workbench .sa-lane-board-title { font-size: 14px; font-weight: 650; line-height: 1.38; }
.sa-workbench .sa-lane-board-context { min-inline-size: 0; }
.sa-workbench .sa-lane-board-preview { color: var(--sa-muted); font-size: 13px; line-height: 1.45; }
.sa-workbench .sa-lane-board-meta { margin-block-start: 4px; }
.sa-workbench .sa-lane-board-meta > bdi {
  flex: 1 1 3.5rem;
  min-inline-size: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.sa-workbench .sa-lane-board-meta > time {
  min-inline-size: 0;
  max-inline-size: 100%;
  margin-inline-start: auto;
  font-variant-numeric: tabular-nums;
}
.sa-workbench .sa-lane-board-empty { padding: 4px 2px 12px; }
@container sa-workbench (min-width: 520px) {
  .sa-workbench .sa-lane-board {
    --sa-lane-min: 11rem;
    --sa-exceptional-columns: 2;
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}
@container sa-workbench (min-width: 900px) {
  .sa-workbench .sa-lane-board {
    --sa-lane-min: max(15rem, calc(100dvh - 16rem));
    --sa-exceptional-columns: 4;
    grid-template-columns: repeat(4, minmax(0, 1fr));
    gap: 16px;
  }
}
@container sa-workbench (900px <= width < 1180px) {
  /* Leave room to see the attention row when the fifth lane wraps. */
  .sa-workbench .sa-lane-board[data-exceptional] { --sa-lane-min: min(26rem, 46dvh); }
}
@container sa-workbench (min-width: 1180px) {
  .sa-workbench .sa-lane-board[data-exceptional] {
    --sa-exceptional-columns: 1;
    grid-template-columns: repeat(5, minmax(0, 1fr));
  }
  .sa-workbench .sa-lane-board > [data-lane=exceptional] { grid-column: auto; min-block-size: var(--sa-lane-min); }
}
@media (forced-colors: active) {
  .sa-workbench .sa-lane-board > section { outline: 1px solid CanvasText; }
  .sa-workbench :is(.sa-lane-board-card, .sa-lane-board-uncertain) { border: 1px solid ButtonText; }
  .sa-workbench .sa-lane-board-card:focus-visible { outline: 2px solid Highlight; }
}
`
