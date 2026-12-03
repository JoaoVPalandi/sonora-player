// =========================================================================
// 1. UTILITÁRIOS DE SEGURANÇA E HIGIENIZAÇÃO DEFENSIVA
// =========================================================================
function isSafeUrl(url) {
  if (!url || typeof url !== 'string') return false;
  const raw = url.trim();
  const lower = raw.toLowerCase();
  if (lower.includes('..')) return false;
  return lower.startsWith('https://') ||
         lower.startsWith('http://') ||
         lower.startsWith('blob:') ||
         lower.startsWith('data:image/') ||
         lower.startsWith('assets/') ||
         lower.startsWith('/api/avatar/') ||
         lower.startsWith('/downloads/');
}

function escapeHtml(str) {
  return String(str == null ? '' : str).replace(/[&<>"']/g, (m) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;'
  }[m]));
}

function sanitizeCoverUrl(url, title, artist) {
  if (isSafeUrl(url)) return url;
  return generateVinylSvg(title, artist);
}

function generateVinylSvg(title, artist) {
  const cleanTitle = (title || '').replace(/[^\w\s-]/gi, '').substring(0, 40);
  const cleanArtist = (artist || 'Sonora').replace(/[^\w\s-]/gi, '').substring(0, 30);
  const hash = (cleanTitle + cleanArtist).split('').reduce((acc, char) => acc + char.charCodeAt(0), 0);
  const hue1 = (hash * 37) % 360;
  const hue2 = (hue1 + 45) % 360;

  const svgXml = `<svg xmlns="http://www.w3.org/2000/svg" width="300" height="300" viewBox="0 0 300 300"><defs><linearGradient id="g" x1="0%" y1="0%" x2="100%" y2="100%"><stop offset="0%" stop-color="hsl(${hue1}, 70%, 45%)"/><stop offset="100%" stop-color="hsl(${hue2}, 85%, 25%)"/></linearGradient></defs><rect width="300" height="300" fill="url(#g)"/><circle cx="150" cy="150" r="105" fill="#121212" stroke="#282828" stroke-width="4"/><circle cx="150" cy="150" r="85" fill="none" stroke="#1f1f1f" stroke-width="1.5"/><circle cx="150" cy="150" r="65" fill="none" stroke="#1a1a1a" stroke-width="1.5"/><circle cx="150" cy="150" r="42" fill="#e59a3c"/><circle cx="150" cy="150" r="12" fill="#121212"/><text x="150" y="278" font-family="sans-serif" font-size="12" font-weight="bold" fill="#ffffff" text-anchor="middle" opacity="0.9">${escapeHtml(cleanArtist)}</text></svg>`;

  return `data:image/svg+xml;utf8,${encodeURIComponent(svgXml)}`;
}

function handleCoverError(imgElement) {
  if (!imgElement) return;
  if (!imgElement.dataset.triedRaw && imgElement.dataset.raw && isSafeUrl(imgElement.dataset.raw)) {
    imgElement.dataset.triedRaw = '1';
    imgElement.src = imgElement.dataset.raw;
  } else {
    const title = imgElement.dataset.title || 'Sonora';
    const artist = imgElement.dataset.artist || 'Player';
    imgElement.src = generateVinylSvg(title, artist);
  }
}

function getProxiedAudioUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return '';
  const trimmed = rawUrl.trim();
  const lower = trimmed.toLowerCase();
  if (
    lower.startsWith('blob:') ||
    lower.startsWith('data:') ||
    lower.startsWith('/downloads/') ||
    lower.startsWith('/api/') ||
    lower.startsWith('assets/') ||
    lower.startsWith('http://127.0.0.1') ||
    lower.startsWith('http://localhost')
  ) {
    return trimmed;
  }
  if (window.location.protocol.startsWith('http') && (lower.startsWith('https://') || lower.startsWith('http://'))) {
    return `/api/proxy-media?url=${encodeURIComponent(trimmed)}`;
  }
  return trimmed;
}

// =========================================================================
// 2. ESTADO GLOBAL DA APLICAÇÃO SONORA
// =========================================================================
const state = {
  currentView: 'home',
  activeQueue: [],
  currentIndex: -1,
  currentTrack: null,
  isPlaying: false,
  isShuffle: false,
  isRepeat: 0,
  savedVolume: 0.8,
  isMuted: false,
  preferredEngine: 'youtube', // 'youtube' | 'hd'
  rightSidebarCollapsed: false,
  crossfadeSec: 0,
  likedTracks: [],
  playlists: [],
  history: [],
  localTracks: [],
  currentPlaylistId: null,
  searchTimeout: null,
  searchFilter: 'all',
  libraryTab: 'all',
  queueTab: 'queue',
  pendingAddToTrack: null,
  authMode: 'login',
  currentUser: {
    id: null,
    email: null,
    displayName: 'Convidado',
    bio: '',
    avatarUrl: null,
    isAuthenticated: false,
    createdAt: null
  },
  currentLyrics: [],
  lyricsActiveIndex: -1,
  eqGains: [0, 0, 0, 0, 0]
};

window.state = state;
window.renderedTrackLists = window.renderedTrackLists || {};

// DOM Elements
const audio = document.getElementById('audioEngine');
const playPauseBtn = document.getElementById('playPauseBtn');
const playPauseIcon = document.getElementById('playPauseIcon');
const seekSlider = document.getElementById('seekSlider');
const volumeSlider = document.getElementById('volumeSlider');
const currTimeLabel = document.getElementById('currTimeLabel');
const totalTimeLabel = document.getElementById('totalTimeLabel');
const nowPlayingTitle = document.getElementById('nowPlayingTitle');
const nowPlayingArtist = document.getElementById('nowPlayingArtist');
const nowPlayingCover = document.getElementById('nowPlayingCover');
const nowPlayingHeart = document.getElementById('nowPlayingHeart');
const nowPlayingSource = document.getElementById('nowPlayingSource');
const searchInput = document.getElementById('searchInput');
const searchClear = document.getElementById('searchClear');

window.audio = audio;

let ytPlayerInstance = null;
let isYtReady = false;
let ytProgressInterval = null;
let pendingYtTrack = null;
let latestSearchSeq = 0;

// Catálogo Inicial em Alta com Áudio Garantido e IDs Reais
const defaultTopTracks = [
  {
    id: 'top_1',
    title: 'Blinding Lights',
    artist: 'The Weeknd',
    album: 'After Hours',
    cover: 'https://i.ytimg.com/vi/4NRXx6U8ABQ/hqdefault.jpg',
    rawCover: 'https://i.ytimg.com/vi/4NRXx6U8ABQ/mqdefault.jpg',
    durationSec: 200,
    source: 'youtube',
    ytId: '4NRXx6U8ABQ',
    ytQuery: 'The Weeknd - Blinding Lights Official Audio',
    audioUrl: 'https://audio-ssl.itunes.apple.com/itunes-assets/AudioPreview115/v4/6c/4d/93/6c4d93ee-a01c-6d1d-0453-6a978f8b8ff7/mzaf_11306359522439564883.plus.aac.p.m4a'
  },
  {
    id: 'top_2',
    title: 'Bohemian Rhapsody',
    artist: 'Queen',
    album: 'A Night at the Opera',
    cover: 'https://i.ytimg.com/vi/fJ9rUzIMcZQ/hqdefault.jpg',
    rawCover: 'https://i.ytimg.com/vi/fJ9rUzIMcZQ/mqdefault.jpg',
    durationSec: 354,
    source: 'youtube',
    ytId: 'fJ9rUzIMcZQ',
    ytQuery: 'Queen - Bohemian Rhapsody Official Audio',
    audioUrl: 'https://audio-ssl.itunes.apple.com/itunes-assets/AudioPreview115/v4/3d/bd/a2/3dbda22d-2092-23c2-d355-635677864455/mzaf_12411832128765275817.plus.aac.p.m4a'
  },
  {
    id: 'top_3',
    title: 'Starboy (feat. Daft Punk)',
    artist: 'The Weeknd',
    album: 'Starboy',
    cover: 'https://i.ytimg.com/vi/34Na4j8AVgA/hqdefault.jpg',
    rawCover: 'https://i.ytimg.com/vi/34Na4j8AVgA/mqdefault.jpg',
    durationSec: 230,
    source: 'youtube',
    ytId: '34Na4j8AVgA',
    ytQuery: 'The Weeknd - Starboy Official Audio',
    audioUrl: 'https://audio-ssl.itunes.apple.com/itunes-assets/AudioPreview115/v4/09/b8/00/09b8004f-1ffb-d360-19ee-6cf1be5e5a95/mzaf_17799197815234988775.plus.aac.p.m4a'
  },
  {
    id: 'top_4',
    title: 'Viva La Vida',
    artist: 'Coldplay',
    album: 'Viva La Vida or Death and All His Friends',
    cover: 'https://i.ytimg.com/vi/dvgZkm1xWPE/hqdefault.jpg',
    rawCover: 'https://i.ytimg.com/vi/dvgZkm1xWPE/mqdefault.jpg',
    durationSec: 242,
    source: 'youtube',
    ytId: 'dvgZkm1xWPE',
    ytQuery: 'Coldplay - Viva La Vida Official Audio',
    audioUrl: 'https://audio-ssl.itunes.apple.com/itunes-assets/AudioPreview125/v4/48/43/6e/48436eb1-d142-2d83-4a1e-8e3b26c6d059/mzaf_10017056633633851571.plus.aac.p.m4a'
  },
  {
    id: 'top_5',
    title: 'In The End',
    artist: 'Linkin Park',
    album: 'Hybrid Theory',
    cover: 'https://i.ytimg.com/vi/eVTXPUF4Oz4/hqdefault.jpg',
    rawCover: 'https://i.ytimg.com/vi/eVTXPUF4Oz4/mqdefault.jpg',
    durationSec: 216,
    source: 'youtube',
    ytId: 'eVTXPUF4Oz4',
    ytQuery: 'Linkin Park - In The End Official Audio',
    audioUrl: 'https://audio-ssl.itunes.apple.com/itunes-assets/AudioPreview115/v4/fe/5f/86/fe5f8664-df89-13e6-fa37-8822026ae83c/mzaf_7132924155160868840.plus.aac.p.m4a'
  }
];

function syncEngineModeUI() {
  const isYt = state.preferredEngine === 'youtube';
  const label = document.getElementById('engineModeLabel');
  const btn = document.getElementById('engineModeBtn');
  const badge = document.getElementById('engineStatusBadge');
  if (label) {
    label.textContent = isYt ? 'Faixa Completa (YouTube)' : 'Prévia 30s (Ondas Reais)';
  }
  if (btn) {
    btn.textContent = isYt ? 'YT' : 'HD';
    btn.classList.toggle('active', isYt);
  }
  if (badge) {
    badge.classList.toggle('yt-mode', isYt);
  }
}

function togglePreferredEngineMode() {
  state.preferredEngine = state.preferredEngine === 'hd' ? 'youtube' : 'hd';
  try { localStorage.setItem('sonora_preferred_engine_v2', state.preferredEngine); } catch {}
  syncEngineModeUI();
  showToast(
    state.preferredEngine === 'youtube'
      ? 'Modo Faixa Completa (YouTube) ativado'
      : 'Modo Prévia 30s (Ondas Reais) ativado'
  );
  if (state.currentTrack && state.isPlaying) {
    UnifiedPlayer.play(state.currentTrack);
  }
}

function toggleEngineMode() {
  togglePreferredEngineMode();
}

function applyRightSidebarState() {
  const sidebar = document.getElementById('npRightSidebar');
  const btn = document.getElementById('rightSidebarToggleBtn');
  const coverSlot = document.getElementById('npCoverSlot');
  const playerLeft = document.getElementById('playerLeftSlot');
  const expandBtn = document.getElementById('npCoverExpandBtn');
  const isSidebarOpen = !state.rightSidebarCollapsed;

  if (sidebar) sidebar.classList.toggle('collapsed', !!state.rightSidebarCollapsed);
  if (btn) btn.classList.toggle('active', isSidebarOpen);
  if (coverSlot) coverSlot.classList.toggle('is-collapsed', isSidebarOpen);
  if (playerLeft) playerLeft.classList.toggle('is-cover-collapsed', isSidebarOpen);
  if (expandBtn) {
    expandBtn.setAttribute('aria-expanded', String(isSidebarOpen));
    expandBtn.title = isSidebarOpen ? 'Recolher painel lateral (mostrar capa aqui)' : 'Expandir painel Tocando Agora';
  }
}

function getTrackSourceQualityInfo(track, engineOverride) {
  if (!track) {
    return { label: 'Pronto', sourceType: 'idle', detail: 'Pronto para reproduzir' };
  }
  const engine = engineOverride || UnifiedPlayer?.activeEngine || null;
  const rawUrl = String(track.audioUrl || track.streamUrl || '').toLowerCase();

  if (engine === 'youtube') {
    return { label: 'YouTube', sourceType: 'youtube', detail: 'YouTube Faixa Completa' };
  }
  if (track.source === 'offline' || rawUrl.startsWith('/downloads/')) {
    return { label: 'Offline', sourceType: 'offline', detail: 'Offline (/downloads)' };
  }
  if (track.source === 'local' || rawUrl.startsWith('blob:')) {
    return { label: 'Local', sourceType: 'local', detail: 'Arquivo do PC' };
  }
  if (track.source === 'audius') {
    return { label: 'Audius HD', sourceType: 'audius', detail: 'Audius Free HD' };
  }
  if (rawUrl.includes('dzcdn.net') || track.deezerId) {
    return { label: 'Deezer Preview', sourceType: 'deezer', detail: 'Deezer Preview' };
  }
  if (rawUrl.includes('itunes.apple.com')) {
    return { label: 'Preview HD', sourceType: 'preview', detail: 'Áudio Streaming HD' };
  }
  if (track.ytId && (!track.audioUrl || state.preferredEngine === 'youtube')) {
    return { label: 'YouTube', sourceType: 'youtube', detail: 'YouTube Faixa Completa' };
  }
  return { label: 'Stream HD', sourceType: 'stream', detail: 'Áudio Streaming HD' };
}

function updateSourceQualityBadge(track, engineOverride) {
  const info = getTrackSourceQualityInfo(track, engineOverride);
  const badge = document.getElementById('npQualityBadge');
  if (badge) {
    badge.textContent = info.label;
    badge.dataset.source = info.sourceType;
    badge.title = `Fonte ativa: ${info.detail}`;
  }
  if (nowPlayingSource && (engineOverride || !UnifiedPlayer?.activeEngine)) {
    nowPlayingSource.innerHTML = `<span class="engine-pulse"></span> ${escapeHtml(info.detail)}`;
  }
}

function toggleRightSidebar() {
  state.rightSidebarCollapsed = !state.rightSidebarCollapsed;
  try { localStorage.setItem('sonora_right_sidebar_collapsed', state.rightSidebarCollapsed ? '1' : '0'); } catch {}
  applyRightSidebarState();
}

function mapDeezerTrack(item, idx = 0) {
  const md5 = item?.album?.md5_image;
  const cover600 = md5
    ? `https://e-cdns-images.dzcdn.net/images/cover/${md5}/600x600-000000-80-0-0.jpg`
    : ((item?.album?.cover_xl || item?.album?.cover_big || item?.album?.cover_medium || '').replace(/\d+x\d+/, '600x600'));
  const rawCover = item?.album?.cover_big || item?.album?.cover_medium || '';
  const artistName = item?.artist?.name || 'Artista';
  const trackTitle = item?.title || item?.title_short || 'Sem título';

  return {
    id: `dz_${item.id || idx}`,
    deezerId: item.id,
    title: trackTitle,
    artist: artistName,
    artistId: item?.artist?.id,
    artistPicture: item?.artist?.picture_xl || item?.artist?.picture_big || item?.artist?.picture_medium || '',
    album: item?.album?.title || 'Single',
    cover: cover600,
    rawCover: rawCover,
    durationSec: item.duration || 210,
    bpm: item.bpm || null,
    source: item.preview ? 'audio' : 'youtube',
    ytQuery: `${artistName} - ${trackTitle} Official Audio`,
    audioUrl: item.preview || ''
  };
}

async function loadLiveTopCharts(forceRefresh = false) {
  if (!window.location.protocol.startsWith('http')) return;
  if (forceRefresh) renderSkeletonTracks('homeTracksContainer', 6);
  try {
    const res = await fetch('/api/deezer?endpoint=chart/0/tracks&limit=25');
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const json = await res.json();
    const list = Array.isArray(json.data) ? json.data : [];
    if (list.length === 0) {
      if (forceRefresh) showToast('Charts temporariamente vazios, mantendo catálogo atual');
      return;
    }

    const charts = list.map((item, idx) => mapDeezerTrack(item, idx));
    renderTracksTable(charts, 'homeTracksContainer');

    if (!state.currentTrack || (!state.isPlaying && state.currentIndex <= 0)) {
      state.activeQueue = [...charts];
      if (!state.currentTrack && charts.length > 0) {
        state.currentTrack = charts[0];
        updateNowPlayingBar(charts[0], false);
      }
    }

    if (forceRefresh) {
      showToast(`Top Charts atualizados (${charts.length} faixas HD)!`);
    }
  } catch (err) {
    console.warn('Falha ao carregar Top Charts Deezer:', err);
    if (forceRefresh) {
      showToast('Não foi possível atualizar os charts agora', 'error');
    }
  }
}

function init() {
  (function setupSplash() {
    const sp = document.getElementById('sonoraSplash');
    if (!sp) return;
    const dismiss = () => {
      if (sp.classList.contains('is-hiding') || sp.classList.contains('is-hidden')) return;
      sp.classList.add('is-hiding');
      setTimeout(() => sp.classList.add('is-hidden'), 250);
    };
    sp.addEventListener('click', dismiss);
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape') dismiss(); }, { once: true });
    setTimeout(dismiss, window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 150 : 1200);
  })();

  loadStorage();
  syncEngineModeUI();
  applyRightSidebarState();
  setupYouTubePlayer();
  if (!ytPlayerInstance) {
    let ytRetries = 0;
    const ytRetryTimer = setInterval(() => {
      ytRetries++;
      if (ytPlayerInstance || ytRetries >= 17) {
        clearInterval(ytRetryTimer);
        return;
      }
      if (typeof YT !== 'undefined' && YT.Player) {
        setupYouTubePlayer();
        if (ytPlayerInstance) clearInterval(ytRetryTimer);
      }
    }, 300);
  }
  setupEventListeners();
  updateGreeting();

  state.activeQueue = [...defaultTopTracks];
  renderTracksTable(state.activeQueue, 'homeTracksContainer');
  renderSidebarPlaylists();
  if (typeof window.renderDailyMixes === 'function') window.renderDailyMixes();
  if (typeof window.updateProfileUI === 'function') window.updateProfileUI();

  if (defaultTopTracks.length > 0) {
    updateNowPlayingBar(defaultTopTracks[0], false);
  }

  // Inicializar módulos desacoplados
  window.SonoraArtists?.init?.();
  window.SonoraAIAgent?.init?.();
  window.initAccounts?.();

  // Buscar Top Charts reais da Deezer (capas 600x600)
  loadLiveTopCharts(false);

  // Heartbeat para manter o launcher Desktop C# ativo
  const sendHb = () => {
    if (window.location.protocol.startsWith('http')) {
      fetch('/heartbeat').catch(() => {});
    }
  };
  sendHb();
  setInterval(sendHb, 4000);

  window.addEventListener('beforeunload', () => {
    if (window.location.protocol.startsWith('http')) {
      navigator.sendBeacon('/shutdown?grace=2500');
    }
  });
}

// Inicialização da API do YouTube
window.onYouTubeIframeAPIReady = function() {
  setupYouTubePlayer();
};

function setupYouTubePlayer() {
  if (typeof YT === 'undefined' || !YT.Player) return;
  if (ytPlayerInstance) return;

  try {
    ytPlayerInstance = new YT.Player('ytPlayer', {
      height: '200',
      width: '200',
      playerVars: {
        autoplay: 1,
        controls: 0,
        disablekb: 1,
        fs: 0,
        modestbranding: 1,
        rel: 0,
        origin: window.location.origin || 'http://127.0.0.1:52419'
      },
      events: {
        onReady: () => {
          isYtReady = true;
          ytPlayerInstance.setVolume(state.isMuted ? 0 : state.savedVolume * 100);
          if (pendingYtTrack) {
            const t = pendingYtTrack;
            pendingYtTrack = null;
            UnifiedPlayer.tryYouTube(t);
          }
        },
        onError: (event) => {
          console.warn('YouTube error, tentando próximo ID ou fallback:', event.data);
          const track = state.currentTrack;
          if (track && Array.isArray(track.ytIds)) {
            const nextIdx = (track._ytRetryIdx || 0) + 1;
            if (nextIdx < track.ytIds.length) {
              track._ytRetryIdx = nextIdx;
              track.ytId = track.ytIds[nextIdx];
              UnifiedPlayer.tryYouTube(track);
              return;
            }
          }
          UnifiedPlayer.fallbackToAudio(track);
        },
        onStateChange: (event) => {
          if (UnifiedPlayer.activeEngine !== 'youtube') return;
          if (event.data === YT.PlayerState.CUED && state.isPlaying) {
            try { ytPlayerInstance.playVideo(); } catch {}
          } else if (event.data === YT.PlayerState.PLAYING) {
            state.isPlaying = true;
            updatePlayButton();
            startProgressTracker();
          } else if (event.data === YT.PlayerState.PAUSED) {
            state.isPlaying = false;
            updatePlayButton();
            stopProgressTracker();
          } else if (event.data === YT.PlayerState.ENDED) {
            stopProgressTracker();
            if (state.isRepeat === 2) {
              seekAudio(0);
              unifiedPlay();
            } else {
              playNext();
            }
          }
        }
      }
    });
  } catch (err) {
    console.warn('YouTube Player error:', err);
  }
}

// =========================================================================
// 3. MOTOR DE ÁUDIO UNIFICADO (COM PROXY CORS, MULTI-ID YOUTUBE E FALLBACK)
// =========================================================================
async function resolveYoutubeIds(track) {
  if (!track) return [];
  if (Array.isArray(track.ytIds) && track.ytIds.length > 0) return track.ytIds;
  if (track.ytId) {
    track.ytIds = [track.ytId];
    return track.ytIds;
  }
  if (!window.location.protocol.startsWith('http')) return [];
  const primaryQuery = track.ytQuery || `${track.artist || ''} - ${track.title || ''} audio`.trim();
  const fallbackQuery = `${track.artist || ''} ${track.title || ''}`.trim();
  const queries = fallbackQuery && fallbackQuery !== primaryQuery
    ? [primaryQuery, fallbackQuery]
    : [primaryQuery];
  for (const q of queries) {
    if (!q) continue;
    try {
      const res = await fetch(`/api/yt-search?q=${encodeURIComponent(q)}`);
      if (!res.ok) continue;
      const data = await res.json();
      if (Array.isArray(data.videoIds) && data.videoIds.length > 0) {
        track.ytIds = data.videoIds;
        track.ytId = data.videoIds[0];
        track._ytRetryIdx = 0;
        return track.ytIds;
      }
    } catch (err) {
      console.warn('Erro ao buscar YouTube videoIds:', err);
    }
  }
  return [];
}

const UnifiedPlayer = {
  activeEngine: null, // 'audio' | 'youtube' | null

  _stopOther: function(targetEngine) {
    if (targetEngine !== 'audio') {
      try { audio.pause(); } catch {}
    }
    if (targetEngine !== 'youtube' && ytPlayerInstance && isYtReady) {
      try { ytPlayerInstance.stopVideo(); } catch {}
    }
  },

  _playHtmlAudio: function(track, rawUrl, sourceLabel) {
    this._stopOther('audio');
    this.activeEngine = 'audio';
    window.initWebAudioEqualizer?.();
    const finalUrl = rawUrl.startsWith('blob:') ? rawUrl : getProxiedAudioUrl(rawUrl);
    audio.src = finalUrl;
    audio.volume = state.isMuted ? 0 : state.savedVolume;
    audio.play().then(() => {
      state.isPlaying = true;
      updatePlayButton();
      startProgressTracker();
      window.SonoraAudioFX?.onTrackStart?.(track);
    }).catch(e => {
      console.warn('Erro ao tocar áudio HTML5:', e);
      if (track && (track.ytId || track.ytQuery)) {
        this.tryYouTube(track);
      }
    });
    if (nowPlayingSource) {
      nowPlayingSource.innerHTML = `<span class="engine-pulse"></span> ${escapeHtml(sourceLabel)}`;
    }
    updateSourceQualityBadge(track, 'audio');
  },

  play: async function(track) {
    if (!track) return;
    state.currentTrack = track;
    track._ytRetryIdx = 0;
    addToHistory(track);
    fetchLyrics(track);
    updateNowPlayingBar(track, true);
    window.SonoraVisualizer?.onTrackChange?.(track);

    // 1. Arquivos locais ou offline (/downloads/ ou blob:)
    if (
      track.source === 'local' ||
      track.source === 'offline' ||
      (track.audioUrl && (track.audioUrl.startsWith('blob:') || track.audioUrl.startsWith('/downloads/')))
    ) {
      const label = track.source === 'offline' || (track.audioUrl || '').startsWith('/downloads/')
        ? 'Offline (/downloads)'
        : 'Arquivo do PC';
      this._playHtmlAudio(track, track.audioUrl, label);
      return;
    }

    // 2. Se usuário preferir modo YouTube (faixa completa)
    if (state.preferredEngine === 'youtube') {
      const ids = await resolveYoutubeIds(track);
      if (state.currentTrack !== track) return;
      if (ids.length > 0) {
        this.tryYouTube(track);
        return;
      }
    }

    // 3. Audius Free Stream (faixa completa)
    if (track.source === 'audius' && track.streamUrl) {
      this._playHtmlAudio(track, track.streamUrl, 'Audius Free HD');
      return;
    }

    // 4. Faixa com stream direto (Deezer/iTunes/CDN via proxy CORS)
    if (track.audioUrl) {
      this._playHtmlAudio(track, track.audioUrl, 'Áudio Streaming HD');
      return;
    }

    // 5. YouTube fallback / fonte principal YouTube
    const ids = await resolveYoutubeIds(track);
    if (state.currentTrack !== track) return;
    if (ids.length > 0) {
      this.tryYouTube(track);
    } else {
      showToast('Mídia indisponível para esta faixa', 'error');
    }
  },

  tryYouTube: async function(track) {
    if (!track) track = state.currentTrack;
    if (!track) return;
    if (!track.ytId) {
      await resolveYoutubeIds(track);
    }
    if (state.currentTrack !== track) return;
    if (!track.ytId) {
      this.fallbackToAudio(track);
      return;
    }
    if (!ytPlayerInstance || !isYtReady) {
      pendingYtTrack = track;
      return;
    }
    this._stopOther('youtube');
    this.activeEngine = 'youtube';
    try {
      ytPlayerInstance.loadVideoById({
        videoId: track.ytId,
        startSeconds: 0
      });
      ytPlayerInstance.playVideo();
      ytPlayerInstance.setVolume(state.isMuted ? 0 : state.savedVolume * 100);
      state.isPlaying = true;
      updatePlayButton();
      startProgressTracker();
      if (nowPlayingSource) {
        nowPlayingSource.innerHTML = '<span class="engine-pulse"></span> YouTube Faixa Completa';
      }
      updateSourceQualityBadge(track, 'youtube');
      window.SonoraAudioFX?.onTrackStart?.(track);
    } catch (e) {
      console.warn('Erro ao iniciar YouTube:', e);
      this.fallbackToAudio(track);
    }
  },

  fallbackToAudio: function(track) {
    if (!track) track = state.currentTrack;
    const url = track && (track.streamUrl || track.audioUrl);
    if (url) {
      this._playHtmlAudio(track, url, 'Áudio Direto HD (Fallback)');
      showToast('Reproduzindo via Stream de Alta Fidelidade');
    } else {
      state.isPlaying = false;
      updatePlayButton();
      showToast('Não foi possível reproduzir esta faixa', 'error');
    }
  },

  pause: function() {
    if (this.activeEngine === 'audio') {
      audio.pause();
    } else if (this.activeEngine === 'youtube' && ytPlayerInstance && isYtReady) {
      ytPlayerInstance.pauseVideo();
    } else {
      audio.pause();
    }
    state.isPlaying = false;
    updatePlayButton();
    stopProgressTracker();
  },

  resume: function() {
    if (this.activeEngine === 'audio') {
      audio.play().catch(e => console.warn('Erro ao retomar áudio:', e));
    } else if (this.activeEngine === 'youtube' && ytPlayerInstance && isYtReady) {
      ytPlayerInstance.playVideo();
    } else if (state.currentTrack) {
      this.play(state.currentTrack);
      return;
    }
    state.isPlaying = true;
    updatePlayButton();
    startProgressTracker();
  },

  seek: function(seconds) {
    const safeSec = Math.max(0, Number(seconds) || 0);
    if (this.activeEngine === 'audio') {
      audio.currentTime = safeSec;
    } else if (this.activeEngine === 'youtube' && ytPlayerInstance && isYtReady) {
      ytPlayerInstance.seekTo(safeSec, true);
    } else {
      audio.currentTime = safeSec;
    }
  },

  setVolume: function(val) {
    state.savedVolume = val;
    audio.volume = val;
    if (ytPlayerInstance && isYtReady) {
      ytPlayerInstance.setVolume(val * 100);
    }
  },

  getCurrentTime: function() {
    if (this.activeEngine === 'audio') {
      return audio.currentTime || 0;
    } else if (this.activeEngine === 'youtube' && ytPlayerInstance && isYtReady && typeof ytPlayerInstance.getCurrentTime === 'function') {
      return ytPlayerInstance.getCurrentTime() || 0;
    }
    return audio.currentTime || 0;
  },

  getDuration: function() {
    if (this.activeEngine === 'audio') {
      if (audio.duration && !isNaN(audio.duration) && isFinite(audio.duration)) return audio.duration;
      return (state.currentTrack && state.currentTrack.durationSec) ? state.currentTrack.durationSec : 180;
    } else if (this.activeEngine === 'youtube' && ytPlayerInstance && isYtReady && typeof ytPlayerInstance.getDuration === 'function') {
      const dur = ytPlayerInstance.getDuration();
      if (dur && dur > 1) return dur;
    }
    return (state.currentTrack && state.currentTrack.durationSec) ? state.currentTrack.durationSec : 210;
  }
};
window.UnifiedPlayer = UnifiedPlayer;

if (audio) {
  audio.addEventListener('ended', () => {
    if (UnifiedPlayer.activeEngine !== 'audio') return;
    stopProgressTracker();
    if (state.isRepeat === 2) {
      UnifiedPlayer.seek(0);
      UnifiedPlayer.resume();
    } else {
      playNext();
    }
  });
  audio.addEventListener('error', () => {
    if (UnifiedPlayer.activeEngine !== 'audio' || !state.currentTrack) return;
    if (state.currentTrack.ytId || state.currentTrack.ytQuery) {
      UnifiedPlayer.tryYouTube(state.currentTrack);
    }
  });
}

function startProgressTracker() {
  stopProgressTracker();
  ytProgressInterval = setInterval(() => {
    const curr = UnifiedPlayer.getCurrentTime();
    const dur = UnifiedPlayer.getDuration();
    if (dur > 0) {
      const progressPercent = (curr / dur) * 100;
      seekSlider.value = progressPercent;
      currTimeLabel.textContent = formatTime(curr);
      totalTimeLabel.textContent = formatTime(dur);
      syncLyrics(curr);
      syncMiniPlayerProgress(progressPercent);
    }
  }, 300);
}

function stopProgressTracker() {
  if (ytProgressInterval) clearInterval(ytProgressInterval);
  ytProgressInterval = null;
}

function togglePlay() {
  if (!state.currentTrack || state.currentIndex === -1) {
    if (state.activeQueue.length > 0) playTrackFromQueue(0);
    return;
  }
  if (state.isPlaying) UnifiedPlayer.pause();
  else UnifiedPlayer.resume();
}

function unifiedPlay() {
  UnifiedPlayer.resume();
}

function playNext() {
  if (state.activeQueue.length === 0) return;
  let nextIndex = state.currentIndex + 1;
  if (state.isShuffle) {
    const aiPicked = window.SonoraAIAgent?.pickNextShuffleIndex?.(state.activeQueue, state.currentIndex);
    if (typeof aiPicked === 'number' && aiPicked >= 0 && aiPicked < state.activeQueue.length) {
      nextIndex = aiPicked;
    } else if (state.activeQueue.length > 1) {
      do {
        nextIndex = Math.floor(Math.random() * state.activeQueue.length);
      } while (nextIndex === state.currentIndex);
    } else {
      nextIndex = 0;
    }
  } else if (nextIndex >= state.activeQueue.length) {
    if (state.isRepeat === 1) {
      nextIndex = 0;
    } else {
      state.isPlaying = false;
      updatePlayButton();
      return;
    }
  }
  playTrackFromQueue(nextIndex);
}

function playPrevious() {
  if (state.activeQueue.length === 0) return;
  if (UnifiedPlayer.getCurrentTime() > 3) {
    UnifiedPlayer.seek(0);
    return;
  }
  let prevIndex = state.currentIndex - 1;
  if (prevIndex < 0) prevIndex = state.activeQueue.length - 1;
  playTrackFromQueue(prevIndex);
}

function playTrackFromQueue(index) {
  if (index < 0 || index >= state.activeQueue.length) return;
  state.currentIndex = index;
  const track = state.activeQueue[index];
  UnifiedPlayer.play(track);
  highlightCurrentPlayingRow();
}

function seekAudio(percent) {
  const dur = UnifiedPlayer.getDuration();
  const targetSec = (percent / 100) * dur;
  UnifiedPlayer.seek(targetSec);
}

function updatePlayButton(explicitState) {
  const playing = typeof explicitState === 'boolean' ? explicitState : state.isPlaying;
  if (playing) {
    playPauseIcon.innerHTML = '<path d="M6 19h4V5H6v14zm8-14v14h4V5h-4z"/>';
  } else {
    playPauseIcon.innerHTML = '<path d="M8 5v14l11-7z"/>';
  }
  document.getElementById('playPauseBtn')?.classList.toggle('is-playing', playing);
  document.getElementById('miniPlayBtn')?.classList.toggle('is-playing', playing);
  syncMiniPlayerPlayState(playing);
  window.SonoraVisualizer?.onPlayStateChange?.(playing);
}

function toggleShuffle() {
  state.isShuffle = !state.isShuffle;
  const btn = document.getElementById('shuffleBtn');
  if (btn) btn.classList.toggle('active', state.isShuffle);
  showToast(state.isShuffle ? 'Ordem aleatória ativada' : 'Ordem sequencial ativada');
}

function toggleRepeat() {
  state.isRepeat = (state.isRepeat + 1) % 3;
  const repeatBtn = document.getElementById('repeatBtn');
  if (state.isRepeat === 0) {
    if (repeatBtn) repeatBtn.classList.remove('active');
    showToast('Repetição desativada');
  } else if (state.isRepeat === 1) {
    if (repeatBtn) repeatBtn.classList.add('active');
    showToast('Repetindo toda a lista');
  } else {
    if (repeatBtn) repeatBtn.classList.add('active');
    showToast('Repetindo faixa atual');
  }
}

function toggleMute() {
  state.isMuted = !state.isMuted;
  const volIcon = document.getElementById('volumeIcon');
  if (state.isMuted) {
    audio.volume = 0;
    if (ytPlayerInstance && isYtReady) ytPlayerInstance.setVolume(0);
    volumeSlider.value = 0;
    if (volIcon) volIcon.innerHTML = '<path d="M16.5 12c0-1.77-1.02-3.29-2.5-4.03v2.21l2.45 2.45c.03-.2.05-.41.05-.63zm2.5 0c0 .94-.2 1.82-.54 2.64l1.51 1.51C20.63 14.91 21 13.5 21 12c0-4.28-2.99-7.86-7-8.77v2.06c2.89.86 5 3.54 5 6.71zM4.27 3L3 4.27 7.73 9H3v6h4l5 5v-6.73l4.25 4.25c-.67.52-1.42.93-2.25 1.18v2.06c1.38-.31 2.63-.95 3.69-1.81L19.73 21 21 19.73l-9-9L4.27 3zM12 4L9.91 6.09 12 8.18V4z"/>';
  } else {
    const vol = state.savedVolume || 0.8;
    UnifiedPlayer.setVolume(vol);
    volumeSlider.value = vol;
    if (volIcon) volIcon.innerHTML = '<path d="M3 9v6h4l5 5V4L7 9H3zm13.5 3c0-1.77-1.02-3.29-2.5-4.03v8.05c1.48-.73 2.5-2.25 2.5-4.02zM14 3.23v2.06c2.89.86 5 3.54 5 6.71s-2.11 5.85-5 6.71v2.06c4.01-.91 7-4.49 7-8.77s-2.99-7.86-7-8.77z"/>';
  }
}

function updateSidebarNextQueue() {
  const el = document.getElementById('sidebarNextQueueItem');
  if (!el) return;
  const nextTrack = state.activeQueue[state.currentIndex + 1];
  if (!nextTrack) {
    el.textContent = 'Fim da fila atual';
    return;
  }
  el.innerHTML = `
    <div role="button" tabindex="0" style="display:flex; align-items:center; gap:8px; cursor:pointer;" onclick="playTrackFromQueue(${state.currentIndex + 1})">
      <img src="${sanitizeCoverUrl(nextTrack.cover, nextTrack.title, nextTrack.artist)}" style="width:36px; height:36px; border-radius:4px; object-fit:cover;" alt="Próxima">
      <div style="overflow:hidden;">
        <div style="color:#fff; font-weight:700; white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">${escapeHtml(nextTrack.title)}</div>
        <div style="font-size:11px; color:var(--sp-subtext); white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">${escapeHtml(nextTrack.artist)}</div>
      </div>
    </div>
  `;
}

function updateNowPlayingBar(track, isNewPlay) {
  if (!track) return;
  const safeSrc = sanitizeCoverUrl(track.cover, track.title, track.artist);

  nowPlayingTitle.textContent = track.title;
  nowPlayingArtist.textContent = track.artist;

  nowPlayingCover.dataset.raw = track.rawCover || '';
  nowPlayingCover.dataset.title = track.title || '';
  nowPlayingCover.dataset.artist = track.artist || '';
  nowPlayingCover.src = safeSrc;

  const isLiked = state.likedTracks.some(t => t.id === track.id || t.title === track.title);
  nowPlayingHeart.classList.toggle('liked', isLiked);

  totalTimeLabel.textContent = formatTime(track.durationSec || 210);

  // Cabeçalho de Letras
  const lyricsTitle = document.getElementById('lyricsTrackTitle');
  const lyricsArtist = document.getElementById('lyricsTrackArtist');
  const lyricsCover = document.getElementById('lyricsCover');
  if (lyricsTitle) lyricsTitle.textContent = track.title;
  if (lyricsArtist) lyricsArtist.textContent = track.artist;
  if (lyricsCover) {
    lyricsCover.dataset.raw = track.rawCover || '';
    lyricsCover.dataset.title = track.title || '';
    lyricsCover.dataset.artist = track.artist || '';
    lyricsCover.src = safeSrc;
  }

  // Player Circular & Sidebar direita
  const circularTitle = document.getElementById('circularTrackTitle');
  const circularArtist = document.getElementById('circularTrackArtist');
  const mainCircularCover = document.getElementById('mainCircularCover');
  const sidebarCircularCover = document.getElementById('sidebarCircularCover');
  const sidebarTitle = document.getElementById('sidebarTrackTitle');
  const sidebarArtist = document.getElementById('sidebarTrackArtist');
  const sidebarLikeBtn = document.getElementById('sidebarLikeBtn');

  if (circularTitle) circularTitle.textContent = track.title;
  if (circularArtist) circularArtist.textContent = track.artist;
  if (mainCircularCover) {
    mainCircularCover.dataset.raw = track.rawCover || '';
    mainCircularCover.dataset.title = track.title || '';
    mainCircularCover.dataset.artist = track.artist || '';
    mainCircularCover.src = safeSrc;
  }
  if (sidebarCircularCover) {
    sidebarCircularCover.dataset.raw = track.rawCover || '';
    sidebarCircularCover.dataset.title = track.title || '';
    sidebarCircularCover.dataset.artist = track.artist || '';
    sidebarCircularCover.src = safeSrc;
  }
  if (sidebarTitle) sidebarTitle.textContent = track.title;
  if (sidebarArtist) sidebarArtist.textContent = track.artist;
  if (sidebarLikeBtn) sidebarLikeBtn.classList.toggle('liked', isLiked);

  updateSidebarNextQueue();
  updateSourceQualityBadge(track);
  window.SonoraArtists?.updateSidebarArtistCard?.(track);
  window.SonoraVisualizer?.onTrackChange?.(track);

  // Sincronizar mini-player
  if (miniPlayerVisible) updateMiniPlayer(track);
}

// =========================================================================
// 4. LETRAS SINCRONIZADAS EM TEMPO REAL (LRCLIB API)
// =========================================================================
async function fetchLyrics(track) {
  const container = document.getElementById('lyricsContent');
  if (container) container.innerHTML = '<div class="status-msg">Buscando letra sincronizada...</div>';
  state.currentLyrics = [];
  state.lyricsActiveIndex = -1;

  try {
    const cleanTitle = encodeURIComponent(track.title.replace(/\(.*?\)/g, '').trim());
    const cleanArtist = encodeURIComponent(track.artist.replace(/feat\..*$/i, '').trim());
    const res = await fetch(`https://lrclib.net/api/get?track_name=${cleanTitle}&artist_name=${cleanArtist}`);

    if (!res.ok) throw new Error('Lyrics not found');
    const data = await res.json();

    if (data.syncedLyrics) {
      parseSyncedLyrics(data.syncedLyrics);
    } else if (data.plainLyrics) {
      parsePlainLyrics(data.plainLyrics);
    } else if (container) {
      container.innerHTML = '<div class="status-msg">Letra não disponível para esta faixa.</div>';
    }
  } catch (err) {
    if (container) container.innerHTML = '<div class="status-msg">Letra instrumental ou não encontrada.</div>';
  }
}

function parseSyncedLyrics(rawLrc) {
  const lines = rawLrc.split('\n');
  const parsed = [];
  const regex = /\[(\d{2}):(\d{2})\.(\d{2,3})\](.*)/;

  lines.forEach((line, idx) => {
    const match = regex.exec(line);
    if (match) {
      const minutes = parseInt(match[1], 10);
      const seconds = parseInt(match[2], 10);
      const millis = parseInt(match[3].padEnd(3, '0').substring(0, 3), 10);
      const time = minutes * 60 + seconds + millis / 1000;
      const text = match[4].trim();
      if (text) parsed.push({ time, text, idx });
    }
  });

  state.currentLyrics = parsed;
  renderLyricsLines(parsed, true);
}

function parsePlainLyrics(plainText) {
  const lines = plainText.split('\n').filter(l => l.trim().length > 0);
  const parsed = lines.map((text, idx) => ({ time: -1, text, idx }));
  state.currentLyrics = parsed;
  renderLyricsLines(parsed, false);
}

function renderLyricsLines(lines, isSynced) {
  const container = document.getElementById('lyricsContent');
  if (!container) return;
  if (lines.length === 0) {
    container.innerHTML = '<div class="status-msg">Letra não encontrada.</div>';
    return;
  }

  container.innerHTML = lines.map((l, i) => `
    <div class="lyric-line ${i === 0 && isSynced ? 'active' : ''}" id="lyric_${i}" role="button" tabindex="0" onclick="jumpToLyricTime(${l.time})">
      ${escapeHtml(l.text)}
    </div>
  `).join('');
}

function jumpToLyricTime(time) {
  if (time >= 0) {
    UnifiedPlayer.seek(time);
    unifiedPlay();
  }
}

function syncLyrics(currentTime) {
  if (state.currentLyrics.length === 0) return;
  if (state.currentLyrics[0].time === -1) return; // Plain lyrics

  let activeIdx = -1;
  for (let i = 0; i < state.currentLyrics.length; i++) {
    if (currentTime >= state.currentLyrics[i].time) {
      activeIdx = i;
    } else {
      break;
    }
  }

  if (activeIdx !== state.lyricsActiveIndex && activeIdx !== -1) {
    if (state.lyricsActiveIndex !== -1) {
      const prevEl = document.getElementById(`lyric_${state.lyricsActiveIndex}`);
      if (prevEl) prevEl.classList.remove('active');
    }

    state.lyricsActiveIndex = activeIdx;
    const curEl = document.getElementById(`lyric_${activeIdx}`);
    if (curEl) {
      curEl.classList.add('active');
      if (state.currentView === 'lyrics') {
        curEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
    }
  }
}

// =========================================================================
// 5. BUSCA UNIVERSAL (DEEZER + ITUNES + AUDIUS + OFFLINE/LOCAL)
// =========================================================================
function handleSearchInput(e) {
  const query = e.target.value.trim();
  searchClear.style.display = query ? 'block' : 'none';
  clearTimeout(state.searchTimeout);

  if (!query) {
    if (state.currentView === 'search') {
      document.getElementById('genreGrid').style.display = 'grid';
      document.getElementById('searchResultsContainer').innerHTML = '';
      document.getElementById('searchHeaderTitle').textContent = 'Explorar Catálogo';
    }
    return;
  }

  switchNav('search');
  document.getElementById('genreGrid').style.display = 'none';
  document.getElementById('searchHeaderTitle').textContent = `Resultados para "${query}"`;

  state.searchTimeout = setTimeout(() => executeUniversalSearch(query), 300);
}

async function executeUniversalSearch(query) {
  const container = document.getElementById('searchResultsContainer');
  if (!container) return;
  const searchSeq = ++latestSearchSeq;
  renderSkeletonTracks('searchResultsContainer', 6);

  if (state.searchFilter === 'local') {
    const q = query.toLowerCase();
    const pool = [
      ...(state.localTracks || []),
      ...(window.downloadedTracks || []),
      ...state.activeQueue.filter(t => t.source === 'local' || t.source === 'offline')
    ];
    const seen = new Set();
    const localMatches = pool.filter(t => {
      const key = `${t.id}_${t.title}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return (t.title || '').toLowerCase().includes(q) || (t.artist || '').toLowerCase().includes(q);
    });
    renderTracksTable(localMatches, 'searchResultsContainer');
    return;
  }

  if (state.searchFilter === 'audius') {
    await fetchAudiusSearch(query, searchSeq);
    return;
  }

  // Para 'all' e 'songs', priorizar /api/deezer com capas 600x600 reais
  if ((state.searchFilter === 'all' || state.searchFilter === 'songs') && window.location.protocol.startsWith('http')) {
    try {
      const dzRes = await fetch(`/api/deezer?q=${encodeURIComponent(query)}&limit=30`);
      if (searchSeq !== latestSearchSeq) return;
      if (dzRes.ok) {
        const dzJson = await dzRes.json();
        if (Array.isArray(dzJson.data) && dzJson.data.length > 0) {
          const tracks = dzJson.data.map((item, idx) => mapDeezerTrack(item, idx));
          renderTracksTable(tracks, 'searchResultsContainer');
          return;
        }
      }
    } catch (e) {}
  }

  let entity = 'song';
  if (state.searchFilter === 'artists') entity = 'musicArtist';
  else if (state.searchFilter === 'albums') entity = 'album';

  try {
    const itunesUrl = `https://itunes.apple.com/search?term=${encodeURIComponent(query)}&entity=${entity}&limit=35`;
    const res = await fetch(itunesUrl);
    if (searchSeq !== latestSearchSeq) return;
    if (!res.ok) throw new Error('Fetch error');
    const data = await res.json();
    if (searchSeq !== latestSearchSeq) return;
    processSearchResults(data, query, searchSeq);
  } catch (err) {
    if (searchSeq === latestSearchSeq) {
      fetchAudiusSearch(query, searchSeq);
    }
  }
}

async function fetchAudiusSearch(query, searchSeq = latestSearchSeq) {
  try {
    const res = await fetch(`https://discoveryprovider.audius.co/v1/tracks/search?query=${encodeURIComponent(query)}&app_name=sonora`);
    const json = await res.json();
    if (searchSeq !== latestSearchSeq) return;
    if (json.data && json.data.length > 0) {
      const audiusTracks = json.data.map(item => ({
        id: `audius_${item.id}`,
        title: item.title,
        artist: item.user ? item.user.name : 'Artista Audius',
        album: 'Audius Independent',
        cover: (item.artwork && item.artwork['480x480']) ? item.artwork['480x480'] : generateVinylSvg(item.title, item.user ? item.user.name : ''),
        rawCover: (item.artwork && item.artwork['150x150']) ? item.artwork['150x150'] : '',
        durationSec: item.duration || 180,
        source: 'audius',
        streamUrl: `https://discoveryprovider.audius.co/v1/tracks/${item.id}/stream?app_name=sonora`
      }));
      renderTracksTable(audiusTracks, 'searchResultsContainer');
      return;
    }
  } catch (e) {}

  if (searchSeq === latestSearchSeq) {
    const c = document.getElementById('searchResultsContainer');
    if (c) c.innerHTML = '<div class="status-msg">Nenhuma música encontrada.</div>';
  }
}

function processSearchResults(data, query, searchSeq = latestSearchSeq) {
  if (searchSeq !== latestSearchSeq) return;
  if (!data || !data.results || data.results.length === 0) {
    fetchAudiusSearch(query, searchSeq);
    return;
  }

  const tracks = data.results.map((item, idx) => {
    const raw = item.artworkUrl100 || item.artworkUrl60 || '';
    const highRes = raw ? raw.replace(/100x100bb?\./i, '600x600bb.').replace(/100x100\./i, '600x600.') : '';
    const title = item.trackName || item.collectionName || item.artistName || 'Sem título';
    const artist = item.artistName || 'Artista desconhecido';
    return {
      id: `track_${item.trackId || item.collectionId || item.artistId || idx}`,
      title: title,
      artist: artist,
      album: item.collectionName || (item.primaryGenreName ? item.primaryGenreName : 'Catálogo'),
      cover: highRes || generateVinylSvg(title, artist),
      rawCover: raw,
      durationSec: Math.floor((item.trackTimeMillis || 210000) / 1000),
      source: item.previewUrl ? 'audio' : 'youtube',
      ytQuery: `${artist} - ${title} Official Audio`,
      audioUrl: item.previewUrl || ''
    };
  });

  renderTracksTable(tracks, 'searchResultsContainer');
}

function quickSearch(genre) {
  searchInput.value = genre;
  searchClear.style.display = 'block';
  switchNav('search');
  const genreGrid = document.getElementById('genreGrid');
  if (genreGrid) genreGrid.style.display = 'none';
  const titleEl = document.getElementById('searchHeaderTitle');
  if (titleEl) titleEl.textContent = `Resultados para "${genre}"`;
  executeUniversalSearch(genre);
}

function clearSearch() {
  searchInput.value = '';
  searchClear.style.display = 'none';
  if (state.currentView === 'search') {
    document.getElementById('genreGrid').style.display = 'grid';
    document.getElementById('searchResultsContainer').innerHTML = '';
    document.getElementById('searchHeaderTitle').textContent = 'Explorar Catálogo';
  }
}

function setSearchFilter(filter, el) {
  state.searchFilter = filter;
  document.querySelectorAll('#viewSearch .filter-chips .filter-chip').forEach(c => c.classList.remove('active'));
  if (el) el.classList.add('active');
  if (searchInput.value.trim()) executeUniversalSearch(searchInput.value.trim());
}

// =========================================================================
// 6. RENDERIZAÇÃO DA TABELA DE MÚSICAS BLINDADA (SEM XSS INLINE)
// =========================================================================
function renderSkeletonTracks(containerId, count = 6) {
  const container = document.getElementById(containerId);
  if (!container) return;
  let html = '';
  for (let i = 0; i < count; i++) {
    html += `
      <div class="skeleton-row">
        <div class="skeleton skeleton-thumb"></div>
        <div class="skeleton-row-meta">
          <div class="skeleton skeleton-line"></div>
          <div class="skeleton skeleton-line short"></div>
        </div>
      </div>
    `;
  }
  container.innerHTML = html;
}

function renderSkeletonCards(containerId, count = 4) {
  const container = document.getElementById(containerId);
  if (!container) return;
  let html = '';
  for (let i = 0; i < count; i++) {
    html += `
      <div class="skeleton-card">
        <div class="skeleton skeleton-cover"></div>
        <div class="skeleton skeleton-line"></div>
        <div class="skeleton skeleton-line short"></div>
      </div>
    `;
  }
  container.innerHTML = html;
}

function renderTracksTable(tracks, containerId) {
  const container = document.getElementById(containerId);
  if (!container) return;

  window.renderedTrackLists[containerId] = Array.isArray(tracks) ? tracks : [];

  if (!tracks || tracks.length === 0) {
    container.innerHTML = '<div class="status-msg">Nenhuma música disponível.</div>';
    return;
  }

  let html = `
    <table class="tracks-table">
      <thead>
        <tr>
          <th class="col-idx">#</th>
          <th>Título & Artista</th>
          <th>Álbum</th>
          <th class="track-actions-cell">Ações</th>
          <th class="col-dur">Duração</th>
        </tr>
      </thead>
      <tbody>
  `;

  tracks.forEach((track, index) => {
    const isCurrent = state.currentTrack && (state.currentTrack.id === track.id || (state.currentTrack.title === track.title && state.currentTrack.artist === track.artist));
    const isLiked = state.likedTracks.some(t => t.id === track.id || t.title === track.title);
    const safeCover = sanitizeCoverUrl(track.cover, track.title, track.artist);

    html += `
      <tr class="track-row ${isCurrent ? 'playing' : ''}" role="button" tabindex="0" data-track-id="${escapeHtml(track.id || '')}" data-track-title="${escapeHtml(track.title || '')}" onclick="playTrackFromList(${index}, '${escapeHtml(containerId)}')">
        <td class="col-idx">
          <span class="track-num">${index + 1}</span>
          <svg class="track-play-ic" viewBox="0 0 24 24"><path d="M8 5v14l11-7z"/></svg>
        </td>
        <td>
          <div class="track-info-cell">
            <img class="track-cover" referrerpolicy="no-referrer"
                 data-raw="${escapeHtml(track.rawCover || '')}"
                 data-title="${escapeHtml(track.title)}"
                 data-artist="${escapeHtml(track.artist)}"
                 src="${safeCover}"
                 alt="Capa"
                 onerror="handleCoverError(this)">
            <div class="track-meta">
              <span class="track-title">${escapeHtml(track.title)}</span>
              <span class="track-artist">${escapeHtml(track.artist)}</span>
            </div>
          </div>
        </td>
        <td class="track-album">${escapeHtml(track.album || '')}</td>
        <td class="track-actions-cell" onclick="event.stopPropagation()">
          <button class="btn-act ${isLiked ? 'liked' : ''}" title="Curtir" onclick="toggleLikeByIndex(${index}, '${escapeHtml(containerId)}')">
            <svg width="15" height="15" viewBox="0 0 24 24" fill="currentColor"><path d="M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z"/></svg>
          </button>
          <button class="btn-act" title="Adicionar à Playlist" onclick="openAddToPlaylistByIndex(${index}, '${escapeHtml(containerId)}')">
            <svg width="15" height="15" viewBox="0 0 24 24" fill="currentColor"><path d="M19 13h-6v6h-2v-6H5v-2h6V5h2v6h6v2z"/></svg>
          </button>
        </td>
        <td class="col-dur">${formatTime(track.durationSec || 210)}</td>
      </tr>
    `;
  });

  html += '</tbody></table>';
  container.innerHTML = html;
}

function getListForContainer(containerId) {
  if (containerId === 'artistDetailTracksContainer') {
    const list = window.SonoraArtists?.getCurrentArtistTracks?.();
    if (Array.isArray(list) && list.length > 0) return list;
  }
  if (containerId === 'djMixTracksContainer') {
    const list = window.SonoraAIAgent?.getCurrentDjMixTracks?.();
    if (Array.isArray(list) && list.length > 0) return list;
  }
  if (containerId === 'profileLikedTracksContainer') {
    return state.likedTracks;
  }
  if (containerId === 'playlistTracksContainer') {
    if (state.currentPlaylistId === 'liked_virtual') return state.likedTracks;
    const official = window.SonoraArtists?.getCurrentOfficialPlaylist?.(state.currentPlaylistId);
    if (official && Array.isArray(official.tracks)) return official.tracks;
    const pl = state.playlists.find(p => p.id === state.currentPlaylistId);
    if (pl) return pl.tracks;
  }
  if (containerId === 'queueContentContainer') {
    return state.queueTab === 'queue'
      ? state.activeQueue.slice(state.currentIndex + 1)
      : state.history;
  }
  if (Array.isArray(window.renderedTrackLists[containerId])) {
    return window.renderedTrackLists[containerId];
  }
  return state.activeQueue;
}

function getTrackFromContainer(index, containerId) {
  const list = getListForContainer(containerId);
  return list ? list[index] : null;
}

function toggleLikeByIndex(index, containerId) {
  const track = getTrackFromContainer(index, containerId);
  if (track) toggleLikeTrack(track);
}

function openAddToPlaylistByIndex(index, containerId) {
  const track = getTrackFromContainer(index, containerId);
  if (track) openAddToPlaylistModal(track);
}

function playTrackFromList(index, containerId) {
  if (containerId === 'queueContentContainer' && state.queueTab === 'queue') {
    const realIndex = state.currentIndex + 1 + index;
    playTrackFromQueue(realIndex);
    return;
  }
  const list = getListForContainer(containerId);
  if (!list || !list[index]) return;
  state.activeQueue = [...list];
  playTrackFromQueue(index);
}

function highlightCurrentPlayingRow() {
  const curId = state.currentTrack ? (state.currentTrack.id || '') : '';
  const curTitle = state.currentTrack ? (state.currentTrack.title || '') : '';
  document.querySelectorAll('.track-row').forEach((row) => {
    const rId = row.dataset.trackId || '';
    const rTitle = row.dataset.trackTitle || '';
    const match = !!state.currentTrack && ((curId && rId === curId) || (curTitle && rTitle === curTitle));
    row.classList.toggle('playing', match);
  });
}

// =========================================================================
// 7. PLAYLISTS & BIBLIOTECA
// =========================================================================
function openCreatePlaylistModal() {
  document.getElementById('plInputName').value = '';
  document.getElementById('plInputDesc').value = '';
  document.getElementById('modalCreatePlaylist').classList.add('open');
}

function saveNewPlaylist() {
  const name = document.getElementById('plInputName').value.trim();
  if (!name) {
    showToast('Digite um nome para a playlist');
    return;
  }
  const desc = document.getElementById('plInputDesc').value.trim();
  const visibility = document.getElementById('plInputVisibility').value;

  const newPl = {
    id: 'pl_' + Date.now(),
    name: name,
    description: desc || 'Playlist criada por ' + (state.currentUser.displayName || 'Ouvinte'),
    visibility: visibility,
    tracks: [],
    createdAt: new Date().toLocaleDateString('pt-BR')
  };

  state.playlists.push(newPl);
  saveStorage();
  renderSidebarPlaylists();
  closeModal('modalCreatePlaylist');
  showToast(`Playlist "${name}" criada!`);
  openPlaylistDetail(newPl.id);
  window.SonoraAIAgent?.onPlaylistUpdated?.();
}

function renderSidebarPlaylists() {
  const container = document.getElementById('sidebarPlaylists');
  if (!container) return;

  const heartSvg = '<svg class="ico ico-sm ico-fill" viewBox="0 0 24 24"><path d="M12 21l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54z"/></svg>';
  const lockSvg = '<svg class="ico ico-sm" viewBox="0 0 24 24"><rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>';
  const noteSvg = '<svg class="ico ico-sm" viewBox="0 0 24 24"><path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/></svg>';

  let html = `
    <div class="pl-sidebar-item" role="button" tabindex="0" onclick="switchNav('library')">
      <div class="pl-sidebar-cover liked-cover-tile">
        ${heartSvg}
      </div>
      <div class="pl-sidebar-info">
        <span class="pl-sidebar-name">Músicas Curtidas</span>
        <span class="pl-sidebar-meta">Playlist • ${state.likedTracks.length} faixas</span>
      </div>
    </div>
  `;

  state.playlists.forEach(pl => {
    html += `
      <div class="pl-sidebar-item ${state.currentPlaylistId === pl.id ? 'active' : ''}" role="button" tabindex="0" onclick="openPlaylistDetail('${escapeHtml(pl.id)}')">
        <div class="pl-sidebar-cover playlist-cover-tile">
          ${pl.visibility === 'private' ? lockSvg : noteSvg}
        </div>
        <div class="pl-sidebar-info">
          <span class="pl-sidebar-name">${escapeHtml(pl.name)}</span>
          <span class="pl-sidebar-meta">${pl.visibility === 'private' ? 'Privada' : 'Pública'} • ${pl.tracks.length} faixas</span>
        </div>
      </div>
    `;
  });

  container.innerHTML = html;
}

const DEFAULT_PLAYLIST_COVER_SVG = '<svg class="ico ico-xl" viewBox="0 0 24 24"><path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/></svg>';

function openPlaylistDetail(plId) {
  const pl = state.playlists.find(p => p.id === plId);
  if (!pl) return;

  state.currentPlaylistId = pl.id;
  switchNav('playlistDetail');

  const coverEl = document.getElementById('plDetailCover');
  if (coverEl) coverEl.innerHTML = DEFAULT_PLAYLIST_COVER_SVG;
  document.getElementById('plDetailTitle').textContent = pl.name;
  document.getElementById('plDetailDesc').textContent = pl.description;
  document.getElementById('plDetailVisibility').textContent = pl.visibility === 'private' ? 'PLAYLIST PRIVADA' : 'PLAYLIST PÚBLICA';
  document.getElementById('plDetailStats').textContent = `${pl.tracks.length} faixas • Criada em ${pl.createdAt}`;
  const delBtn = document.getElementById('btnDeletePlaylist');
  if (delBtn) delBtn.style.display = '';

  renderTracksTable(pl.tracks, 'playlistTracksContainer');
  renderSidebarPlaylists();
  window.SonoraAIAgent?.renderPlaylistEnhancer?.(pl.id);
}

function playCurrentPlaylist() {
  const pl = state.currentPlaylistId === 'liked_virtual'
    ? { tracks: state.likedTracks }
    : (window.SonoraArtists?.getCurrentOfficialPlaylist?.(state.currentPlaylistId) ||
       state.playlists.find(p => p.id === state.currentPlaylistId));
  if (!pl || !pl.tracks || pl.tracks.length === 0) {
    showToast('Adicione músicas a esta playlist primeiro!');
    return;
  }
  state.activeQueue = [...pl.tracks];
  playTrackFromQueue(0);
}

function deleteCurrentPlaylist() {
  if (!confirm('Tem certeza que deseja excluir esta playlist?')) return;
  state.playlists = state.playlists.filter(p => p.id !== state.currentPlaylistId);
  saveStorage();
  renderSidebarPlaylists();
  switchNav('library');
  showToast('Playlist excluída.');
}

function openAddToPlaylistModal(track) {
  state.pendingAddToTrack = track;
  const listEl = document.getElementById('addToPlaylistList');
  const lockSvg = '<svg class="ico ico-sm" viewBox="0 0 24 24"><rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>';
  const noteSvg = '<svg class="ico ico-sm" viewBox="0 0 24 24"><path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/></svg>';
  if (state.playlists.length === 0) {
    listEl.innerHTML = '<div style="color: var(--sp-subtext); padding: 12px 0;">Você ainda não tem playlists criadas.</div>';
  } else {
    listEl.innerHTML = state.playlists.map(pl => `
      <div class="pl-sidebar-item" role="button" tabindex="0" onclick="addTrackToSpecificPlaylist('${escapeHtml(pl.id)}')">
        <div class="pl-sidebar-cover playlist-cover-tile">${pl.visibility === 'private' ? lockSvg : noteSvg}</div>
        <div class="pl-sidebar-info">
          <span class="pl-sidebar-name">${escapeHtml(pl.name)}</span>
          <span class="pl-sidebar-meta">${pl.tracks.length} faixas</span>
        </div>
      </div>
    `).join('');
  }
  document.getElementById('modalAddToPlaylist').classList.add('open');
}

function addTrackToSpecificPlaylist(plId) {
  const pl = state.playlists.find(p => p.id === plId);
  const track = state.pendingAddToTrack;
  if (!pl || !track) return;

  if (!pl.tracks.some(t => t.id === track.id)) {
    pl.tracks.push(track);
    saveStorage();
    renderSidebarPlaylists();
    showToast(`Adicionada a "${pl.name}"!`);
    window.SonoraAIAgent?.onPlaylistUpdated?.();
  } else {
    showToast('Esta faixa já está na playlist.');
  }
  closeModal('modalAddToPlaylist');
}

function toggleLikeTrack(track) {
  const idx = state.likedTracks.findIndex(t => t.id === track.id || t.title === track.title);
  if (idx >= 0) {
    state.likedTracks.splice(idx, 1);
    showToast('Removida das Músicas Curtidas');
  } else {
    state.likedTracks.unshift(track);
    showToast('Adicionada às Músicas Curtidas');
  }
  saveStorage();
  if (typeof window.updateProfileUI === 'function') window.updateProfileUI();
  window.SonoraAIAgent?.onTrackLiked?.(track, idx < 0);

  if (state.currentTrack && (state.currentTrack.id === track.id || state.currentTrack.title === track.title)) {
    nowPlayingHeart.classList.toggle('liked', idx < 0);
    const sidebarLikeBtn = document.getElementById('sidebarLikeBtn');
    if (sidebarLikeBtn) sidebarLikeBtn.classList.toggle('liked', idx < 0);
  }

  if (state.currentView === 'home') renderTracksTable(window.renderedTrackLists.homeTracksContainer || state.activeQueue, 'homeTracksContainer');
  else if (state.currentView === 'search') renderTracksTable(window.renderedTrackLists.searchResultsContainer || [], 'searchResultsContainer');
  else if (state.currentView === 'library') renderLibraryCards();
}

function toggleLikeCurrent() {
  if (state.currentTrack) toggleLikeTrack(state.currentTrack);
}

function setLibraryTab(tab, el) {
  state.libraryTab = tab;
  document.querySelectorAll('#viewLibrary .filter-chip').forEach(c => c.classList.remove('active'));
  if (el) el.classList.add('active');
  renderLibraryCards();
}

function renderLibraryCards() {
  const container = document.getElementById('libraryCardsGrid');
  if (!container) return;

  const heartSvg = '<svg class="ico ico-xl ico-fill" viewBox="0 0 24 24"><path d="M12 21l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54z"/></svg>';
  const lockSvg = '<svg class="ico ico-xl" viewBox="0 0 24 24"><rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>';
  const noteSvg = '<svg class="ico ico-xl" viewBox="0 0 24 24"><path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/></svg>';

  let html = '';

  if (state.libraryTab === 'all' || state.libraryTab === 'liked') {
    html += `
      <div class="music-card" role="button" tabindex="0" onclick="openLikedSongsView()">
        <div class="card-img-wrapper liked-cover-tile">
          ${heartSvg}
        </div>
        <span class="card-title">Músicas Curtidas</span>
        <span class="card-sub">${state.likedTracks.length} faixas salvas</span>
      </div>
    `;
  }

  if (state.libraryTab === 'all' || state.libraryTab === 'playlists') {
    state.playlists.forEach(pl => {
      html += `
        <div class="music-card" role="button" tabindex="0" onclick="openPlaylistDetail('${escapeHtml(pl.id)}')">
          <div class="card-img-wrapper playlist-cover-tile">
            ${pl.visibility === 'private' ? lockSvg : noteSvg}
          </div>
          <span class="card-title">${escapeHtml(pl.name)}</span>
          <span class="card-sub">${pl.visibility === 'private' ? 'Privada' : 'Pública'} • ${pl.tracks.length} faixas</span>
        </div>
      `;
    });
  }

  container.innerHTML = html || (state.libraryTab === 'downloaded' ? '' : '<div class="status-msg">Nenhum item nesta categoria.</div>');
  window.SonoraDB?.renderDownloadsSection?.();
}

function openLikedSongsView() {
  state.activeQueue = [...state.likedTracks];
  state.currentPlaylistId = 'liked_virtual';
  switchNav('playlistDetail');
  const coverEl = document.getElementById('plDetailCover');
  if (coverEl) coverEl.innerHTML = '<svg class="ico ico-xl ico-fill" viewBox="0 0 24 24"><path d="M12 21l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54z"/></svg>';
  document.getElementById('plDetailTitle').textContent = 'Músicas Curtidas';
  document.getElementById('plDetailDesc').textContent = 'Todas as músicas que você favoritou no Sonora';
  document.getElementById('plDetailVisibility').textContent = 'COLEÇÃO PESSOAL';
  document.getElementById('plDetailStats').textContent = `${state.likedTracks.length} faixas curtidas`;
  document.getElementById('btnDeletePlaylist').style.display = 'none';
  const enhancerEl = document.getElementById('playlistEnhancerContainer');
  if (enhancerEl) enhancerEl.innerHTML = '';
  renderTracksTable(state.likedTracks, 'playlistTracksContainer');
}

// =========================================================================
// 8. FILA DE REPRODUÇÃO & HISTÓRICO
// =========================================================================
function addToHistory(track) {
  state.history = state.history.filter(t => t.id !== track.id);
  state.history.unshift({
    ...track,
    playedAt: new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })
  });
  if (state.history.length > 50) state.history.pop();
  saveStorage();
  window.SonoraAIAgent?.onTrackPlayed?.(track);
}

function setQueueTab(tab, el) {
  state.queueTab = tab;
  document.querySelectorAll('#viewQueue .filter-chip').forEach(c => c.classList.remove('active'));
  if (el) el.classList.add('active');
  renderQueueContent();
}

function renderQueueContent() {
  const container = document.getElementById('queueContentContainer');
  if (!container) return;

  if (state.queueTab === 'queue') {
    const nextTracks = state.activeQueue.slice(state.currentIndex + 1);
    if (nextTracks.length === 0) {
      container.innerHTML = '<div class="status-msg">Nenhuma faixa na fila a seguir.</div>';
      return;
    }
    renderTracksTable(nextTracks, 'queueContentContainer');
  } else {
    if (state.history.length === 0) {
      container.innerHTML = '<div class="status-msg">Seu histórico de reprodução está vazio.</div>';
      return;
    }
    renderTracksTable(state.history, 'queueContentContainer');
  }
}

function clearQueue() {
  state.activeQueue = state.currentTrack ? [state.currentTrack] : [];
  state.currentIndex = state.currentTrack ? 0 : -1;
  renderQueueContent();
  updateSidebarNextQueue();
  showToast('Fila esvaziada');
}

// =========================================================================
// 9. MÚSICAS LOCAIS DO COMPUTADOR
// =========================================================================
function handleFileSelect(e) {
  if (e.target.files && e.target.files.length > 0) {
    processLocalFiles(Array.from(e.target.files));
  }
}

function processLocalFiles(files) {
  const audioFiles = files.filter(f => f.type.startsWith('audio/') || /\.(mp3|wav|ogg|flac|m4a)$/i.test(f.name));
  if (audioFiles.length === 0) return;

  const newTracks = audioFiles.map((file, idx) => ({
    id: `local_${Date.now()}_${idx}`,
    title: file.name.replace(/\.[^/.]+$/, ''),
    artist: 'Arquivo Local',
    album: 'Músicas do PC',
    cover: generateVinylSvg(file.name, 'Local'),
    rawCover: '',
    audioUrl: URL.createObjectURL(file),
    durationSec: 180,
    source: 'local'
  }));

  state.localTracks = [...newTracks, ...(state.localTracks || [])];
  state.activeQueue = [...newTracks, ...state.activeQueue];
  renderTracksTable(state.activeQueue, 'homeTracksContainer');
  playTrackFromQueue(0);
  showToast(`${audioFiles.length} música(s) importada(s) do seu PC!`);
}

// =========================================================================
// 10. NAVEGAÇÃO & EVENTOS
// =========================================================================
function switchNav(viewName) {
  state.currentView = viewName;
  document.querySelectorAll('.view-container').forEach(v => v.classList.remove('active'));
  document.querySelectorAll('.nav-item').forEach(n => n.classList.remove('active'));

  const viewMap = {
    home: { view: 'viewHome', nav: 'navHome' },
    search: { view: 'viewSearch', nav: 'navSearch' },
    circular: { view: 'viewCircular', nav: 'navCircular' },
    artists: { view: 'viewArtists', nav: 'navArtists' },
    artistDetail: { view: 'viewArtistDetail', nav: null },
    library: { view: 'viewLibrary', nav: 'navLibrary' },
    lyrics: { view: 'viewLyrics', nav: 'navLyrics' },
    dj: { view: 'viewDJ', nav: 'navDJ' },
    queue: { view: 'viewQueue', nav: 'navQueue' },
    profile: { view: 'viewProfile', nav: 'navProfile' },
    playlistDetail: { view: 'viewPlaylistDetail', nav: null },
    retrospective: { view: 'viewRetrospective', nav: 'navRetrospective' }
  };

  const target = viewMap[viewName];
  if (target) {
    const viewEl = document.getElementById(target.view);
    if (viewEl) viewEl.classList.add('active');
    if (target.nav) {
      const navEl = document.getElementById(target.nav);
      if (navEl) navEl.classList.add('active');
    }
  }

  if (viewName === 'library') renderLibraryCards();
  else if (viewName === 'queue') renderQueueContent();
  else if (viewName === 'profile') window.updateProfileUI?.();
  else if (viewName === 'lyrics' && state.currentTrack) syncLyrics(UnifiedPlayer.getCurrentTime());
  else if (viewName === 'artists') window.SonoraArtists?.renderArtistsView?.();
  else if (viewName === 'dj') window.SonoraAIAgent?.renderDashboard?.();
  else if (viewName === 'retrospective') window.renderRetrospectiveView?.();

  window.SonoraVisualizer?.onViewChange?.(viewName);
}

function closeModal(modalId) {
  const modal = document.getElementById(modalId);
  if (modal) modal.classList.remove('open');
}

function showToast(message) {
  const container = document.getElementById('toastContainer');
  if (!container) return;
  const toast = document.createElement('div');
  toast.className = 'toast';
  toast.innerHTML = `
    <svg width="16" height="16" viewBox="0 0 24 24" fill="#e59a3c"><path d="M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm-2 15l-5-5 1.41-1.41L10 14.17l7.59-7.59L19 8l-9 9z"/></svg>
    <span>${escapeHtml(message)}</span>
  `;
  container.appendChild(toast);
  setTimeout(() => {
    toast.style.opacity = '0';
    toast.style.transition = 'opacity 0.3s';
    setTimeout(() => toast.remove(), 300);
  }, 3200);
}

function updateGreeting() {
  const hour = new Date().getHours();
  let text = 'Boa noite';
  if (hour >= 5 && hour < 12) text = 'Bom dia';
  else if (hour >= 12 && hour < 18) text = 'Boa tarde';
  const name = (state.currentUser && state.currentUser.displayName) ? state.currentUser.displayName.split(' ')[0] : 'Ouvinte';
  const el = document.getElementById('greetingTitle');
  if (el) el.textContent = `${text}, ${name}`;
}

function setupEventListeners() {
  seekSlider.addEventListener('input', (e) => seekAudio(parseFloat(e.target.value)));
  volumeSlider.addEventListener('input', (e) => {
    UnifiedPlayer.setVolume(parseFloat(e.target.value));
    state.isMuted = false;
  });
  searchInput.addEventListener('input', handleSearchInput);

  // Ativação acessível via teclado (Enter/Space) para qualquer elemento [role="button"][tabindex="0"]
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    const target = e.target;
    if (!target || typeof target.closest !== 'function') return;
    if (target.closest('button, a, input, textarea, select, [contenteditable="true"]')) return;
    const roleBtn = target.closest('[role="button"][tabindex="0"]');
    if (roleBtn) {
      e.preventDefault();
      e.stopPropagation();
      roleBtn.click();
    }
  });

  window.addEventListener('keydown', (e) => {
    if (
      e.target.tagName === 'INPUT' ||
      e.target.tagName === 'TEXTAREA' ||
      e.target.tagName === 'SELECT' ||
      e.target.isContentEditable ||
      e.ctrlKey ||
      e.metaKey ||
      e.altKey
    ) {
      return;
    }
    if (e.code === 'Space') {
      if (e.target.closest && e.target.closest('button, a, [role="button"]')) return;
      e.preventDefault();
      togglePlay();
    } else if (e.code === 'KeyN') {
      playNext();
    } else if (e.code === 'KeyP') {
      playPrevious();
    } else if (e.code === 'KeyM') {
      toggleMute();
    } else if (e.code === 'KeyL') {
      toggleLikeCurrent();
    } else if (e.code === 'KeyO') {
      sonoraObsidianAction();
    } else if (e.code === 'ArrowRight') {
      UnifiedPlayer.seek(UnifiedPlayer.getCurrentTime() + 5);
    } else if (e.code === 'ArrowLeft') {
      UnifiedPlayer.seek(Math.max(0, UnifiedPlayer.getCurrentTime() - 5));
    }
  });

  window.addEventListener('dragover', (e) => e.preventDefault());
  window.addEventListener('drop', (e) => {
    e.preventDefault();
    if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
      processLocalFiles(Array.from(e.dataTransfer.files));
    }
  });
}

// =========================================================================
// 11. PERSISTÊNCIA EM LOCALSTORAGE
// =========================================================================
function loadStorage() {
  try {
    const savedLikes = localStorage.getItem('sonora_likes');
    if (savedLikes) state.likedTracks = JSON.parse(savedLikes);

    const savedPls = localStorage.getItem('sonora_playlists');
    if (savedPls) state.playlists = JSON.parse(savedPls);

    const savedHistory = localStorage.getItem('sonora_history');
    if (savedHistory) state.history = JSON.parse(savedHistory);

    const savedEq = localStorage.getItem('sonora_eq');
    if (savedEq) state.eqGains = JSON.parse(savedEq);

    const savedEngine = localStorage.getItem('sonora_preferred_engine_v2');
    if (savedEngine === 'hd' || savedEngine === 'youtube') {
      state.preferredEngine = savedEngine;
    }

    const savedCollapsed = localStorage.getItem('sonora_right_sidebar_collapsed');
    if (savedCollapsed === '1') state.rightSidebarCollapsed = true;
  } catch (err) {
    console.warn('Storage inacessível:', err);
  }
}

function saveStorage() {
  try {
    localStorage.setItem('sonora_likes', JSON.stringify(state.likedTracks));
    localStorage.setItem('sonora_playlists', JSON.stringify(state.playlists));
    localStorage.setItem('sonora_history', JSON.stringify(state.history));
    localStorage.setItem('sonora_eq', JSON.stringify(state.eqGains));
  } catch (err) {}
  window.SonoraDB?.scheduleSync?.();
}

function formatTime(seconds) {
  if (isNaN(seconds) || seconds < 0) return '0:00';
  const m = Math.floor(seconds / 60);
  const s = Math.floor(seconds % 60);
  return `${m}:${s < 10 ? '0' : ''}${s}`;
}

// =========================================================================
// 12. MINI-PLAYER FLUTUANTE
// =========================================================================
let miniPlayerVisible = false;

function toggleMiniPlayer() {
  miniPlayerVisible = !miniPlayerVisible;
  const mp = document.getElementById('miniPlayer');
  if (mp) mp.classList.toggle('visible', miniPlayerVisible);
  const btn = document.getElementById('miniPlayerToggleBtn');
  if (btn) btn.style.color = miniPlayerVisible ? '#e59a3c' : '';
  if (miniPlayerVisible && state.currentTrack) {
    updateMiniPlayer(state.currentTrack);
    syncMiniPlayerPlayState(state.isPlaying);
  }
}

function updateMiniPlayer(track) {
  if (!track) return;
  const miniTitle = document.getElementById('miniTitle');
  const miniArtist = document.getElementById('miniArtist');
  const miniCover = document.getElementById('miniCover');
  if (miniTitle) miniTitle.textContent = track.title || 'Sem título';
  if (miniArtist) miniArtist.textContent = track.artist || '—';
  if (miniCover) {
    miniCover.src = sanitizeCoverUrl(track.cover, track.title, track.artist);
    miniCover.dataset.title = track.title || '';
    miniCover.dataset.artist = track.artist || '';
    miniCover.dataset.raw = track.rawCover || '';
  }
}

function syncMiniPlayerProgress(pct) {
  const fill = document.getElementById('miniProgressFill');
  if (fill) fill.style.width = Math.min(100, Math.max(0, pct)) + '%';
}

function syncMiniPlayerPlayState(isPlaying) {
  const icon = document.getElementById('miniPlayIcon');
  if (!icon) return;
  icon.innerHTML = isPlaying
    ? '<path d="M6 19h4V5H6v14zm8-14v14h4V5h-4z"/>'
    : '<path d="M8 5v14l11-7z"/>';
}

// =========================================================================
// 13. INTEGRAÇÃO OBSIDIAN
// =========================================================================
function sonoraObsidianAction() {
  if (!state.currentTrack) {
    showToast('Nenhuma música tocando para salvar no Obsidian', 'error');
    return;
  }
  try {
    ObsidianBridge.createTrackNote(state.currentTrack);
    showToast('Nota criada no Obsidian: ' + state.currentTrack.title, 'success');
    if (ObsidianBridge.isAutoLogEnabled()) {
      setTimeout(() => ObsidianBridge.appendToDailyLog(state.currentTrack), 800);
    }
  } catch (e) {
    showToast('Instale o Obsidian e configure o vault nas configurações', 'error');
  }
}

function exportHistoryToObsidian() {
  try {
    ObsidianBridge.exportHistoryAsMarkdown(state.history);
    showToast('Histórico exportado como .md', 'success');
  } catch (e) {
    showToast('Erro ao exportar histórico', 'error');
  }
}

window.renderSkeletonTracks = renderSkeletonTracks;
window.renderSkeletonCards = renderSkeletonCards;
window.getTrackSourceQualityInfo = getTrackSourceQualityInfo;
window.updateSourceQualityBadge = updateSourceQualityBadge;
if (typeof window.sortQueueByBpm !== 'function') {
  window.sortQueueByBpm = function() {
    return window.SonoraAIAgent?.sortQueueByBpm?.();
  };
}

window.isSafeUrl = isSafeUrl;
window.escapeHtml = escapeHtml;
window.sanitizeCoverUrl = sanitizeCoverUrl;
window.generateVinylSvg = generateVinylSvg;
window.handleCoverError = handleCoverError;
window.getProxiedAudioUrl = getProxiedAudioUrl;
window.loadLiveTopCharts = loadLiveTopCharts;
window.toggleEngineMode = toggleEngineMode;
window.togglePreferredEngineMode = togglePreferredEngineMode;
window.toggleRightSidebar = toggleRightSidebar;
window.toggleMiniPlayer = toggleMiniPlayer;
window.renderTracksTable = renderTracksTable;
window.getTrackFromContainer = getTrackFromContainer;
window.playTrackFromList = playTrackFromList;
window.playTrackFromQueue = playTrackFromQueue;
window.updateNowPlayingBar = updateNowPlayingBar;
window.switchNav = switchNav;
window.closeModal = closeModal;
window.showToast = showToast;
window.updateGreeting = updateGreeting;
window.loadStorage = loadStorage;
window.saveStorage = saveStorage;
window.formatTime = formatTime;
window.togglePlay = togglePlay;
window.unifiedPlay = unifiedPlay;
window.playNext = playNext;
window.playPrevious = playPrevious;
window.seekAudio = seekAudio;
window.toggleShuffle = toggleShuffle;
window.toggleRepeat = toggleRepeat;
window.toggleMute = toggleMute;
window.toggleLikeTrack = toggleLikeTrack;
window.toggleLikeCurrent = toggleLikeCurrent;
window.renderSidebarPlaylists = renderSidebarPlaylists;
window.openPlaylistDetail = openPlaylistDetail;
window.openLikedSongsView = openLikedSongsView;
window.renderLibraryCards = renderLibraryCards;
window.renderQueueContent = renderQueueContent;
window.clearQueue = clearQueue;

window.addEventListener('DOMContentLoaded', init);
