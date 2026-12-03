// ============================================================================
// Sonora Player — Recursos Avançados, Atalhos, Paleta, Fila DnD, Retrospectiva,
// Modo Tela Cheia Imersivo, Toasts Undo, Letra ao Vivo, Pin/Densidade & Offline
// Dono: @features
// ============================================================================

(() => {
  'use strict';

  const STORAGE_KEYS = {
    PLAY_STATS: 'sonora_play_stats_v1',
    PINNED_ITEMS: 'sonora_pinned_library',
    SIDEBAR_DENSITY: 'sonora_sidebar_density',
    SIDEBAR_RAIL: 'sonora_sidebar_rail'
  };

  const MAX_PINNED_ITEMS = 4;
  const MAX_PLAY_EVENTS = 500;

  const ICONS = {
    grip: '<svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><circle cx="9" cy="6" r="1.6"/><circle cx="15" cy="6" r="1.6"/><circle cx="9" cy="12" r="1.6"/><circle cx="15" cy="12" r="1.6"/><circle cx="9" cy="18" r="1.6"/><circle cx="15" cy="18" r="1.6"/></svg>',
    close: '<svg width="15" height="15" viewBox="0 0 24 24" fill="currentColor"><path d="M19 6.41L17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12z"/></svg>',
    trash: '<svg width="15" height="15" viewBox="0 0 24 24" fill="currentColor"><path d="M6 19c0 1.1.9 2 2 2h8c1.1 0 2-.9 2-2V7H6v12zM19 4h-3.5l-1-1h-5l-1 1H5v2h14V4z"/></svg>',
    heart: '<svg class="ico ico-sm" viewBox="0 0 24 24" fill="currentColor"><path d="M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z"/></svg>',
    lock: '<svg class="ico ico-sm" viewBox="0 0 24 24" fill="currentColor"><path d="M18 8h-1V6c0-2.76-2.24-5-5-5S7 3.24 7 6v2H6c-1.1 0-2 .9-2 2v10c0 1.1.9 2 2 2h12c1.1 0 2-.9 2-2V10c0-1.1-.9-2-2-2zm-6 9c-1.1 0-2-.9-2-2s.9-2 2-2 2 .9 2 2-.9 2-2 2zm3.1-9H8.9V6c0-1.71 1.39-3.1 3.1-3.1s3.1 1.39 3.1 3.1v2z"/></svg>',
    music: '<svg class="ico ico-sm" viewBox="0 0 24 24" fill="currentColor"><path d="M12 3v10.55c-.59-.34-1.27-.55-2-.55-2.21 0-4 1.79-4 4s1.79 4 4 4 4-1.79 4-4V7h4V3h-6z"/></svg>',
    pin: '<svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor"><path d="M16 12V4h1V2H7v2h1v8l-2 2v2h5.2v6h1.6v-6H18v-2l-2-2z"/></svg>',
    expand: '<svg width="15" height="15" viewBox="0 0 24 24" fill="currentColor"><path d="M7 14H5v5h5v-2H7v-3zm-2-4h2V7h3V5H5v5zm12 7h-3v2h5v-5h-2v3zM14 5v2h3v3h2V5h-5z"/></svg>'
  };

  const featuresState = {
    initialized: false,
    commandPaletteOpen: false,
    commandSelectedIdx: 0,
    commandItems: [],
    commandSearchSeq: 0,
    commandDebounceTimer: null,
    shortcutsOpen: false,
    fullscreenOpen: false,
    retrospectiveTimeframe: 'all',
    offlineMode: !navigator.onLine,
    offlineFilterActive: false,
    offlineTracks: [],
    dragSourceOffset: null,
    dragOverOffset: null,
    dragPosition: 'after',
    lastTrackedPlayId: null,
    lastTrackedPlayTs: 0,
    playtimeTickTimer: null,
    pinnedIds: [],
    sidebarDensity: 'default',
    sidebarRail: 'expanded' // 'expanded' | 'compact' | 'hidden'
  };

  // --------------------------------------------------------------------------
  // 1. UTILITÁRIOS SEGUROS E ESTADO COMPARTILHADO
  // --------------------------------------------------------------------------
  function getAppState() {
    if (typeof window.state !== 'undefined' && window.state) return window.state;
    if (typeof state !== 'undefined' && state) {
      window.state = state;
      return state;
    }
    return null;
  }

  function esc(str) {
    if (typeof window.escapeHtml === 'function') return window.escapeHtml(str);
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function safeCover(url, title, artist) {
    if (typeof window.sanitizeCoverUrl === 'function') {
      return window.sanitizeCoverUrl(url, title, artist);
    }
    if (url && /^https?:\/\//i.test(url)) return url;
    return '';
  }

  function fmtTime(sec) {
    if (typeof window.formatTime === 'function') return window.formatTime(sec);
    const s = Math.max(0, Math.floor(Number(sec) || 0));
    const m = Math.floor(s / 60);
    const rem = s % 60;
    return `${m}:${rem < 10 ? '0' : ''}${rem}`;
  }

  function readJsonStorage(key, fallback) {
    try {
      const raw = localStorage.getItem(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch (_) {
      return fallback;
    }
  }

  function writeJsonStorage(key, value) {
    try {
      localStorage.setItem(key, JSON.stringify(value));
    } catch (_) {}
  }

  function getPlayer() {
    if (typeof UnifiedPlayer !== 'undefined') return UnifiedPlayer;
    if (typeof window.UnifiedPlayer !== 'undefined') return window.UnifiedPlayer;
    return null;
  }

  function makeKeyboardActivatable(el, label) {
    if (!el) return;
    if (!el.hasAttribute('tabindex')) el.setAttribute('tabindex', '0');
    if (!el.hasAttribute('role')) el.setAttribute('role', 'button');
    if (label && !el.hasAttribute('aria-label')) el.setAttribute('aria-label', label);
    if (el.dataset.kbdActBound === '1') return;
    el.dataset.kbdActBound = '1';
    el.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      const interactiveChild = e.target.closest('button, a, input, select, textarea, [role="button"]');
      if (interactiveChild && interactiveChild !== el) return;
      e.preventDefault();
      e.stopPropagation();
      el.click();
    });
  }

  // --------------------------------------------------------------------------
  // 2. ESTILOS COMPLEMENTARES (HERDA TOKENS DE @design EM css/app.css)
  // --------------------------------------------------------------------------
  function injectBaseStyles() {
    if (document.getElementById('sonoraFeaturesBaseStyles')) return;
    const style = document.createElement('style');
    style.id = 'sonoraFeaturesBaseStyles';
    style.textContent = `
      .toast { justify-content: space-between; gap: 12px; max-width: 440px; }
      .toast.toast-error { border-left-color: var(--sonora-danger, #e05a5a); }
      .toast.toast-info { border-left-color: var(--sonora-verified, #4b9ce2); }
      .toast-body { display: flex; align-items: center; gap: 10px; min-width: 0; }
      .toast-undo-btn {
        background: var(--sonora-accent-soft, rgba(229,154,60,0.14));
        color: var(--sonora-accent, #e59a3c);
        border: 1px solid var(--sonora-accent-border, rgba(229,154,60,0.34));
        border-radius: 999px;
        padding: 4px 12px;
        font-size: 12px;
        font-weight: 700;
        cursor: pointer;
        flex-shrink: 0;
        transition: background 0.15s, transform 0.15s;
      }
      .toast-undo-btn:hover { background: var(--sonora-accent, #e59a3c); color: var(--sonora-accent-ink, #120d05); }

      .btn-act-remove { color: var(--sonora-text-muted, #6e7482); }
      .btn-act-remove:hover { color: var(--sonora-danger, #e05a5a) !important; }

      .cmd-group-label {
        font-size: 11px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.06em;
        color: var(--sonora-text-muted, #6e7482); padding: 8px 10px 4px;
      }
      .cmd-item-main { display: flex; align-items: center; gap: 10px; min-width: 0; }
      .cmd-item-thumb { width: 32px; height: 32px; border-radius: 6px; object-fit: cover; flex-shrink: 0; background: var(--sonora-bg-elevated, #14161c); }
      .cmd-item-icon {
        width: 30px; height: 30px; border-radius: 6px; background: rgba(255,255,255,0.06);
        display: inline-flex; align-items: center; justify-content: center; flex-shrink: 0;
        color: var(--sonora-accent, #e59a3c); font-size: 12px; font-weight: 700;
      }
      .cmd-item-text { display: flex; flex-direction: column; min-width: 0; }
      .cmd-item-title { font-size: 13px; font-weight: 600; color: var(--sonora-text, #f4f5f7); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
      .cmd-item-sub { font-size: 11px; color: var(--sonora-text-secondary, #a6acb8); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
      .cmd-palette-footer {
        display: flex; justify-content: space-between; align-items: center; gap: 12px;
        padding: 8px 14px; font-size: 11px; color: var(--sonora-text-muted, #6e7482);
        border-top: 1px solid var(--sonora-border, rgba(255,255,255,0.07));
        background: var(--sonora-bg-inset, #101217);
      }

      .shortcuts-sections { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 14px; margin-top: 14px; }
      .shortcut-group { background: var(--sonora-bg-inset, #101217); border: 1px solid var(--sonora-border, rgba(255,255,255,0.07)); border-radius: 10px; padding: 12px 14px; }
      .shortcut-group h4 { font-size: 11px; text-transform: uppercase; letter-spacing: 0.06em; color: var(--sonora-accent, #e59a3c); margin-bottom: 8px; }

      .fs-np-scrim { position: absolute; inset: 0; z-index: 1; background: radial-gradient(circle at 25% 35%, rgba(13,14,18,0.32), rgba(13,14,18,0.88)); pointer-events: none; }
      .fs-np-stage { display: flex; flex-direction: column; align-items: center; text-align: center; gap: 14px; }
      .fs-np-title { font-family: var(--font-display); font-size: 24px; font-weight: 800; color: var(--sonora-text, #f4f5f7); line-height: 1.2; }
      .fs-np-artist { font-size: 15px; color: var(--sonora-text-secondary, #a6acb8); cursor: pointer; }
      .fs-np-artist:hover { color: var(--sonora-accent, #e59a3c); text-decoration: underline; }
      .fs-np-fx-row { display: flex; gap: 8px; flex-wrap: wrap; justify-content: center; }
      .fs-np-progress-row { display: flex; align-items: center; gap: 12px; max-width: 780px; width: 100%; }
      .fs-np-actions-row { display: flex; align-items: center; justify-content: space-between; max-width: 960px; width: 100%; gap: 12px; }

      .retro-header-bar { display: flex; justify-content: space-between; align-items: flex-end; gap: 16px; flex-wrap: wrap; margin-bottom: 20px; }
      .retro-panels-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(300px, 1fr)); gap: 16px; }
      .retro-panel {
        background: var(--sonora-bg-surface, #1a1d24);
        border: 1px solid var(--sonora-border, rgba(255,255,255,0.07));
        border-radius: var(--sonora-radius-md, 10px);
        padding: 18px; display: flex; flex-direction: column; gap: 10px;
      }
      .retro-panel-title { font-size: 15px; font-weight: 800; color: var(--sonora-text, #f4f5f7); }
      .retro-rank-item { display: flex; align-items: center; gap: 12px; padding: 8px; border-radius: 8px; cursor: pointer; transition: background 0.14s; }
      .retro-rank-item:hover { background: var(--sonora-bg-surface-hover, #222630); }
      .retro-rank-num { width: 22px; font-size: 13px; font-weight: 800; color: var(--sonora-text-muted, #6e7482); text-align: center; }
      .retro-rank-thumb { width: 40px; height: 40px; border-radius: 6px; object-fit: cover; flex-shrink: 0; background: var(--sonora-bg-inset, #101217); }
      .retro-rank-info { flex: 1; min-width: 0; }
      .retro-rank-name { font-size: 13px; font-weight: 700; color: var(--sonora-text, #f4f5f7); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
      .retro-rank-meta { font-size: 11px; color: var(--sonora-text-secondary, #a6acb8); }
      .retro-bar-stack { display: flex; flex-direction: column; gap: 4px; margin-top: 8px; }
      .retro-bar-head { display: flex; justify-content: space-between; font-size: 12px; color: var(--sonora-text, #f4f5f7); }

      .sidebar-playlists.density-expanded .pl-sidebar-item { padding: 10px; }
      .sidebar-playlists.density-expanded .pl-sidebar-cover { width: 46px; height: 46px; }
    `;
    document.head.appendChild(style);
  }

  // --------------------------------------------------------------------------
  // 3. GARANTIR MARCAÇÃO / CONTAINERS (COMPATÍVEL COM @core E @design)
  // --------------------------------------------------------------------------
  function ensureDomMounts() {
    if (!document.getElementById('navRetrospective')) {
      const navSection = document.querySelector('.sidebar .nav-section');
      if (navSection) {
        const navEl = document.createElement('div');
        navEl.className = 'nav-item';
        navEl.id = 'navRetrospective';
        navEl.setAttribute('tabindex', '0');
        navEl.setAttribute('role', 'button');
        navEl.setAttribute('onclick', "switchNav('retrospective')");
        navEl.innerHTML = `
          <svg viewBox="0 0 24 24"><path d="M5 9.2h3V19H5V9.2zM10.6 5h2.8v14h-2.8V5zm5.6 8H19v6h-2.8v-6z"/></svg>
          <span class="nav-label">Sua Retrospectiva</span>
        `;
        makeKeyboardActivatable(navEl, 'Sua Retrospectiva');
        const navQueue = document.getElementById('navQueue');
        if (navQueue && navQueue.nextSibling) navSection.insertBefore(navEl, navQueue.nextSibling);
        else navSection.appendChild(navEl);
      }
    }

    if (!document.getElementById('viewRetrospective')) {
      const mainEl = document.querySelector('main.main-content');
      if (mainEl) {
        const sec = document.createElement('section');
        sec.className = 'view-container';
        sec.id = 'viewRetrospective';
        mainEl.appendChild(sec);
      }
    }

    const topRight = document.querySelector('.top-bar-right');
    if (topRight) {
      if (!document.getElementById('offlineStatusBadge')) {
        const offBtn = document.createElement('button');
        offBtn.className = 'offline-pill';
        offBtn.id = 'offlineStatusBadge';
        offBtn.type = 'button';
        offBtn.title = 'Filtrar músicas baixadas para modo offline';
        offBtn.addEventListener('click', toggleOfflineFilter);
        topRight.insertBefore(offBtn, topRight.firstChild);
      }
      if (!document.getElementById('btnCommandPalette')) {
        const cmdBtn = document.createElement('button');
        cmdBtn.className = 'btn btn-secondary';
        cmdBtn.id = 'btnCommandPalette';
        cmdBtn.type = 'button';
        cmdBtn.style.cssText = 'font-size: 11px; padding: 6px 10px;';
        cmdBtn.title = 'Paleta de Comandos (Ctrl+K)';
        cmdBtn.textContent = 'Ctrl+K';
        cmdBtn.addEventListener('click', openCommandPalette);
        topRight.insertBefore(cmdBtn, topRight.firstChild);
      }
      if (!document.getElementById('btnShortcutsHelp')) {
        const helpBtn = document.createElement('button');
        helpBtn.className = 'btn btn-secondary';
        helpBtn.id = 'btnShortcutsHelp';
        helpBtn.type = 'button';
        helpBtn.style.cssText = 'font-size: 12px; padding: 6px 10px; font-weight: 800;';
        helpBtn.title = 'Atalhos de Teclado (?)';
        helpBtn.textContent = '?';
        helpBtn.addEventListener('click', toggleShortcutsOverlay);
        topRight.insertBefore(helpBtn, topRight.firstChild);
      }
    }

    const playerRight = document.querySelector('.player-right');
    if (playerRight && !document.getElementById('btnFullscreenNowPlaying')) {
      const fsBtn = document.createElement('button');
      fsBtn.className = 'control-btn';
      fsBtn.id = 'btnFullscreenNowPlaying';
      fsBtn.type = 'button';
      fsBtn.title = 'Tocando Agora em Tela Cheia (F)';
      fsBtn.innerHTML = ICONS.expand;
      fsBtn.addEventListener('click', toggleFullscreenNowPlaying);
      const volSlider = document.getElementById('volumeSlider');
      if (volSlider) playerRight.insertBefore(fsBtn, volSlider);
      else playerRight.appendChild(fsBtn);
    }

    const libHeader = document.querySelector('.library-header');
    if (libHeader && !document.getElementById('sidebarDensityToggle')) {
      const densBtn = document.createElement('button');
      densBtn.className = 'btn-icon-sm';
      densBtn.id = 'sidebarDensityToggle';
      densBtn.type = 'button';
      densBtn.title = 'Alternar densidade da biblioteca (Padrão / Compacta / Expandida)';
      densBtn.innerHTML = '<svg width="15" height="15" viewBox="0 0 24 24" fill="currentColor"><path d="M3 5h18v2H3V5zm0 6h18v2H3v-2zm0 6h18v2H3v-2z"/></svg>';
      densBtn.addEventListener('click', toggleSidebarDensity);
      libHeader.appendChild(densBtn);
    }

    const npSidebar = document.getElementById('npRightSidebar');
    if (npSidebar) {
      if (!document.getElementById('sidebarLiveLyricsCard')) {
        const card = document.createElement('div');
        card.className = 'np-sidebar-card';
        card.id = 'sidebarLiveLyricsCard';
        card.innerHTML = `
          <div class="np-sidebar-card-title">
            <span>Letra ao vivo</span>
            <button type="button" class="btn-icon-sm" id="sidebarLyricsExpandBtn" title="Abrir em Tela Cheia (F)">${ICONS.expand}</button>
          </div>
          <div id="sidebarLiveLyricsBody" class="live-lyrics-body">
            <div class="live-lyric-line">Toque uma faixa para ver a letra em tempo real.</div>
          </div>
        `;
        const nextQueueCard = document.getElementById('sidebarNextQueueItem')?.closest('.np-sidebar-card');
        if (nextQueueCard) npSidebar.insertBefore(card, nextQueueCard);
        else npSidebar.appendChild(card);
      }
      const liveBody = document.getElementById('sidebarLiveLyricsBody');
      if (liveBody && !liveBody.dataset.bound) {
        liveBody.dataset.bound = '1';
        liveBody.classList.add('live-lyrics-body');
        liveBody.style.cursor = 'pointer';
        liveBody.addEventListener('click', toggleFullscreenNowPlaying);
        makeKeyboardActivatable(liveBody, 'Expandir letra ao vivo em tela cheia');
      }
      const expandBtn = document.getElementById('sidebarLyricsExpandBtn');
      if (expandBtn && !expandBtn.dataset.bound) {
        expandBtn.dataset.bound = '1';
        expandBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          toggleFullscreenNowPlaying();
        });
      }
    }

    if (!document.getElementById('commandPaletteOverlay')) {
      const el = document.createElement('div');
      el.id = 'commandPaletteOverlay';
      el.className = 'modal-overlay';
      document.body.appendChild(el);
    }
    if (!document.getElementById('shortcutsHelpOverlay')) {
      const el = document.createElement('div');
      el.id = 'shortcutsHelpOverlay';
      el.className = 'modal-overlay';
      document.body.appendChild(el);
    }
    if (!document.getElementById('fullscreenNowPlaying')) {
      const el = document.createElement('div');
      el.id = 'fullscreenNowPlaying';
      el.className = 'fs-np-overlay';
      document.body.appendChild(el);
    }
  }

  // --------------------------------------------------------------------------
  // 4. TOASTS COM AÇÃO "DESFAZER" (UNDO)
  // --------------------------------------------------------------------------
  function showEnhancedToast(message, optionsOrType) {
    const container = document.getElementById('toastContainer');
    if (!container) return;

    // Bug #4 (#72): limita a no máximo 3 toasts simultâneos para evitar corte em rajadas
    const existingToasts = Array.from(container.querySelectorAll('.toast'));
    while (existingToasts.length >= 3) {
      const oldest = existingToasts.shift();
      if (oldest) oldest.remove();
    }

    const opts = typeof optionsOrType === 'string'
      ? { type: optionsOrType }
      : (optionsOrType && typeof optionsOrType === 'object' ? optionsOrType : {});

    const type = opts.type || 'success';
    const hasUndo = typeof opts.onAction === 'function';
    const duration = typeof opts.duration === 'number' ? opts.duration : (hasUndo ? 5500 : 3200);

    const toast = document.createElement('div');
    toast.className = `toast ${type === 'error' ? 'toast-error' : type === 'info' ? 'toast-info' : ''}`;
    toast.setAttribute('role', 'status');

    const iconColor = type === 'error'
      ? 'var(--sonora-danger, #e05a5a)'
      : type === 'info'
        ? 'var(--sonora-verified, #4b9ce2)'
        : 'var(--sonora-accent, #e59a3c)';

    const body = document.createElement('div');
    body.className = 'toast-body';
    body.innerHTML = `
      <svg width="16" height="16" viewBox="0 0 24 24" fill="${iconColor}" style="flex-shrink:0;">
        <path d="M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm-2 15l-5-5 1.41-1.41L10 14.17l7.59-7.59L19 8l-9 9z"/>
      </svg>
      <span>${esc(message)}</span>
    `;
    toast.appendChild(body);

    let removeTimer = null;
    const dismiss = () => {
      if (removeTimer) clearTimeout(removeTimer);
      toast.style.opacity = '0';
      toast.style.transition = 'opacity 0.25s';
      setTimeout(() => toast.remove(), 260);
    };

    if (hasUndo) {
      let acted = false;
      const undoBtn = document.createElement('button');
      undoBtn.type = 'button';
      undoBtn.className = 'toast-undo-btn';
      undoBtn.textContent = opts.actionLabel || 'Desfazer';
      undoBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        if (acted) return;
        acted = true;
        try { opts.onAction(); } finally { dismiss(); }
      });
      toast.appendChild(undoBtn);
    }

    toast.addEventListener('mouseenter', () => {
      if (removeTimer) clearTimeout(removeTimer);
    });
    toast.addEventListener('mouseleave', () => {
      removeTimer = setTimeout(dismiss, 2200);
    });

    container.appendChild(toast);
    removeTimer = setTimeout(dismiss, duration);
  }

  // --------------------------------------------------------------------------
  // 5. FILA: DRAG-AND-DROP + REMOVER COM DESFAZER (FILA E PLAYLISTS)
  // --------------------------------------------------------------------------
  function updateSidebarNextQueue() {
    const s = getAppState();
    const el = document.getElementById('sidebarNextQueueItem');
    if (!s || !el) return;
    const baseIndex = Math.max(0, s.currentIndex + 1);
    const nextTrack = s.activeQueue[baseIndex];
    if (!nextTrack) {
      el.textContent = 'Fim da fila atual';
      return;
    }
    el.innerHTML = `
      <div style="display:flex; align-items:center; gap:8px; cursor:pointer;" data-play-next-sidebar="1" tabindex="0" role="button">
        <img src="${safeCover(nextTrack.cover, nextTrack.title, nextTrack.artist)}" alt="" style="width:34px;height:34px;border-radius:4px;object-fit:cover;">
        <div style="min-width:0;">
          <div style="color:var(--sonora-text,#f4f5f7);font-weight:700;font-size:12px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${esc(nextTrack.title)}</div>
          <div style="color:var(--sonora-text-secondary,#a6acb8);font-size:11px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${esc(nextTrack.artist)}</div>
        </div>
      </div>
    `;
    const nextItem = el.querySelector('[data-play-next-sidebar]');
    if (nextItem) {
      nextItem.addEventListener('click', () => {
        window.playTrackFromQueue?.(baseIndex);
      });
      makeKeyboardActivatable(nextItem, `Tocar próxima: ${nextTrack.title}`);
    }
  }

  function clearQueueDragClasses(container) {
    container.querySelectorAll('.track-row').forEach((row) => {
      row.classList.remove('queue-row-dragging', 'queue-drop-before', 'queue-drop-after');
    });
  }

  function reorderQueueItem(fromOffset, targetOffset, position) {
    const s = getAppState();
    if (!s) return;
    const baseIndex = Math.max(0, s.currentIndex + 1);
    const upcomingLen = s.activeQueue.length - baseIndex;
    if (fromOffset < 0 || fromOffset >= upcomingLen) return;
    if (targetOffset < 0 || targetOffset >= upcomingLen) return;

    let insertOffset = position === 'before' ? targetOffset : targetOffset + 1;
    if (fromOffset < insertOffset) insertOffset -= 1;
    if (insertOffset === fromOffset) return;

    const fromReal = baseIndex + fromOffset;
    const toReal = baseIndex + insertOffset;
    const [moved] = s.activeQueue.splice(fromReal, 1);
    s.activeQueue.splice(toReal, 0, moved);

    window.renderQueueContent?.();
    updateSidebarNextQueue();
    showEnhancedToast(`Ordem da fila atualizada: ${moved.title}`, 'info');
  }

  function removeTrackFromQueue(offset) {
    const s = getAppState();
    if (!s) return;
    const baseIndex = Math.max(0, s.currentIndex + 1);
    const realIndex = baseIndex + offset;
    if (realIndex < 0 || realIndex >= s.activeQueue.length) return;

    const [removed] = s.activeQueue.splice(realIndex, 1);
    window.renderQueueContent?.();
    updateSidebarNextQueue();

    showEnhancedToast(`"${removed.title}" removida da fila`, {
      type: 'info',
      actionLabel: 'Desfazer',
      onAction: () => {
        const restoreIdx = Math.min(realIndex, s.activeQueue.length);
        s.activeQueue.splice(restoreIdx, 0, removed);
        window.renderQueueContent?.();
        updateSidebarNextQueue();
        showEnhancedToast(`"${removed.title}" restaurada na fila`);
      }
    });
  }

  function enhanceQueueTable() {
    const s = getAppState();
    const container = document.getElementById('queueContentContainer');
    if (!s || !container || s.queueTab !== 'queue') return;

    const rows = container.querySelectorAll('tbody .track-row');
    if (!rows.length) return;

    const baseIndex = Math.max(0, s.currentIndex + 1);

    rows.forEach((row, offset) => {
      row.setAttribute('draggable', 'true');
      row.dataset.queueOffset = String(offset);
      makeKeyboardActivatable(row);

      if (row.dataset.queueKbdReorder !== '1') {
        row.dataset.queueKbdReorder = '1';
        row.addEventListener('keydown', (e) => {
          if (!e.altKey || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return;
          e.preventDefault();
          e.stopPropagation();
          const curOffset = Number(row.dataset.queueOffset);
          if (e.key === 'ArrowUp' && curOffset > 0) {
            reorderQueueItem(curOffset, curOffset - 1, 'before');
          } else if (e.key === 'ArrowDown' && curOffset < rows.length - 1) {
            reorderQueueItem(curOffset, curOffset + 1, 'after');
          }
        });
      }

      row.onclick = (e) => {
        if (e.target.closest('.track-actions-cell') || e.target.closest('.queue-drag-handle')) return;
        window.playTrackFromQueue?.(baseIndex + offset);
      };

      const idxCell = row.querySelector('.col-idx');
      if (idxCell && !idxCell.querySelector('.queue-drag-handle')) {
        const handle = document.createElement('span');
        handle.className = 'queue-drag-handle';
        handle.title = 'Arraste para reordenar';
        handle.innerHTML = ICONS.grip;
        idxCell.insertBefore(handle, idxCell.firstChild);
      }

      const actionsCell = row.querySelector('.track-actions-cell');
      if (actionsCell && !actionsCell.querySelector('.btn-act-remove')) {
        const rmBtn = document.createElement('button');
        rmBtn.type = 'button';
        rmBtn.className = 'btn-act btn-act-remove';
        rmBtn.title = 'Remover da fila';
        rmBtn.innerHTML = ICONS.close;
        rmBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          removeTrackFromQueue(offset);
        });
        actionsCell.appendChild(rmBtn);
      }

      row.addEventListener('dragstart', (e) => {
        featuresState.dragSourceOffset = offset;
        row.classList.add('queue-row-dragging');
        if (e.dataTransfer) {
          e.dataTransfer.effectAllowed = 'move';
          e.dataTransfer.setData('text/sonora-queue-index', String(offset));
        }
      });

      row.addEventListener('dragover', (e) => {
        if (featuresState.dragSourceOffset === null) return;
        e.preventDefault();
        e.stopPropagation();
        const rect = row.getBoundingClientRect();
        const pos = e.clientY < rect.top + rect.height / 2 ? 'before' : 'after';
        clearQueueDragClasses(container);
        row.classList.add(pos === 'before' ? 'queue-drop-before' : 'queue-drop-after');
        const srcRow = container.querySelector(`.track-row[data-queue-offset="${featuresState.dragSourceOffset}"]`);
        if (srcRow) srcRow.classList.add('queue-row-dragging');
        featuresState.dragOverOffset = offset;
        featuresState.dragPosition = pos;
      });

      row.addEventListener('drop', (e) => {
        if (featuresState.dragSourceOffset === null) return;
        e.preventDefault();
        e.stopPropagation();
        const from = featuresState.dragSourceOffset;
        const to = offset;
        const pos = featuresState.dragPosition;
        featuresState.dragSourceOffset = null;
        clearQueueDragClasses(container);
        reorderQueueItem(from, to, pos);
      });

      row.addEventListener('dragend', () => {
        featuresState.dragSourceOffset = null;
        featuresState.dragOverOffset = null;
        clearQueueDragClasses(container);
      });
    });
  }

  function removeTrackFromPlaylist(plId, trackIdx) {
    const s = getAppState();
    if (!s) return;

    if (plId === 'liked_virtual') {
      if (trackIdx < 0 || trackIdx >= s.likedTracks.length) return;
      const [removed] = s.likedTracks.splice(trackIdx, 1);
      window.saveStorage?.();
      window.openLikedSongsView?.();
      window.renderSidebarPlaylists?.();
      window.updateProfileUI?.();
      showEnhancedToast(`"${removed.title}" removida das Curtidas`, {
        type: 'info',
        actionLabel: 'Desfazer',
        onAction: () => {
          s.likedTracks.splice(Math.min(trackIdx, s.likedTracks.length), 0, removed);
          window.saveStorage?.();
          window.openLikedSongsView?.();
          window.renderSidebarPlaylists?.();
          window.updateProfileUI?.();
          showEnhancedToast(`"${removed.title}" restaurada nas Curtidas`);
        }
      });
      return;
    }

    const pl = s.playlists.find((p) => p.id === plId);
    if (!pl || trackIdx < 0 || trackIdx >= pl.tracks.length) return;
    const [removed] = pl.tracks.splice(trackIdx, 1);
    window.saveStorage?.();
    window.renderSidebarPlaylists?.();
    window.openPlaylistDetail?.(plId);

    showEnhancedToast(`"${removed.title}" removida de "${pl.name}"`, {
      type: 'info',
      actionLabel: 'Desfazer',
      onAction: () => {
        const targetPl = s.playlists.find((p) => p.id === plId);
        if (!targetPl) return;
        targetPl.tracks.splice(Math.min(trackIdx, targetPl.tracks.length), 0, removed);
        window.saveStorage?.();
        window.renderSidebarPlaylists?.();
        window.openPlaylistDetail?.(plId);
        showEnhancedToast(`"${removed.title}" restaurada em "${targetPl.name}"`);
      }
    });
  }

  function enhancePlaylistTable() {
    const s = getAppState();
    const container = document.getElementById('playlistTracksContainer');
    if (!s || !container || !s.currentPlaylistId) return;

    const plId = s.currentPlaylistId;
    // Só exibe remoção em playlists do usuário ou Músicas Curtidas (não em playlists oficiais somente-leitura)
    const isUserOwned = plId === 'liked_virtual' || s.playlists.some((p) => p.id === plId);
    if (!isUserOwned) return;

    const rows = container.querySelectorAll('tbody .track-row');
    rows.forEach((row, idx) => {
      const actionsCell = row.querySelector('.track-actions-cell');
      if (!actionsCell || actionsCell.querySelector('.btn-act-remove')) return;

      const rmBtn = document.createElement('button');
      rmBtn.type = 'button';
      rmBtn.className = 'btn-act btn-act-remove';
      rmBtn.title = plId === 'liked_virtual' ? 'Remover das Músicas Curtidas' : 'Remover desta playlist';
      rmBtn.innerHTML = ICONS.trash;
      rmBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        removeTrackFromPlaylist(plId, idx);
      });
      actionsCell.appendChild(rmBtn);
    });
  }

  // --------------------------------------------------------------------------
  // 6. TELEMETRIA REAL & TELA "SUA RETROSPECTIVA"
  // --------------------------------------------------------------------------
  function getPlayStatsData() {
    const data = readJsonStorage(STORAGE_KEYS.PLAY_STATS, null);
    if (data && typeof data === 'object' && Array.isArray(data.events)) {
      return {
        events: data.events,
        listenedSeconds: Number(data.listenedSeconds) || 0
      };
    }
    return { events: [], listenedSeconds: 0 };
  }

  function savePlayStatsData(data) {
    writeJsonStorage(STORAGE_KEYS.PLAY_STATS, data);
  }

  function inferGenreForTrack(track) {
    if (!track) return 'Variados';
    if (track.genre) return track.genre;
    const artistLower = (track.artist || '').toLowerCase();
    const artistsList = window.VERIFIED_ARTISTS || (typeof VERIFIED_ARTISTS !== 'undefined' ? VERIFIED_ARTISTS : null);
    if (Array.isArray(artistsList)) {
      const found = artistsList.find((a) => a.name && artistLower.includes(a.name.toLowerCase()));
      if (found && found.genre) return found.genre;
    }
    if (track.album && /rock|hybrid|opera|meteora/i.test(track.album)) return 'Rock';
    if (track.album && /after hours|starboy|dawn/i.test(track.album)) return 'Pop / R&B';
    return 'Pop & Streaming';
  }

  function normalizeSourceLabel(track) {
    if (!track) return 'Desconhecida';
    if (track.isOfflineDownload || (track.audioUrl && String(track.audioUrl).startsWith('/downloads/'))) {
      return 'Baixadas Offline';
    }
    const src = String(track.source || '').toLowerCase();
    if (src === 'local') return 'Arquivos do PC';
    if (src === 'youtube') return 'YouTube';
    if (src === 'audius') return 'Audius Independent';
    return 'Streaming HD';
  }

  function recordPlayEvent(track) {
    if (!track || !track.title) return;
    const now = Date.now();
    const key = track.id || `${track.title}::${track.artist}`;
    if (featuresState.lastTrackedPlayId === key && now - featuresState.lastTrackedPlayTs < 4000) {
      return;
    }
    featuresState.lastTrackedPlayId = key;
    featuresState.lastTrackedPlayTs = now;

    const stats = getPlayStatsData();
    stats.events.unshift({
      id: track.id || key,
      title: track.title,
      artist: track.artist || 'Artista desconhecido',
      album: track.album || '',
      cover: track.cover || '',
      rawCover: track.rawCover || '',
      durationSec: Number(track.durationSec) || 210,
      source: track.source || 'audio',
      isOfflineDownload: Boolean(track.isOfflineDownload || (track.audioUrl && String(track.audioUrl).startsWith('/downloads/'))),
      genre: inferGenreForTrack(track),
      ytId: track.ytId || '',
      audioUrl: track.audioUrl || '',
      ts: now
    });
    if (stats.events.length > MAX_PLAY_EVENTS) stats.events.length = MAX_PLAY_EVENTS;
    savePlayStatsData(stats);
  }

  function startPlaytimeTicker() {
    if (featuresState.playtimeTickTimer) return;
    featuresState.playtimeTickTimer = setInterval(() => {
      const s = getAppState();
      if (!s || !s.isPlaying || !s.currentTrack) return;
      const stats = getPlayStatsData();
      stats.listenedSeconds += 5;
      savePlayStatsData(stats);
    }, 5000);
  }

  function computeRetrospectiveStats() {
    const s = getAppState() || { history: [], likedTracks: [], playlists: [] };
    const stats = getPlayStatsData();

    const now = Date.now();
    const cutoff = featuresState.retrospectiveTimeframe === '7d'
      ? now - 7 * 86400000
      : featuresState.retrospectiveTimeframe === '30d'
        ? now - 30 * 86400000
        : 0;

    const events = stats.events.filter((ev) => !cutoff || (ev.ts || 0) >= cutoff);
    const seenKeys = new Set(events.map((e) => `${(e.title || '').toLowerCase()}::${(e.artist || '').toLowerCase()}`));
    const historyBackfill = (s.history || []).filter((t) => {
      const k = `${(t.title || '').toLowerCase()}::${(t.artist || '').toLowerCase()}`;
      return !seenKeys.has(k);
    });

    const combinedPlays = [
      ...events,
      ...historyBackfill.map((t) => ({
        ...t,
        durationSec: Number(t.durationSec) || 210,
        genre: inferGenreForTrack(t)
      }))
    ];

    const artistMap = new Map();
    const trackMap = new Map();
    const sourceMap = new Map();
    const styleMap = new Map();
    let estimatedTotalSec = 0;

    const addSample = (item, weight, isLikeOnly) => {
      const artistName = (item.artist || 'Artista desconhecido').trim();
      const trackKey = `${(item.title || '').toLowerCase()}::${artistName.toLowerCase()}`;
      const dur = Number(item.durationSec) || 210;

      if (!isLikeOnly) estimatedTotalSec += dur;

      if (!artistMap.has(artistName)) {
        artistMap.set(artistName, { name: artistName, plays: 0, likes: 0, seconds: 0, cover: item.cover || '' });
      }
      const aEntry = artistMap.get(artistName);
      if (!isLikeOnly) {
        aEntry.plays += 1;
        aEntry.seconds += dur;
      } else {
        aEntry.likes += 1;
      }
      if (!aEntry.cover && item.cover) aEntry.cover = item.cover;

      if (item.title) {
        if (!trackMap.has(trackKey)) {
          trackMap.set(trackKey, { track: item, plays: 0, liked: false, score: 0 });
        }
        const tEntry = trackMap.get(trackKey);
        if (!isLikeOnly) {
          tEntry.plays += 1;
          tEntry.score += weight;
        } else {
          tEntry.liked = true;
          tEntry.score += 1.5;
        }
      }

      const srcLabel = normalizeSourceLabel(item);
      sourceMap.set(srcLabel, (sourceMap.get(srcLabel) || 0) + 1);

      const styleLabel = item.genre || inferGenreForTrack(item);
      styleMap.set(styleLabel, (styleMap.get(styleLabel) || 0) + 1);
    };

    combinedPlays.forEach((ev) => addSample(ev, 2, false));
    (s.likedTracks || []).forEach((lt) => addSample(lt, 1.5, true));

    const realListenedSec = featuresState.retrospectiveTimeframe === 'all' && stats.listenedSeconds > 0
      ? Math.max(stats.listenedSeconds, Math.round(estimatedTotalSec * 0.45))
      : estimatedTotalSec;

    const totalMinutes = Math.round(realListenedSec / 60);

    const topArtists = Array.from(artistMap.values())
      .sort((a, b) => (b.plays * 2 + b.likes) - (a.plays * 2 + a.likes))
      .slice(0, 5);

    const topTracks = Array.from(trackMap.values())
      .sort((a, b) => b.score - a.score || b.plays - a.plays)
      .slice(0, 5);

    const totalSources = Array.from(sourceMap.values()).reduce((acc, v) => acc + v, 0) || 1;
    const sources = Array.from(sourceMap.entries())
      .map(([label, count]) => ({ label, count, pct: Math.round((count / totalSources) * 100) }))
      .sort((a, b) => b.count - a.count);

    const totalStyles = Array.from(styleMap.values()).reduce((acc, v) => acc + v, 0) || 1;
    const styles = Array.from(styleMap.entries())
      .map(([label, count]) => ({ label, count, pct: Math.round((count / totalStyles) * 100) }))
      .sort((a, b) => b.count - a.count)
      .slice(0, 6);

    return {
      totalPlays: combinedPlays.length,
      uniqueTracks: trackMap.size,
      totalMinutes,
      likedCount: (s.likedTracks || []).length,
      topArtists,
      topTracks,
      sources,
      styles
    };
  }

  function renderRetrospectiveView() {
    const container = document.getElementById('viewRetrospective');
    if (!container) return;

    const data = computeRetrospectiveStats();
    const s = getAppState();
    const userName = s?.currentUser?.displayName || 'Ouvinte';

    const timeframeBtn = (id, label) => `
      <button type="button" class="filter-chip ${featuresState.retrospectiveTimeframe === id ? 'active' : ''}" data-retro-tf="${id}">${label}</button>
    `;

    const hasData = data.totalPlays > 0 || data.likedCount > 0;

    container.innerHTML = `
      <div class="retro-header-bar">
        <div>
          <h2 class="section-title">Sua Retrospectiva</h2>
          <p class="section-subtitle">Estatísticas reais de reprodução e curtidas de ${esc(userName)}</p>
        </div>
        <div style="display:flex; gap:8px; flex-wrap:wrap; align-items:center;">
          <div class="filter-chips" style="margin:0;">
            ${timeframeBtn('all', 'Todo período')}
            ${timeframeBtn('30d', 'Últimos 30 dias')}
            ${timeframeBtn('7d', 'Últimos 7 dias')}
          </div>
          <button type="button" class="btn btn-primary" id="btnRetroCreatePlaylist" ${data.topTracks.length === 0 ? 'disabled' : ''}>Criar Playlist Top Faixas</button>
          <button type="button" class="btn btn-secondary" id="btnRetroExportMd" ${!hasData ? 'disabled' : ''}>Exportar Resumo (.md)</button>
        </div>
      </div>

      <div class="retro-grid">
        <div class="retro-stat-card">
          <span class="retro-stat-label">Minutos ouvidos</span>
          <span class="retro-stat-value">${data.totalMinutes} min</span>
        </div>
        <div class="retro-stat-card">
          <span class="retro-stat-label">Reproduções registradas</span>
          <span class="retro-stat-value">${data.totalPlays}</span>
        </div>
        <div class="retro-stat-card">
          <span class="retro-stat-label">Faixas distintas</span>
          <span class="retro-stat-value">${data.uniqueTracks}</span>
        </div>
        <div class="retro-stat-card">
          <span class="retro-stat-label">Músicas curtidas</span>
          <span class="retro-stat-value">${data.likedCount}</span>
        </div>
      </div>

      ${!hasData ? `
        <div class="retro-panel">
          <div class="status-msg">Ainda não há reproduções ou curtidas suficientes neste período. Toque algumas faixas para gerar sua Retrospectiva!</div>
        </div>
      ` : `
        <div class="retro-panels-grid">
          <div class="retro-panel">
            <div class="retro-panel-title">Top Artistas</div>
            ${data.topArtists.length === 0 ? '<div class="status-msg">Sem artistas ainda.</div>' : data.topArtists.map((a, idx) => `
              <div class="retro-rank-item" tabindex="0" role="button" data-retro-artist="${esc(a.name)}">
                <span class="retro-rank-num">${idx + 1}</span>
                <img class="retro-rank-thumb" src="${safeCover(a.cover, a.name, a.name)}" alt="">
                <div class="retro-rank-info">
                  <div class="retro-rank-name">${esc(a.name)}</div>
                  <div class="retro-rank-meta">${a.plays} reprodução(ões) · ${a.likes} curtida(s) · ~${Math.round(a.seconds / 60)} min</div>
                </div>
              </div>
            `).join('')}
          </div>

          <div class="retro-panel">
            <div class="retro-panel-title">Top Faixas</div>
            ${data.topTracks.length === 0 ? '<div class="status-msg">Sem faixas ainda.</div>' : data.topTracks.map((t, idx) => `
              <div class="retro-rank-item" tabindex="0" role="button" data-retro-track-idx="${idx}">
                <span class="retro-rank-num">${idx + 1}</span>
                <img class="retro-rank-thumb" src="${safeCover(t.track.cover, t.track.title, t.track.artist)}" alt="">
                <div class="retro-rank-info">
                  <div class="retro-rank-name">${esc(t.track.title)}</div>
                  <div class="retro-rank-meta">${esc(t.track.artist)} · ${t.plays}x ${t.liked ? '· Curtida' : ''}</div>
                </div>
              </div>
            `).join('')}
          </div>

          <div class="retro-panel">
            <div class="retro-panel-title">Distribuição por Fonte</div>
            ${data.sources.map((src) => `
              <div class="retro-bar-stack">
                <div class="retro-bar-head"><span>${esc(src.label)}</span><span>${src.count} (${src.pct}%)</span></div>
                <div class="retro-bar-row" style="margin-top:0;"><div class="retro-bar-track"><div class="retro-bar-fill" style="width:${src.pct}%"></div></div></div>
              </div>
            `).join('')}
          </div>

          <div class="retro-panel">
            <div class="retro-panel-title">Distribuição por Estilo</div>
            ${data.styles.map((st) => `
              <div class="retro-bar-stack">
                <div class="retro-bar-head"><span>${esc(st.label)}</span><span>${st.count} (${st.pct}%)</span></div>
                <div class="retro-bar-row" style="margin-top:0;"><div class="retro-bar-track"><div class="retro-bar-fill" style="width:${st.pct}%"></div></div></div>
              </div>
            `).join('')}
          </div>
        </div>
      `}
    `;

    container.querySelectorAll('[data-retro-tf]').forEach((btn) => {
      btn.addEventListener('click', () => {
        featuresState.retrospectiveTimeframe = btn.dataset.retroTf;
        renderRetrospectiveView();
      });
    });

    container.querySelectorAll('[data-retro-artist]').forEach((el) => {
      el.addEventListener('click', () => {
        window.quickSearch?.(el.dataset.retroArtist);
      });
      makeKeyboardActivatable(el, `Buscar artista ${el.dataset.retroArtist}`);
    });

    container.querySelectorAll('[data-retro-track-idx]').forEach((el) => {
      el.addEventListener('click', () => {
        const idx = Number(el.dataset.retroTrackIdx);
        const entry = data.topTracks[idx];
        if (!entry || !s) return;
        s.activeQueue.unshift(entry.track);
        window.playTrackFromQueue?.(0);
      });
      makeKeyboardActivatable(el);
    });

    container.querySelector('#btnRetroCreatePlaylist')?.addEventListener('click', () => {
      if (!s || data.topTracks.length === 0) return;
      const newPl = {
        id: 'pl_retro_' + Date.now(),
        name: `Minha Retrospectiva (${new Date().toLocaleDateString('pt-BR')})`,
        description: 'Gerada automaticamente com suas faixas mais ouvidas no Sonora.',
        visibility: 'private',
        tracks: data.topTracks.map((t) => t.track),
        createdAt: new Date().toLocaleDateString('pt-BR')
      };
      s.playlists.unshift(newPl);
      window.saveStorage?.();
      window.renderSidebarPlaylists?.();
      showEnhancedToast(`Playlist "${newPl.name}" criada com ${newPl.tracks.length} faixas!`);
    });

    container.querySelector('#btnRetroExportMd')?.addEventListener('click', () => {
      const mdLines = [
        `# Sua Retrospectiva Sonora — ${userName}`,
        `Data: ${new Date().toLocaleDateString('pt-BR')}`,
        '',
        `- **Minutos ouvidos:** ${data.totalMinutes} min`,
        `- **Reproduções:** ${data.totalPlays}`,
        `- **Faixas distintas:** ${data.uniqueTracks}`,
        `- **Curtidas:** ${data.likedCount}`,
        '',
        '## Top Artistas',
        ...data.topArtists.map((a, i) => `${i + 1}. **${a.name}** — ${a.plays} reproduções (${a.likes} curtidas)`),
        '',
        '## Top Faixas',
        ...data.topTracks.map((t, i) => `${i + 1}. **${t.track.title}** — ${t.track.artist} (${t.plays}x)`)
      ].join('\n');

      const blob = new Blob([mdLines], { type: 'text/markdown; charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `Sonora-Retrospectiva-${new Date().toISOString().split('T')[0]}.md`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      showEnhancedToast('Retrospectiva exportada em Markdown!');
    });
  }

  // --------------------------------------------------------------------------
  // 7. MODO TELA CHEIA "TOCANDO AGORA" + CARD LETRA AO VIVO (#2)
  // --------------------------------------------------------------------------
  function updateSidebarLiveLyrics(currentTime) {
    const body = document.getElementById('sidebarLiveLyricsBody');
    const s = getAppState();
    if (!body || !s) return;

    const lines = s.currentLyrics || [];
    if (!s.currentTrack) {
      body.innerHTML = '<div class="live-lyric-line">Toque uma faixa para ver a letra em tempo real.</div>';
      return;
    }
    if (lines.length === 0) {
      body.innerHTML = '<div class="live-lyric-line">Letra não disponível ou carregando...</div>';
      return;
    }

    let idx = s.lyricsActiveIndex >= 0 ? s.lyricsActiveIndex : 0;
    if (typeof currentTime === 'number' && lines[0].time !== -1) {
      let found = -1;
      for (let i = 0; i < lines.length; i++) {
        if (currentTime >= lines[i].time) found = i;
        else break;
      }
      if (found >= 0) idx = found;
    }

    const slice = [lines[idx], lines[idx + 1], lines[idx + 2]].filter(Boolean);
    body.innerHTML = slice.map((l, i) => `
      <div class="live-lyric-line ${i === 0 ? 'active' : ''}">${esc(l.text)}</div>
    `).join('');
  }

  function renderFullscreenNowPlaying() {
    const overlay = document.getElementById('fullscreenNowPlaying');
    const s = getAppState();
    if (!overlay || !s) return;

    const track = s.currentTrack;
    const coverUrl = track ? safeCover(track.cover, track.title, track.artist) : '';
    const isLiked = track ? (s.likedTracks || []).some((t) => t.id === track.id || t.title === track.title) : false;

    overlay.innerHTML = `
      <div class="fs-np-backdrop" style="background-image: url('${esc(coverUrl)}');"></div>
      <div class="fs-np-scrim"></div>

      <header class="fs-np-header">
        <div style="display:flex; align-items:center; gap:10px;">
          <span class="brand-badge" style="margin:0;">Tocando Agora</span>
          <span style="font-size:12px; color:var(--sonora-text-secondary, #a6acb8);" id="fsNpSourceLabel">${esc(track ? normalizeSourceLabel(track) : 'Sonora Player')}</span>
        </div>
        <div style="display:flex; align-items:center; gap:8px;">
          <button type="button" class="btn btn-secondary" id="fsNativeToggleBtn" style="font-size:12px; padding:6px 12px;">Tela Cheia Nativa</button>
          <button type="button" class="btn btn-secondary" id="fsCloseBtn" style="font-size:12px; padding:6px 12px;">Fechar (Esc)</button>
        </div>
      </header>

      <div class="fs-np-layout">
        <div class="fs-np-stage">
          <div class="fs-np-cover-wrap">
            <img id="fsNpCover" src="${esc(coverUrl)}" alt="Capa">
          </div>
          <div>
            <div class="fs-np-title" id="fsNpTitle">${esc(track ? track.title : 'Nenhuma faixa selecionada')}</div>
            <div class="fs-np-artist" id="fsNpArtist">${esc(track ? track.artist : 'Sonora Player')}</div>
          </div>
          <div style="display:flex; gap:10px; align-items:center;">
            <button type="button" class="btn-act ${isLiked ? 'liked' : ''}" id="fsNpLikeBtn" title="Curtir (L)">
              ${ICONS.heart}
            </button>
            <button type="button" class="btn btn-secondary" id="fsNpRetryLyricsBtn" style="font-size:12px; padding:6px 12px;">Atualizar Letra</button>
          </div>
          <div class="fs-np-fx-row">
            <button type="button" class="fx-btn" data-fs-fx="normal">Normal 1.0x</button>
            <button type="button" class="fx-btn" data-fs-fx="slowed">Slowed + Reverb</button>
            <button type="button" class="fx-btn" data-fs-fx="nightcore">Nightcore 1.2x</button>
            <button type="button" class="fx-btn" id="fsNp8dBtn">Áudio 8D</button>
          </div>
        </div>

        <div class="fs-np-lyrics-scroll" id="fsNpLyricsPanel"></div>
      </div>

      <footer class="fs-np-controls-bar">
        <div class="fs-np-progress-row">
          <span class="time-label current" id="fsCurrTime">${fmtTime(getPlayer()?.getCurrentTime?.() || 0)}</span>
          <input type="range" class="slider-track" id="fsSeekSlider" min="0" max="100" value="0">
          <span class="time-label" id="fsTotalTime">${fmtTime(getPlayer()?.getDuration?.() || 0)}</span>
        </div>
        <div class="fs-np-actions-row">
          <div style="display:flex; align-items:center; gap:10px;">
            <button type="button" class="control-btn ${s.isShuffle ? 'active' : ''}" id="fsShuffleBtn" title="Aleatório (S)">
              <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor"><path d="M10.59 9.17L5.41 4 4 5.41l5.17 5.17 1.42-1.41zM14.5 4l2.04 2.04L4 18.59 5.41 20 17.96 7.46 20 9.5V4h-5.5zm.33 9.41l-1.41 1.41 3.13 3.13L14.5 20H20v-5.5l-2.04 2.04-3.13-3.13z"/></svg>
            </button>
          </div>
          <div style="display:flex; align-items:center; gap:16px;">
            <button type="button" class="control-btn" id="fsPrevBtn" title="Anterior (P)">
              <svg width="24" height="24" viewBox="0 0 24 24" fill="currentColor"><path d="M6 6h2v12H6zm3.5 6l8.5 6V6z"/></svg>
            </button>
            <button type="button" class="btn-play-main ${s.isPlaying ? 'is-playing' : ''}" id="fsPlayBtn" title="Reproduzir / Pausar (Espaço)">
              <svg id="fsPlayIcon" viewBox="0 0 24 24">${s.isPlaying ? '<path d="M6 19h4V5H6v14zm8-14v14h4V5h-4z"/>' : '<path d="M8 5v14l11-7z"/>'}</svg>
            </button>
            <button type="button" class="control-btn" id="fsNextBtn" title="Próxima (N)">
              <svg width="24" height="24" viewBox="0 0 24 24" fill="currentColor"><path d="M6 18l8.5-6L6 6v12zM16 6v12h2V6h-2z"/></svg>
            </button>
          </div>
          <div style="display:flex; align-items:center; gap:10px;">
            <button type="button" class="control-btn ${s.isRepeat ? 'active' : ''}" id="fsRepeatBtn" title="Repetir (R)">
              <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor"><path d="M7 7h10v3l4-4-4-4v3H5v6h2V7zm10 10H7v-3l-4 4 4 4v-3h12v-6h-2v4z"/></svg>
            </button>
            <input type="range" class="vol-slider" id="fsVolumeSlider" min="0" max="1" step="0.01" value="${s.isMuted ? 0 : (s.savedVolume ?? 0.8)}">
          </div>
        </div>
      </footer>
    `;

    overlay.querySelector('#fsCloseBtn')?.addEventListener('click', closeFullscreenNowPlaying);
    overlay.querySelector('#fsNativeToggleBtn')?.addEventListener('click', () => {
      if (!document.fullscreenElement) {
        document.documentElement.requestFullscreen?.().catch(() => {});
      } else {
        document.exitFullscreen?.().catch(() => {});
      }
    });
    const fsArtist = overlay.querySelector('#fsNpArtist');
    if (fsArtist) {
      fsArtist.addEventListener('click', () => {
        closeFullscreenNowPlaying();
        if (typeof window.openCurrentTrackArtist === 'function') window.openCurrentTrackArtist();
        else if (track) window.quickSearch?.(track.artist);
      });
      makeKeyboardActivatable(fsArtist, `Abrir artista ${track ? track.artist : ''}`);
    }
    overlay.querySelector('#fsNpLikeBtn')?.addEventListener('click', () => {
      window.toggleLikeCurrent?.();
      syncFullscreenControls();
    });
    overlay.querySelector('#fsNpRetryLyricsBtn')?.addEventListener('click', () => {
      if (s.currentTrack) window.fetchLyrics?.(s.currentTrack);
    });
    overlay.querySelectorAll('[data-fs-fx]').forEach((btn) => {
      btn.addEventListener('click', () => window.applyStudioFx?.(btn.dataset.fsFx));
    });
    overlay.querySelector('#fsNp8dBtn')?.addEventListener('click', () => window.toggle8DAudio?.());
    overlay.querySelector('#fsPlayBtn')?.addEventListener('click', () => window.togglePlay?.());
    overlay.querySelector('#fsPrevBtn')?.addEventListener('click', () => window.playPrevious?.());
    overlay.querySelector('#fsNextBtn')?.addEventListener('click', () => window.playNext?.());
    overlay.querySelector('#fsShuffleBtn')?.addEventListener('click', () => {
      window.toggleShuffle?.();
      syncFullscreenControls();
    });
    overlay.querySelector('#fsRepeatBtn')?.addEventListener('click', () => {
      window.toggleRepeat?.();
      syncFullscreenControls();
    });
    overlay.querySelector('#fsSeekSlider')?.addEventListener('input', (e) => {
      window.seekAudio?.(parseFloat(e.target.value));
    });
    overlay.querySelector('#fsVolumeSlider')?.addEventListener('input', (e) => {
      const val = parseFloat(e.target.value);
      getPlayer()?.setVolume?.(val);
      const mainVol = document.getElementById('volumeSlider');
      if (mainVol) mainVol.value = val;
      s.isMuted = false;
    });

    renderFullscreenLyricsLines();
    syncFullscreenProgress();
  }

  function renderFullscreenLyricsLines() {
    const panel = document.getElementById('fsNpLyricsPanel');
    const s = getAppState();
    if (!panel || !s) return;

    const lines = s.currentLyrics || [];
    if (!s.currentTrack) {
      panel.innerHTML = '<div class="status-msg">Selecione e reproduza uma música para acompanhar a letra sincronizada.</div>';
      return;
    }
    if (lines.length === 0) {
      panel.innerHTML = '<div class="status-msg">Letra sincronizada não encontrada para esta faixa.</div>';
      return;
    }

    panel.innerHTML = lines.map((l, i) => `
      <div class="fs-np-lyric ${i === s.lyricsActiveIndex ? 'active' : ''}" tabindex="0" role="button" data-fs-lyric-idx="${i}" data-fs-lyric-time="${l.time}">
        ${esc(l.text)}
      </div>
    `).join('');

    panel.querySelectorAll('.fs-np-lyric').forEach((el) => {
      el.addEventListener('click', () => {
        const t = parseFloat(el.dataset.fsLyricTime);
        if (!isNaN(t) && t >= 0) window.jumpToLyricTime?.(t);
      });
      makeKeyboardActivatable(el);
    });
  }

  function syncFullscreenLyrics(currentTime) {
    if (!featuresState.fullscreenOpen) return;
    const panel = document.getElementById('fsNpLyricsPanel');
    const s = getAppState();
    if (!panel || !s || !s.currentLyrics || s.currentLyrics.length === 0) return;
    if (s.currentLyrics[0].time === -1) return;

    let activeIdx = -1;
    for (let i = 0; i < s.currentLyrics.length; i++) {
      if (currentTime >= s.currentLyrics[i].time) activeIdx = i;
      else break;
    }

    if (activeIdx !== -1) {
      const prev = panel.querySelector('.fs-np-lyric.active');
      const next = panel.querySelector(`.fs-np-lyric[data-fs-lyric-idx="${activeIdx}"]`);
      if (prev !== next) {
        if (prev) prev.classList.remove('active');
        if (next) {
          next.classList.add('active');
          next.scrollIntoView({ behavior: 'smooth', block: 'center' });
        }
      }
    }
  }

  function syncFullscreenControls() {
    if (!featuresState.fullscreenOpen) return;
    const s = getAppState();
    if (!s) return;
    const icon = document.getElementById('fsPlayIcon');
    if (icon) {
      icon.innerHTML = s.isPlaying
        ? '<path d="M6 19h4V5H6v14zm8-14v14h4V5h-4z"/>'
        : '<path d="M8 5v14l11-7z"/>';
    }
    document.getElementById('fsPlayBtn')?.classList.toggle('is-playing', Boolean(s.isPlaying));
    document.getElementById('fsShuffleBtn')?.classList.toggle('active', Boolean(s.isShuffle));
    document.getElementById('fsRepeatBtn')?.classList.toggle('active', Boolean(s.isRepeat));
    const isLiked = s.currentTrack
      ? (s.likedTracks || []).some((t) => t.id === s.currentTrack.id || t.title === s.currentTrack.title)
      : false;
    document.getElementById('fsNpLikeBtn')?.classList.toggle('liked', isLiked);
  }

  function syncFullscreenProgress() {
    if (!featuresState.fullscreenOpen) return;
    const player = getPlayer();
    if (!player) return;
    const curr = player.getCurrentTime?.() || 0;
    const dur = player.getDuration?.() || 0;
    const slider = document.getElementById('fsSeekSlider');
    const cLabel = document.getElementById('fsCurrTime');
    const tLabel = document.getElementById('fsTotalTime');
    if (slider && dur > 0) slider.value = (curr / dur) * 100;
    if (cLabel) cLabel.textContent = fmtTime(curr);
    if (tLabel) tLabel.textContent = fmtTime(dur);
    syncFullscreenLyrics(curr);
  }

  function openFullscreenNowPlaying() {
    const overlay = document.getElementById('fullscreenNowPlaying');
    if (!overlay) return;
    featuresState.fullscreenOpen = true;
    overlay.classList.add('open');
    renderFullscreenNowPlaying();
    if (document.documentElement?.requestFullscreen) {
      document.documentElement.requestFullscreen().catch(() => {});
    }
  }

  function closeFullscreenNowPlaying() {
    const overlay = document.getElementById('fullscreenNowPlaying');
    featuresState.fullscreenOpen = false;
    if (overlay) overlay.classList.remove('open');
    if (document.fullscreenElement && document.exitFullscreen) {
      document.exitFullscreen().catch(() => {});
    }
  }

  function toggleFullscreenNowPlaying() {
    if (featuresState.fullscreenOpen) closeFullscreenNowPlaying();
    else openFullscreenNowPlaying();
  }

  // --------------------------------------------------------------------------
  // 8. BIBLIOTECA LATERAL: FIXAR ATÉ 4 ITENS (PIN) & DENSIDADE (#6)
  // --------------------------------------------------------------------------
  function loadSidebarPrefs() {
    const pins = readJsonStorage(STORAGE_KEYS.PINNED_ITEMS, []);
    featuresState.pinnedIds = Array.isArray(pins) ? pins.slice(0, MAX_PINNED_ITEMS) : [];
    const dens = localStorage.getItem(STORAGE_KEYS.SIDEBAR_DENSITY);
    featuresState.sidebarDensity = ['default', 'compact', 'expanded'].includes(dens) ? dens : 'default';
    const rail = localStorage.getItem(STORAGE_KEYS.SIDEBAR_RAIL);
    featuresState.sidebarRail = ['expanded', 'compact', 'hidden'].includes(rail) ? rail : 'expanded';
  }

  function applySidebarDensityClass() {
    const el = document.getElementById('sidebarPlaylists');
    if (el) {
      el.classList.remove('density-compact', 'density-expanded');
      if (featuresState.sidebarDensity === 'compact') el.classList.add('density-compact');
      else if (featuresState.sidebarDensity === 'expanded') el.classList.add('density-expanded');
    }
    const sidebar = document.querySelector('aside.sidebar');
    if (sidebar) {
      sidebar.classList.remove('is-compact', 'is-hidden');
      if (featuresState.sidebarRail === 'compact') sidebar.classList.add('is-compact');
      else if (featuresState.sidebarRail === 'hidden') sidebar.classList.add('is-hidden');
    }
  }

  function toggleSidebarDensity() {
    const order = ['default', 'compact', 'expanded'];
    const nextIdx = (order.indexOf(featuresState.sidebarDensity) + 1) % order.length;
    featuresState.sidebarDensity = order[nextIdx];
    localStorage.setItem(STORAGE_KEYS.SIDEBAR_DENSITY, featuresState.sidebarDensity);
    applySidebarDensityClass();
    const labels = { default: 'Densidade padrão', compact: 'Densidade compacta', expanded: 'Densidade expandida' };
    showEnhancedToast(`Biblioteca lateral: ${labels[featuresState.sidebarDensity]}`, 'info');
  }

  function cycleSidebarRail() {
    const order = ['expanded', 'compact', 'hidden'];
    const nextIdx = (order.indexOf(featuresState.sidebarRail) + 1) % order.length;
    featuresState.sidebarRail = order[nextIdx];
    localStorage.setItem(STORAGE_KEYS.SIDEBAR_RAIL, featuresState.sidebarRail);
    applySidebarDensityClass();
    const labels = { expanded: 'Expandida', compact: 'Compacta (72px)', hidden: 'Oculta' };
    showEnhancedToast(`Barra lateral: ${labels[featuresState.sidebarRail]}`, 'info');
  }

  function togglePinLibraryItem(itemId) {
    const idx = featuresState.pinnedIds.indexOf(itemId);
    if (idx >= 0) {
      featuresState.pinnedIds.splice(idx, 1);
      showEnhancedToast('Item desfixado da biblioteca', 'info');
    } else {
      if (featuresState.pinnedIds.length >= MAX_PINNED_ITEMS) {
        showEnhancedToast(`Máximo de ${MAX_PINNED_ITEMS} itens fixados atingido. Desafixe um item primeiro.`, 'error');
        return;
      }
      featuresState.pinnedIds.unshift(itemId);
      showEnhancedToast('Item fixado no topo da biblioteca');
    }
    writeJsonStorage(STORAGE_KEYS.PINNED_ITEMS, featuresState.pinnedIds);
    window.renderSidebarPlaylists?.();
  }

  function enhanceSidebarPlaylists() {
    const s = getAppState();
    const container = document.getElementById('sidebarPlaylists');
    if (!s || !container) return;

    applySidebarDensityClass();

    const items = [
      {
        id: 'liked_virtual',
        name: 'Músicas Curtidas',
        meta: `Playlist · ${(s.likedTracks || []).length} faixas`,
        isLiked: true,
        isPrivate: false,
        active: s.currentPlaylistId === 'liked_virtual'
      },
      ...(s.playlists || []).map((pl) => ({
        id: pl.id,
        name: pl.name,
        meta: `${pl.visibility === 'private' ? 'Privada' : 'Pública'} · ${(pl.tracks || []).length} faixas`,
        isLiked: false,
        isPrivate: pl.visibility === 'private',
        active: s.currentPlaylistId === pl.id
      }))
    ];

    const pinOrder = new Map(featuresState.pinnedIds.map((id, i) => [id, i]));
    items.sort((a, b) => {
      const pa = pinOrder.has(a.id) ? pinOrder.get(a.id) : 999;
      const pb = pinOrder.has(b.id) ? pinOrder.get(b.id) : 999;
      return pa - pb;
    });

    container.innerHTML = items.map((item) => {
      const isPinned = pinOrder.has(item.id);
      const coverCls = item.isLiked ? 'pl-sidebar-cover liked-cover-tile' : 'pl-sidebar-cover playlist-cover-tile';
      const coverSvg = item.isLiked ? ICONS.heart : (item.isPrivate ? ICONS.lock : ICONS.music);
      return `
        <div class="pl-sidebar-item ${item.active ? 'active' : ''}" tabindex="0" role="button" data-sidebar-pl-id="${esc(item.id)}" title="${esc(item.name)}">
          <div class="${coverCls}">${coverSvg}</div>
          <div class="pl-sidebar-info">
            <span class="pl-sidebar-name">${esc(item.name)}</span>
            <span class="pl-sidebar-meta">${isPinned ? 'Fixada · ' : ''}${esc(item.meta)}</span>
          </div>
          <button type="button" class="pl-pin-btn ${isPinned ? 'pinned' : ''}" data-pin-id="${esc(item.id)}" title="${isPinned ? 'Desafixar' : 'Fixar no topo (máx. 4)'}">
            ${ICONS.pin}
          </button>
        </div>
      `;
    }).join('');

    container.querySelectorAll('.pl-sidebar-item').forEach((el) => {
      el.addEventListener('click', (e) => {
        if (e.target.closest('.pl-pin-btn')) return;
        const id = el.dataset.sidebarPlId;
        if (id === 'liked_virtual') {
          if (typeof window.openLikedSongsView === 'function') window.openLikedSongsView();
          else window.switchNav?.('library');
        } else {
          window.openPlaylistDetail?.(id);
        }
      });
      makeKeyboardActivatable(el, el.getAttribute('title') || 'Abrir playlist');
    });

    container.querySelectorAll('.pl-pin-btn').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        togglePinLibraryItem(btn.dataset.pinId);
      });
    });
  }

  // --------------------------------------------------------------------------
  // 9. MODO OFFLINE & FILTRO RÁPIDO /downloads/ (#9)
  // --------------------------------------------------------------------------
  async function fetchOfflineDownloads() {
    try {
      const res = await fetch('/api/db/downloads', { credentials: 'same-origin' });
      if (!res.ok) throw new Error('downloads unavailable');
      const data = await res.json();
      const list = Array.isArray(data.downloads) ? data.downloads : [];
      featuresState.offlineTracks = list.map((d) => ({
        id: d.id || `dl_${d.fileName}`,
        title: d.title || d.fileName || 'Faixa Offline',
        artist: d.artist || 'Sonora Offline',
        album: 'Baixadas Offline',
        cover: d.cover || '',
        rawCover: d.cover || '',
        audioUrl: d.localUrl || d.url || `/downloads/${encodeURIComponent(d.fileName || '')}`,
        durationSec: 210,
        source: 'local',
        isOfflineDownload: true
      }));
    } catch (_) {}
    updateOfflineStatusUI();
    return featuresState.offlineTracks;
  }

  function updateOfflineStatusUI() {
    const badge = document.getElementById('offlineStatusBadge');
    if (!badge) return;
    const count = featuresState.offlineTracks.length;
    const isOff = !navigator.onLine;
    featuresState.offlineMode = isOff;

    badge.classList.toggle('is-offline', isOff);
    badge.classList.toggle('active', featuresState.offlineFilterActive);

    if (isOff) {
      badge.textContent = `Modo Offline (${count})`;
      badge.title = 'Sem conexão — clique para exibir músicas baixadas em /downloads/';
    } else if (featuresState.offlineFilterActive) {
      badge.textContent = `Baixadas (${count}) · Ativo`;
      badge.title = 'Filtro offline ativo — clique para atualizar';
    } else {
      badge.textContent = `Offline (${count})`;
      badge.title = 'Ver músicas baixadas em /downloads/';
    }
  }

  async function toggleOfflineFilter() {
    const tracks = await fetchOfflineDownloads();
    const s = getAppState();
    if (!s) return;

    featuresState.offlineFilterActive = !featuresState.offlineFilterActive;
    updateOfflineStatusUI();

    if (tracks.length === 0) {
      showEnhancedToast('Nenhuma música baixada em downloads/ ainda.', 'info');
      return;
    }

    s.activeQueue = [...tracks];
    window.switchNav?.('search');
    const headerTitle = document.getElementById('searchHeaderTitle');
    const genreGrid = document.getElementById('genreGrid');
    if (genreGrid) genreGrid.style.display = 'none';
    if (headerTitle) headerTitle.textContent = `Músicas Baixadas Offline (${tracks.length})`;
    window.renderTracksTable?.(tracks, 'searchResultsContainer');
    showEnhancedToast(`Exibindo ${tracks.length} música(s) disponíveis offline`);
  }

  // --------------------------------------------------------------------------
  // 10. PALETA DE COMANDOS (Ctrl+K) & OVERLAY DE ATALHOS (?)
  // --------------------------------------------------------------------------
  function getStaticCommands() {
    const s = getAppState();
    return [
      { group: 'Navegação', icon: 'N', title: 'Ir para Início', sub: 'Tela principal', run: () => window.switchNav?.('home') },
      { group: 'Navegação', icon: 'B', title: 'Ir para Buscar', sub: 'Explorar catálogo global', run: () => window.switchNav?.('search') },
      { group: 'Navegação', icon: 'C', title: 'Ir para Player Circular', sub: 'Vinil 360° e visualizador', run: () => window.switchNav?.('circular') },
      { group: 'Navegação', icon: 'A', title: 'Ir para Artistas & Playlists', sub: 'Artistas verificados e This Is...', run: () => window.switchNav?.('artists') },
      { group: 'Navegação', icon: 'L', title: 'Ir para Sua Biblioteca', sub: 'Playlists e músicas curtidas', run: () => window.switchNav?.('library') },
      { group: 'Navegação', icon: 'K', title: 'Ir para Letras (Karaokê)', sub: 'Letra sincronizada da faixa atual', run: () => window.switchNav?.('lyrics') },
      { group: 'Navegação', icon: 'DJ', title: 'Ir para Sonora DJ', sub: 'Mix inteligente e IA', run: () => window.switchNav?.('dj') },
      { group: 'Navegação', icon: 'Q', title: 'Ir para Fila & Histórico', sub: 'Reordenar fila e ver histórico', run: () => window.switchNav?.('queue') },
      { group: 'Navegação', icon: 'R', title: 'Ir para Sua Retrospectiva', sub: 'Estatísticas reais do seu histórico', run: () => window.switchNav?.('retrospective') },
      { group: 'Navegação', icon: 'P', title: 'Ir para Perfil & SonoraDB', sub: 'Conta, avatar e banco local', run: () => window.switchNav?.('profile') },

      { group: 'Studio FX', icon: '1x', title: 'FX: Áudio Normal (1.0x)', sub: 'Restaurar velocidade e timbre originais', run: () => window.applyStudioFx?.('normal') },
      { group: 'Studio FX', icon: 'SR', title: 'FX: Slowed + Reverb (0.86x)', sub: 'Atmosfera desacelerada com reverberação', run: () => window.applyStudioFx?.('slowed') },
      { group: 'Studio FX', icon: 'NC', title: 'FX: Nightcore (1.20x)', sub: 'Ritmo acelerado energético', run: () => window.applyStudioFx?.('nightcore') },
      { group: 'Studio FX', icon: '8D', title: 'Alternar Áudio Espacial 8D', sub: 'Panning estéreo 360° automático', run: () => window.toggle8DAudio?.() },
      { group: 'Studio FX', icon: 'EQ', title: 'Abrir Equalizador Gráfico', sub: '5 bandas (60 Hz a 14 kHz)', run: () => window.openEqualizerModal?.() },
      { group: 'Studio FX', icon: 'V0', title: 'Visualizador: Ondas Neon 360°', sub: 'Modo 0 no Player Circular', run: () => { window.switchNav?.('circular'); window.setVisualizerMode?.(0); } },
      { group: 'Studio FX', icon: 'V1', title: 'Visualizador: Barras Radiais', sub: 'Modo 1 no Player Circular', run: () => { window.switchNav?.('circular'); window.setVisualizerMode?.(1); } },
      { group: 'Studio FX', icon: 'V2', title: 'Visualizador: Pulso Bass', sub: 'Modo 2 no Player Circular', run: () => { window.switchNav?.('circular'); window.setVisualizerMode?.(2); } },

      { group: 'Ações Rápidas', icon: s?.isPlaying ? '||' : '>', title: s?.isPlaying ? 'Pausar Reprodução' : 'Reproduzir Música', sub: 'Atalho: Espaço', run: () => window.togglePlay?.() },
      { group: 'Ações Rápidas', icon: '>>', title: 'Próxima Faixa', sub: 'Atalho: N', run: () => window.playNext?.() },
      { group: 'Ações Rápidas', icon: '<<', title: 'Faixa Anterior', sub: 'Atalho: P', run: () => window.playPrevious?.() },
      { group: 'Ações Rápidas', icon: 'FS', title: 'Modo Tela Cheia "Tocando Agora"', sub: 'Capa imersiva + letra sincronizada (Atalho: F)', run: () => toggleFullscreenNowPlaying() },
      { group: 'Ações Rápidas', icon: 'SH', title: 'Alternar Ordem Aleatória', sub: 'Atalho: S', run: () => window.toggleShuffle?.() },
      { group: 'Ações Rápidas', icon: 'RP', title: 'Alternar Repetição', sub: 'Atalho: R', run: () => window.toggleRepeat?.() },
      { group: 'Ações Rápidas', icon: 'CT', title: 'Curtir / Descurtir Faixa Atual', sub: 'Atalho: L', run: () => window.toggleLikeCurrent?.() },
      { group: 'Ações Rápidas', icon: 'PiP', title: 'Picture-in-Picture (PiP)', sub: 'Player flutuante sempre no topo (Atalho: I)', run: () => window.togglePictureInPicture?.() },
      { group: 'Ações Rápidas', icon: 'MP', title: 'Alternar Mini-Player Flutuante', sub: 'Janela compacta no canto inferior', run: () => window.toggleMiniPlayer?.() },
      { group: 'Ações Rápidas', icon: 'SB', title: 'Alternar Barra Lateral (Expandida/Compacta/Oculta)', sub: 'Alternar modo da biblioteca lateral', run: () => cycleSidebarRail() },
      { group: 'Ações Rápidas', icon: 'PD', title: 'Mostrar / Recolher Painel Direito', sub: 'Painel Tocando Agora', run: () => window.toggleRightSidebar?.() },
      { group: 'Ações Rápidas', icon: 'IA', title: 'Ativar Smart Shuffle IA', sub: 'Injetar recomendações na fila', run: () => window.activateSmartShuffleMix?.() },
      { group: 'Ações Rápidas', icon: 'DL', title: 'Baixar Faixa Atual (Offline)', sub: 'Salvar em downloads/ para tocar sem internet', run: () => window.downloadCurrentTrack?.() },
      { group: 'Ações Rápidas', icon: 'OF', title: 'Ver Músicas Baixadas Offline', sub: 'Carregar faixas locais de /downloads/', run: () => toggleOfflineFilter() },
      { group: 'Ações Rápidas', icon: 'OB', title: 'Salvar Nota no Obsidian', sub: 'Atalho: O', run: () => window.sonoraObsidianAction?.() },
      { group: 'Ações Rápidas', icon: 'DB', title: 'Sincronizar SonoraDB', sub: 'Salvar dados locais no disco', run: () => window.SonoraDB?.syncToBackend?.(true) },
      { group: 'Ações Rápidas', icon: '?', title: 'Ver Todos os Atalhos de Teclado', sub: 'Atalho: ?', run: () => openShortcutsOverlay() }
    ];
  }

  function getLocalTrackMatches(query) {
    const s = getAppState();
    if (!s) return [];
    const q = query.trim().toLowerCase();
    const pool = [
      ...(s.activeQueue || []),
      ...(s.likedTracks || []),
      ...(s.history || []),
      ...(s.playlists || []).flatMap((p) => p.tracks || []),
      ...featuresState.offlineTracks
    ];

    const seen = new Set();
    const unique = [];
    for (const t of pool) {
      if (!t || !t.title) continue;
      const key = `${t.title.toLowerCase()}::${(t.artist || '').toLowerCase()}`;
      if (seen.has(key)) continue;
      seen.add(key);
      if (!q || t.title.toLowerCase().includes(q) || (t.artist || '').toLowerCase().includes(q) || (t.album || '').toLowerCase().includes(q)) {
        unique.push(t);
      }
      if (unique.length >= 6) break;
    }
    return unique;
  }

  function buildPaletteItems(query, remoteTracks = []) {
    const q = (query || '').trim().toLowerCase();
    const localTracks = getLocalTrackMatches(query);
    const mergedTracks = [...localTracks];
    const seen = new Set(localTracks.map((t) => `${t.title.toLowerCase()}::${(t.artist || '').toLowerCase()}`));

    for (const rt of remoteTracks) {
      const k = `${(rt.title || '').toLowerCase()}::${(rt.artist || '').toLowerCase()}`;
      if (!seen.has(k)) {
        seen.add(k);
        mergedTracks.push(rt);
      }
    }

    const trackItems = mergedTracks.slice(0, 7).map((track) => ({
      group: q ? 'Músicas Encontradas' : 'Músicas Recentes / Catálogo',
      thumb: safeCover(track.cover, track.title, track.artist),
      title: track.title,
      sub: `${track.artist || 'Artista'} · ${track.album || 'Sonora'}`,
      run: () => {
        const s = getAppState();
        if (!s) return;
        s.activeQueue.unshift(track);
        window.playTrackFromQueue?.(0);
      }
    }));

    const staticCmds = getStaticCommands().filter((c) => {
      if (!q) return true;
      return c.title.toLowerCase().includes(q) || c.sub.toLowerCase().includes(q) || c.group.toLowerCase().includes(q);
    });

    const items = q ? [...trackItems, ...staticCmds] : [...staticCmds.slice(0, 12), ...trackItems.slice(0, 4)];
    if (q) {
      items.push({
        group: 'Busca Global',
        icon: 'Q',
        title: `Buscar "${query.trim()}" no catálogo completo`,
        sub: 'Abrir resultados na tela Buscar',
        run: () => window.quickSearch?.(query.trim())
      });
    }
    return items;
  }

  function renderPaletteResults(items) {
    const resultsEl = document.getElementById('cmdPaletteResults');
    if (!resultsEl) return;
    featuresState.commandItems = items;
    if (featuresState.commandSelectedIdx >= items.length) featuresState.commandSelectedIdx = 0;

    if (items.length === 0) {
      resultsEl.innerHTML = '<div class="status-msg" style="padding:24px;">Nenhum comando ou música correspondente.</div>';
      return;
    }

    let html = '';
    let lastGroup = '';
    items.forEach((item, idx) => {
      if (item.group !== lastGroup) {
        lastGroup = item.group;
        html += `<div class="cmd-group-label">${esc(item.group)}</div>`;
      }
      const isSel = idx === featuresState.commandSelectedIdx;
      const visual = item.thumb
        ? `<img class="cmd-item-thumb" src="${esc(item.thumb)}" alt="">`
        : `<span class="cmd-item-icon">${esc(item.icon || '>')}</span>`;
      html += `
        <div class="cmd-item ${isSel ? 'selected' : ''}" data-cmd-idx="${idx}">
          <div class="cmd-item-main">
            ${visual}
            <div class="cmd-item-text">
              <span class="cmd-item-title">${esc(item.title)}</span>
              <span class="cmd-item-sub">${esc(item.sub)}</span>
            </div>
          </div>
          <span style="font-size:11px; color:var(--sonora-text-muted, #6e7482);">${isSel ? 'Enter' : ''}</span>
        </div>
      `;
    });

    resultsEl.innerHTML = html;
    resultsEl.querySelectorAll('.cmd-item').forEach((el) => {
      el.addEventListener('click', () => executeCommandByIndex(Number(el.dataset.cmdIdx)));
      el.addEventListener('mouseenter', () => {
        featuresState.commandSelectedIdx = Number(el.dataset.cmdIdx);
        resultsEl.querySelectorAll('.cmd-item').forEach((node, nIdx) => {
          node.classList.toggle('selected', nIdx === featuresState.commandSelectedIdx);
        });
      });
    });
  }

  function executeCommandByIndex(idx) {
    const item = featuresState.commandItems[idx];
    if (!item) return;
    closeCommandPalette();
    item.run?.();
  }

  async function searchRemoteForPalette(query, seq) {
    if (!navigator.onLine) return;
    try {
      const res = await fetch(`/api/deezer?q=${encodeURIComponent(query)}&limit=5`);
      if (!res.ok) return;
      const json = await res.json();
      if (seq !== featuresState.commandSearchSeq || !featuresState.commandPaletteOpen) return;

      const list = Array.isArray(json.data) ? json.data : [];
      const remoteTracks = list.map((d) => ({
        id: `dz_${d.id}`,
        title: d.title_short || d.title || 'Sem título',
        artist: d.artist?.name || 'Artista',
        album: d.album?.title || 'Deezer',
        cover: d.album?.cover_big || d.album?.cover_medium || '',
        rawCover: d.album?.cover_small || '',
        durationSec: Number(d.duration) || 210,
        source: 'audio',
        audioUrl: d.preview || '',
        ytQuery: `${d.artist?.name || ''} - ${d.title || ''}`
      }));
      renderPaletteResults(buildPaletteItems(query, remoteTracks));
    } catch (_) {}
  }

  function openCommandPalette() {
    const overlay = document.getElementById('commandPaletteOverlay');
    if (!overlay) return;
    featuresState.commandPaletteOpen = true;
    featuresState.commandSelectedIdx = 0;

    overlay.innerHTML = `
      <div class="cmd-palette-card" role="dialog" aria-modal="true" aria-label="Paleta de Comandos">
        <div class="cmd-input-wrap">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="var(--sonora-text-secondary, #a6acb8)"><path d="M15.5 14h-.79l-.28-.27A6.471 6.471 0 0 0 16 9.5 6.5 6.5 0 1 0 9.5 16c1.61 0 3.09-.59 4.23-1.57l.27.28v.79l5 4.99L20.49 19l-4.99-5zm-6 0C7.01 14 5 11.99 5 9.5S7.01 5 9.5 5 14 7.01 14 9.5 11.99 14 9.5 14z"/></svg>
          <input type="text" id="cmdPaletteInput" class="cmd-input" placeholder="Buscar músicas, navegar entre telas, alternar FX ou ações..." autocomplete="off">
          <kbd class="sonora-kbd">Esc</kbd>
        </div>
        <div class="cmd-list" id="cmdPaletteResults"></div>
        <div class="cmd-palette-footer">
          <span>Setas: navegar · Enter: executar · Esc: fechar</span>
          <span>Sonora Paleta Rápida</span>
        </div>
      </div>
    `;
    overlay.classList.add('open');

    const input = document.getElementById('cmdPaletteInput');
    renderPaletteResults(buildPaletteItems(''));

    overlay.onclick = (e) => {
      if (e.target === overlay) closeCommandPalette();
    };

    input?.addEventListener('input', (e) => {
      const q = e.target.value;
      featuresState.commandSelectedIdx = 0;
      renderPaletteResults(buildPaletteItems(q));
      if (featuresState.commandDebounceTimer) clearTimeout(featuresState.commandDebounceTimer);
      if (q.trim().length >= 2) {
        const seq = ++featuresState.commandSearchSeq;
        featuresState.commandDebounceTimer = setTimeout(() => searchRemoteForPalette(q.trim(), seq), 220);
      }
    });

    setTimeout(() => input?.focus(), 10);
  }

  function closeCommandPalette() {
    const overlay = document.getElementById('commandPaletteOverlay');
    featuresState.commandPaletteOpen = false;
    if (featuresState.commandDebounceTimer) clearTimeout(featuresState.commandDebounceTimer);
    if (overlay) overlay.classList.remove('open');
  }

  function toggleCommandPalette() {
    if (featuresState.commandPaletteOpen) closeCommandPalette();
    else openCommandPalette();
  }

  function openShortcutsOverlay() {
    const overlay = document.getElementById('shortcutsHelpOverlay');
    if (!overlay) return;
    featuresState.shortcutsOpen = true;

    const groups = [
      {
        title: 'Reprodução',
        items: [
          ['Espaço', 'Reproduzir / Pausar'],
          ['N', 'Próxima faixa'],
          ['P', 'Faixa anterior'],
          ['← / →', 'Voltar / Avançar 5s'],
          ['↑ / ↓', 'Aumentar / Diminuir volume'],
          ['M', 'Silenciar (Mudo)'],
          ['S', 'Ordem aleatória'],
          ['R', 'Repetir faixa/lista'],
          ['L', 'Curtir faixa atual']
        ]
      },
      {
        title: 'Navegação & Modos',
        items: [
          ['Ctrl + K', 'Paleta de comandos'],
          ['/', 'Focar barra de busca'],
          ['F', 'Tela cheia "Tocando Agora"'],
          ['I', 'Picture-in-Picture (PiP)'],
          ['Q', 'Abrir Fila & Histórico'],
          ['?', 'Mostrar / Ocultar esta ajuda'],
          ['Esc', 'Fechar painel ou modal']
        ]
      },
      {
        title: 'Integrações & Fila',
        items: [
          ['O', 'Salvar nota no Obsidian'],
          ['Arrastar', 'Reordenar fila de reprodução']
        ]
      }
    ];

    overlay.innerHTML = `
      <div class="shortcuts-card" role="dialog" aria-modal="true" aria-label="Atalhos de Teclado">
        <button type="button" class="modal-close" id="btnCloseShortcutsOverlay">×</button>
        <h3 class="modal-title">Atalhos de Teclado do Sonora</h3>
        <p style="font-size:12px; color:var(--sonora-text-secondary, #a6acb8);">Controle o player sem tirar as mãos do teclado.</p>
        <div class="shortcuts-sections">
          ${groups.map((g) => `
            <div class="shortcut-group">
              <h4>${esc(g.title)}</h4>
              ${g.items.map(([k, desc]) => `
                <div class="shortcut-row">
                  <span>${esc(desc)}</span>
                  <kbd class="sonora-kbd">${esc(k)}</kbd>
                </div>
              `).join('')}
            </div>
          `).join('')}
        </div>
      </div>
    `;
    overlay.classList.add('open');
    overlay.onclick = (e) => { if (e.target === overlay) closeShortcutsOverlay(); };
    overlay.querySelector('#btnCloseShortcutsOverlay')?.addEventListener('click', closeShortcutsOverlay);
  }

  function closeShortcutsOverlay() {
    const overlay = document.getElementById('shortcutsHelpOverlay');
    featuresState.shortcutsOpen = false;
    if (overlay) overlay.classList.remove('open');
  }

  function toggleShortcutsOverlay() {
    if (featuresState.shortcutsOpen) closeShortcutsOverlay();
    else openShortcutsOverlay();
  }

  function isEditableTarget(target) {
    if (!target) return false;
    const tag = target.tagName;
    return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable;
  }

  function setupGlobalShortcuts() {
    window.addEventListener('keydown', (e) => {
      if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        e.stopPropagation();
        toggleCommandPalette();
        return;
      }

      if (featuresState.commandPaletteOpen) {
        if (e.key === 'Escape') {
          e.preventDefault();
          closeCommandPalette();
        } else if (e.key === 'ArrowDown') {
          e.preventDefault();
          if (featuresState.commandItems.length > 0) {
            featuresState.commandSelectedIdx = (featuresState.commandSelectedIdx + 1) % featuresState.commandItems.length;
            renderPaletteResults(featuresState.commandItems);
            document.querySelector('.cmd-item.selected')?.scrollIntoView({ block: 'nearest' });
          }
        } else if (e.key === 'ArrowUp') {
          e.preventDefault();
          if (featuresState.commandItems.length > 0) {
            featuresState.commandSelectedIdx = (featuresState.commandSelectedIdx - 1 + featuresState.commandItems.length) % featuresState.commandItems.length;
            renderPaletteResults(featuresState.commandItems);
            document.querySelector('.cmd-item.selected')?.scrollIntoView({ block: 'nearest' });
          }
        } else if (e.key === 'Enter') {
          e.preventDefault();
          executeCommandByIndex(featuresState.commandSelectedIdx);
        }
        return;
      }

      if (e.key === 'Escape') {
        if (featuresState.shortcutsOpen) {
          e.preventDefault();
          closeShortcutsOverlay();
          return;
        }
        if (featuresState.fullscreenOpen) {
          e.preventDefault();
          closeFullscreenNowPlaying();
          return;
        }
        const openModal = document.querySelector('.modal-overlay.open');
        if (openModal) {
          e.preventDefault();
          openModal.classList.remove('open');
        }
        return;
      }

      if (isEditableTarget(e.target) || e.ctrlKey || e.metaKey || e.altKey) return;

      if (e.key === '?' || (e.shiftKey && e.code === 'Slash')) {
        e.preventDefault();
        toggleShortcutsOverlay();
      } else if (e.key === '/') {
        e.preventDefault();
        document.getElementById('searchInput')?.focus();
      } else if (e.code === 'KeyF') {
        e.preventDefault();
        toggleFullscreenNowPlaying();
      } else if (e.code === 'KeyI') {
        e.preventDefault();
        window.togglePictureInPicture?.();
      } else if (e.code === 'KeyS') {
        e.preventDefault();
        window.toggleShuffle?.();
      } else if (e.code === 'KeyR') {
        e.preventDefault();
        window.toggleRepeat?.();
      } else if (e.code === 'KeyQ') {
        e.preventDefault();
        window.switchNav?.('queue');
      } else if (e.code === 'ArrowUp' || e.code === 'ArrowDown') {
        e.preventDefault();
        const s = getAppState();
        const player = getPlayer();
        if (!s || !player) return;
        const delta = e.code === 'ArrowUp' ? 0.05 : -0.05;
        const baseVol = s.isMuted ? 0 : (s.savedVolume ?? 0.8);
        const nextVol = Math.min(1, Math.max(0, Math.round((baseVol + delta) * 100) / 100));
        s.isMuted = nextVol === 0;
        player.setVolume?.(nextVol);
        const volEl = document.getElementById('volumeSlider');
        const fsVolEl = document.getElementById('fsVolumeSlider');
        if (volEl) volEl.value = nextVol;
        if (fsVolEl) fsVolEl.value = nextVol;
      }
    }, true);

    document.addEventListener('fullscreenchange', () => {
      if (!document.fullscreenElement && featuresState.fullscreenOpen) {
        closeFullscreenNowPlaying();
      }
    });
  }

  // --------------------------------------------------------------------------
  // 11. HOOKS NÃO DESTRUTIVOS NAS FUNÇÕES GLOBAIS DO CORE
  // --------------------------------------------------------------------------
  function installHooks() {
    const s = getAppState();

    window.showToast = showEnhancedToast;

    const origSwitchNav = window.switchNav;
    if (typeof origSwitchNav === 'function') {
      window.switchNav = function (viewName) {
        origSwitchNav(viewName);
        if (viewName === 'retrospective') {
          const viewEl = document.getElementById('viewRetrospective');
          if (viewEl && !viewEl.classList.contains('active')) {
            document.querySelectorAll('.view-container').forEach((v) => v.classList.remove('active'));
            document.querySelectorAll('.nav-item').forEach((n) => n.classList.remove('active'));
            viewEl.classList.add('active');
            document.getElementById('navRetrospective')?.classList.add('active');
            renderRetrospectiveView();
          }
        }
      };
    }

    const origRenderQueue = window.renderQueueContent;
    if (typeof origRenderQueue === 'function') {
      window.renderQueueContent = function () {
        origRenderQueue();
        enhanceQueueTable();
        updateSidebarNextQueue();
      };
    }

    const origClearQueue = window.clearQueue;
    if (typeof origClearQueue === 'function') {
      window.clearQueue = function () {
        const curState = getAppState();
        if (!curState) return origClearQueue();
        const baseIndex = Math.max(0, curState.currentIndex + 1);
        const removedUpcoming = curState.activeQueue.slice(baseIndex);
        if (removedUpcoming.length === 0) {
          showEnhancedToast('A fila já está vazia.', 'info');
          return;
        }
        curState.activeQueue = curState.currentTrack ? [curState.currentTrack] : [];
        curState.currentIndex = curState.currentTrack ? 0 : -1;
        window.renderQueueContent?.();
        updateSidebarNextQueue();

        showEnhancedToast(`Fila esvaziada (${removedUpcoming.length} faixa(s))`, {
          type: 'info',
          actionLabel: 'Desfazer',
          onAction: () => {
            curState.activeQueue.push(...removedUpcoming);
            window.renderQueueContent?.();
            updateSidebarNextQueue();
            showEnhancedToast('Fila restaurada');
          }
        });
      };
    }

    const origOpenPlaylistDetail = window.openPlaylistDetail;
    if (typeof origOpenPlaylistDetail === 'function') {
      window.openPlaylistDetail = function (plId) {
        origOpenPlaylistDetail(plId);
        const delBtn = document.getElementById('btnDeletePlaylist');
        if (delBtn) delBtn.style.display = '';
        enhancePlaylistTable();
      };
    }

    const origOpenLiked = window.openLikedSongsView;
    if (typeof origOpenLiked === 'function') {
      window.openLikedSongsView = function () {
        origOpenLiked();
        enhancePlaylistTable();
      };
    }

    if (typeof window.renderSidebarPlaylists === 'function') {
      window.renderSidebarPlaylists = function () {
        enhanceSidebarPlaylists();
      };
    }

    const player = getPlayer();
    if (player && typeof player.play === 'function' && !player.__sonoraFeaturesWrapped) {
      const origPlay = player.play.bind(player);
      player.play = function (track) {
        recordPlayEvent(track);
        const result = origPlay(track);
        updateSidebarNextQueue();
        if (featuresState.fullscreenOpen) renderFullscreenNowPlaying();
        if (s && s.currentView === 'retrospective') renderRetrospectiveView();
        return result;
      };
      player.__sonoraFeaturesWrapped = true;
    }

    const origUpdateNowPlaying = window.updateNowPlayingBar;
    if (typeof origUpdateNowPlaying === 'function') {
      window.updateNowPlayingBar = function (track, isNewPlay) {
        origUpdateNowPlaying(track, isNewPlay);
        updateSidebarNextQueue();
        updateSidebarLiveLyrics(0);
        if (featuresState.fullscreenOpen) renderFullscreenNowPlaying();
      };
    }

    const origUpdatePlayBtn = window.updatePlayButton;
    if (typeof origUpdatePlayBtn === 'function') {
      window.updatePlayButton = function () {
        origUpdatePlayBtn();
        syncFullscreenControls();
      };
    }

    const origFetchLyrics = window.fetchLyrics;
    if (typeof origFetchLyrics === 'function') {
      window.fetchLyrics = async function (track) {
        const res = await origFetchLyrics(track);
        updateSidebarLiveLyrics(0);
        if (featuresState.fullscreenOpen) renderFullscreenLyricsLines();
        return res;
      };
    }

    const origSyncLyrics = window.syncLyrics;
    if (typeof origSyncLyrics === 'function') {
      window.syncLyrics = function (currentTime) {
        origSyncLyrics(currentTime);
        updateSidebarLiveLyrics(currentTime);
        syncFullscreenProgress();
      };
    }
  }

  // --------------------------------------------------------------------------
  // 12. INICIALIZAÇÃO & EXPOSIÇÃO GLOBAL
  // --------------------------------------------------------------------------
  function initFeatures() {
    if (featuresState.initialized) return;
    featuresState.initialized = true;

    injectBaseStyles();
    loadSidebarPrefs();
    ensureDomMounts();
    installHooks();
    setupGlobalShortcuts();
    startPlaytimeTicker();

    enhanceSidebarPlaylists();
    updateSidebarNextQueue();
    updateSidebarLiveLyrics(0);
    fetchOfflineDownloads();

    setInterval(syncFullscreenProgress, 350);

    window.addEventListener('online', () => {
      updateOfflineStatusUI();
      showEnhancedToast('Conexão restaurada — modo online ativo');
    });
    window.addEventListener('offline', () => {
      updateOfflineStatusUI();
      showEnhancedToast('Sem internet — Modo Offline ativo. Clique em Offline para tocar /downloads/', 'info');
    });
  }

  // Instala showToast aprimorado imediatamente para chamadas síncronas precoces
  window.showToast = showEnhancedToast;

  window.openCommandPalette = openCommandPalette;
  window.closeCommandPalette = closeCommandPalette;
  window.toggleCommandPalette = toggleCommandPalette;
  window.openShortcutsOverlay = openShortcutsOverlay;
  window.closeShortcutsOverlay = closeShortcutsOverlay;
  window.toggleShortcutsOverlay = toggleShortcutsOverlay;
  window.openFullscreenNowPlaying = openFullscreenNowPlaying;
  window.closeFullscreenNowPlaying = closeFullscreenNowPlaying;
  window.toggleFullscreenNowPlaying = toggleFullscreenNowPlaying;
  window.renderRetrospectiveView = renderRetrospectiveView;
  window.toggleSidebarDensity = toggleSidebarDensity;
  window.cycleSidebarRail = cycleSidebarRail;
  window.togglePinLibraryItem = togglePinLibraryItem;
  window.toggleOfflineFilter = toggleOfflineFilter;
  window.removeTrackFromQueue = removeTrackFromQueue;
  window.removeTrackFromPlaylist = removeTrackFromPlaylist;
  window.SonoraFeatures = {
    init: initFeatures,
    recordPlayEvent,
    computeRetrospectiveStats,
    renderRetrospectiveView,
    toggleFullscreenNowPlaying,
    openCommandPalette,
    toggleShortcutsOverlay,
    toggleOfflineFilter,
    cycleSidebarRail
  };

  if (document.readyState === 'loading') {
    window.addEventListener('DOMContentLoaded', initFeatures);
  } else {
    initFeatures();
  }
})();
