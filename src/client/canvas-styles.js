export const canvasStyles = `
.sa-workbench .sa-flow {
  min-inline-size: 0;
  padding-block: var(--sa-ticket-space, 16px) 16px;
}
.sa-workbench .sa-flow-header { display: flex; align-items: start; justify-content: space-between; flex-wrap: wrap; gap: 4px 12px; margin-block-end: 12px; }
.sa-workbench .sa-flow-header > div { min-inline-size: 0; }
.sa-workbench .sa-flow-header .sa-flow-motion { display: none; color: var(--sa-muted); }
.sa-workbench .sa-flow-motion:not([aria-disabled=true]):hover { color: var(--sa-text); }
.sa-workbench .sa-flow-motion svg { flex: none; }
.sa-workbench .sa-flow-summary { margin-block-start: 2px; color: var(--sa-muted); font-size: 13px; }
.sa-workbench .sa-flow-board { border-radius: var(--sa-radius); background: var(--sa-panel); }
.sa-workbench .sa-flow-chart { padding: 12px; }
.sa-workbench .sa-flow-graphic { position: relative; isolation: isolate; }
.sa-workbench .sa-flow-wires { display: none; position: absolute; z-index: -1; inset: 0; inline-size: 100%; block-size: 100%; pointer-events: none; }
.sa-workbench .sa-flow-wires:dir(rtl) { transform: scaleX(-1); }
.sa-workbench .sa-flow-wires path { fill: none; stroke-linecap: round; }
.sa-workbench .sa-flow-edge { stroke: color-mix(in srgb, var(--sa-muted) 35%, var(--sa-line)); stroke-width: 1.25; }
.sa-workbench .sa-flow-wires [data-tone=done] > .sa-flow-edge { stroke: color-mix(in srgb, var(--sa-ok) 55%, var(--sa-line)); }
.sa-workbench .sa-flow-wires :is([data-tone=wait], [data-tone=warn]) > .sa-flow-edge { stroke: var(--sa-warn); }
.sa-workbench .sa-flow-wires [data-live] > .sa-flow-edge { stroke: color-mix(in srgb, var(--sa-live) 40%, var(--sa-line)); }
.sa-workbench .sa-flow-edge-motion { display: none; stroke: var(--sa-live); stroke-width: 2; stroke-dasharray: 5 11; }

.sa-workbench .sa-flow-nodes { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; margin: 0; padding: 0; list-style: none; }
.sa-workbench .sa-flow-node { --sa-flow-accent: var(--sa-muted); display: grid; min-inline-size: 0; }
.sa-workbench .sa-flow-node[data-tone=done] { --sa-flow-accent: var(--sa-ok); }
.sa-workbench .sa-flow-node:is([data-tone=live], [data-tone=ready]) { --sa-flow-accent: var(--sa-live); }
.sa-workbench .sa-flow-node:is([data-tone=wait], [data-tone=warn]) { --sa-flow-accent: var(--sa-warn); }
.sa-workbench .sa-flow-card {
  display: flex;
  align-items: center;
  gap: 8px;
  min-inline-size: 0;
  min-block-size: 60px;
  padding: 8px;
  background: var(--sa-bg);
  border: 1px solid var(--sa-line);
  border-radius: 8px;
}
.sa-workbench .sa-flow-node[data-current] > .sa-flow-card {
  border-color: color-mix(in srgb, var(--sa-flow-accent) 65%, var(--sa-line));
  background: color-mix(in srgb, var(--sa-flow-accent) 6%, var(--sa-bg));
}
.sa-workbench .sa-flow-icon {
  position: relative;
  flex: none;
  display: grid;
  place-items: center;
  inline-size: 28px;
  block-size: 28px;
  border-radius: 8px;
  color: var(--sa-flow-accent);
  background: color-mix(in srgb, var(--sa-flow-accent) 10%, var(--sa-bg));
}
.sa-workbench .sa-flow-node[data-live] .sa-flow-icon::after {
  content: '';
  position: absolute;
  pointer-events: none;
  inset: 0;
  border: 1px solid var(--sa-flow-accent);
  border-radius: inherit;
  opacity: .48;
}
.sa-workbench .sa-flow-node-copy {
  display: grid;
  min-inline-size: 0;
  gap: 2px;
  overflow-wrap: anywhere;
  font-size: 14px;
  line-height: 1.35;
}
.sa-workbench .sa-flow-node-copy strong { font-weight: 600; }
.sa-workbench .sa-flow-node-copy > span { color: var(--sa-muted); font-size: 12px; }
.sa-workbench .sa-flow-node[data-current] .sa-flow-node-copy > span { color: var(--sa-text); font-weight: 550; }
.sa-workbench .sa-flow-facts { display: flex; flex-wrap: wrap; gap: 4px 12px; margin-block-start: 8px; color: var(--sa-muted); font-size: 12px; font-variant-numeric: tabular-nums; }

@container sa-workbench (min-width: 760px) {
  .sa-workbench .sa-flow-wires { display: block; }
  .sa-workbench .sa-flow-nodes { grid-template-columns: repeat(4, minmax(0, 1fr)); grid-template-rows: minmax(60px, auto) minmax(60px, auto); gap: 12px 0; }
  .sa-workbench .sa-flow-node { margin-inline: 8%; }
  .sa-workbench .sa-flow-node[data-node=answer] { grid-column: 2; }
}
@container sa-workbench (max-width: 430px) {
  .sa-workbench .sa-flow-nodes { grid-template-columns: minmax(0, 1fr); }
  .sa-workbench .sa-flow-card { min-block-size: 48px; }
}
@media (prefers-reduced-motion: no-preference) and (forced-colors: none) {
  .sa-workbench .sa-flow-header .sa-flow-motion:is([data-moving],:focus) { display: inline-flex; }
  .sa-workbench .sa-flow-edge-motion { display: inline; animation: sa-flow-edge-shift 1.6s linear infinite; }
  .sa-workbench .sa-flow-node[data-live] .sa-flow-icon::after { animation: sa-flow-icon-pulse 2.4s ease-out infinite; }
  .sa-workbench .sa-flow-graphic[data-paused] .sa-flow-edge-motion,
  .sa-workbench .sa-flow-graphic[data-paused] .sa-flow-icon::after { animation-play-state: paused; }
}
@media (prefers-reduced-motion: reduce) {
  .sa-workbench .sa-flow-edge-motion { display: none; }
}
@media (forced-colors: active) {
  .sa-workbench .sa-flow-card { border-color: CanvasText; }
  .sa-workbench .sa-flow-node[data-current] > .sa-flow-card { outline: 1px solid Highlight; border-color: Highlight; }
  .sa-workbench .sa-flow-edge { stroke: CanvasText; }
}
@keyframes sa-flow-edge-shift { to { stroke-dashoffset: -16; } }
@keyframes sa-flow-icon-pulse { from { opacity: .65; } to { opacity: 0; transform: scale(1.18); } }
`
