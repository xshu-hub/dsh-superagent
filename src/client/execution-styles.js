export const executionStyles = `
.sa-workbench .sa-execution { --sa-trace-accent: var(--sa-live); min-inline-size: 0; }
.sa-workbench .sa-execution-limited { margin-block-end: 12px; }
.sa-workbench .sa-execution-layout { display: grid; grid-template-columns: minmax(0,1fr); align-items: start; gap: 12px; }
.sa-workbench .sa-trace-picker { min-inline-size: 0; }
.sa-workbench .sa-trace-select { display: grid; gap: 4px; font-size: 13px; font-weight: 620; }
.sa-workbench .sa-trace-select select { min-block-size: 44px; border-radius: 8px; font-weight: 450; }
.sa-workbench .sa-trace-rail { display: none; }
.sa-workbench :is(.sa-trace-rail,.sa-trace-detail) { min-inline-size: 0; border: 1px solid var(--sa-line); border-radius: 8px; }
.sa-workbench .sa-trace-rail { background: var(--sa-layer); }
.sa-workbench .sa-trace-rail-head {
  display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 10px 12px;
  border-block-end: 1px solid var(--sa-line);
}
.sa-workbench .sa-trace-rail-head h3 { font-size: 13px; }
.sa-workbench .sa-trace-count { color: var(--sa-muted); font-size: 12px; font-variant-numeric: tabular-nums; }
.sa-workbench .sa-trace-options { display: grid; gap: 3px; max-block-size: min(60vh,34rem); overflow-y: auto; padding: 6px; }
.sa-workbench .sa-trace-choice { display: block; position: relative; min-inline-size: 0; cursor: pointer; }
.sa-workbench .sa-trace-choice > input.sa-trace-radio {
  position: absolute; inset-inline-start: 12px; inset-block-start: 16px;
  inline-size: 1px; block-size: 1px; min-block-size: 0; margin: 0; padding: 0; border: 0;
  overflow: hidden; clip-path: inset(50%);
}
.sa-workbench .sa-trace-option {
  position: relative; display: grid; align-content: center; min-block-size: 44px; min-inline-size: 0;
  gap: 2px; padding: 7px 8px; padding-inline-start: 29px; border: 1px solid transparent; border-radius: 8px;
}
.sa-workbench .sa-trace-option::before, .sa-workbench .sa-trace-option::after {
  content: ''; position: absolute; inset-inline-start: 9px; inset-block-start: 10px; border-radius: 50%;
}
.sa-workbench .sa-trace-option::before { inline-size: 12px; block-size: 12px; border: 1px solid var(--sa-muted); }
.sa-workbench .sa-trace-option::after { inset-inline-start: 12px; inset-block-start: 13px; inline-size: 6px; block-size: 6px; }
.sa-workbench .sa-trace-choice:hover .sa-trace-option { background: var(--sa-hover); }
.sa-workbench .sa-trace-radio:checked + .sa-trace-option {
  border-color: color-mix(in srgb,var(--sa-trace-accent) 32%,var(--sa-line));
  background: color-mix(in srgb,var(--sa-trace-accent) 9%,var(--sa-bg));
}
.sa-workbench .sa-trace-radio:checked + .sa-trace-option::before { border-color: var(--sa-trace-accent); }
.sa-workbench .sa-trace-radio:checked + .sa-trace-option::after { background: var(--sa-trace-accent); }
.sa-workbench .sa-trace-radio:focus-visible + .sa-trace-option { outline: 2px solid var(--sa-trace-accent); outline-offset: -2px; }
.sa-workbench .sa-trace-title {
  display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; overflow: hidden; overflow-wrap: anywhere;
  font-size: 13px; font-weight: 630; line-height: 1.35;
}
.sa-workbench .sa-trace-workspace { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--sa-muted); font-size: 12px; }
.sa-workbench .sa-trace-option-meta { display: flex; align-items: baseline; flex-wrap: wrap; gap: 1px 8px; font-size: 12px; }
.sa-workbench .sa-trace-option-meta time { min-inline-size: 0; color: var(--sa-muted); overflow-wrap: anywhere; }
.sa-workbench .sa-trace-state { display: inline-flex; align-items: baseline; gap: 5px; color: var(--sa-muted); font-size: 12px; font-weight: 610; }
.sa-workbench .sa-trace-state-dot { align-self: center; inline-size: 6px; block-size: 6px; flex: none; border: 1px solid currentColor; border-radius: 50%; }
.sa-workbench .sa-trace-state[data-group=traceGroupRecorded] .sa-trace-state-dot { background: currentColor; }
.sa-workbench .sa-trace-state[data-group=traceGroupRunning] { color: var(--sa-text); }
.sa-workbench .sa-trace-state[data-group=traceGroupRunning] .sa-trace-state-dot { color: var(--sa-trace-accent); background: currentColor; }

.sa-workbench .sa-trace-detail-head {
  display: flex; flex-wrap: wrap; align-items: flex-start; justify-content: space-between; gap: 12px 16px;
  padding: 14px 16px; border-block-end: 1px solid var(--sa-line);
}
.sa-workbench .sa-trace-detail-title { flex: 1 1 16rem; min-inline-size: 0; }
.sa-workbench .sa-trace-detail-title h3 { font-size: 18px; font-weight: 670; line-height: 1.35; }
.sa-workbench .sa-trace-detail-meta { display: flex; flex-wrap: wrap; align-items: baseline; gap: 2px 12px; margin-block-start: 4px; }
.sa-workbench .sa-trace-detail-meta:empty { display: none; }
.sa-workbench .sa-execution time { font-variant-numeric: tabular-nums; }
.sa-workbench .sa-trace-empty { display: grid; align-content: center; justify-items: start; gap: 4px; min-block-size: 116px; padding: 16px; }

.sa-workbench .sa-role-strip { padding: 10px 16px 12px; border-block-end: 1px solid var(--sa-line); background: var(--sa-layer); }
.sa-workbench .sa-role-strip-head { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: 0 8px; margin-block-end: 8px; }
.sa-workbench .sa-role-strip h4, .sa-workbench .sa-trace-empty h4 { margin: 0; font-size: 13px; font-weight: 630; overflow-wrap: anywhere; }
.sa-workbench .sa-role-strip .sa-flow-motion { display: none; color: var(--sa-muted); }
.sa-workbench .sa-role-association {
  --sa-role-gap: 16px; display: grid; grid-template-columns: minmax(0,13rem); gap: var(--sa-role-gap);
  align-items: stretch; min-inline-size: 0; list-style: none; padding: 0;
}
.sa-workbench .sa-role-association[data-linked] { grid-template-columns: repeat(2,minmax(0,13rem)); }
.sa-workbench .sa-role-node {
  display: flex; align-items: center; gap: 8px; min-inline-size: 0; position: relative; color: var(--sa-muted);
  border: 1px solid var(--sa-line-strong); border-radius: 8px; background: var(--sa-bg); padding: 6px 8px;
}
.sa-workbench .sa-role-node + .sa-role-node::before {
  content: ''; position: absolute; inset-inline-end: 100%; inset-block-start: 50%;
  inline-size: calc(var(--sa-role-gap) + 2px); border-block-start: 1px solid var(--sa-line-strong); pointer-events: none;
}
.sa-workbench .sa-role-node svg { flex: none; }
.sa-workbench .sa-role-node-text { min-inline-size: 0; display: grid; gap: 1px; font-size: 12px; overflow-wrap: anywhere; }
.sa-workbench .sa-role-node-text strong { color: var(--sa-text); font-size: 13px; font-weight: 620; }
.sa-workbench .sa-role-signal { display: none; }
.sa-workbench .sa-role-node[data-live] { border-color: color-mix(in srgb,var(--sa-trace-accent) 45%,var(--sa-line-strong)); }
.sa-workbench .sa-role-node[data-live] .sa-role-signal {
  position: relative; display: block; inline-size: 6px; block-size: 6px; flex: none; margin-inline: auto 3px;
  border-radius: 50%; background: var(--sa-trace-accent);
}
@media (prefers-reduced-motion: no-preference) and (forced-colors: none) {
  .sa-workbench .sa-role-strip .sa-flow-motion:is([data-moving],:focus) { display: inline-flex; }
  .sa-workbench .sa-role-node[data-live] .sa-role-signal::after {
    content: ''; position: absolute; inset: -3px; border: 1px solid var(--sa-trace-accent); border-radius: 50%;
    animation: sa-trace-signal 2.6s ease-out infinite; pointer-events: none;
  }
  .sa-workbench .sa-role-association[data-paused] .sa-role-signal::after { animation-play-state: paused; }
}
@keyframes sa-trace-signal {
  0%, 15% { opacity: .45; transform: scale(.55); }
  65%, 100% { opacity: 0; transform: scale(1.4); }
}

.sa-workbench .sa-execution-log-head {
  display: flex; flex-wrap: wrap; align-items: baseline; justify-content: space-between; gap: 3px 12px; padding: 12px 16px 9px;
}
.sa-workbench .sa-execution-log-head h4 { margin: 0; font-size: 15px; font-weight: 650; }
.sa-workbench .sa-execution-log-empty { min-block-size: 64px; padding: 4px 16px 16px; }
.sa-workbench .sa-execution-events { inline-size: 100%; table-layout: fixed; border-collapse: collapse; text-align: start; font-size: 13px; }
.sa-workbench .sa-execution-events :is(th,td) { padding: 9px 12px; overflow-wrap: anywhere; vertical-align: top; text-align: start; }
.sa-workbench .sa-execution-events :is(th,td):first-child { padding-inline-start: 16px; }
.sa-workbench .sa-execution-events :is(th,td):last-child { padding-inline-end: 16px; }
.sa-workbench .sa-execution-events th { border-block-start: 1px solid var(--sa-line); color: var(--sa-muted); background: var(--sa-layer); font-size: 12px; font-weight: 620; }
.sa-workbench .sa-execution-events th:nth-child(1) { inline-size: 35%; }
.sa-workbench .sa-execution-events th:nth-child(2) { inline-size: 28%; }
.sa-workbench .sa-execution-events td { border-block-start: 1px solid var(--sa-line); }
.sa-workbench .sa-execution-events td:last-child { font-weight: 580; }
.sa-workbench .sa-execution-events time { color: var(--sa-muted); }
.sa-workbench .sa-execution-role { display: inline-flex; align-items: baseline; gap: 5px; }
.sa-workbench .sa-execution-role svg { position: relative; inset-block-start: 2px; color: var(--sa-muted); flex: none; }

/* Only one picker is rendered into the accessibility tree at a time. */
@container sa-workbench (min-width: 720px) {
  .sa-workbench .sa-execution-layout[data-has-picker] { grid-template-columns: clamp(12.5rem,26cqi,17rem) minmax(0,1fr); gap: 16px; }
  .sa-workbench .sa-trace-select { display: none; }
  .sa-workbench .sa-trace-rail { display: block; }
}
@container sa-workbench (max-width: 450px) {
  .sa-workbench :is(.sa-trace-detail-head,.sa-role-strip,.sa-execution-log-head,.sa-execution-log-empty) { padding-inline: 12px; }
  .sa-workbench .sa-execution-events :is(th,td) { padding-inline: 6px; }
  .sa-workbench .sa-execution-events :is(th,td):first-child { padding-inline-start: 12px; }
  .sa-workbench .sa-execution-events :is(th,td):last-child { padding-inline-end: 12px; }
  .sa-workbench .sa-execution-role svg { display: none; }
}
@container sa-workbench (max-width: 335px) {
  .sa-workbench .sa-role-association[data-linked] { --sa-role-gap: 8px; grid-template-columns: minmax(0,1fr); }
  .sa-workbench .sa-role-node + .sa-role-node::before { display: none; }
}
@media (forced-colors: active) {
  .sa-workbench .sa-trace-radio:checked + .sa-trace-option { border-color: Highlight; }
  .sa-workbench .sa-trace-radio:checked + .sa-trace-option::after { forced-color-adjust: none; background: Highlight; }
  .sa-workbench .sa-trace-radio:focus-visible + .sa-trace-option { outline-color: Highlight; }
}
`
