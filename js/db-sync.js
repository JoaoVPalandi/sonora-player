// Sonora Player — SonoraDB Sync & Downloads Offline (dono: @accounts)
(function () {
  'use strict';

  const SYNC_DEBOUNCE_MS = 1200;
  const DATA_STORAGE_KEYS = [
    'sonora_likes',
    'sonora_playlists',
    'sonora_history',
    'sonora_eq',
    'sonora_active_user',
    'sonora_users',
    'sonora_ai_dna'
  ];

  let syncTimer = null;
  let syncEpoch = 0;
  let isDirty = false;
  let isSyncing = false;
  let isDownloading = false;
  let downloadedTracks = [];

  function setSyncBadge(text, color) {
    const badge = document.getElementById('dbSyncStatusBadge');
    if (!badge) return;
    badge.textContent = text;
    if (color) badge.style.color = color;
  }

  function formatBytes(bytes) {
    const num = Number(bytes) || 0;
    if (num <= 0) return '0 KB';
    if (num < 1024 * 1024) return Math.max(1, Math.round(num / 1024)) + ' KB';
    return (num / (1024 * 1024)).toFixed(1) + ' MB';
  }

  function updateDbStatsUI() {
    if (!window.state) return;
    const u = window.state.currentUser;
    const isAuth = Boolean(u && u.isAuthenticated);

    const usersEl = document.getElementById('dbStatUsers');
    const tracksEl = document.getElementById('dbStatTracks');
    const playlistsEl = document.getElementById('dbStatPlaylists');
    const downloadsEl = document.getElementById('dbStatDownloads');
    const statDownloadedTotal = document.getElementById('statDownloadedTotal');

    if (usersEl) {
      usersEl.textContent = isAuth ? (u.displayName || u.email || 'Autenticado') : 'Convidado';
    }
    if (tracksEl) {
      const uniqueTrackIds = new Set();
      (window.state.likedTracks || []).forEach(t => { if (t && t.id) uniqueTrackIds.add(t.id); });
      (window.state.history || []).forEach(t => { if (t && t.id) uniqueTrackIds.add(t.id); });
      (window.state.playlists || []).forEach(pl => {
        (pl && pl.tracks || []).forEach(t => { if (t && t.id) uniqueTrackIds.add(t.id); });
      });
      tracksEl.textContent = String(uniqueTrackIds.size);
    }
    if (playlistsEl) {
      playlistsEl.textContent = String((window.state.playlists || []).length);
    }
    if (downloadsEl) {
      downloadsEl.textContent = String(downloadedTracks.length);
    }
    if (statDownloadedTotal) {
      statDownloadedTotal.textContent = String(downloadedTracks.length);
    }
  }

  function writeStateToLocalStorage() {
    if (!window.state) return;
    try {
      localStorage.setItem('sonora_likes', JSON.stringify(window.state.likedTracks || []));
      localStorage.setItem('sonora_playlists', JSON.stringify(window.state.playlists || []));
      localStorage.setItem('sonora_history', JSON.stringify(window.state.history || []));
      localStorage.setItem('sonora_eq', JSON.stringify(window.state.eqGains || [0, 0, 0, 0, 0]));
      localStorage.setItem('sonora_active_user', JSON.stringify(window.state.currentUser || {}));
      localStorage.removeItem('sonora_users');
    } catch (_) {}
  }

  function buildStatePayload() {
    const s = window.state || {};
    const u = s.currentUser || {};
    return {
      version: 2,
      userId: u.isAuthenticated && u.id ? u.id : 'guest',
      bio: typeof u.bio === 'string' ? u.bio : '',
      likedTracks: Array.isArray(s.likedTracks) ? s.likedTracks : [],
      playlists: Array.isArray(s.playlists) ? s.playlists : [],
      history: Array.isArray(s.history) ? s.history : [],
      eqGains: Array.isArray(s.eqGains) ? s.eqGains : [0, 0, 0, 0, 0],
      updatedAt: new Date().toISOString()
    };
  }

  function refreshAllViewsAfterStateChange() {
    if (typeof window.renderSidebarPlaylists === 'function') window.renderSidebarPlaylists();
    if (typeof window.renderLibraryCards === 'function') window.renderLibraryCards();
    if (typeof window.renderQueueContent === 'function') window.renderQueueContent();
    if (typeof window.updateProfileUI === 'function') window.updateProfileUI();
    if (window.state && window.state.currentView === 'home' && typeof window.renderTracksTable === 'function') {
      window.renderTracksTable(window.state.activeQueue || [], 'homeTracksContainer');
    }
    if (window.SonoraAIAgent && typeof window.SonoraAIAgent.recomputeDNA === 'function') {
      try { window.SonoraAIAgent.recomputeDNA(); } catch (_) {}
    }
    if (window.state && Array.isArray(window.state.eqGains)) {
      for (let i = 0; i < 5; i++) {
        const g = Number(window.state.eqGains[i]) || 0;
        const slider = document.getElementById('eqBand' + i);
        const label = document.getElementById('eqLabel' + i);
        if (slider) slider.value = String(g);
        if (label) label.textContent = (g > 0 ? '+' : '') + g + ' dB';
      }
      if (window.SonoraAudioFX && typeof window.SonoraAudioFX.applyEqGains === 'function') {
        try { window.SonoraAudioFX.applyEqGains(window.state.eqGains); } catch (_) {}
      }
    }
    updateDbStatsUI();
  }

  function cancelPendingSync() {
    if (syncTimer) {
      clearTimeout(syncTimer);
      syncTimer = null;
    }
    syncEpoch += 1;
  }

  function resetLocalUserState() {
    cancelPendingSync();
    isDirty = false;

    if (window.state) {
      window.state.likedTracks = [];
      window.state.playlists = [];
      window.state.history = [];
      window.state.eqGains = [0, 0, 0, 0, 0];
      window.state.currentPlaylistId = null;
      window.state.pendingAddToTrack = null;
    }

    DATA_STORAGE_KEYS.forEach((key) => {
      try { localStorage.removeItem(key); } catch (_) {}
    });

    setSyncBadge('Trocando conta...', 'var(--sp-subtext, #a7a7a7)');
    refreshAllViewsAfterStateChange();
  }

  function scheduleSync() {
    isDirty = true;
    setSyncBadge('Pendente...', '#f59e0b');
    updateDbStatsUI();
    if (syncTimer) clearTimeout(syncTimer);
    const epochAtSchedule = syncEpoch;
    syncTimer = setTimeout(() => {
      syncTimer = null;
      if (epochAtSchedule !== syncEpoch) return;
      syncToBackend(false);
    }, SYNC_DEBOUNCE_MS);
  }

  async function syncToBackend(manual) {
    if (syncTimer) {
      clearTimeout(syncTimer);
      syncTimer = null;
    }

    const epochAtStart = syncEpoch;
    if (isSyncing && !manual) {
      scheduleSync();
      return false;
    }

    isSyncing = true;
    setSyncBadge('Sincronizando...', 'var(--sp-subtext, #a7a7a7)');

    try {
      const payload = buildStatePayload();
      const resp = await fetch('/api/db/state', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });

      if (epochAtStart !== syncEpoch) {
        return false;
      }

      if (!resp.ok) {
        setSyncBadge('Erro ao sincronizar', 'var(--sonora-danger, #e05a5a)');
        if (manual && typeof window.showToast === 'function') {
          window.showToast('Não foi possível sincronizar o SonoraDB.', 'error');
        }
        return false;
      }

      isDirty = false;
      setSyncBadge('Sincronizado', 'var(--sonora-success, #46b484)');
      updateDbStatsUI();
      if (manual && typeof window.showToast === 'function') {
        window.showToast('SonoraDB sincronizado com sucesso!');
      }
      return true;
    } catch (_) {
      if (epochAtStart === syncEpoch) {
        setSyncBadge('Offline / Local', '#f59e0b');
        if (manual && typeof window.showToast === 'function') {
          window.showToast('Erro de rede ao sincronizar SonoraDB.', 'error');
        }
      }
      return false;
    } finally {
      isSyncing = false;
    }
  }

  async function flushBeforeUserSwitch() {
    if (syncTimer) {
      clearTimeout(syncTimer);
      syncTimer = null;
    }
    if (isDirty) {
      await syncToBackend(false);
    }
    cancelPendingSync();
  }

  async function loadFromBackend(options) {
    const opts = options || {};
    const clearLocalFirst = Boolean(opts.clearLocalFirst);

    cancelPendingSync();
    const epochAtStart = syncEpoch;

    if (clearLocalFirst && window.state) {
      window.state.likedTracks = [];
      window.state.playlists = [];
      window.state.history = [];
      window.state.eqGains = [0, 0, 0, 0, 0];
      ['sonora_likes', 'sonora_playlists', 'sonora_history', 'sonora_eq'].forEach((k) => {
        try { localStorage.removeItem(k); } catch (_) {}
      });
    }

    setSyncBadge('Carregando...', 'var(--sp-subtext, #a7a7a7)');

    try {
      const resp = await fetch('/api/db/state', {
        method: 'GET',
        credentials: 'same-origin'
      });

      if (epochAtStart !== syncEpoch) return false;
      if (!resp.ok) {
        setSyncBadge('Local', '#f59e0b');
        refreshAllViewsAfterStateChange();
        return false;
      }

      const data = await resp.json();
      if (epochAtStart !== syncEpoch) return false;

      const hasServerData = data && typeof data === 'object' && Object.keys(data).length > 0;
      if (window.state) {
        if (hasServerData) {
          window.state.likedTracks = Array.isArray(data.likedTracks) ? data.likedTracks : [];
          window.state.playlists = Array.isArray(data.playlists) ? data.playlists : [];
          window.state.history = Array.isArray(data.history) ? data.history : [];
          window.state.eqGains = Array.isArray(data.eqGains) && data.eqGains.length === 5
            ? data.eqGains
            : [0, 0, 0, 0, 0];
          if (window.state.currentUser && typeof data.bio === 'string') {
            window.state.currentUser.bio = data.bio;
          }
          writeStateToLocalStorage();
        } else if (clearLocalFirst) {
          writeStateToLocalStorage();
        }
      }

      isDirty = false;
      setSyncBadge('Sincronizado', 'var(--sonora-success, #46b484)');
      refreshAllViewsAfterStateChange();
      return true;
    } catch (_) {
      if (epochAtStart === syncEpoch) {
        setSyncBadge('Offline / Local', '#f59e0b');
        refreshAllViewsAfterStateChange();
      }
      return false;
    }
  }

  async function refreshDownloads(render) {
    try {
      const resp = await fetch('/api/db/downloads', {
        method: 'GET',
        credentials: 'same-origin'
      });
      if (!resp.ok) return downloadedTracks;
      const data = await resp.json();
      if (data && Array.isArray(data.downloads)) {
        downloadedTracks = data.downloads.map((d) => ({
          id: d.id || ('dl_' + (d.fileName || '')),
          title: d.title || d.fileName || 'Faixa Baixada',
          artist: d.artist || 'Sonora Offline',
          album: 'Baixadas (Offline)',
          cover: d.cover || '',
          rawCover: d.cover || '',
          audioUrl: d.localUrl || d.url || '',
          localUrl: d.localUrl || d.url || '',
          fileName: d.fileName || '',
          size: d.size || 0,
          downloadedAt: d.downloadedAt || d.date || '',
          durationSec: 210,
          source: 'offline'
        }));
      }
    } catch (_) {}

    updateDbStatsUI();
    if (render !== false) {
      renderDownloadsSection();
    }
    return downloadedTracks;
  }

  function renderDownloadsSection() {
    const container = document.getElementById('libraryDownloadedTracksContainer');
    if (!container || !window.state) return;

    const tab = window.state.libraryTab || 'all';
    if (tab === 'downloaded') {
      const grid = document.getElementById('libraryCardsGrid');
      if (grid) grid.innerHTML = '';
    }
    if (tab !== 'downloaded' && tab !== 'all') {
      container.innerHTML = '';
      return;
    }

    const esc = typeof window.escapeHtml === 'function'
      ? window.escapeHtml
      : (s) => String(s || '').replace(/[&<>"']/g, (m) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m]));

    const safeCoverFn = typeof window.sanitizeCoverUrl === 'function'
      ? window.sanitizeCoverUrl
      : (u) => u || '';

    if (downloadedTracks.length === 0) {
      if (tab === 'downloaded') {
        container.innerHTML = `
          <div class="status-msg" style="margin-top:20px;">
            Nenhuma música baixada offline ainda. Use o botão "Baixar Música" no player para salvar faixas em <code>downloads/</code>.
          </div>
        `;
      } else {
        container.innerHTML = '';
      }
      return;
    }

    let html = `
      <div class="section-header" style="margin-top:24px;">
        <div>
          <h3 class="section-title">Baixadas (Offline)</h3>
          <p class="section-subtitle">${downloadedTracks.length} faixa(s) salvas localmente em <code>downloads/</code></p>
        </div>
        <button class="btn btn-secondary" style="font-size:12px;" onclick="SonoraDB.refreshDownloads(true)">Atualizar Lista</button>
      </div>
      <table class="tracks-table">
        <thead>
          <tr>
            <th class="col-idx">#</th>
            <th>Título</th>
            <th>Arquivo</th>
            <th style="text-align:right;">Tamanho</th>
            <th class="col-dur">Modo</th>
          </tr>
        </thead>
        <tbody>
    `;

    downloadedTracks.forEach((track, idx) => {
      const isCurrent = window.state.currentTrack &&
        (window.state.currentTrack.localUrl === track.localUrl || window.state.currentTrack.id === track.id);
      const coverSrc = safeCoverFn(track.cover, track.title, track.artist);

      html += `
        <tr class="track-row ${isCurrent ? 'playing' : ''}" onclick="playDownloadedTrack(${idx})">
          <td class="col-idx">
            <span class="track-num">${idx + 1}</span>
            <svg class="track-play-ic" viewBox="0 0 24 24"><path d="M8 5v14l11-7z"/></svg>
          </td>
          <td>
            <div class="track-info-cell">
              <img class="track-cover" referrerpolicy="no-referrer"
                   data-raw="${esc(track.rawCover || '')}"
                   data-title="${esc(track.title)}"
                   data-artist="${esc(track.artist)}"
                   src="${coverSrc}"
                   alt="Capa"
                   onerror="handleCoverError(this)">
              <div class="track-meta">
                <span class="track-title">${esc(track.title)}</span>
                <span class="track-artist">${esc(track.artist)}</span>
              </div>
            </div>
          </td>
          <td class="track-album">${esc(track.fileName || '')}</td>
          <td style="text-align:right; color:var(--sp-subtext); font-size:12px;">${esc(formatBytes(track.size))}</td>
          <td class="col-dur"><span class="hero-pill" style="font-size:10px; padding:2px 8px;">Offline</span></td>
        </tr>
      `;
    });

    html += '</tbody></table>';
    container.innerHTML = html;
  }

  function playDownloadedTrack(index) {
    const track = downloadedTracks[index];
    if (!track || !window.state) return;

    window.state.activeQueue = downloadedTracks.map((t) => ({
      ...t,
      audioUrl: t.localUrl,
      source: 'offline'
    }));
    window.state.currentIndex = index;

    if (typeof window.playTrackFromQueue === 'function') {
      window.playTrackFromQueue(index);
    } else if (window.UnifiedPlayer && typeof window.UnifiedPlayer.play === 'function') {
      window.UnifiedPlayer.play(window.state.activeQueue[index]);
    }
    renderDownloadsSection();
  }

  async function downloadCurrentTrack() {
    if (!window.state || !window.state.currentTrack) {
      if (typeof window.showToast === 'function') {
        window.showToast('Nenhuma música tocando para baixar.', 'error');
      }
      return null;
    }

    const track = window.state.currentTrack;
    const rawAudio = track.audioUrl || '';
    if (rawAudio.startsWith('blob:')) {
      if (typeof window.showToast === 'function') {
        window.showToast('Esta faixa já é um arquivo local do seu computador.');
      }
      return null;
    }
    if (rawAudio.startsWith('/downloads/') || track.source === 'offline') {
      if (typeof window.showToast === 'function') {
        window.showToast('Esta faixa já está salva para modo offline.');
      }
      return null;
    }
    if (isDownloading) {
      if (typeof window.showToast === 'function') {
        window.showToast('Já existe um download em andamento...');
      }
      return null;
    }

    isDownloading = true;
    if (typeof window.showToast === 'function') {
      window.showToast(`Baixando "${track.title}" para modo offline...`);
    }

    try {
      const params = new URLSearchParams();
      if (rawAudio) params.set('url', rawAudio);
      if (track.title) params.set('title', track.title);
      if (track.artist) params.set('artist', track.artist);
      if (track.id) params.set('id', String(track.id));
      if (track.cover && !String(track.cover).startsWith('data:')) {
        params.set('cover', track.cover);
      }

      const resp = await fetch('/api/download?' + params.toString(), {
        method: 'GET',
        credentials: 'same-origin',
        headers: { 'Accept': 'application/json' }
      });

      const data = await resp.json().catch(() => null);
      if (!resp.ok || !data || !data.ok) {
        const msg = (data && data.error) || 'Não foi possível baixar esta música.';
        if (typeof window.showToast === 'function') {
          window.showToast(msg, 'error');
        }
        return null;
      }

      await refreshDownloads(true);
      if (typeof window.updateProfileUI === 'function') window.updateProfileUI();
      if (typeof window.showToast === 'function') {
        window.showToast(`Salva offline: ${data.fileName || track.title}`);
      }
      return data;
    } catch (_) {
      if (typeof window.showToast === 'function') {
        window.showToast('Erro de rede ao baixar a música.', 'error');
      }
      return null;
    } finally {
      isDownloading = false;
    }
  }

  // Hook saveStorage so any state mutation schedules a debounced sync automatically
  if (typeof window.saveStorage === 'function' && !window.saveStorage.__sonoraDbWrapped) {
    const originalSaveStorage = window.saveStorage;
    const wrappedSaveStorage = function () {
      originalSaveStorage();
      try { localStorage.removeItem('sonora_users'); } catch (_) {}
      scheduleSync();
    };
    wrappedSaveStorage.__sonoraDbWrapped = true;
    window.saveStorage = wrappedSaveStorage;
  }

  // Ensure library tabs render downloaded tracks cleanly even before app.js hook updates
  if (typeof window.setLibraryTab === 'function' && !window.setLibraryTab.__sonoraDbWrapped) {
    const originalSetLibraryTab = window.setLibraryTab;
    const wrappedSetLibraryTab = function (tab, el) {
      originalSetLibraryTab(tab, el);
      if (tab === 'downloaded') {
        refreshDownloads(true);
      } else {
        renderDownloadsSection();
      }
    };
    wrappedSetLibraryTab.__sonoraDbWrapped = true;
    window.setLibraryTab = wrappedSetLibraryTab;
  }

  window.SonoraDB = {
    scheduleSync,
    cancelPendingSync,
    flushBeforeUserSwitch,
    resetLocalUserState,
    syncToBackend,
    loadFromBackend,
    refreshDownloads,
    renderDownloadsSection,
    getDownloads: () => downloadedTracks.slice(),
    updateStats: updateDbStatsUI
  };

  window.downloadCurrentTrack = downloadCurrentTrack;
  window.playDownloadedTrack = playDownloadedTrack;
})();
