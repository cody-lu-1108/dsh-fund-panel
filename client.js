window.__ModuleLoader__.load({
  id: 'dsh-fund-panel',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useEffect, useMemo, useRef, useState } = React

    /** `conversation.view` entry id, also the tab label source. */
    const VIEW_ID = 'fund-panel'
    /** Chart window presets: label plus trading days (0 = everything published). */
    const RANGES = [['1M', 21], ['3M', 63], ['1Y', 252], ['全部', 0]]
    /** How often the panel checks whether a NAV publication boundary passed. */
    const TICK_MS = 60 * 1000
    /** Route the Host half serves, resolved against whatever origin the window has. */
    const ROUTE_PATH = '/plugin/fund-panel/data.json'
    /**
     * Last-resort loopback bases. The Desktop window's port is random per launch
     * (it was 53117 when this panel was written, 63450 as of 2026-12-04), so a
     * hardcoded port is only ever a fallback — the origin is discovered instead.
     */
    const LOOPBACK_BASES = ['http://127.0.0.1:63450', 'http://127.0.0.1:53117']

    /** URLs tried by the last payload fetch, kept for the failure screen. */
    let lastAttempts = []

    /** Monotonic id source so each mounted chart keeps its own gradient defs. */
    let gradientSeq = 0
    /** Next render tick id. */
    let tickSeq = 0

    /** CN market convention: red is up, green is down. */
    const UP = '#ff4d6d'
    const DOWN = '#19e08b'
    const CYAN = '#2ae6ff'
    const MAGENTA = '#b46cff'
    /** Colour cycle for the allocation donut and legend, however many funds. */
    const PALETTE = [MAGENTA, CYAN, '#f5a623', '#ff4d6d', '#19e08b', '#7aa2ff', '#ff8a3d', '#a0f0ff']


    const CSS = `
.qfp-root {
  --qfp-cy: #2ae6ff;
  --qfp-cy-dim: rgba(42, 230, 255, .18);
  --qfp-cy-mid: rgba(42, 230, 255, .42);
  --qfp-ink: #d9f6ff;
  --qfp-dim: #6f9fb4;
  --qfp-mono: ui-monospace, "Cascadia Mono", "SF Mono", Consolas, monospace;
  position: relative;
  box-sizing: border-box;
  width: 100%;
  min-height: 100%;
  padding: 22px 26px 44px;
  color: var(--qfp-ink);
  font-size: var(--dsh-content-font-size, 14px);
  background:
    radial-gradient(1100px 520px at 50% -8%, rgba(14, 74, 112, .55) 0%, rgba(5, 16, 30, .9) 48%, #02060c 100%);
  overflow: hidden;
}
.qfp-root::before {
  content: ''; position: absolute; inset: 0; pointer-events: none;
  background:
    repeating-linear-gradient(0deg, rgba(42, 230, 255, .05) 0 1px, transparent 1px 3px),
    repeating-linear-gradient(90deg, rgba(42, 230, 255, .035) 0 1px, transparent 1px 72px);
  mix-blend-mode: screen;
}
.qfp-inner { position: relative; max-width: 1120px; margin: 0 auto; }

.qfp-head { display: flex; align-items: flex-end; gap: 16px; margin-bottom: 18px; padding-bottom: 14px; border-bottom: 1px solid rgba(42, 230, 255, .16); flex-wrap: wrap; }
.qfp-brand { font-family: var(--qfp-mono); font-size: 17px; letter-spacing: 5px; color: var(--qfp-cy); text-shadow: 0 0 12px rgba(42,230,255,.8); }
.qfp-brand small { display: block; font-size: 10px; letter-spacing: 3px; color: var(--qfp-dim); margin-top: 4px; text-shadow: none; }
.qfp-live { display: inline-flex; align-items: center; gap: 6px; font-family: var(--qfp-mono); font-size: 10.5px; letter-spacing: 2px; color: var(--qfp-cy); }
.qfp-live i { width: 6px; height: 6px; border-radius: 50%; background: var(--qfp-cy); box-shadow: 0 0 9px var(--qfp-cy); animation: qfp-pulse 1.6s ease-in-out infinite; }
@keyframes qfp-pulse { 0%,100% { opacity: 1; } 50% { opacity: .25; } }
.qfp-spacer { flex: 1 1 auto; }

.qfp-btn {
  appearance: none; font-family: var(--qfp-mono); letter-spacing: 2px; font-size: 11px;
  padding: 7px 15px; color: var(--qfp-cy); cursor: pointer;
  background: linear-gradient(180deg, rgba(42,230,255,.14), rgba(42,230,255,.04));
  border: 1px solid var(--qfp-cy-mid);
  clip-path: polygon(8px 0, 100% 0, 100% calc(100% - 8px), calc(100% - 8px) 100%, 0 100%, 0 8px);
  transition: background .16s ease, box-shadow .16s ease;
}
.qfp-btn:hover { background: rgba(42,230,255,.22); box-shadow: 0 0 18px rgba(42,230,255,.35); }
.qfp-btn[disabled] { opacity: .45; cursor: default; }

.qfp-panel {
  position: relative;
  padding: 14px 16px 16px;
  background: linear-gradient(180deg, rgba(9, 38, 62, .62), rgba(3, 12, 24, .82));
  border: 1px solid rgba(42, 230, 255, .25);
  clip-path: polygon(12px 0, 100% 0, 100% calc(100% - 12px), calc(100% - 12px) 100%, 0 100%, 0 12px);
  box-shadow: inset 0 0 30px rgba(0, 120, 170, .12);
  transition: border-color .18s ease, box-shadow .18s ease;
}
.qfp-panel:hover {
  border-color: rgba(42, 230, 255, .42);
  box-shadow: inset 0 0 30px rgba(0, 120, 170, .16), 0 0 20px rgba(42, 230, 255, .08);
}
.qfp-panel::before, .qfp-panel::after {
  content: ''; position: absolute; width: 13px; height: 13px; pointer-events: none;
}
.qfp-panel::before { left: -1px; top: -1px; border-left: 2px solid var(--qfp-cy); border-top: 2px solid var(--qfp-cy); }
.qfp-panel::after { right: -1px; bottom: -1px; border-right: 2px solid var(--qfp-cy); border-bottom: 2px solid var(--qfp-cy); }

.qfp-tag {
  display: inline-block; font-family: var(--qfp-mono); font-size: 9.5px; letter-spacing: 2.5px;
  color: var(--qfp-cy); padding: 3px 9px; margin-bottom: 10px;
  border-left: 2px solid var(--qfp-cy); background: rgba(42,230,255,.07);
}
.qfp-grid2 { display: grid; grid-template-columns: minmax(240px, 320px) minmax(0, 1fr); gap: 14px; align-items: stretch; }
@media (max-width: 880px) { .qfp-grid2 { grid-template-columns: minmax(0, 1fr); } }
.qfp-stack { display: grid; gap: 14px; }

.qfp-k { font-family: var(--qfp-mono); font-size: 10px; letter-spacing: 2px; color: var(--qfp-dim); }
.qfp-big {
  font-family: var(--qfp-mono); font-size: 38px; line-height: 1.05; font-weight: 700; letter-spacing: -.5px;
  color: #eafcff; text-shadow: 0 0 18px rgba(42,230,255,.7), 0 0 42px rgba(42,230,255,.28);
  font-variant-numeric: tabular-nums;
}
.qfp-big small { font-size: 15px; color: var(--qfp-cy); margin-right: 3px; }
.qfp-delta { font-family: var(--qfp-mono); font-size: 21px; font-weight: 700; font-variant-numeric: tabular-nums; text-shadow: 0 0 14px currentColor; }
.qfp-line { display: flex; justify-content: space-between; align-items: baseline; gap: 10px; padding: 6px 0; border-bottom: 1px dashed rgba(42,230,255,.16); }
.qfp-line:last-child { border-bottom: none; }
.qfp-line span { font-family: var(--qfp-mono); font-size: 11px; letter-spacing: 1.2px; color: var(--qfp-dim); }
.qfp-line b { font-family: var(--qfp-mono); font-size: 13px; font-variant-numeric: tabular-nums; color: var(--qfp-ink); font-weight: 600; }

.qfp-table { width: 100%; border-collapse: collapse; font-family: var(--qfp-mono); font-size: 11.5px; }
.qfp-table th {
  text-align: right; font-weight: 500; font-size: 9.5px; letter-spacing: 2px; color: var(--qfp-dim);
  padding: 0 8px 8px; border-bottom: 1px solid rgba(42,230,255,.25);
}
.qfp-table th:first-child, .qfp-table td:first-child { text-align: left; }
.qfp-table td { text-align: right; padding: 9px 8px; border-bottom: 1px dashed rgba(42,230,255,.12); font-variant-numeric: tabular-nums; }
.qfp-table tr:last-child td { border-bottom: none; }
.qfp-table .qfp-name-cell { color: var(--qfp-ink); }
.qfp-table .qfp-name-cell em { display: block; font-style: normal; font-size: 9.5px; letter-spacing: 1.5px; color: var(--qfp-dim); margin-top: 2px; }

.qfp-cards { display: grid; grid-template-columns: repeat(auto-fill, minmax(238px, 1fr)); gap: 12px; }
.qfp-card { cursor: pointer; transition: border-color .16s ease, box-shadow .16s ease, transform .16s ease; }
.qfp-card:hover { border-color: rgba(42,230,255,.6); box-shadow: 0 0 22px rgba(42,230,255,.22); transform: translateY(-1px); }
.qfp-card[data-on="1"] { border-color: var(--qfp-cy); box-shadow: 0 0 26px rgba(42,230,255,.34), inset 0 0 26px rgba(42,230,255,.1); }
.qfp-card-name { font-size: 12.5px; font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; color: var(--qfp-ink); }
.qfp-card-code { font-family: var(--qfp-mono); font-size: 10px; letter-spacing: 1.6px; color: var(--qfp-dim); margin-top: 3px; }
.qfp-card-nav { font-family: var(--qfp-mono); font-size: 20px; font-weight: 700; margin-top: 9px; color: #eafcff; text-shadow: 0 0 12px rgba(42,230,255,.45); font-variant-numeric: tabular-nums; }

.qfp-chip {
  font-family: var(--qfp-mono); font-size: 9.5px; letter-spacing: 1.2px; padding: 3px 7px;
  border: 1px solid rgba(42,230,255,.3); color: var(--qfp-dim);
  clip-path: polygon(5px 0, 100% 0, 100% calc(100% - 5px), calc(100% - 5px) 100%, 0 100%, 0 5px);
}
.qfp-row { display: flex; align-items: center; gap: 7px; margin-top: 9px; flex-wrap: wrap; }

.qfp-scen { display: grid; grid-template-columns: repeat(3, 1fr); gap: 8px; margin-top: 11px; }
.qfp-scen > div { text-align: center; padding: 8px 4px; border: 1px solid rgba(42,230,255,.16); background: rgba(42,230,255,.04); }
.qfp-scen span { display: block; font-family: var(--qfp-mono); font-size: 9px; letter-spacing: 1.4px; color: var(--qfp-dim); }
.qfp-scen b { display: block; margin-top: 4px; font-family: var(--qfp-mono); font-size: 13px; font-variant-numeric: tabular-nums; }

.qfp-foot { margin-top: 18px; font-family: var(--qfp-mono); font-size: 10px; line-height: 1.9; letter-spacing: .6px; color: var(--qfp-dim); }
.qfp-err { font-family: var(--qfp-mono); font-size: 11.5px; color: #ff8fa3; border: 1px solid rgba(255,77,109,.5); padding: 10px 12px; background: rgba(255,77,109,.07); }
.qfp-skel { height: 11px; background: linear-gradient(90deg, rgba(42,230,255,.06) 0%, rgba(42,230,255,.22) 40%, rgba(42,230,255,.06) 80%); background-size: 220% 100%; animation: qfp-shimmer 1.3s linear infinite; }
@keyframes qfp-shimmer { from { background-position: 120% 0; } to { background-position: -40% 0; } }

.qfp-brief { margin-top: 16px; }
.qfp-brief-body { font-size: 13px; line-height: 1.95; color: #cfe9f3; }
.qfp-brief-body p { margin: 0 0 9px; }
.qfp-brief-body p:last-child { margin-bottom: 0; }
.qfp-statgrid { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 12px; }
.qfp-statgrid > div { border: 1px solid rgba(42,230,255,.18); padding: 6px 10px; background: rgba(42,230,255,.045); }
.qfp-statgrid span { display: block; font-family: var(--qfp-mono); font-size: 9px; letter-spacing: 1.2px; color: var(--qfp-dim); }
.qfp-statgrid b { display: block; margin-top: 3px; font-family: var(--qfp-mono); font-size: 13px; color: #eafcff; }
.qfp-scards { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 10px; margin-top: 12px; }
.qfp-scard { border: 1px solid rgba(42,230,255,.16); padding: 10px 12px; background: rgba(42,230,255,.035); }
.qfp-scard b { display: block; font-size: 12.5px; color: #eafcff; }
.qfp-scard em { font-style: normal; font-family: var(--qfp-mono); font-size: 9.5px; letter-spacing: 1.4px; color: #f5a623; }
.qfp-scard p { margin: 7px 0 0; font-size: 12px; line-height: 1.75; color: #a9cdda; }

.qfp-alert { margin-top: 16px; padding: 14px 16px 15px; border: 1px solid; position: relative; }
.qfp-alert[data-level="yellow"] { border-color: #f5a623; background: rgba(245,166,35,.07); box-shadow: inset 0 0 30px rgba(245,166,35,.08); }
.qfp-alert[data-level="red"] { border-color: #ff4d4d; background: rgba(255,77,77,.08); box-shadow: inset 0 0 30px rgba(255,77,77,.12); }
.qfp-alert-head { display: flex; align-items: center; gap: 10px; font-family: var(--qfp-mono); font-size: 12.5px; letter-spacing: 1px; }
.qfp-alert-sym { font-size: 19px; line-height: 1; animation: qfp-blink 1.1s steps(2, end) infinite; }
@keyframes qfp-blink { 50% { opacity: .18; } }
.qfp-alert p { margin: 9px 0 0; font-size: 12.5px; line-height: 1.85; color: #d8c7a8; }
.qfp-alert .qfp-act { margin-top: 10px; padding-top: 10px; border-top: 1px dashed rgba(255,255,255,.16); font-size: 12.5px; line-height: 1.8; color: #ffe3a8; }
.qfp-alert .qfp-act b { color: #f5a623; }

.qfp-red {
  --qfp-cy: #ff5252;
  --qfp-cy-mid: rgba(255, 82, 82, .45);
  --qfp-cy-dim: rgba(255, 82, 82, .2);
  background: radial-gradient(1100px 520px at 50% -8%, rgba(112, 14, 14, .62) 0%, rgba(28, 4, 8, .93) 48%, #0a0102 100%);
  animation: qfp-alarm 2.4s ease-in-out infinite;
}
@keyframes qfp-alarm {
  0%, 100% { box-shadow: inset 0 0 0 0 rgba(255, 40, 40, 0); }
  50% { box-shadow: inset 0 0 70px rgba(255, 40, 40, .32); }
}
.qfp-red::before { background:
  repeating-linear-gradient(0deg, rgba(255, 82, 82, .07) 0 1px, transparent 1px 3px),
  repeating-linear-gradient(90deg, rgba(255, 82, 82, .05) 0 1px, transparent 1px 72px); }
.qfp-red .qfp-brand { color: #ff6b6b; text-shadow: 0 0 12px rgba(255, 82, 82, .9); }
.qfp-red .qfp-big { color: #ffe8e8; text-shadow: 0 0 18px rgba(255, 82, 82, .85), 0 0 46px rgba(255, 82, 82, .35); }
.qfp-red .qfp-panel { border-color: rgba(255, 82, 82, .38); box-shadow: inset 0 0 30px rgba(170, 20, 20, .16); }
.qfp-red .qfp-panel::before, .qfp-red .qfp-panel::after { border-color: #ff5252; }
.qfp-red .qfp-btn { color: #ffb3b3; border-color: rgba(255, 82, 82, .5); background: linear-gradient(180deg, rgba(255,82,82,.18), rgba(255,82,82,.05)); }
.qfp-red .qfp-live, .qfp-red .qfp-live i { color: #ff5252; }

.qfp-chat { margin-top: 16px; }
.qfp-chat-log { display: grid; gap: 10px; margin: 12px 0; max-height: 380px; overflow-y: auto; }
.qfp-msg { display: flex; gap: 8px; align-items: flex-start; }
.qfp-msg[data-role="user"] { flex-direction: row-reverse; }
.qfp-msg-body { max-width: 80%; padding: 9px 12px; font-size: 12.5px; line-height: 1.85; white-space: pre-wrap; word-break: break-word; }
.qfp-msg[data-role="user"] .qfp-msg-body { background: rgba(42, 230, 255, .12); border: 1px solid rgba(42, 230, 255, .35); color: #eafcff; }
.qfp-msg[data-role="assistant"] .qfp-msg-body { background: rgba(255, 255, 255, .04); border: 1px solid rgba(42, 230, 255, .16); color: #cfe9f3; }
.qfp-msg[data-role="error"] .qfp-msg-body { background: rgba(255, 77, 109, .1); border: 1px solid rgba(255, 77, 109, .4); color: #ffb3c0; }
.qfp-msg-tag { font-family: var(--qfp-mono); font-size: 9px; letter-spacing: 2px; color: var(--qfp-dim); margin-bottom: 4px; }
.qfp-chat-input { display: flex; gap: 8px; align-items: stretch; }
.qfp-chat-input textarea {
  flex: 1 1 auto; min-height: 56px; resize: vertical; box-sizing: border-box;
  background: rgba(0, 0, 0, .35); border: 1px solid rgba(42, 230, 255, .3);
  color: var(--qfp-ink); font-family: inherit; font-size: 13px; line-height: 1.7;
  padding: 9px 11px; outline: none;
}
.qfp-chat-input textarea:focus { border-color: var(--qfp-cy); box-shadow: 0 0 14px rgba(42, 230, 255, .25); }
.qfp-chat-side { display: flex; flex-direction: column; gap: 6px; }
.qfp-note { font-family: var(--qfp-mono); font-size: 10.5px; letter-spacing: .5px; line-height: 1.8; color: var(--qfp-dim); margin-bottom: 12px; padding-left: 9px; border-left: 2px solid rgba(42, 230, 255, .35); }

.qfp-weekly { border-color: #d9b45a; background: linear-gradient(180deg, rgba(74, 56, 18, .5), rgba(24, 18, 6, .86)); box-shadow: inset 0 0 34px rgba(217, 180, 90, .1); }
.qfp-weekly::before, .qfp-weekly::after { border-color: #f0c75e; }
.qfp-weekly .qfp-tag { color: #f0c75e; border-left-color: #f0c75e; background: rgba(240, 199, 94, .1); }
.qfp-weekly .qfp-brief-body { color: #f2e4c0; }
.qfp-weekly .qfp-statgrid > div { border-color: rgba(240, 199, 94, .3); background: rgba(240, 199, 94, .06); }
.qfp-weekly .qfp-statgrid b { color: #ffe8b0; }
.qfp-weekly .qfp-statgrid span { color: rgba(240, 199, 94, .7); }
.qfp-sec-title { font-family: var(--qfp-mono); font-size: 11px; letter-spacing: 2px; color: #f0c75e; margin: 16px 0 6px; }
.qfp-sec-title:first-of-type { margin-top: 8px; }
.qfp-gauge { position: relative; height: 8px; margin: 14px 0 5px; border: 1px solid rgba(240, 199, 94, .25); background: linear-gradient(90deg, rgba(255, 77, 109, .45), rgba(120, 130, 150, .25) 50%, rgba(31, 201, 138, .45)); }
.qfp-gauge i { position: absolute; top: -5px; width: 3px; height: 18px; background: #fff; box-shadow: 0 0 10px #fff; }
.qfp-gauge-scale { display: flex; justify-content: space-between; font-family: var(--qfp-mono); font-size: 9px; color: rgba(240, 199, 94, .65); }
.qfp-plan-table { width: 100%; border-collapse: collapse; font-family: var(--qfp-mono); font-size: 11.5px; margin-top: 10px; }
.qfp-plan-table th { text-align: right; font-weight: 500; font-size: 9px; letter-spacing: 1.5px; color: rgba(240, 199, 94, .7); padding: 0 8px 6px; border-bottom: 1px solid rgba(240, 199, 94, .3); }
.qfp-plan-table th:first-child, .qfp-plan-table td:first-child { text-align: left; }
.qfp-plan-table td { text-align: right; padding: 6px 8px; border-bottom: 1px dashed rgba(240, 199, 94, .16); font-variant-numeric: tabular-nums; color: #f2e4c0; }
.qfp-plan-table tr:last-child td { border-bottom: none; }
.qfp-decide { border: 1px solid rgba(240, 199, 94, .42); background: rgba(240, 199, 94, .07); padding: 12px 14px; margin-top: 12px; }
.qfp-decide-head { display: flex; align-items: baseline; gap: 10px; flex-wrap: wrap; }
.qfp-decide-k { font-family: var(--qfp-mono); font-size: 9px; letter-spacing: 2px; color: rgba(240, 199, 94, .8); }
.qfp-decide-v { font-size: 21px; letter-spacing: 1px; color: #ffe8b0; }
.qfp-bullets { margin: 0; padding: 0; list-style: none; }
.qfp-bullets li { position: relative; padding-left: 12px; margin: 0 0 5px; font-size: 13px; line-height: 1.85; color: #f2e4c0; }
.qfp-bullets li::before { content: '·'; position: absolute; left: 0; color: #f0c75e; }
.qfp-model-note { margin-top: 14px; padding-top: 10px; border-top: 1px dashed rgba(240, 199, 94, .22); font-size: 12px; line-height: 1.85; color: rgba(242, 228, 192, .72); }
.qfp-model-note b { color: #ffe8b0; font-weight: 600; }
.qfp-warn { margin-top: 8px; padding: 5px 9px; border-left: 2px solid #f5a623; background: rgba(245,166,35,.08); font-family: var(--qfp-mono); font-size: 10.5px; line-height: 1.7; color: #f5c26b; }
`

    /**
     * Resolve the data route without writing to the page. The window's own
     * origin comes first (that covers the http origin and any custom-protocol
     * proxy), then origins recovered from the boot object and from resources
     * the shell already loaded, then the loopback fallbacks.
     * @returns candidate URLs in try order.
     */
    function endpointCandidates() {
      const urls = []
      const add = value => {
        if (typeof value !== 'string' || value === '') return
        try {
          const url = new URL(value)
          if (/^https?:$/.test(url.protocol)) urls.push(url.origin + ROUTE_PATH)
        } catch {
          // ignore malformed candidates
        }
      }
      try {
        urls.push(new URL(ROUTE_PATH, window.location.href).href)
      } catch {
        // A hostile location object is not worth failing over.
      }
      try {
        const boot = window.__DSH_BOOT__
        if (boot && typeof boot === 'object') {
          add(boot.baseUrl)
          add(boot.origin)
          add(boot.url)
        }
      } catch {
        // boot shape is not owned by this panel
      }
      try {
        for (const entry of performance.getEntriesByType('resource')) {
          if (/\.js(\?|$)/.test(entry.name)) add(entry.name)
        }
      } catch {
        // resource timing can be unavailable
      }
      for (const base of LOOPBACK_BASES) add(base)
      return Array.from(new Set(urls))
    }

    /**
     * Fetch the payload from the first candidate that answers.
     * @param force bypass the Host cache (publish-time poll and manual refresh).
     * @returns the parsed payload.
     */
    async function fetchPayload(force = false) {
      const attempts = []
      const suffix = force ? `?refresh=1&t=${Date.now()}` : ''
      for (const url of endpointCandidates()) {
        try {
          const response = await fetch(`${url}${suffix}`, { cache: 'no-store' })
          if (!response.ok) throw new Error(`HTTP ${response.status}`)
          const body = await response.json()
          if (body === null || typeof body !== 'object') throw new Error('响应不是 JSON')
          if (body.ok !== true) throw new Error(body.error || '数据源返回失败')
          lastAttempts = []
          return body
        } catch (error) {
          attempts.push(`${url} → ${error instanceof Error ? error.message : String(error)}`)
        }
      }
      lastAttempts = attempts
      throw new Error(attempts.join(' ｜ ') || '无法连接数据源')
    }

    /**
     * Ask the panel's own agent. The Host answers from a separate agent, so a
     * question never writes into the conversation the panel sits in.
     * @param text the question.
     * @param sessionId the Session the panel belongs to (picks the model route).
     * @param history recent turns, so a fresh Host agent can resume the thread.
     * @returns `{ ok, reply }`.
     */
    async function postAsk(text, sessionId, history = []) {
      let lastError = null
      for (const base of endpointCandidates()) {
        const url = base.replace(/data\.json.*$/, 'ask')
        try {
          const response = await fetch(url, {
            method: 'POST',
            headers: { 'content-type': 'text/plain; charset=utf-8' },
            body: JSON.stringify({ text, sessionId: sessionId ?? '', history }),
          })
          if (!response.ok) throw new Error(`HTTP ${response.status}`)
          return await response.json()
        } catch (error) {
          lastError = error
        }
      }
      throw lastError instanceof Error ? lastError : new Error('无法连接对话桥接')
    }

    /**
     * Whole days from `from` to `to` (both `YYYY-MM-DD`), positive when `to` is later.
     * @param from the earlier date.
     * @param to the later date.
     * @returns the difference in days, or 0 when either date is unusable.
     */
    function dayGap(from, to) {
      const a = Date.parse(`${from}T00:00:00+08:00`)
      const b = Date.parse(`${to}T00:00:00+08:00`)
      if (!Number.isFinite(a) || !Number.isFinite(b)) return 0
      return Math.round((b - a) / 86400000)
    }

    /**
     * Format a `YYYY-MM-DD` date the way the labels read: 2026-12-4.
     * @param value the date string.
     * @returns the short date, or the input when it is not a plain date.
     */
    function shortDate(value) {
      const text = String(value ?? '')
      const match = text.match(/^(\d{4})-(\d{2})-(\d{2})$/)
      if (!match) return text === '' ? '—' : text
      return `${match[1]}-${Number(match[2])}-${Number(match[3])}`
    }

    /**
     * Format a number with fixed decimals.
     * @param value the number.
     * @param digits decimals.
     * @param fallback text for a missing value.
     * @returns the text.
     */
    function num(value, digits, fallback = '—') {
      if (typeof value !== 'number' || Number.isNaN(value)) return fallback
      return value.toFixed(digits)
    }

    /**
     * Human-readable window origin, shown on the failure screen so a wrong
     * window origin is obvious instead of invisible.
     * @returns protocol and host.
     */
    function originLabel() {
      try {
        return `${window.location.protocol}//${window.location.host}`
      } catch {
        return 'unknown'
      }
    }

    /**
     * Format a signed percentage.
     * @param value the percentage, already in percent units.
     * @returns the text.
     */
    function pct(value) {
      if (typeof value !== 'number' || Number.isNaN(value)) return '—'
      return `${value > 0 ? '+' : ''}${value.toFixed(2)}%`
    }

    /**
     * Format a signed money amount.
     * @param value the amount.
     * @returns the text.
     */
    function money(value) {
      if (typeof value !== 'number' || Number.isNaN(value)) return '—'
      return `${value >= 0 ? '+' : '−'}${Math.abs(value).toFixed(2)}`
    }

    /**
     * Colour for a signed change.
     * @param value the change.
     * @returns a CSS colour.
     */
    function tone(value) {
      if (typeof value !== 'number' || Number.isNaN(value) || value === 0) return 'var(--qfp-dim, #6f9fb4)'
      return value > 0 ? UP : DOWN
    }

    /** Beijing-time clock parts, so the day label never depends on the host zone. */
    const SHANGHAI_PARTS = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Shanghai',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      hour12: false,
    })

    /** House prefixes and share-class suffixes stripped for the legend. */
    const HOUSE_PREFIX = /^(易方达|华夏|摩根|嘉实|广发|天弘|招商|南方|富国|博时|汇添富|工银|银华|国泰|鹏华|中欧|景顺长城|华安|交银施罗德)/
    const CLASS_SUFFIX = /(ETF联接|联接|指数|人民币|美元|\(QDII\)|（QDII）|发起式|[ABCDE]类?)$/g

    /**
     * Compact fund label: the ledger's own `short`, else the name with the house
     * prefix and share-class suffix stripped.
     * @param fund the fund record.
     * @returns the label.
     */
    function shortName(fund) {
      if (typeof fund.short === 'string' && fund.short !== '') return fund.short
      return String(fund.name ?? fund.code)
        .replace(HOUSE_PREFIX, '')
        .replace(CLASS_SUFFIX, '')
        .slice(0, 8) || fund.code
    }

    /** Which weekday it is in Beijing, for the weekend report switch. */
    const WEEKDAY = new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Shanghai', weekday: 'short' })

    /** Calendar day label for a NAV timestamp. */
    const CHART_DAY = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Shanghai',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    })
    const chartDay = timestamp => {
      try {
        return CHART_DAY.format(new Date(timestamp))
      } catch {
        return ''
      }
    }

    /**
     * Add whole days to a `YYYY-MM-DD` Beijing date.
     * @param date the base date.
     * @param days days to add.
     * @returns the resulting date, or the input on failure.
     */
    function addDays(date, days) {
      try {
        const base = new Date(`${date}T00:00:00+08:00`)
        base.setDate(base.getDate() + days)
        return CHART_DAY.format(base)
      } catch {
        return date
      }
    }

    /**
     * Which label the dashboard should use right now.
     *
     * Chinese open-end fund NAV for day T is published between 20:00 and 24:00
     * of day T, so 20:00–24:00 is the only stretch where "today" is actually
     * published; 00:00–20:00 always shows the previous day. `pending` marks the
     * first minutes after 20:00 when the newest NAV has not landed yet.
     * @returns the phase description.
     */
    function currentPhase() {
      try {
        const parts = SHANGHAI_PARTS.formatToParts(new Date())
        const read = type => parts.find(part => part.type === type)?.value ?? '00'
        const hour = Number(read('hour')) % 24
        const date = `${read('year')}-${read('month')}-${read('day')}`
        const isToday = hour >= 20
        const weekday = WEEKDAY.format(new Date())
        return {
          date,
          hour,
          isToday,
          pending: isToday,
          weekend: weekday === 'Sat' || weekday === 'Sun',
          word: isToday ? '今日' : '昨日',
          key: `${date}|${isToday ? 'evening' : 'day'}`,
        }
      } catch {
        return { date: '', hour: 12, isToday: false, pending: false, weekend: false, word: '昨日', key: 'fallback' }
      }
    }

    /**
     * Draw the NAV line with grid lines and a cyan glow.
     * @param props.series [timestamp, nav] pairs.
     * @param props.height pixel height.
     * @param props.accent stroke colour.
     * @returns the chart element.
     */
    function Chart({ series, height = 300, cost = null }) {
      const gid = useMemo(() => `qfp-g${gradientSeq++}`, [])
      const view = useMemo(() => {
        if (!Array.isArray(series) || series.length < 2) return null
        const W = 780
        const H = height
        const padL = 48
        const padR = 54
        const padT = 14
        const padB = 28
        const usableCost = typeof cost === 'number' && Number.isFinite(cost) && cost > 0 ? cost : null
        let min = Infinity
        let max = -Infinity
        for (const point of series) {
          if (point[1] < min) min = point[1]
          if (point[1] > max) max = point[1]
        }
        // Keep the average-cost line inside the plotted band so it reads as
        // "how far above/below cost am I right now".
        if (usableCost !== null) {
          min = Math.min(min, usableCost)
          max = Math.max(max, usableCost)
        }
        const span = max - min || Math.max(max * 0.01, 0.0001)
        const lo = min - span * 0.06
        const hi = max + span * 0.06
        const xAt = index => padL + (index / (series.length - 1)) * (W - padL - padR)
        const yAt = value => H - padB - ((value - lo) / (hi - lo)) * (H - padT - padB)
        // Drawing every point of a ten-year series over 780px adds bytes but no
        // pixels; keep at most ~900 segments and always the last point.
        const stride = Math.max(1, Math.ceil(series.length / 900))
        let line = ''
        for (let index = 0; index < series.length; index += stride) {
          line += `${index === 0 ? 'M' : ' L'}${xAt(index).toFixed(2)} ${yAt(series[index][1]).toFixed(2)}`
        }
        if ((series.length - 1) % stride !== 0) {
          const tail = series.length - 1
          line += ` L${xAt(tail).toFixed(2)} ${yAt(series[tail][1]).toFixed(2)}`
        }
        const area = `${line} L${xAt(series.length - 1).toFixed(2)} ${H - padB} L${xAt(0).toFixed(2)} ${H - padB} Z`
        const base = series[0][1]
        const yTicks = Array.from({ length: 5 }, (_, index) => lo + ((hi - lo) * index) / 4)
        // Long windows label years, near windows label month-day.
        const spanDays = (series[series.length - 1][0] - series[0][0]) / 86400000
        const yearMode = spanDays > 730
        const xTicks = []
        for (let index = 0; index < 5; index += 1) {
          const position = Math.round(((series.length - 1) * index) / 4)
          const day = chartDay(series[position][0])
          const label = yearMode ? day.slice(0, 4) : day.slice(5)
          if (xTicks.some(tick => tick.label === label)) continue
          xTicks.push({ x: xAt(position), label })
        }
        return {
          W, H, padL, padR, padT, padB, lo, hi, line, area, base, yTicks, xTicks, yAt,
          lastX: xAt(series.length - 1),
          lastY: yAt(series[series.length - 1][1]),
          // One decimal more than the tick step needs: 1.001 when the band is
          // that narrow, 2.57 when it is not.
          decimals: Math.max(0, Math.min(4, Math.ceil(-Math.log10((hi - lo) / 4)) + 1)),
          costY: usableCost === null ? null : yAt(usableCost),
        }
      }, [series, height, cost])

      if (view === null) {
        return h('div', { style: { height, display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#4b7a8c', fontFamily: 'var(--qfp-mono)' } }, 'NO DATA')
      }

      const axis = 'rgba(42,230,255,.45)'
      const label = { fontFamily: 'var(--qfp-mono)', fontSize: '9.5px', fill: 'rgba(111,159,180,.95)' }

      return h(
        'svg',
        {
          viewBox: `0 0 ${view.W} ${view.H}`,
          preserveAspectRatio: 'xMidYMid meet',
          style: { width: '100%', height: 'auto', display: 'block' },
          role: 'img',
          'aria-label': '净值走势与涨跌幅',
        },
        h(
          'defs',
          null,
          h('linearGradient', { id: `${gid}-fill`, x1: '0', y1: '0', x2: '0', y2: '1' },
            h('stop', { offset: '0%', stopColor: CYAN, stopOpacity: 0.3 }),
            h('stop', { offset: '100%', stopColor: CYAN, stopOpacity: 0 }),
          ),
          h('linearGradient', { id: `${gid}-line`, x1: '0', y1: '0', x2: '1', y2: '0' },
            h('stop', { offset: '0%', stopColor: '#1a9ec4' }),
            h('stop', { offset: '55%', stopColor: CYAN }),
            h('stop', { offset: '100%', stopColor: MAGENTA }),
          ),
        ),
        ...view.yTicks.map((value, index) =>
          h('line', {
            key: `gy${index}`,
            x1: view.padL,
            y1: view.yAt(value),
            x2: view.W - view.padR,
            y2: view.yAt(value),
            stroke: 'rgba(42,230,255,.1)',
            strokeWidth: 1,
            strokeDasharray: '3 7',
          }),
        ),
        h('path', { d: view.area, fill: `url(#${gid}-fill)` }),
        h('path', {
          d: view.line,
          fill: 'none',
          stroke: `url(#${gid}-line)`,
          strokeWidth: 1.9,
          strokeLinejoin: 'round',
          strokeLinecap: 'round',
          style: { filter: 'drop-shadow(0 0 6px rgba(42,230,255,.7))' },
        }),
        view.costY === null
          ? null
          : h('line', {
              x1: view.padL,
              y1: view.costY,
              x2: view.W - view.padR,
              y2: view.costY,
              stroke: '#ff2fb3',
              strokeWidth: 1.2,
              strokeDasharray: '7 6',
              opacity: 0.95,
              style: { filter: 'drop-shadow(0 0 6px rgba(255,47,179,.75))' },
            }),
        h('circle', { cx: view.lastX, cy: view.lastY, r: 7, fill: 'rgba(42,230,255,.16)' }),
        h('circle', { cx: view.lastX, cy: view.lastY, r: 3, fill: '#eafcff', stroke: CYAN, strokeWidth: 1.4 }),
        // Axes
        h('line', { x1: view.padL, y1: view.padT, x2: view.padL, y2: view.H - view.padB, stroke: axis, strokeWidth: 1 }),
        h('line', { x1: view.W - view.padR, y1: view.padT, x2: view.W - view.padR, y2: view.H - view.padB, stroke: axis, strokeWidth: 1 }),
        h('line', { x1: view.padL, y1: view.H - view.padB, x2: view.W - view.padR, y2: view.H - view.padB, stroke: axis, strokeWidth: 1 }),
        // Y labels: NAV on the left, % change on the right
        ...view.yTicks.flatMap((value, index) => [
          h('text', {
            key: `ly${index}`,
            x: view.padL - 7,
            y: view.yAt(value) + 3,
            textAnchor: 'end',
            style: label,
          }, value.toFixed(view.decimals)),
          h('text', {
            key: `ry${index}`,
            x: view.W - view.padR + 7,
            y: view.yAt(value) + 3,
            textAnchor: 'start',
            style: { ...label, fill: tone((value / view.base - 1) * 100) },
          }, `${value >= view.base ? '+' : ''}${((value / view.base - 1) * 100).toFixed(1)}%`),
        ]),
        // X labels and ticks
        ...view.xTicks.flatMap((tick, index) => [
          h('line', {
            key: `tx${index}`,
            x1: tick.x,
            y1: view.H - view.padB,
            x2: tick.x,
            y2: view.H - view.padB + 4,
            stroke: axis,
            strokeWidth: 1,
          }),
          h('text', {
            key: `lx${index}`,
            x: tick.x,
            y: view.H - view.padB + 15,
            textAnchor: 'middle',
            style: label,
          }, tick.label),
        ]),
      )
    }

    /**
     * Allocation ring with a radial tick ring, HUD style.
     * @param props.items [{ label, value, color }].
     * @returns the ring element.
     */
    function Donut({ items }) {
      const total = items.reduce((sum, item) => sum + item.value, 0)
      const radius = 44
      const circumference = 2 * Math.PI * radius
      let offset = 0
      const arcs = items.map((item, index) => {
        const share = total > 0 ? item.value / total : 0
        const dash = share * circumference
        const arc = h('circle', {
          key: index,
          cx: 60,
          cy: 60,
          r: radius,
          fill: 'none',
          stroke: item.color,
          strokeWidth: 10,
          strokeDasharray: `${Math.max(dash - 3, 0)} ${circumference}`,
          strokeDashoffset: -offset,
          transform: 'rotate(-90 60 60)',
          style: { filter: `drop-shadow(0 0 5px ${item.color})` },
        })
        offset += dash
        return arc
      })
      const ticks = []
      for (let index = 0; index < 60; index += 1) {
        const angle = (index / 60) * Math.PI * 2
        const inner = 55
        const outer = index % 5 === 0 ? 59 : 57
        ticks.push(
          h('line', {
            key: `t${index}`,
            x1: 60 + Math.cos(angle) * inner,
            y1: 60 + Math.sin(angle) * inner,
            x2: 60 + Math.cos(angle) * outer,
            y2: 60 + Math.sin(angle) * outer,
            stroke: 'rgba(42,230,255,.35)',
            strokeWidth: index % 5 === 0 ? 1.4 : 0.8,
          }),
        )
      }
      return h(
        'svg',
        { viewBox: '0 0 120 120', style: { width: '120px', height: '120px' }, role: 'img', 'aria-label': '持仓占比' },
        ...ticks,
        h('circle', { cx: 60, cy: 60, r: radius, fill: 'none', stroke: 'rgba(42,230,255,.1)', strokeWidth: 10 }),
        ...arcs,
        h('circle', { cx: 60, cy: 60, r: 30, fill: 'none', stroke: 'rgba(42,230,255,.16)', strokeWidth: 1, strokeDasharray: '2 6' }),
      )
    }

    /**
     * Compact vertical bar array of recent daily changes, HUD spectrum style.
     * @param props.series [timestamp, nav] pairs.
     * @returns the bars element.
     */
    function Bars({ series, count = 26, height = 30 }) {
      const deltas = useMemo(() => {
        if (!Array.isArray(series) || series.length < 2) return []
        const out = []
        for (let index = Math.max(1, series.length - count); index < series.length; index += 1) {
          out.push(series[index][1] - series[index - 1][1])
        }
        return out
      }, [series, count])

      if (deltas.length === 0) return null
      const peak = Math.max(...deltas.map(Math.abs)) || 1
      const barWidth = 3
      const gap = 2
      const width = deltas.length * (barWidth + gap)
      return h(
        'svg',
        { viewBox: `0 0 ${width} ${height}`, preserveAspectRatio: 'none', style: { width: '100%', height: `${height}px` }, 'aria-hidden': true },
        ...deltas.map((delta, index) => {
          const magnitude = (Math.abs(delta) / peak) * (height / 2)
          const x = index * (barWidth + gap)
          const y = delta >= 0 ? height / 2 - magnitude : height / 2
          return h('rect', {
            key: index,
            x,
            y,
            width: barWidth,
            height: Math.max(magnitude, 1.2),
            fill: delta >= 0 ? UP : DOWN,
            opacity: 0.55 + 0.45 * (index / deltas.length),
          })
        }),
      )
    }

    /**
     * One holding tile.
     * @param props.fund the fund record.
     * @param props.selected whether it feeds the chart.
     * @param props.onSelect selection callback.
     * @returns the tile element.
     */
    function FundCard({ fund, selected, onSelect }) {
      const suspended = typeof fund.subscribe === 'string' && fund.subscribe !== '' && !fund.subscribe.includes('开放')
      return h(
        'div',
        {
          className: 'qfp-panel qfp-card',
          'data-on': selected ? '1' : '0',
          onClick: () => onSelect(fund.code),
          role: 'button',
          tabIndex: 0,
          onKeyDown: event => {
            if (event.key === 'Enter' || event.key === ' ') onSelect(fund.code)
          },
        },
        h('div', { className: 'qfp-card-name', title: fund.name }, fund.name),
        h('div', { className: 'qfp-card-code' }, `${fund.code} · 净值日 ${shortDate(fund.navAt)}`),
        h('div', { className: 'qfp-card-nav' }, num(fund.nav, 4)),
        h(
          'div',
          { className: 'qfp-row' },
          h('span', { className: 'qfp-chip', style: { color: tone(fund.dayPct), borderColor: 'rgba(42,230,255,.3)' } }, pct(fund.dayPct)),
          fund.subscribe
            ? h('span', { className: 'qfp-chip', style: { color: suspended ? '#f5a623' : 'var(--qfp-dim,#6f9fb4)' } }, fund.subscribe)
            : null,
          fund.role ? h('span', { className: 'qfp-chip' }, fund.role) : null,
          fund.pendingStart
            ? h('span', { className: 'qfp-chip', style: { color: '#f5a623', borderColor: 'rgba(245,166,35,.45)' } },
                `${fund.startDate.slice(5)} 启动`,
              )
            : null,
        ),
        h('div', { style: { marginTop: '10px' } }, h(Bars, { series: fund.series })),
      )
    }

    /**
     * Split a plain-text block into paragraphs.
     * @param text the block.
     * @returns paragraph elements.
     */
    function toParagraphs(text) {
      return String(text ?? '')
        .split('\n')
        .map(line => line.trim())
        .filter(Boolean)
        .map((line, index) => h('p', { key: index }, line))
    }

    /**
     * In-panel chat with the harness. State is component-local, so a page
     * refresh is the documented way to start over.
     * @returns the chat panel.
     */
    function ChatBox({ sessionId }) {
      const storeKey = `qfp-chat:${sessionId === '' ? 'local' : sessionId}`
      const readStore = () => {
        try {
          const raw = window.localStorage.getItem(storeKey)
          const parsed = JSON.parse(raw ?? '[]')
          return Array.isArray(parsed) ? parsed.filter(row => row && typeof row.text === 'string').slice(-80) : []
        } catch {
          return []
        }
      }
      const [messages, setMessages] = useState(readStore)
      const [draft, setDraft] = useState('')
      const [busy, setBusy] = useState(false)
      const logRef = useRef(null)

      useEffect(() => {
        try {
          window.localStorage.setItem(storeKey, JSON.stringify(messages.slice(-80)))
        } catch {
          // a full or disabled localStorage must not break the panel
        }
      }, [messages, storeKey])

      useEffect(() => {
        const node = logRef.current
        if (node !== null) node.scrollTop = node.scrollHeight
      }, [messages, busy])

      const send = async () => {
        const text = draft.trim()
        if (text === '' || busy) return
        const history = messages.slice(-10).map(row => ({ role: row.role, text: row.text }))
        setDraft('')
        setMessages(previous => [...previous, { role: 'user', text }])
        setBusy(true)
        const started = Date.now()
        try {
          const head = await postAsk(text, sessionId, history)
          if (head?.ok !== true) throw new Error(head?.error ?? '提交失败')
          const seconds = ((Date.now() - started) / 1000).toFixed(1)
          setMessages(previous => [
            ...previous,
            { role: 'assistant', text: String(head.reply ?? ''), meta: `DSH · ${seconds}s` },
          ])
        } catch (caught) {
          setMessages(previous => [
            ...previous,
            { role: 'error', text: caught instanceof Error ? caught.message : String(caught), meta: 'BRIDGE' },
          ])
        } finally {
          setBusy(false)
        }
      }

      const clear = () => {
        setMessages([])
        try {
          window.localStorage.removeItem(storeKey)
        } catch {
          // ignore
        }
      }

      return h(
        'div',
        { className: 'qfp-panel qfp-chat' },
        h('div', { className: 'qfp-tag' }, 'DSH CONSOLE · QUANT WORKSPACE'),
        messages.length > 0
          ? h('div', { className: 'qfp-chat-log', ref: logRef },
              ...messages.map((message, index) =>
                h('div', { key: index, className: 'qfp-msg', 'data-role': message.role },
                  h('div', { className: 'qfp-msg-body' },
                    message.meta ? h('div', { className: 'qfp-msg-tag' }, message.meta) : null,
                    message.text,
                  ),
                ),
              ),
              busy
                ? h('div', { className: 'qfp-msg', 'data-role': 'assistant' },
                    h('div', { className: 'qfp-msg-body' }, h('span', { className: 'qfp-live' }, h('i', null), 'THINKING…')),
                  )
                : null,
            )
          : null,
        h('div', { className: 'qfp-chat-input' },
          h('textarea', {
            value: draft,
            placeholder: '问 DSH：这周该不该继续买？仓位要不要调？',
            onChange: event => setDraft(event.target.value),
            onKeyDown: event => {
              // Enter sends; Shift+Enter keeps the newline. IME composition
              // (pinyin confirm) must not send.
              const composing = event.nativeEvent ? event.nativeEvent.isComposing === true : false
              if (event.key === 'Enter' && !event.shiftKey && !composing) {
                event.preventDefault()
                void send()
              }
            },
            disabled: busy,
          }),
          h('div', { className: 'qfp-chat-side' },
            h('button', { className: 'qfp-btn', onClick: () => void send(), disabled: busy }, busy ? '…' : 'SEND'),
            h('button', {
              className: 'qfp-btn',
              onClick: clear,
              disabled: busy || messages.length === 0,
            }, 'CLEAR'),
          ),
        ),
      )
    }

    /**
     * Split prose into short readable lines: paragraphs, then sentences.
     * @param text the block.
     * @param limit maximum lines kept.
     * @returns sentence strings.
     */
    function toSentences(text, limit = 5) {
      return String(text ?? '')
        .split('\n')
        .flatMap(line => line.split(/(?<=[。！？])/))
        .map(line => line.trim())
        .filter(Boolean)
        .slice(0, limit)
    }

    /**
     * Split a block into its own lines only — used where each line is already a
     * deliberate point (the weekly summary), so sentence splitting would shred it.
     * @param text the block.
     * @param limit maximum lines kept.
     * @returns line strings.
     */
    function toLines(text, limit = 4) {
      return String(text ?? '')
        .split('\n')
        .map(line => line.trim())
        .filter(Boolean)
        .slice(0, limit)
    }

    /** One-line, plain-language explanation of the score, for non-modellers. */
    const MODEL_NOTE = [
      ['M（模型）', '只看三件事：贵不贵（净值在近一年的历史位置）、趋势（20 日线在 60 日线上还是下）、稳不稳（最近的波动有没有放大）。三样加权，再按你每天投的钱合成一个组合分。'],
      ['E（事件）', '是我对利率、政策、地缘的判断，−1 到 +1，负值是风险偏好在下行。'],
      ['S（结论）', 'S = 0.65×M + 0.35×E。越靠左越该防守；但 |S| 小于 0.15 基本等于「没意见」，不值得为它改动作。'],
    ]

    /**
     * Weekend report: verdict first, then short evidence, then the plan.
     * @param props.weekly the weekly block from the brief.
     * @returns the weekly panel.
     */
    function WeeklyBlock({ weekly }) {
      const decision = weekly?.decision ?? null
      const score = typeof decision?.score === 'number' ? decision.score : null
      const model = typeof decision?.model === 'number' ? decision.model : null
      const event = typeof decision?.event === 'number' ? decision.event : null
      const actionLines = toLines(decision?.action, 4)
      const plan = Array.isArray(decision?.plan) ? decision.plan : []
      return h(
        'div',
        { className: 'qfp-panel qfp-weekly', style: { marginTop: '14px' } },
        h('div', { className: 'qfp-tag' }, `${weekly?.title ?? '周报'} · ${weekly?.forWeek ?? ''}`),
        decision === null
          ? null
          : h(
              'div',
              { className: 'qfp-decide' },
              h(
                'div',
                { className: 'qfp-decide-head' },
                h('span', { className: 'qfp-decide-k' }, '总结'),
                h('b', { className: 'qfp-decide-v' }, decision.verdict ?? '—'),
                score === null ? null : h('span', { className: 'qfp-decide-k' }, `S ${score.toFixed(2)}`),
              ),
              score === null
                ? null
                : h('div', { className: 'qfp-gauge' },
                    h('i', { style: { left: `calc(${((score + 1) / 2) * 100}% - 1.5px)` } }),
                  ),
              score === null
                ? null
                : h('div', { className: 'qfp-gauge-scale' },
                    h('span', null, '−1 防守'),
                    h('span', null, `M ${model === null ? '—' : model.toFixed(2)} · E ${event === null ? '—' : event.toFixed(2)}`),
                    h('span', null, '+1 进攻'),
                  ),
              actionLines.length === 0
                ? null
                : h('ul', { className: 'qfp-bullets', style: { marginTop: '10px' } },
                    ...actionLines.map((line, index) => h('li', { key: index }, line)),
                  ),
              plan.length === 0
                ? null
                : h(
                    'div',
                    null,
                    h('div', { className: 'qfp-k', style: { marginTop: '12px' } }, '模型建议额度（未执行则按原额度投）'),
                    h(
                      'table',
                      { className: 'qfp-plan-table' },
                      h('thead', null,
                        h('tr', null, h('th', null, '标的'), h('th', null, '原额度'), h('th', null, '调整后')),
                      ),
                      h('tbody', null,
                        ...plan.map(row =>
                          h('tr', { key: row.code },
                            h('td', null, `${row.name} ${row.code}`),
                            h('td', null, `${row.from}`),
                            h('td', {
                              style: { color: row.to > row.from ? '#19e08b' : row.to < row.from ? '#ff4d6d' : '#f2e4c0' },
                            }, `${row.to}`),
                          ),
                        ),
                      ),
                    ),
                  ),
            ),
        ...(Array.isArray(weekly?.sections) ? weekly.sections : []).map(section =>
          h('div', { key: section.id ?? section.title },
            h('div', { className: 'qfp-sec-title' }, section.title),
            h('ul', { className: 'qfp-bullets' },
              ...toSentences(section.body, 5).map((line, index) => h('li', { key: index }, line)),
            ),
          ),
        ),
        h('div', { className: 'qfp-model-note' },
          ...MODEL_NOTE.flatMap(([term, text]) => [h('b', null, term + '：'), text + ' ']),
        ),
      )
    }

    /**
     * The whole tab body.
     * @returns the panel element.
     */
    function FundPanel(props) {
      const sessionId = typeof props?.fundSessionId === 'string' ? props.fundSessionId : ''
      const [status, setStatus] = useState('loading')
      const [payload, setPayload] = useState(null)
      const [error, setError] = useState(null)
      const [selectedCode, setSelectedCode] = useState(null)
      const [nonce, setNonce] = useState(0)
      /** Chart window in trading days; 0 means the whole published series. */
      const [rangeDays, setRangeDays] = useState(252)
      const alive = useRef(true)

      useEffect(() => {
        alive.current = true
        return () => {
          alive.current = false
        }
      }, [])

      useEffect(() => {
        let cancelled = false
        const run = async force => {
          try {
            const body = await fetchPayload(force)
            if (cancelled || !alive.current) return
            setPayload(body)
            setError(null)
            setStatus('ready')
          } catch (caught) {
            if (cancelled || !alive.current) return
            setError(caught instanceof Error ? caught.message : String(caught))
            setStatus(previous => (previous === 'loading' ? 'error' : 'stale'))
          }
        }
        void run(true)
        // 20:00 publishes day T's NAV and 24:00 closes it, so those two
        // boundaries are the only moments the numbers can change. A one-minute
        // tick that compares the phase key survives sleep better than a long
        // timer and costs one clock read per minute.
        let lastKey = currentPhase().key
        const timer = setInterval(() => {
          const key = currentPhase().key
          if (key === lastKey) return
          lastKey = key
          void run(true)
        }, TICK_MS)
        return () => {
          cancelled = true
          clearInterval(timer)
        }
      }, [nonce])

      const funds = Array.isArray(payload?.funds) ? payload.funds : []
      const chartFund = useMemo(() => {
        if (funds.length === 0) return null
        const picked = funds.find(fund => fund.code === selectedCode)
        return picked ?? funds.find(fund => Array.isArray(fund.series) && fund.series.length > 1) ?? funds[0]
      }, [funds, selectedCode])

      const held = funds.filter(fund => typeof fund.value === 'number' && fund.value > 0 && fund.shares > 0)
      const planned = funds.filter(fund => fund.plan)
      /** Earliest pending start date, for the "下一笔买入" heading. */
      const firstPlanStart =
        planned
          .filter(fund => fund.pendingStart && typeof fund.startDate === 'string' && fund.startDate !== '')
          .map(fund => fund.startDate)
          .sort()[0] ?? null
      const totalValue = typeof payload?.totalValue === 'number' ? payload.totalValue : 0
      const totalPnl = typeof payload?.totalPnl === 'number' ? payload.totalPnl : null
      const dayPnl = held.reduce((sum, fund) => sum + (typeof fund.dayPnl === 'number' ? fund.dayPnl : 0), 0)
      const phase = currentPhase()
      // The label names the accounting day the numbers belong to: "today" after
      // the 20:00 publication, yesterday before it. One date, not one per fund;
      // a fund still on an older NAV is called out below instead of widening it.
      const accountingDate = addDays(phase.date, phase.isToday ? 0 : -1)
      const navLabel = shortDate(accountingDate)
      // Freshness / tradability warnings, shown as one amber line where the
      // old per-fund note used to live.
      const warnings = []
      for (const fund of held) {
        if (fund.navAt && dayGap(fund.navAt, accountingDate) >= 2) {
          warnings.push(`${fund.code} 净值停在 ${shortDate(fund.navAt)}`)
        }
      }
      for (const fund of funds) {
        if (typeof fund.subscribe === 'string' && fund.subscribe.includes('暂停')) {
          warnings.push(`${fund.code} ${fund.subscribe}`)
        }
        if (fund.ok === false) warnings.push(`${fund.code} 取数失败`)
      }
      const valueLabel = `${phase.word}市值`
      const pnlLabel = `${phase.word}盈亏`
      const generated = payload?.generatedAt ? new Date(payload.generatedAt) : null
      const stamp = generated
        ? `${String(generated.getHours()).padStart(2, '0')}:${String(generated.getMinutes()).padStart(2, '0')}:${String(generated.getSeconds()).padStart(2, '0')}`
        : '--:--:--'

      const head = h(
        'div',
        { className: 'qfp-head' },
        h('div', { className: 'qfp-brand' }, 'FUND // DASHBOARD', h('small', null, 'OPEN-END FUNDS · T+1 NAV')),
        h('div', { className: 'qfp-live' }, h('i', null), 'SYS.ONLINE'),
        h('div', { className: 'qfp-spacer' }),
        h('div', { className: 'qfp-k' }, `SYNC ${stamp} · BUDGET ¥${num(payload?.dailyBudget, 2)}`),
        h('button', { className: 'qfp-btn', onClick: () => setNonce(value => value + 1), disabled: status === 'loading' && payload === null }, status === 'loading' && payload === null ? 'SYNC…' : 'REFRESH'),
      )

      if (status === 'loading' && payload === null) {
        return h('div', { className: 'qfp-root' }, h('style', null, CSS), h('div', { className: 'qfp-inner' }, head,
          h('div', { className: 'qfp-panel', style: { display: 'grid', gap: '10px' } },
            h('div', { className: 'qfp-skel', style: { width: '38%' } }),
            h('div', { className: 'qfp-skel', style: { width: '74%' } }),
            h('div', { className: 'qfp-skel', style: { width: '56%' } }),
          ),
        ))
      }

      if (payload === null) {
        return h('div', { className: 'qfp-root' }, h('style', null, CSS), h('div', { className: 'qfp-inner' }, head,
          h('div', { className: 'qfp-err' }, `LINK FAILURE — ${error ?? 'UNKNOWN'}`),
          h('div', { className: 'qfp-foot', style: { marginTop: '8px' } },
            `窗口 origin：${originLabel()} · 已试 ${lastAttempts.length} 个地址`,
          ),
          lastAttempts.length > 0
            ? h('pre', { className: 'qfp-foot', style: { marginTop: '8px', whiteSpace: 'pre-wrap', wordBreak: 'break-all' } },
                lastAttempts.join('\n'),
              )
            : null,
          h('div', { className: 'qfp-foot', style: { marginTop: '8px' } }, 'Host 端在 Node 里请求天天基金公开接口；若持续失败，确认本机可访问 fund.eastmoney.com。'),
        ))
      }

      // First run: no funds configured yet. Teach the one thing the user must
      // do instead of drawing empty charts.
      if (status !== 'loading' && funds.length === 0) {
        const setup = payload?.setup ?? {}
        const sample = JSON.stringify({ code: '000001', name: '示例基金', short: '示例', baseShares: 0, baseCost: 0, dailyBuy: 10, feeRate: 0.0015, confirmDays: 1 }, null, 2)
        return h('div', { className: 'qfp-root' }, h('style', null, CSS), h('div', { className: 'qfp-inner' },
          head,
          h('div', { className: 'qfp-panel', style: { marginTop: '14px' } },
            h('div', { className: 'qfp-tag' }, '还没有基金 · 第一次使用'),
            h('div', { className: 'qfp-brief-body' },
              h('p', null, '账本文件：', h('b', null, String(setup.holdings ?? '~/.dsh-fund-panel/holdings.json'))),
              h('p', null, '用任意文本编辑器打开它，把下面这段放进 funds 数组（可以放多只），保存后点右上角 REFRESH。'),
            ),
            h('pre', { className: 'qfp-foot', style: { whiteSpace: 'pre-wrap', marginTop: '8px', color: '#9fd8ea' } }, sample),
            h('div', { className: 'qfp-foot', style: { marginTop: '10px' } },
              'code 是 6 位基金代码；baseShares / baseCost 是你在支付宝看到的份额与成本，没有就填 0；dailyBuy 是每个交易日的定投金额；confirmDays 一般境内 1、QDII 2。',
            ),
          ),
        ))
      }

      const overview = h(
        'div',
        { className: 'qfp-panel' },
        h('div', { className: 'qfp-tag' }, `总资产 · ${valueLabel}`),
        h('div', { className: 'qfp-big' }, totalValue > 0 ? h('span', null, h('small', null, '¥'), totalValue.toFixed(2)) : '—'),
        h('div', { style: { marginTop: '10px' } },
          h('div', { className: 'qfp-k' }, `${pnlLabel} · 净值 ${navLabel}`),
          h('div', { className: 'qfp-delta', style: { color: tone(dayPnl) } }, held.length > 0 ? money(dayPnl) : '—'),
        ),
        warnings.length > 0
          ? h('div', { className: 'qfp-warn' }, `⚠ ${warnings.join(' · ')}`)
          : null,
        h('div', { style: { marginTop: '12px' } },
          h('div', { className: 'qfp-line' }, h('span', null, 'TOTAL P&L'), h('b', { style: { color: tone(totalPnl) } }, totalPnl === null ? '—' : money(totalPnl))),
          h('div', { className: 'qfp-line' }, h('span', null, 'COST'), h('b', null, num(payload.totalCost, 2))),
          h('div', { className: 'qfp-line' }, h('span', null, 'HOLDINGS'), h('b', null, String(held.length))),
        ),
        held.length > 0
          ? h('div', { style: { display: 'flex', alignItems: 'center', gap: '14px', marginTop: '14px' } },
              h(Donut, { items: held.map((fund, index) => ({ label: fund.name, value: fund.value, color: PALETTE[index % PALETTE.length] })) }),
              h('div', { style: { display: 'grid', gap: '7px', fontSize: '11px', fontFamily: 'var(--qfp-mono)' } },
                ...held.map((fund, index) =>
                  h('div', { key: fund.code, style: { display: 'flex', alignItems: 'center', gap: '7px' } },
                    h('span', { style: { width: '7px', height: '7px', background: PALETTE[index % PALETTE.length], boxShadow: `0 0 8px ${PALETTE[index % PALETTE.length]}` } }),
                    h('span', { style: { color: 'var(--qfp-dim,#6f9fb4)', maxWidth: '110px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }, title: fund.name }, shortName(fund)),
                    h('span', { style: { color: '#d9f6ff', fontVariantNumeric: 'tabular-nums' } }, `${((fund.value / totalValue) * 100).toFixed(1)}%`),
                  ),
                ),
              ),
            )
          : null,
      )

      const focus = chartFund
      const focusIndex = focus === null ? -1 : funds.findIndex(fund => fund.code === focus.code)
      const cycle = delta => {
        if (funds.length < 2 || focusIndex < 0) return
        const next = (focusIndex + delta + funds.length) % funds.length
        setSelectedCode(funds[next].code)
      }
      const focusSeries =
        focus && Array.isArray(focus.series)
          ? focus.series.slice(rangeDays === 0 ? 0 : -rangeDays)
          : []
      const firstPoint = focusSeries[0]
      const lastPoint = focusSeries[focusSeries.length - 1]
      const rangePct =
        firstPoint && lastPoint && firstPoint[1] > 0 ? (lastPoint[1] / firstPoint[1] - 1) * 100 : null
      // Average cost per share — the dashed line that answers "am I above water".
      const focusCost =
        focus && typeof focus.cost === 'number' && typeof focus.shares === 'number' && focus.shares > 0 && focus.cost > 0
          ? focus.cost / focus.shares
          : null
      const navArrow = (glyph, delta, disabled) =>
        h(
          'button',
          {
            className: 'qfp-btn',
            style: { padding: '3px 10px', fontSize: '13px', lineHeight: 1.2 },
            onClick: () => cycle(delta),
            disabled: disabled,
            'aria-label': delta < 0 ? '上一只' : '下一只',
          },
          glyph,
        )

      const pulse = focus
        ? h(
            'div',
            { className: 'qfp-panel', style: { minWidth: 0, display: 'flex', flexDirection: 'column' } },
            h('div', { style: { display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' } },
              h('div', { className: 'qfp-card-name', style: { fontSize: '13px' } }, focus.name),
              h('div', { className: 'qfp-card-code' }, focus.code),
              h('div', { className: 'qfp-spacer' }),
              navArrow('‹', -1, funds.length < 2),
              h('span', { className: 'qfp-k', style: { minWidth: '46px', textAlign: 'center' } },
                `${focusIndex + 1}/${funds.length}`,
              ),
              navArrow('›', 1, funds.length < 2),
              h('div', {
                style: { fontFamily: 'var(--qfp-mono)', fontWeight: 700, fontSize: '17px', color: tone(focus.dayPct), textShadow: '0 0 12px currentColor', marginLeft: '6px' },
              }, pct(focus.dayPct)),
            ),
            h('div', { style: { display: 'flex', gap: '4px', marginTop: '8px' } },
              ...RANGES.map(([label, days]) =>
                h('button', {
                  key: label,
                  className: 'qfp-btn',
                  style: {
                    padding: '2px 9px',
                    fontSize: '10px',
                    letterSpacing: '1px',
                    opacity: rangeDays === days ? 1 : 0.55,
                    borderColor: rangeDays === days ? 'rgba(42,230,255,.75)' : 'rgba(42,230,255,.22)',
                  },
                  onClick: () => setRangeDays(days),
                  'aria-pressed': rangeDays === days,
                }, label),
              ),
            ),
            h('div', { style: { margin: '10px -4px 0', flex: '1 1 auto' } },
              h(Chart, { series: focusSeries, cost: focusCost }),
            ),
            h('div', { style: { display: 'flex', justifyContent: 'space-between', marginTop: '8px', flexWrap: 'wrap', gap: '10px' } },
              h('span', { className: 'qfp-k' },
                `区间涨跌 `,
                h('b', { style: { color: tone(rangePct), fontFamily: 'var(--qfp-mono)' } }, pct(rangePct)),
                `  ·  ${focusSeries.length} 个净值日`,
              ),
              h('span', { className: 'qfp-k' },
                `总收益 `,
                h('b', { style: { color: tone(focus.pnl), fontFamily: 'var(--qfp-mono)' } },
                  focus.pnl === null || focus.pnl === undefined ? '—' : money(focus.pnl),
                ),
              ),
              h('span', { className: 'qfp-k' },
                `高 ${num(Math.max(...focusSeries.map(point => point[1])), 4)} / 低 ${num(Math.min(...focusSeries.map(point => point[1])), 4)}`,
              ),
            ),
          )
        : null

      const todayRows = funds.filter(fund => fund.shares > 0 || fund.plan)
      const todayPanel = todayRows.length > 0
        ? h(
            'div',
            { className: 'qfp-panel', style: { marginTop: '14px' } },
            h('div', { className: 'qfp-tag' }, `${phase.word}账本 · 净值日 ${navLabel}`),
            h(
              'table',
              { className: 'qfp-table' },
              h('thead', null,
                h('tr', null,
                  h('th', null, 'FUND'),
                  h('th', null, `${phase.word}份额`),
                  h('th', null, `${phase.word}市值`),
                  h('th', null, `${phase.word}盈亏`),
                  h('th', null, '每日买入'),
                  h('th', null, '到账后份额'),
                ),
              ),
              h('tbody', null,
                ...todayRows.map(fund =>
                  h('tr', { key: fund.code },
                    h('td', { className: 'qfp-name-cell' }, fund.name, h('em', null, `${fund.code} · 净值 ${shortDate(fund.navAt)}`)),
                    h('td', null, num(fund.shares, 4)),
                    h('td', null, num(fund.value, 2)),
                    h('td', { style: { color: tone(fund.dayPnl) } }, fund.dayPnl === null ? '—' : money(fund.dayPnl)),
                    h('td', { style: fund.pendingStart ? { color: '#f5a623' } : undefined },
                      fund.plan
                        ? fund.pendingStart
                          ? `${fund.startDate.slice(5)} 起`
                          : `¥${num(fund.plan.amount, 2)}`
                        : '—',
                    ),
                    h('td', null, fund.plan ? num(fund.plan.sharesNext, 4) : num(fund.shares, 4)),
                  ),
                ),
              ),
            ),
          )
        : null

      // One row per fund instead of five cards: this is a 10–15 yuan order, the
      // only numbers that matter are what leaves the account and what lands.
      const planPanel = planned.length > 0
        ? h(
            'div',
            { className: 'qfp-panel', style: { marginTop: '14px' } },
            h('div', { className: 'qfp-tag' },
              `下一笔买入${firstPlanStart === null ? '' : ` · ${shortDate(firstPlanStart)} 首笔`} · 合计 ¥${num(planned.reduce((sum, fund) => sum + fund.plan.amount, 0), 2)}/日`,
            ),
            h(
              'table',
              { className: 'qfp-table' },
              h('thead', null,
                h('tr', null,
                  h('th', null, 'FUND'),
                  h('th', null, '每日'),
                  h('th', null, '实际买入'),
                  h('th', null, '预估份额'),
                  h('th', null, '到手时'),
                ),
              ),
              h('tbody', null,
                ...planned.map(fund =>
                  h('tr', { key: fund.code },
                    h('td', { className: 'qfp-name-cell' },
                      h('span', { title: fund.name }, shortName(fund)),
                      h('em', null, `${fund.code} · 费率 ${(fund.plan.feeRate * 100).toFixed(2)}% · T+${fund.plan.confirmDays}`),
                    ),
                    h('td', null, `¥${num(fund.plan.amount, 2)}`),
                    h('td', null, num(fund.plan.net, 2)),
                    h('td', null, `+${num(fund.plan.added, 4)}`),
                    h('td', { className: 'qfp-k' },
                      fund.pendingStart
                        ? `${shortDate(fund.startDate)} 买 · ${shortDate(addDays(fund.startDate, fund.confirmDays))} 起息`
                        : '已持有',
                    ),
                  ),
                ),
              ),
            ),
          )
        : null

      const brief = payload?.brief ?? null
      const isRed = payload?.alert?.red === true

      return h(
        'div',
        { className: isRed ? 'qfp-root qfp-red' : 'qfp-root' },
        h('style', null, CSS),
        h('div', { className: 'qfp-inner' },
          head,
          status === 'stale' ? h('div', { className: 'qfp-err', style: { marginBottom: '12px' } }, `STALE — ${error}`) : null,
          h('div', { className: 'qfp-grid2' }, overview, pulse),
          todayPanel,
          planPanel,
          h('div', { className: 'qfp-tag', style: { marginTop: '20px' } }, `${funds.length} 只标的 · 净值与状态`),
          h('div', { className: 'qfp-cards' },
            ...funds.map(fund =>
              h(FundCard, {
                key: fund.code,
                fund,
                selected: focus !== null && fund.code === focus.code,
                onSelect: code => setSelectedCode(code),
              }),
            ),
          ),
          brief === null
            ? null
            : phase.weekend && brief.weekly
              ? h('div', { style: { marginTop: '18px' } }, h(WeeklyBlock, { weekly: brief.weekly }))
              : h(
                'div',
                { style: { marginTop: '18px' } },
                h(
                  'div',
                  { className: 'qfp-panel', style: { marginTop: '14px' } },
                  h('div', { className: 'qfp-tag' }, `${brief.daily?.title ?? '日报'} · ${brief.forDate ?? ''} · BY ${brief.generator ?? 'DSH'}`),
                  h('div', { className: 'qfp-brief-body' }, ...toParagraphs(brief.daily?.today)),
                  brief.daily?.week
                    ? h('div', { className: 'qfp-brief-body', style: { marginTop: '10px', paddingTop: '10px', borderTop: '1px dashed rgba(42,230,255,.14)' } },
                        ...toParagraphs(brief.daily.week),
                      )
                    : null,
                  Array.isArray(brief.daily?.stats) && brief.daily.stats.length > 0
                    ? h('div', { className: 'qfp-statgrid' },
                        ...brief.daily.stats.map((stat, index) =>
                          h('div', { key: index }, h('span', null, stat.k), h('b', null, stat.v)),
                        ),
                      )
                    : null,
                ),
                h(
                  'div',
                  { className: 'qfp-panel', style: { marginTop: '14px' } },
                  h('div', { className: 'qfp-tag' }, brief.forecast?.title ?? '未来 7 天走势推演'),
                  h('div', { className: 'qfp-brief-body' }, ...toParagraphs(brief.forecast?.body)),
                  Array.isArray(brief.forecast?.scenarios) && brief.forecast.scenarios.length > 0
                    ? h('div', { className: 'qfp-scards' },
                        ...brief.forecast.scenarios.map((scenario, index) =>
                          h('div', { key: index, className: 'qfp-scard' },
                            h('b', null, scenario.name),
                            h('em', null, `概率 ${scenario.prob ?? '—'}`),
                            h('p', null, scenario.desc),
                          ),
                        ),
                      )
                    : null,
                ),
                brief.alert
                  ? h(
                      'div',
                      { className: 'qfp-alert', 'data-level': brief.alert.level === 'red' ? 'red' : 'yellow' },
                      h('div', {
                        className: 'qfp-alert-head',
                        style: { color: brief.alert.level === 'red' ? '#ff6b6b' : '#f5a623' },
                      },
                        h('span', { className: 'qfp-alert-sym', 'aria-hidden': true }, '⚠'),
                        h('span', null, brief.alert.title),
                      ),
                      h('p', null, brief.alert.body),
                      brief.alert.action
                        ? h('div', { className: 'qfp-act' }, h('b', null, '接下来怎么调整：'), brief.alert.action)
                        : null,
                    )
                  : null,
              ),
          h(ChatBox, { sessionId }),
        ),
      )
    }

    /**
     * Catches a render crash inside the panel. Without this the whole view
     * unmounts into an empty dark area, which reads as "看板不显示" with no clue.
     */
    class PanelBoundary extends React.Component {
      constructor(props) {
        super(props)
        this.state = { error: null, stack: '' }
      }

      static getDerivedStateFromError(error) {
        return { error }
      }

      componentDidCatch(error, info) {
        const stack = String((info && info.componentStack) || (error && error.stack) || '')
        this.setState({ stack: stack.slice(0, 1500) })
      }

      render() {
        if (this.state.error) {
          return h(
            'div',
            { className: 'qfp-root' },
            h('style', null, CSS),
            h(
              'div',
              { className: 'qfp-inner' },
              h('div', { className: 'qfp-head' }, h('div', { className: 'qfp-brand' }, 'FUND // DASHBOARD', h('small', null, 'RENDER ERROR'))),
              h('div', { className: 'qfp-err' }, `PANEL ERROR — ${this.state.error && this.state.error.message ? this.state.error.message : String(this.state.error)}`),
              h('pre', { className: 'qfp-foot', style: { marginTop: '10px', whiteSpace: 'pre-wrap', wordBreak: 'break-word' } }, this.state.stack),
              h('div', { className: 'qfp-foot', style: { marginTop: '10px' } }, `窗口 origin：${originLabel()}`),
            ),
          )
        }
        return this.props.children
      }
    }

    /** Registration wrapper: keeps the boundary above the panel's own state. */
    function FundPanelView(props) {
      return h(PanelBoundary, null, h(FundPanel, props))
    }

    return {
      inject: ['slots'],
      apply(ctx, config) {
        // Two instances of this bundle would otherwise both read "基金看板";
        // the row config can rename the tab.
        const title = typeof config?.title === 'string' && config.title.trim() !== '' ? config.title.trim() : '基金看板'
        ctx.slots.inject('conversation.view', () =>
          ctx.slots.register(
            {
              name: 'conversation.view',
              id: VIEW_ID,
              order: 30,
              label: () => title,
              inject: sessionId => ({ fundSessionId: String(sessionId) }),
            },
            FundPanelView,
          ),
        )
      },
    }
  },
})
