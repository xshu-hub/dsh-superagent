export const detailStyles = `
.sa-workbench .sa-ticket-detail {
  min-inline-size: 0;
  overflow-wrap: anywhere;
  --sa-ticket-space: clamp(16px, 2.3cqi, 28px);
}
.sa-workbench .sa-ticket-header {
  display: grid;
  gap: 12px;
  padding-block: 0 12px;
}
.sa-workbench .sa-ticket-topline,
.sa-workbench .sa-ticket-breadcrumb,
.sa-workbench .sa-ticket-title {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  min-inline-size: 0;
}
.sa-workbench .sa-ticket-topline { justify-content: space-between; gap: 4px 12px; }
.sa-workbench .sa-ticket-breadcrumb {
  flex: 1 1 24rem;
  gap: 2px 10px;
  color: var(--sa-muted);
  font-size: 12px;
}
.sa-workbench .sa-ticket-crumb {
  display: inline-flex;
  align-items: baseline;
  gap: 8px;
  min-inline-size: 0;
  max-inline-size: 100%;
}
.sa-workbench .sa-ticket-crumb > bdi { min-inline-size: 0; }
.sa-workbench .sa-ticket-breadcrumb > .sa-button {
  margin-inline-start: -8px;
  color: var(--sa-muted);
  font-size: 12px;
}
.sa-workbench .sa-ticket-breadcrumb .sa-ticket-ref {
  color: var(--sa-text);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
}
.sa-workbench .sa-ticket-topline > .sa-button { font-size: 12px; }
.sa-workbench .sa-ticket-title { gap: 8px 16px; }
.sa-workbench .sa-ticket-title h2 {
  min-inline-size: 0;
  max-inline-size: 100%;
  font-size: clamp(22px, 1rem + 1.45cqi, 32px);
  font-weight: 680;
  line-height: 1.22;
  text-wrap: pretty;
}
.sa-workbench .sa-ticket-title .sa-status { padding: 4px 8px; border-radius: 8px; }
.sa-workbench .sa-ticket-detail .sa-button {
  min-inline-size: 0;
  max-inline-size: 100%;
  white-space: normal;
  overflow-wrap: anywhere;
}
.sa-workbench .sa-ticket-detail .sa-button > svg { flex: none; }
.sa-workbench .sa-ticket-feedback { display: grid; gap: 4px; margin-block-end: 8px; }
.sa-workbench .sa-ticket-detail .sa-info { margin-block: 0; }

.sa-workbench .sa-detail-views {
  display: flex;
  flex-wrap: wrap;
  gap: 0 4px;
  border-block-end: 1px solid var(--sa-line);
}
.sa-workbench .sa-detail-views .sa-button {
  min-block-size: 36px;
  padding-inline: 10px;
  color: var(--sa-muted);
  border: 0;
  border-block-end: 2px solid transparent;
  border-radius: 8px 8px 0 0;
}
.sa-workbench .sa-detail-views .sa-button[aria-pressed=true] {
  color: var(--sa-text);
  font-weight: 650;
  border-block-end-color: var(--sa-live);
}
.sa-workbench .sa-ticket-layout {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  align-items: start;
  gap: var(--sa-ticket-space);
  padding-block: var(--sa-ticket-space) 16px;
}
.sa-workbench .sa-ticket-reading { display: grid; align-content: start; gap: 20px; min-inline-size: 0; }
.sa-workbench :is(.sa-ticket-document, .sa-ticket-context) { display: grid; gap: 8px; min-inline-size: 0; }
.sa-workbench .sa-ticket-section-heading { display: flex; align-items: baseline; flex-wrap: wrap; gap: 2px 8px; }
.sa-workbench .sa-ticket-detail h3 { font-size: 16px; line-height: 1.4; font-weight: 650; }
.sa-workbench .sa-ticket-detail h4 { margin: 0; font-size: 13px; line-height: 1.45; font-weight: 620; }
.sa-workbench .sa-ticket-version { color: var(--sa-muted); font-size: 12px; font-variant-numeric: tabular-nums; }
.sa-workbench .sa-ticket-paper {
  min-inline-size: 0;
  max-inline-size: 74ch;
  font-size: 1rem;
  line-height: 1.7;
}
.sa-workbench .sa-ticket-question { justify-items: start; }
.sa-workbench .sa-ticket-question > .sa-native-chat { justify-self: stretch; margin-block-start: 4px; }
.sa-workbench .sa-ticket-question .sa-native-chat-reply > .sa-button {
  border-color: color-mix(in srgb, var(--sa-live) 35%, var(--sa-bg));
  background: var(--sa-accent-panel);
  color: var(--sa-accent-ink);
}
.sa-workbench .sa-ticket-question .sa-native-chat-reply > .sa-button:not(:disabled,[aria-disabled=true]):hover {
  background: color-mix(in srgb, var(--sa-live) 15%, var(--sa-bg));
}
.sa-workbench .sa-ticket-evidence { display: flex; flex-wrap: wrap; gap: 4px 12px; }
.sa-workbench .sa-ticket-awaiting { font-size: 13px; }
.sa-workbench .sa-ticket-context { row-gap: 10px; max-inline-size: 78ch; }
.sa-workbench .sa-ticket-document + .sa-ticket-context { padding-block-start: 16px; border-block-start: 1px solid var(--sa-line); }
.sa-workbench .sa-ticket-context > div { display: grid; gap: 4px; min-inline-size: 0; }
.sa-workbench .sa-ticket-context .sa-text { font-size: 14px; line-height: 1.6; }

.sa-workbench .sa-ticket-activity { display: grid; gap: 12px; min-inline-size: 0; padding-block-start: 14px; border-block-start: 1px solid var(--sa-line); }
.sa-workbench .sa-ticket-activity-group { display: grid; gap: 6px; min-inline-size: 0; }
.sa-workbench .sa-ticket-activity-group .sa-ticket-section-heading { justify-content: space-between; }
.sa-workbench .sa-ticket-events { list-style: none; padding: 0; margin: 0; }
.sa-workbench .sa-ticket-events li { position: relative; display: grid; gap: 2px; min-inline-size: 0; padding-block: 4px 8px; padding-inline-start: 16px; }
.sa-workbench .sa-ticket-events li::before {
  content: '';
  position: absolute;
  inset-block-start: 11px;
  inset-inline-start: 2px;
  inline-size: 5px;
  block-size: 5px;
  border-radius: 50%;
  background: var(--sa-muted);
}
.sa-workbench .sa-ticket-events li:not(:last-child)::after {
  content: '';
  position: absolute;
  inset-block: 18px 0;
  inset-inline-start: 4px;
  border-inline-start: 1px solid var(--sa-line);
}
.sa-workbench .sa-ticket-event-line { display: flex; align-items: baseline; flex-wrap: wrap; gap: 2px 8px; font-size: 13px; }
.sa-workbench .sa-ticket-event-line strong { font-weight: 570; }
.sa-workbench .sa-ticket-event-line time { color: var(--sa-muted); font-size: 12px; font-variant-numeric: tabular-nums; }
.sa-workbench .sa-ticket-events .sa-text { font-size: 13px; }

.sa-workbench .sa-ticket-properties {
  min-inline-size: 0;
  align-self: start;
  padding: 12px 14px;
  border-radius: 8px;
  background: var(--sa-panel);
}
.sa-workbench .sa-ticket-properties > h3 { margin-block-end: 8px; font-size: 14px; }
.sa-workbench .sa-ticket-facts { display: grid; gap: 6px; margin: 0; }
.sa-workbench .sa-ticket-facts > div { display: grid; grid-template-columns: minmax(0, 4fr) minmax(0, 6fr); align-items: baseline; gap: 4px 8px; font-size: 13px; }
.sa-workbench .sa-ticket-facts dt { color: var(--sa-muted); }
.sa-workbench .sa-ticket-facts dd { min-inline-size: 0; margin: 0; }
.sa-workbench .sa-ticket-properties > .sa-ticket-facts:not(:empty) { padding-block-end: 8px; }
.sa-workbench .sa-ticket-disclosure summary {
  align-content: center;
  min-block-size: 32px;
  padding-block: 4px;
  color: var(--sa-text);
  font-size: 13px;
  font-weight: 570;
  cursor: pointer;
}
.sa-workbench .sa-ticket-disclosure summary:hover { color: var(--sa-live); }
.sa-workbench .sa-ticket-disclosure > :not(summary) { padding-block: 2px 8px; }
@container sa-workbench (min-width: 740px) {
  .sa-workbench .sa-ticket-layout {
    grid-template-columns: minmax(0, 1fr) clamp(13rem, 27cqi, 19rem);
    grid-template-rows: auto 1fr;
    grid-template-areas: 'reading properties' 'activity properties';
  }
  .sa-workbench .sa-ticket-reading { grid-area: reading; }
  .sa-workbench .sa-ticket-properties { grid-area: properties; }
  .sa-workbench .sa-ticket-activity { grid-area: activity; }
}
@container sa-workbench (max-width: 550px) {
  .sa-workbench :is(.sa-ticket-disclosure summary, .sa-detail-views .sa-button) { min-block-size: 44px; }
}
@media (pointer: coarse) {
  .sa-workbench :is(.sa-ticket-disclosure summary, .sa-detail-views .sa-button) { min-block-size: 44px; }
}
@media (forced-colors: active) {
  .sa-workbench .sa-ticket-properties { outline: 1px solid CanvasText; outline-offset: -1px; }
  .sa-workbench .sa-detail-views .sa-button[aria-pressed=true] { border-block-end-color: Highlight; }
}
`
