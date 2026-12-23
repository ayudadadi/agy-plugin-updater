// Self-contained Shadow DOM UI injected into Antigravity renderer.
// Exposes window.__agyPluginUpdaterUI for live state pushes & clean teardown.
(() => {
  'use strict';

  const HOST_ID = 'agy-plugin-updater-host';
  const POS_KEY = 'agy-plugin-updater-btn-pos-v1';
  const RPC_BINDING = '__agyPluginUpdaterRpc';

  if (window.__agyPluginUpdaterUI && typeof window.__agyPluginUpdaterUI.destroy === 'function') {
    try {
      window.__agyPluginUpdaterUI.destroy();
    } catch {}
  }

  let state = {
    checking: false,
    updatingId: null,
    updatingAll: false,
    autoCheckOnStartup: true,
    lastCheckAt: null,
    toastVisible: false,
    toastDismissed: false,
    plugins: [],
    officialPlugins: [],
    localOnlyPlugins: [],
    notice: '',
    noticeTone: 'info',
  };
  let panelOpen = false;
  let officialExpanded = false;
  let noticeTimer = null;

  function sendRpc(action, payload = {}) {
    try {
      const fn = window[RPC_BINDING];
      if (typeof fn !== 'function') return;
      fn(JSON.stringify({ action, ...payload }));
    } catch {}
  }

  function detectIsDark() {
    try {
      const cs = getComputedStyle(document.documentElement);
      const scheme = (cs.colorScheme || '').toLowerCase();
      if (scheme.includes('light') && !scheme.includes('dark')) return false;
      if (scheme.includes('dark') && !scheme.includes('light')) return true;
      const bg = getComputedStyle(document.body).backgroundColor;
      const m = /rgba?\((\d+),\s*(\d+),\s*(\d+)/.exec(bg || '');
      if (m) {
        const lum = 0.2126 * Number(m[1]) + 0.7152 * Number(m[2]) + 0.0722 * Number(m[3]);
        return lum < 140;
      }
    } catch {}
    return true;
  }

  function loadPos() {
    try {
      const raw = localStorage.getItem(POS_KEY);
      if (!raw) return null;
      const p = JSON.parse(raw);
      if (Number.isFinite(p?.x) && Number.isFinite(p?.y)) return p;
    } catch {}
    return null;
  }

  function savePos(pos) {
    try {
      if (!pos) localStorage.removeItem(POS_KEY);
      else localStorage.setItem(POS_KEY, JSON.stringify({ x: Math.round(pos.x), y: Math.round(pos.y) }));
    } catch {}
  }

  function clampPos(x, y) {
    const size = 34;
    const pad = 8;
    const maxX = Math.max(pad, window.innerWidth - size - pad);
    const maxY = Math.max(pad, window.innerHeight - size - pad);
    return {
      x: Math.min(maxX, Math.max(pad, x)),
      y: Math.min(maxY, Math.max(pad, y)),
    };
  }

  function defaultBtnPos() {
    return clampPos(window.innerWidth - 52, window.innerHeight - 52);
  }

  function fmtTime(iso) {
    if (!iso) return '尚未检查';
    try {
      const d = new Date(iso);
      const hh = String(d.getHours()).padStart(2, '0');
      const mm = String(d.getMinutes()).padStart(2, '0');
      const ss = String(d.getSeconds()).padStart(2, '0');
      return `${hh}:${mm}:${ss}`;
    } catch {
      return '';
    }
  }

  function esc(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function fmtVer(v) {
    if (!v) return '-';
    return /^v/i.test(v) || /\(\+/.test(v) || !/^\d/.test(v) ? v : `v${v}`;
  }

  function mount() {
    if (!document.body) return;
    const existing = document.getElementById(HOST_ID);
    if (existing) existing.remove();

    const host = document.createElement('div');
    host.id = HOST_ID;
    host.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:2147483000;';
    const shadow = host.attachShadow({ mode: 'open' });

    const style = document.createElement('style');
    style.textContent = `
      :host {
        --pu-bg: rgba(20, 22, 28, 0.94);
        --pu-bg-soft: rgba(255, 255, 255, 0.05);
        --pu-bg-hover: rgba(255, 255, 255, 0.09);
        --pu-border: rgba(255, 255, 255, 0.11);
        --pu-text: #f3f4f6;
        --pu-text-dim: #9ca3af;
        --pu-text-mute: #6b7280;
        --pu-accent: #3b82f6;
        --pu-accent-hover: #2563eb;
        --pu-green: #22c55e;
        --pu-amber: #f59e0b;
        --pu-red: #ef4444;
        --pu-shadow: 0 18px 44px rgba(0, 0, 0, 0.48), 0 2px 8px rgba(0, 0, 0, 0.28);
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
        color: var(--pu-text);
      }
      :host([data-theme="light"]) {
        --pu-bg: rgba(250, 251, 253, 0.96);
        --pu-bg-soft: rgba(15, 23, 42, 0.045);
        --pu-bg-hover: rgba(15, 23, 42, 0.08);
        --pu-border: rgba(15, 23, 42, 0.12);
        --pu-text: #0f172a;
        --pu-text-dim: #475569;
        --pu-text-mute: #64748b;
        --pu-accent: #2563eb;
        --pu-accent-hover: #1d4ed8;
        --pu-green: #16a34a;
        --pu-amber: #d97706;
        --pu-red: #dc2626;
        --pu-shadow: 0 16px 40px rgba(15, 23, 42, 0.14), 0 2px 8px rgba(15, 23, 42, 0.08);
      }
      * { box-sizing: border-box; }

      .fab {
        position: fixed;
        width: 34px;
        height: 34px;
        border-radius: 10px;
        border: 1px solid var(--pu-border);
        background: var(--pu-bg);
        color: var(--pu-text-dim);
        backdrop-filter: blur(18px);
        -webkit-backdrop-filter: blur(18px);
        box-shadow: 0 6px 18px rgba(0, 0, 0, 0.24);
        display: flex;
        align-items: center;
        justify-content: center;
        cursor: pointer;
        pointer-events: auto;
        user-select: none;
        touch-action: none;
        transition: color 0.16s ease, border-color 0.16s ease, transform 0.16s ease, background 0.16s ease;
      }
      .fab:hover {
        color: var(--pu-text);
        border-color: rgba(59, 130, 246, 0.45);
        background: var(--pu-bg);
      }
      .fab.dragging {
        transition: none;
        cursor: grabbing;
        transform: scale(1.06);
      }
      .fab.has-updates {
        color: var(--pu-accent);
        border-color: rgba(59, 130, 246, 0.5);
      }
      .fab svg {
        width: 16px;
        height: 16px;
        flex-shrink: 0;
      }
      .fab.spinning svg {
        animation: pu-spin 0.9s linear infinite;
      }
      .badge {
        position: absolute;
        top: -5px;
        right: -5px;
        min-width: 16px;
        height: 16px;
        padding: 0 4px;
        border-radius: 999px;
        background: var(--pu-accent);
        color: #fff;
        font-size: 10px;
        font-weight: 700;
        line-height: 16px;
        text-align: center;
        box-shadow: 0 2px 6px rgba(59, 130, 246, 0.45);
        border: 1.5px solid var(--pu-bg);
      }
      @keyframes pu-spin {
        from { transform: rotate(0deg); }
        to { transform: rotate(360deg); }
      }
      @keyframes pu-slide-in {
        from { opacity: 0; transform: translateY(10px) scale(0.98); }
        to { opacity: 1; transform: translateY(0) scale(1); }
      }

      .toast, .panel {
        position: fixed;
        right: 18px;
        bottom: 62px;
        width: 332px;
        max-width: calc(100vw - 24px);
        background: var(--pu-bg);
        border: 1px solid var(--pu-border);
        border-radius: 14px;
        box-shadow: var(--pu-shadow);
        backdrop-filter: blur(22px);
        -webkit-backdrop-filter: blur(22px);
        pointer-events: auto;
        animation: pu-slide-in 0.2s cubic-bezier(0.22, 1, 0.36, 1);
        overflow: hidden;
      }
      .toast {
        padding: 12px 14px;
      }
      .panel {
        display: flex;
        flex-direction: column;
        max-height: min(520px, calc(100vh - 96px));
      }

      .hdr {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        padding: 12px 14px 10px;
        border-bottom: 1px solid var(--pu-border);
      }
      .hdr-left {
        display: flex;
        flex-direction: column;
        gap: 2px;
        min-width: 0;
      }
      .title {
        font-size: 13px;
        font-weight: 600;
        color: var(--pu-text);
        display: flex;
        align-items: center;
        gap: 6px;
      }
      .dot {
        width: 7px;
        height: 7px;
        border-radius: 999px;
        background: var(--pu-accent);
        flex-shrink: 0;
      }
      .dot.ok { background: var(--pu-green); }
      .sub {
        font-size: 11px;
        color: var(--pu-text-mute);
      }
      .icon-btn {
        width: 26px;
        height: 26px;
        border-radius: 7px;
        border: none;
        background: transparent;
        color: var(--pu-text-dim);
        cursor: pointer;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        font-size: 15px;
        line-height: 1;
        transition: background 0.14s ease, color 0.14s ease;
      }
      .icon-btn:hover {
        background: var(--pu-bg-hover);
        color: var(--pu-text);
      }

      .toolbar {
        display: flex;
        align-items: center;
        gap: 6px;
        padding: 8px 14px;
        border-bottom: 1px solid var(--pu-border);
      }
      .btn {
        border: 1px solid var(--pu-border);
        background: var(--pu-bg-soft);
        color: var(--pu-text);
        border-radius: 8px;
        padding: 5px 10px;
        font-size: 11.5px;
        font-weight: 500;
        cursor: pointer;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        gap: 5px;
        white-space: nowrap;
        transition: background 0.14s ease, border-color 0.14s ease, opacity 0.14s ease;
      }
      .btn:hover:not(:disabled) {
        background: var(--pu-bg-hover);
      }
      .btn:disabled {
        opacity: 0.55;
        cursor: default;
      }
      .btn.primary {
        background: var(--pu-accent);
        border-color: transparent;
        color: #fff;
      }
      .btn.primary:hover:not(:disabled) {
        background: var(--pu-accent-hover);
      }
      .btn.sm {
        padding: 3px 8px;
        font-size: 11px;
        border-radius: 7px;
      }

      .notice {
        margin: 8px 14px 0;
        padding: 7px 10px;
        border-radius: 8px;
        font-size: 11.5px;
        line-height: 1.4;
        background: rgba(59, 130, 246, 0.12);
        color: var(--pu-text);
        border: 1px solid rgba(59, 130, 246, 0.25);
      }
      .notice.ok {
        background: rgba(34, 197, 94, 0.12);
        border-color: rgba(34, 197, 94, 0.28);
      }
      .notice.err {
        background: rgba(239, 68, 68, 0.12);
        border-color: rgba(239, 68, 68, 0.28);
      }

      .list {
        overflow-y: auto;
        padding: 10px 14px;
        display: flex;
        flex-direction: column;
        gap: 8px;
      }
      .item {
        padding: 9px 10px;
        border-radius: 10px;
        background: var(--pu-bg-soft);
        border: 1px solid var(--pu-border);
        display: flex;
        flex-direction: column;
        gap: 6px;
      }
      .item-top {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
      }
      .item-name {
        font-size: 12.5px;
        font-weight: 600;
        color: var(--pu-text);
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .item-meta {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        font-size: 11px;
        color: var(--pu-text-dim);
      }
      .mono {
        font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
        font-size: 10.5px;
      }
      .tag {
        font-size: 10px;
        font-weight: 600;
        padding: 1.5px 6px;
        border-radius: 999px;
        white-space: nowrap;
        background: var(--pu-bg-hover);
        color: var(--pu-text-dim);
      }
      .tag.up {
        background: rgba(59, 130, 246, 0.18);
        color: #60a5fa;
      }
      :host([data-theme="light"]) .tag.up { color: #1d4ed8; }
      .tag.ok {
        background: rgba(34, 197, 94, 0.15);
        color: var(--pu-green);
      }
      .tag.err {
        background: rgba(239, 68, 68, 0.15);
        color: var(--pu-red);
      }
      .tag.warn {
        background: rgba(245, 158, 11, 0.16);
        color: var(--pu-amber);
      }
      .item-msg {
        font-size: 11px;
        color: var(--pu-text-dim);
        line-height: 1.35;
        word-break: break-word;
      }
      .item-msg.err { color: var(--pu-red); }
      .item-actions {
        display: flex;
        align-items: center;
        gap: 6px;
      }

      .toast-hdr {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        margin-bottom: 8px;
      }
      .toast-rows {
        display: flex;
        flex-direction: column;
        gap: 5px;
        margin-bottom: 10px;
      }
      .toast-row {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        font-size: 12px;
        padding: 5px 8px;
        border-radius: 8px;
        background: var(--pu-bg-soft);
      }
      .toast-actions {
        display: flex;
        align-items: center;
        justify-content: flex-end;
        gap: 6px;
      }

      .section-toggle {
        border: none;
        background: transparent;
        color: var(--pu-text-mute);
        font-size: 11px;
        padding: 4px 2px;
        cursor: pointer;
        text-align: left;
        display: flex;
        align-items: center;
        gap: 4px;
      }
      .section-toggle:hover { color: var(--pu-text-dim); }
      .muted-list {
        display: flex;
        flex-direction: column;
        gap: 4px;
        padding-left: 6px;
      }
      .muted-row {
        font-size: 11px;
        color: var(--pu-text-mute);
        display: flex;
        justify-content: space-between;
        gap: 8px;
      }

      .ftr {
        padding: 9px 14px;
        border-top: 1px solid var(--pu-border);
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        font-size: 11px;
        color: var(--pu-text-dim);
      }
      .toggle-label {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        cursor: pointer;
        user-select: none;
      }
      .toggle-label input {
        margin: 0;
        accent-color: var(--pu-accent);
      }
      .empty {
        text-align: center;
        color: var(--pu-text-mute);
        font-size: 12px;
        padding: 18px 8px;
      }
      .link-btn {
        border: none;
        background: transparent;
        color: var(--pu-text-mute);
        font-size: 11px;
        cursor: pointer;
        padding: 2px 4px;
      }
      .link-btn:hover { color: var(--pu-text); }
    `;
    shadow.appendChild(style);

    const root = document.createElement('div');
    shadow.appendChild(root);

    const fab = document.createElement('button');
    fab.className = 'fab';
    fab.type = 'button';
    fab.setAttribute('aria-label', '检查插件更新');
    root.appendChild(fab);

    const popupLayer = document.createElement('div');
    root.appendChild(popupLayer);

    let btnPos = loadPos() ? clampPos(loadPos().x, loadPos().y) : defaultBtnPos();
    let dragState = null;
    let movedDuringDrag = false;

    function applyBtnPos() {
      btnPos = clampPos(btnPos.x, btnPos.y);
      fab.style.left = `${btnPos.x}px`;
      fab.style.top = `${btnPos.y}px`;
      positionPopup();
    }

    function positionPopup() {
      const el = popupLayer.firstElementChild;
      if (!el) return;
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const isToast = el.classList.contains('toast');
      if (isToast) {
        // Always anchor toast at bottom-right per user request
        const nearBottomRight = btnPos.x > vw - 140 && btnPos.y > vh - 120;
        el.style.left = 'auto';
        el.style.top = 'auto';
        el.style.right = '18px';
        el.style.bottom = nearBottomRight ? '62px' : '18px';
        return;
      }
      // Position popover relative to button quadrant
      const openLeft = btnPos.x + 17 > vw / 2;
      const openUp = btnPos.y + 17 > vh / 2;
      if (openLeft) {
        el.style.left = 'auto';
        el.style.right = `${Math.max(12, vw - btnPos.x - 34)}px`;
      } else {
        el.style.right = 'auto';
        el.style.left = `${Math.max(12, btnPos.x)}px`;
      }
      if (openUp) {
        el.style.top = 'auto';
        el.style.bottom = `${Math.max(12, vh - btnPos.y + 10)}px`;
      } else {
        el.style.bottom = 'auto';
        el.style.top = `${Math.max(12, btnPos.y + 44)}px`;
      }
    }

    function syncTheme() {
      host.setAttribute('data-theme', detectIsDark() ? 'dark' : 'light');
    }

    function strategyLabel(s) {
      if (s === 'install-script') return '安装脚本';
      if (s === 'local-git-repo') return '本地 Git';
      if (s === 'direct-git') return 'Git 仓库';
      if (s === 'github-release') return 'GitHub Release';
      return '本地';
    }

    function render() {
      syncTheme();
      const outdated = (state.plugins || []).filter((p) => p.updateAvailable);
      const updatable = outdated.filter((p) => p.canUpdate);
      const busy = Boolean(state.checking || state.updatingId || state.updatingAll);

      fab.classList.toggle('spinning', busy);
      fab.classList.toggle('has-updates', outdated.length > 0);
      fab.title = busy
        ? state.checking
          ? '正在检查插件更新…'
          : '正在更新插件…'
        : outdated.length > 0
        ? `发现 ${outdated.length} 个插件可更新（点击查看）`
        : '检查插件更新（可拖拽位置）';
      fab.innerHTML = `
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M21 12a9 9 0 0 0-9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/>
          <path d="M3 3v5h5"/>
          <path d="M3 12a9 9 0 0 0 9 9 9.75 9.75 0 0 0 6.74-2.74L21 16"/>
          <path d="M16 16h5v5"/>
        </svg>
        ${outdated.length > 0 ? `<span class="badge">${outdated.length}</span>` : ''}
      `;

      if (panelOpen) {
        const noticeHtml = state.notice
          ? `<div class="notice ${esc(state.noticeTone)}">${esc(state.notice)}</div>`
          : '';
        const listHtml =
          (state.plugins || []).length === 0
            ? `<div class="empty">未发现支持检查更新的自装插件</div>`
            : state.plugins
                .map((p) => {
                  const isUpdating = state.updatingId === p.id || (state.updatingAll && p.updateAvailable && p.canUpdate);
                  let badgeHtml = `<span class="tag ok">最新</span>`;
                  if (isUpdating) badgeHtml = `<span class="tag warn">更新中…</span>`;
                  else if (p.updateAvailable) badgeHtml = `<span class="tag up">有新版本</span>`;
                  else if (p.status === 'error') badgeHtml = `<span class="tag err">失败</span>`;
                  else if (p.status === 'just-updated') badgeHtml = `<span class="tag ok">已更新</span>`;
                  else if (!p.enabled) badgeHtml = `<span class="tag">已禁用</span>`;

                  const verLine = p.updateAvailable
                    ? `<span class="mono">${esc(fmtVer(p.currentVersion))} → ${esc(fmtVer(p.latestVersion))}</span>`
                    : `<span class="mono">${esc(fmtVer(p.currentVersion))}</span>`;

                  const actions = [];
                  if (p.updateAvailable && p.canUpdate) {
                    actions.push(
                      `<button class="btn primary sm" data-act="update" data-id="${esc(p.id)}" ${busy ? 'disabled' : ''}>${isUpdating ? '更新中…' : '更新'}</button>`
                    );
                  }
                  if (p.releaseUrl) {
                    actions.push(
                      `<button class="btn sm" data-act="open" data-url="${esc(p.releaseUrl)}">查看</button>`
                    );
                  }

                  const msgCls = p.status === 'error' ? 'item-msg err' : 'item-msg';
                  const showMsg = p.message && p.message !== '已是最新';

                  return `
                    <div class="item">
                      <div class="item-top">
                        <span class="item-name" title="${esc(p.id)}">${esc(p.displayName)}</span>
                        ${badgeHtml}
                      </div>
                      <div class="item-meta">
                        <span>${verLine} · ${esc(strategyLabel(p.strategy))}</span>
                        <span class="item-actions">${actions.join('')}</span>
                      </div>
                      ${showMsg ? `<div class="${msgCls}">${esc(p.message)}</div>` : ''}
                    </div>
                  `;
                })
                .join('');

        const otherCount = (state.officialPlugins || []).length + (state.localOnlyPlugins || []).length;
        const otherHtml =
          otherCount > 0
            ? `
              <button class="section-toggle" data-act="toggle-official" type="button">
                ${officialExpanded ? '▾' : '▸'} 已跳过 ${state.officialPlugins.length} 个官方插件 / ${state.localOnlyPlugins.length} 个本地无源插件
              </button>
              ${
                officialExpanded
                  ? `<div class="muted-list">
                      ${state.officialPlugins
                        .map(
                          (o) =>
                            `<div class="muted-row"><span>${esc(o.displayName)}</span><span class="mono">${esc(fmtVer(o.version))} · 官方</span></div>`
                        )
                        .join('')}
                      ${state.localOnlyPlugins
                        .map(
                          (l) =>
                            `<div class="muted-row"><span>${esc(l.displayName)}</span><span class="mono">无远程源</span></div>`
                        )
                        .join('')}
                    </div>`
                  : ''
              }
            `
            : '';

        popupLayer.innerHTML = `
          <div class="panel" role="dialog" aria-label="插件更新中心">
            <div class="hdr">
              <div class="hdr-left">
                <div class="title">
                  <span class="dot ${outdated.length === 0 ? 'ok' : ''}"></span>
                  插件更新中心
                </div>
                <div class="sub">上次检查：${esc(fmtTime(state.lastCheckAt))}</div>
              </div>
              <button class="icon-btn" data-act="close-panel" type="button" title="关闭">×</button>
            </div>
            <div class="toolbar">
              <button class="btn" data-act="check" type="button" ${busy ? 'disabled' : ''}>
                ${state.checking ? '检查中…' : '立即检查'}
              </button>
              ${
                updatable.length > 0
                  ? `<button class="btn primary" data-act="update-all" type="button" ${busy ? 'disabled' : ''}>
                      ${state.updatingAll ? '正在更新…' : `全部更新 (${updatable.length})`}
                    </button>`
                  : ''
              }
            </div>
            ${noticeHtml}
            <div class="list">
              ${listHtml}
              ${otherHtml}
            </div>
            <div class="ftr">
              <label class="toggle-label">
                <input type="checkbox" data-act="toggle-auto" ${state.autoCheckOnStartup ? 'checked' : ''} />
                <span>启动时自动检查</span>
              </label>
              <button class="link-btn" data-act="reset-pos" type="button" title="重置按钮位置">重置位置</button>
            </div>
          </div>
        `;
        positionPopup();
      } else if (state.toastVisible && !state.toastDismissed && (outdated.length > 0 || (state.notice && state.noticeTone === 'ok'))) {
        const isDoneToast = outdated.length === 0 && state.notice && state.noticeTone === 'ok';
        popupLayer.innerHTML = isDoneToast
          ? `
            <div class="toast" role="status" aria-live="polite">
              <div class="toast-hdr" style="margin-bottom:6px">
                <div class="title">
                  <span class="dot ok"></span>
                  插件更新完成
                </div>
                <button class="icon-btn" data-act="dismiss-toast" type="button" title="关闭">×</button>
              </div>
              <div class="notice ok" style="margin:0">${esc(state.notice)}</div>
            </div>
          `
          : `
            <div class="toast" role="status" aria-live="polite">
              <div class="toast-hdr">
                <div class="title">
                  <span class="dot"></span>
                  发现 ${outdated.length} 个插件新版本
                </div>
                <button class="icon-btn" data-act="dismiss-toast" type="button" title="稍后提醒">×</button>
              </div>
              <div class="toast-rows">
                ${outdated
                  .map(
                    (p) => `
                      <div class="toast-row">
                        <span>${esc(p.displayName)}</span>
                        <span class="mono">${esc(fmtVer(p.currentVersion))} → ${esc(fmtVer(p.latestVersion))}</span>
                      </div>
                    `
                  )
                  .join('')}
              </div>
              ${state.notice ? `<div class="notice ${esc(state.noticeTone)}" style="margin:0 0 8px">${esc(state.notice)}</div>` : ''}
              <div class="toast-actions">
                <button class="btn sm" data-act="open-panel" type="button">查看详情</button>
                ${
                  updatable.length > 0
                    ? `<button class="btn primary sm" data-act="update-all" type="button" ${busy ? 'disabled' : ''}>
                        ${state.updatingAll || state.updatingId ? '更新中…' : '立即更新'}
                      </button>`
                    : ''
                }
              </div>
            </div>
          `;
        positionPopup();
      } else {
        popupLayer.innerHTML = '';
      }
    }

    // Event delegation inside popupLayer
    popupLayer.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-act]');
      if (!btn) return;
      const act = btn.getAttribute('data-act');
      if (act === 'close-panel') {
        panelOpen = false;
        render();
      } else if (act === 'open-panel') {
        panelOpen = true;
        render();
      } else if (act === 'dismiss-toast') {
        sendRpc('dismissToast');
        state.toastVisible = false;
        state.toastDismissed = true;
        render();
      } else if (act === 'check') {
        sendRpc('checkUpdates', { manual: true });
      } else if (act === 'update') {
        const id = btn.getAttribute('data-id');
        if (id) sendRpc('updatePlugin', { id });
      } else if (act === 'update-all') {
        sendRpc('updateAll');
      } else if (act === 'open') {
        const url = btn.getAttribute('data-url');
        if (url) sendRpc('openUrl', { url });
      } else if (act === 'toggle-official') {
        officialExpanded = !officialExpanded;
        render();
      } else if (act === 'reset-pos') {
        savePos(null);
        btnPos = defaultBtnPos();
        applyBtnPos();
      }
    });

    popupLayer.addEventListener('change', (e) => {
      const input = e.target.closest('[data-act="toggle-auto"]');
      if (!input) return;
      sendRpc('setAutoCheck', { enabled: Boolean(input.checked) });
    });

    // Drag & click handling for floating button
    fab.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      dragState = {
        startX: e.clientX,
        startY: e.clientY,
        origX: btnPos.x,
        origY: btnPos.y,
        pointerId: e.pointerId,
      };
      movedDuringDrag = false;
      try {
        fab.setPointerCapture(e.pointerId);
      } catch {}
    });

    fab.addEventListener('pointermove', (e) => {
      if (!dragState || e.pointerId !== dragState.pointerId) return;
      const dx = e.clientX - dragState.startX;
      const dy = e.clientY - dragState.startY;
      if (!movedDuringDrag && Math.hypot(dx, dy) > 5) {
        movedDuringDrag = true;
        fab.classList.add('dragging');
      }
      if (movedDuringDrag) {
        btnPos = clampPos(dragState.origX + dx, dragState.origY + dy);
        applyBtnPos();
      }
    });

    function endDrag(e) {
      if (!dragState || (e && e.pointerId !== dragState.pointerId)) return;
      const wasDrag = movedDuringDrag;
      try {
        fab.releasePointerCapture(dragState.pointerId);
      } catch {}
      dragState = null;
      fab.classList.remove('dragging');
      if (wasDrag) {
        savePos(btnPos);
      } else {
        panelOpen = !panelOpen;
        render();
        if (panelOpen && !state.lastCheckAt && !state.checking) {
          sendRpc('checkUpdates', { manual: false });
        }
      }
    }

    fab.addEventListener('pointerup', endDrag);
    fab.addEventListener('pointercancel', endDrag);

    const onResize = () => {
      if (!loadPos()) btnPos = defaultBtnPos();
      applyBtnPos();
    };
    window.addEventListener('resize', onResize);

    const themeObs = new MutationObserver(() => syncTheme());
    themeObs.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['class', 'data-theme', 'style'],
    });
    themeObs.observe(document.body, {
      attributes: true,
      attributeFilter: ['class', 'data-theme', 'style'],
    });

    document.body.appendChild(host);
    applyBtnPos();
    render();

    window.__agyPluginUpdaterUI = {
      setState(nextState) {
        if (!nextState || typeof nextState !== 'object') return;
        state = { ...state, ...nextState };
        if (noticeTimer) {
          clearTimeout(noticeTimer);
          noticeTimer = null;
        }
        render();
      },
      destroy() {
        if (noticeTimer) clearTimeout(noticeTimer);
        themeObs.disconnect();
        window.removeEventListener('resize', onResize);
        host.remove();
        delete window.__agyPluginUpdaterUI;
      },
    };

    sendRpc('getState');
  }

  if (document.body) {
    mount();
  } else {
    document.addEventListener('DOMContentLoaded', mount, { once: true });
  }
})();
