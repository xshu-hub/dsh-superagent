export const styles = `
.sa-workbench {
  --sa-bg: var(--dsw-alias-bg-base); --sa-layer: var(--dsw-alias-bg-layer-1);
  --sa-soft: var(--dsw-alias-bg-layer-2); --sa-line: var(--dsw-alias-border-l1);
  --sa-line-strong: var(--dsw-alias-border-l2); --sa-text: var(--dsw-alias-label-primary);
  --sa-muted: var(--dsw-alias-label-secondary); --sa-brand: var(--dsw-alias-brand-primary);
  --sa-warn: var(--dsw-alias-state-warn-primary); --sa-bad: var(--dsw-alias-state-error-primary);
  --sa-ok: var(--dsw-alias-state-success-primary); --sa-idle: var(--dsw-alias-state-idle-primary);
  --sa-live: var(--dsw-alias-link, var(--sa-brand));
  --sa-hover: var(--dsw-alias-interactive-bg-hover, var(--sa-soft));
  --sa-active: var(--dsw-alias-interactive-bg-active, var(--sa-layer));
  --sa-primary-fill: var(--dsw-alias-button-primary-fill, var(--sa-brand));
  --sa-primary-hover: var(--dsw-alias-button-primary-hover, var(--sa-primary-fill));
  --sa-primary-text: var(--dsw-alias-label-primary-foreground, var(--sa-bg));
  --sa-panel: color-mix(in srgb, var(--sa-text) 3%, var(--sa-bg));
  --sa-accent-panel: color-mix(in srgb, var(--sa-live) 9%, var(--sa-bg));
  --sa-accent-ink: color-mix(in srgb, var(--sa-live) 66%, var(--sa-text));
  --sa-review: color-mix(in srgb, var(--sa-live) 68%, var(--sa-bad));
  --sa-divider: color-mix(in srgb, var(--sa-line-strong) 64%, var(--sa-bg));
  --sa-radius: 8px;
  container: sa-workbench / inline-size;
  min-width: 0; min-height: 0; inline-size: 100%; block-size: 100%; overflow: auto;
  background: var(--sa-bg); color: var(--sa-text); font: inherit; line-height: 1.5;
}
.sa-workbench *, .sa-workbench *::before, .sa-workbench *::after { box-sizing: border-box; }
.sa-workbench :is(h1,h2,h3,p,ul,dl) { margin: 0; }
.sa-workbench :focus-visible { outline: 2px solid var(--sa-live); outline-offset: 2px; }
.sa-workbench .sa-shell { min-width: 0; min-block-size: 100%; }
.sa-workbench :is(.sa-page-head,.sa-toolbar,.sa-main) { padding-inline: clamp(14px,2.8cqi,40px); }
.sa-workbench .sa-page-head { min-block-size: 72px; padding-block: 14px 9px; align-items: center; display: flex; justify-content: space-between; gap: 10px 16px; flex-wrap: wrap; }
.sa-workbench .sa-main { padding-block: 21px 30px; max-inline-size: 1580px; margin-inline: auto; }
.sa-workbench .sa-branding { display: flex; align-items: center; gap: 10px; min-width: 0; }
.sa-workbench .sa-emblem { display: inline-grid; place-items: center; flex: none; inline-size: 38px; block-size: 38px; border-radius: var(--sa-radius); color: var(--sa-accent-ink); background: var(--sa-accent-panel); }
.sa-workbench h1 { font-size: 19px; font-weight: 680; line-height: 1.25; overflow-wrap: anywhere; }
.sa-workbench h2 { font-size: 22px; font-weight: 680; line-height: 1.3; overflow-wrap: anywhere; }
.sa-workbench h3 { font-size: 15px; font-weight: 650; overflow-wrap: anywhere; }
.sa-workbench :is(button,input,textarea,select) { font: inherit; color: inherit; }
.sa-workbench .sa-button { display: inline-flex; align-items: center; justify-content: center; gap: 7px; min-block-size: 36px; max-inline-size: 100%; border-radius: var(--sa-radius); border: 1px solid var(--sa-divider); padding: 6px 11px; background: var(--sa-bg); font-size: 13px; font-weight: 590; text-align: center; cursor: pointer; overflow-wrap: anywhere; }
.sa-workbench .sa-button > svg { flex: none; }
.sa-workbench .sa-button:not(:disabled,[aria-disabled=true]):hover { background: var(--sa-hover); }
.sa-workbench .sa-button:is(:disabled,[aria-disabled=true]) { opacity: .65; cursor: not-allowed; }
.sa-workbench .sa-quiet { padding-inline: 8px; background: transparent; border-color: transparent; }
.sa-workbench .sa-toolbar { border-block-end: 1px solid var(--sa-line); display: flex; justify-content: space-between; align-items: center; gap: 6px 14px; }
.sa-workbench :is(.sa-primary-nav,.sa-nav) { display: flex; flex-wrap: wrap; gap: 3px; align-items: stretch; min-width: 0; }
.sa-workbench .sa-primary-nav .sa-tab { align-self: stretch; min-block-size: 43px; padding-inline: 12px; }
.sa-workbench .sa-tab { --sa-tab-tone: var(--sa-muted); display: inline-flex; align-items: center; justify-content: center; gap: 6px; border: 0; border-block-end: 2px solid transparent; border-radius: 6px 6px 0 0; background: transparent; padding: 8px 9px; min-block-size: 36px; color: var(--sa-muted); cursor: pointer; font-size: 13px; text-align: center; }
.sa-workbench .sa-tab[data-view=attention] { --sa-tab-tone: var(--sa-warn); }
.sa-workbench .sa-tab[data-view=active] { --sa-tab-tone: var(--sa-live); }
.sa-workbench .sa-tab[data-view=ended] { --sa-tab-tone: var(--sa-ok); }
.sa-workbench .sa-tab svg { color: var(--sa-tab-tone); flex: none; }
.sa-workbench .sa-tab:disabled { opacity: .65; cursor: not-allowed; }
.sa-workbench .sa-tab:not(:disabled):hover { background: var(--sa-hover); }
.sa-workbench .sa-tab[aria-selected=true] { --sa-tab-tone: var(--sa-accent-ink); border-block-end-color: var(--sa-live); color: var(--sa-accent-ink); font-weight: 680; background: var(--sa-accent-panel); }
.sa-workbench .sa-tab-count { min-inline-size: 18px; padding-inline: 4px; border-radius: 4px; color: var(--sa-text); background: color-mix(in srgb, var(--sa-tab-tone) 12%, var(--sa-bg)); font-size: 11px; font-weight: 650; font-variant-numeric: tabular-nums; }
.sa-workbench .sa-sync-actions { display: flex; flex: none; align-items: center; gap: 10px; }
.sa-workbench .sa-sync { color: var(--sa-muted); display: inline-flex; align-items: center; gap: 5px; font-size: 12px; white-space: nowrap; }
.sa-workbench .sa-sync i { inline-size: 6px; block-size: 6px; border-radius: 50%; background: var(--sa-ok); }
.sa-workbench .sa-meta { color: var(--sa-muted); font-size: 12px; overflow-wrap: anywhere; }
.sa-workbench .sa-view-heading .sa-meta { margin-block-start: 4px; font-size: 13px; }
.sa-workbench .sa-view-heading { min-width: 0; margin-block-end: 14px; }
.sa-workbench :is(.sa-visual-board-head,.sa-list-heading) { display: flex; align-items: end; justify-content: space-between; flex-wrap: wrap; gap: 9px 14px; }
.sa-workbench .sa-view-tools { display: flex; flex-wrap: wrap; gap: 8px 12px; align-items: center; min-inline-size: 0; }
.sa-workbench .sa-result-count { align-self: center; color: var(--sa-muted); font-size: 12px; font-variant-numeric: tabular-nums; }
.sa-workbench .sa-kicker { font-size: 12px; margin-block-end: 3px; color: var(--sa-muted); font-weight: 600; }
.sa-workbench .sa-notice { border-inline-start: 2px solid var(--sa-ok); border-radius: 4px; margin-block-end: 12px; padding: 7px 11px; color: var(--sa-text); background: color-mix(in srgb, var(--sa-ok) 7%, var(--sa-bg)); font-size: 13px; }
.sa-workbench :is(.sa-list-pane,[role=tabpanel],.sa-list-content) { min-width: 0; }
.sa-workbench .sa-view-tools select.sa-board-workspace { inline-size: auto; max-inline-size: min(100%,16rem); }
.sa-workbench .sa-board-nav { margin-block: 2px 12px; gap: 4px; }
.sa-workbench .sa-board-nav .sa-tab { border: 1px solid transparent; border-radius: var(--sa-radius); }
.sa-workbench .sa-board-nav .sa-tab[aria-pressed=true] { color: var(--sa-text); background: var(--sa-panel); border-color: var(--sa-divider); font-weight: 660; }
.sa-workbench .sa-ticket-header-actions { display: flex; align-items: center; flex-wrap: wrap; gap: 6px; }
.sa-workbench .sa-rows { list-style: none; padding: 0; }
.sa-workbench .sa-row { min-width: 0; width: 100%; text-align: start; cursor: pointer; }
.sa-workbench .sa-row-main { display: grid; gap: 2px; }
.sa-workbench .sa-ticket-ref { color: var(--sa-muted); font: 11px/1.4 var(--dsh-font-family-monospace,monospace); font-variant-numeric: tabular-nums; overflow-wrap: anywhere; }
.sa-workbench .sa-row-title { display: block; font-size: 14px; font-weight: 630; overflow-wrap: anywhere; }
.sa-workbench :is(.sa-row-main,.sa-row-state,.sa-row-workspace) { min-width: 0; }
.sa-workbench .sa-row-time { font-variant-numeric: tabular-nums; }
.sa-workbench .sa-status { --sa-state: var(--sa-idle); display: inline-flex; align-items: baseline; gap: 6px; max-inline-size: 100%; border-radius: 5px; background: color-mix(in srgb,var(--sa-state) 13%,var(--sa-bg)); padding: 3px 7px; color: var(--sa-text); line-height: 1.35; font-size: 12px; font-weight: 610; overflow-wrap: anywhere; }
.sa-workbench .sa-dot { display: inline-block; flex: none; width: 6px; height: 6px; border-radius: 50%; background: var(--sa-state); align-self: center; }
.sa-workbench .sa-status-waiting { --sa-state: var(--sa-warn); }
.sa-workbench .sa-status-needs-review { --sa-state: var(--sa-review); }
.sa-workbench .sa-status-running { --sa-state: var(--sa-live); }
.sa-workbench .sa-status-completed { --sa-state: var(--sa-ok); }
.sa-workbench :is(.sa-status-blocked,.sa-status-uncertain) { --sa-state: var(--sa-bad); }
.sa-workbench .sa-board-body { display: grid; gap: 14px; align-items: start; }
.sa-workbench .sa-table { min-inline-size: 0; border: 1px solid var(--sa-line); border-radius: var(--sa-radius); }
.sa-workbench :is(.sa-table-head,.sa-table-row) { display: grid; grid-template-columns: minmax(0,2.3fr) minmax(0,1fr) minmax(0,1fr) minmax(0,.75fr); gap: 9px 14px; align-items: center; padding: 10px 12px; }
.sa-workbench .sa-table-head { background: var(--sa-panel); color: var(--sa-muted); padding-inline-end: 56px; border-radius: 7px 7px 0 0; font-size: 12px; font-weight: 650; }
.sa-workbench .sa-table-row { border: 0; min-height: 59px; background: transparent; }
.sa-workbench .sa-row-item:hover { background: var(--sa-panel); }
.sa-workbench .sa-row-item { display: grid; grid-template-columns: minmax(0,1fr) 44px; border-block-start: 1px solid var(--sa-line); align-items: center; }
.sa-workbench .sa-row-item:last-child { border-radius: 0 0 7px 7px; }
.sa-workbench .sa-row-item[data-previewed] { background: var(--sa-accent-panel); border-inline-start: 2px solid var(--sa-live); }
.sa-workbench .sa-row-item[data-previewed] .sa-row { padding-inline-start: 10px; }
.sa-workbench .sa-row-item > .sa-peek-toggle { min-inline-size: 34px; padding-inline: 0; justify-self: center; color: var(--sa-muted); }
.sa-workbench .sa-peek-toggle[aria-expanded=true] { background: var(--sa-bg); color: var(--sa-accent-ink); }
.sa-workbench .sa-peek { order: -1; min-inline-size: 0; display: grid; gap: 11px; border: 1px solid var(--sa-divider); border-radius: var(--sa-radius); background: var(--sa-panel); padding: 14px; }
.sa-workbench .sa-peek-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 8px; }
.sa-workbench .sa-peek-head h3 { font-size: 17px; line-height: 1.35; }
.sa-workbench :is(.sa-peek-meta,.sa-peek-actions) { display: flex; flex-wrap: wrap; gap: 7px; align-items: center; }
.sa-workbench .sa-peek-body { border-block: 1px solid var(--sa-line); padding-block: 10px; min-inline-size: 0; }
.sa-workbench .sa-peek-body h4 { margin: 0 0 5px; font-size: 13px; }
.sa-workbench .sa-peek-body .sa-text { max-block-size: 10lh; overflow: auto; }
@container sa-workbench (min-width: 780px) {
  .sa-workbench .sa-board-body[data-peek] { grid-template-columns: minmax(0,1fr) minmax(245px,31%); }
  .sa-workbench .sa-peek { order: 0; position: sticky; inset-block-start: 8px; }
}
@container sa-workbench (780px <= width < 1100px) {
  .sa-workbench .sa-board-body[data-peek] :is(.sa-table-head,.sa-table-row) { grid-template-columns: minmax(0,2fr) minmax(0,1fr) minmax(0,.7fr); }
  .sa-workbench .sa-board-body[data-peek] :is(.sa-table-head > :nth-child(2),.sa-row-workspace) { display: none; }
}
.sa-workbench .sa-filters { display: grid; grid-template-columns: minmax(0,1fr) minmax(110px,12rem) minmax(110px,14rem) auto; gap: 8px; margin-block-end: 11px; }
.sa-workbench .sa-search { position: relative; min-width: 0; }
.sa-workbench .sa-search > svg { position: absolute; inset-inline-start: 10px; inset-block-start: 50%; transform: translateY(-50%); color: var(--sa-muted); pointer-events: none; }
.sa-workbench :is(input,textarea,select):not([type=checkbox],[type=radio]) { background: var(--sa-bg); border: 1px solid var(--sa-divider); border-radius: var(--sa-radius); min-width: 0; width: 100%; padding: 7px 10px; font-size: 13px; min-height: 36px; }
.sa-workbench input[type=search] { padding-inline-start: 32px; }
.sa-workbench :is(input,textarea)::placeholder { color: var(--sa-muted); opacity: 1; }
.sa-workbench :is(select,[type=search]):hover { border-color: var(--sa-muted); }
.sa-workbench textarea { resize: vertical; display: block; }
.sa-workbench .sa-empty { min-block-size: 140px; border: 1px dashed var(--sa-divider); border-radius: var(--sa-radius); padding: 20px 14px; display: grid; gap: 7px; place-content: center; justify-items: center; text-align: center; background: var(--sa-panel); }
.sa-workbench .sa-info { margin-block: 0 12px; border: 1px solid var(--sa-divider); border-radius: var(--sa-radius); background: var(--sa-panel); padding: 10px 12px; overflow-wrap: anywhere; font-size: 13px; }
.sa-workbench .sa-error { border-color: var(--sa-bad); }
.sa-workbench .sa-error-code { display: block; margin-block-start: 4px; color: var(--sa-muted); font-size: 12px; overflow-wrap: anywhere; }
.sa-workbench .sa-text { white-space: pre-wrap; overflow-wrap: anywhere; font-size: 14px; }
.sa-workbench .sa-sr-only { position: absolute; width: 1px; height: 1px; padding: 0; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
.sa-workbench .sa-native-chat { min-inline-size: 0; max-inline-size: 100%; }
.sa-workbench .sa-native-chat-report { display: grid; justify-items: end; margin-inline-start: auto; }
.sa-workbench .sa-page-head:has(.sa-native-chat-report .sa-chat-handoff) { display: grid; grid-template-columns: minmax(0,1fr) auto; }
.sa-workbench .sa-native-chat-report:has(.sa-chat-handoff) { display: contents; }
.sa-workbench .sa-native-chat-report:has(.sa-chat-handoff) > .sa-button { justify-self: end; }
.sa-workbench .sa-native-chat-report .sa-chat-handoff { grid-column: 1/-1; justify-self: end; margin-block-end: 3px; inline-size: min(100%,30rem); }
.sa-workbench .sa-chat-entry { border-color: color-mix(in srgb,var(--sa-live) 35%,var(--sa-bg)); color: var(--sa-accent-ink); background: var(--sa-accent-panel); }
.sa-workbench .sa-chat-entry:not(:disabled,[aria-disabled=true]):hover { background: color-mix(in srgb,var(--sa-live) 15%,var(--sa-bg)); }
.sa-workbench .sa-chat-handoff { inline-size: 100%; display: grid; gap: 8px; justify-items: start; border: 1px solid var(--sa-divider); border-radius: var(--sa-radius); padding: 12px; background: var(--sa-panel); }
.sa-workbench .sa-native-chat-reply .sa-chat-handoff { margin-block-start: 8px; }
.sa-workbench .sa-chat-handoff-body { display: grid; gap: 9px; inline-size: 100%; min-inline-size: 0; }
.sa-workbench .sa-chat-handoff-head { display: flex; justify-content: space-between; align-items: center; gap: 8px; inline-size: 100%; }
.sa-workbench .sa-chat-handoff-head .sa-quiet { min-block-size: 32px; }
.sa-workbench .sa-chat-field { display: grid; gap: 4px; min-inline-size: 0; inline-size: min(100%,40rem); }
.sa-workbench .sa-chat-field label { font-size: 13px; font-weight: 620; }
.sa-workbench .sa-chat-handoff .sa-info { margin: 0; }
.sa-workbench :is(.sa-chat-prefix,.sa-chat-handoff-actions) { display: flex; flex-wrap: wrap; gap: 7px; align-items: center; }
.sa-workbench .sa-chat-prefix > input { flex: 1 1 13rem; font-family: var(--dsh-font-family-monospace,monospace); }
@container sa-workbench (max-width: 760px) {
  .sa-workbench .sa-filters { grid-template-columns: minmax(0,1fr) minmax(0,1fr); }
  .sa-workbench .sa-search { grid-column: 1/-1; }
}
@container sa-workbench (max-width: 560px) {
  .sa-workbench .sa-page-head { padding-block: 10px 6px; min-block-size: 62px; }
  .sa-workbench .sa-main { padding-block-start: 16px; }
  .sa-workbench .sa-branding { gap: 7px; }
  .sa-workbench .sa-branding .sa-emblem { width: 32px; height: 32px; }
  .sa-workbench h1 { font-size: 17px; }
  .sa-workbench h2 { font-size: 20px; }
  .sa-workbench :is(.sa-button,.sa-tab,.sa-disclosure summary) { min-block-size: 44px; }
  .sa-workbench .sa-primary-nav { flex: 1 1 auto; }
  .sa-workbench .sa-primary-nav .sa-tab { padding-inline: 6px; min-block-size: 44px; }
  .sa-workbench .sa-primary-nav svg { display: none; }
  .sa-workbench .sa-sync { display: none; }
  .sa-workbench .sa-table-head { display: none; }
  .sa-workbench .sa-table-row { grid-template-columns: minmax(0,1fr) minmax(0,42%); grid-template-areas: 'title state' 'workspace time'; gap: 4px 8px; }
  .sa-workbench .sa-table-row .sa-row-main { grid-area: title; }
  .sa-workbench .sa-table-row .sa-row-state { grid-area: state; justify-self: end; }
  .sa-workbench .sa-table-row .sa-row-workspace { grid-area: workspace; }
  .sa-workbench .sa-table-row .sa-row-time { grid-area: time; justify-self: end; }
  .sa-workbench .sa-rows > li:first-child { border-block-start: 0; border-start-start-radius: 7px; border-start-end-radius: 7px; }
}
@container sa-workbench (max-width: 340px) { .sa-workbench .sa-toolbar { flex-wrap: wrap; } }
@media (pointer: coarse) {
  .sa-workbench :is(.sa-button,.sa-tab,.sa-disclosure summary,.sa-chat-field input,.sa-chat-field select) { min-block-size: 44px; }
  .sa-workbench :is(.sa-chat-field input,.sa-chat-field select) { font-size: 16px; }
  .sa-workbench .sa-row-item > .sa-peek-toggle { min-inline-size: 44px; }
}
@media (forced-colors: active) {
  .sa-workbench .sa-status { border: 1px solid ButtonText; }
  .sa-workbench :is(.sa-tab[aria-selected=true],.sa-row-item[data-previewed]) { border-color: Highlight; }
}
`
