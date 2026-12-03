// Sonora Player — SonoraAIAgent, DNA Musical, Smart Shuffle, Rádio & Sonora DJ (dono: @discovery)

(function (global) {
  'use strict';

  const DNA_STORAGE_PREFIX = 'sonora_ai_dna_v1';
  const REC_CACHE_MS = 3 * 60 * 1000;
  const MAX_LOG_ENTRIES = 30;
  const MAX_RECENT_BUFFER = 15;

  const GENRE_KEYWORDS = [
    { genre: 'Synthwave / Eletrônica', patterns: ['synthwave', 'cyberpunk', 'electronic', 'edm', 'house', 'techno', 'dance', 'alok', 'daft punk', 'bass'] },
    { genre: 'Phonk / Trap / Hip Hop', patterns: ['phonk', 'trap', 'hip hop', 'rap', 'drill', 'drake', 'matue', 'matuê', 'beast mode'] },
    { genre: 'Lo-Fi / Foco', patterns: ['lofi', 'lo-fi', 'chill', 'study', 'rain', 'ambient', 'foco', 'focus'] },
    { genre: 'Rock / Alternativo', patterns: ['rock', 'metal', 'punk', 'queen', 'linkin park', 'coldplay', 'imagine dragons', 'charlie brown', 'legiao', 'legião'] },
    { genre: 'Pop / R&B', patterns: ['pop', 'r&b', 'weeknd', 'dua lipa', 'bruno mars', 'taylor swift', 'billie eilish'] },
    { genre: 'MPB / Brasil', patterns: ['mpb', 'samba', 'bossa', 'violao', 'violão', 'acustico', 'acústico', 'seu jorge', 'marisa monte'] },
    { genre: 'Funk Brasil', patterns: ['funk', 'anitta', 'baile'] },
    { genre: 'Sertanejo', patterns: ['sertanejo', 'modao', 'modão'] }
  ];

  const PROMPT_TRANSLATIONS = [
    { match: /\b(codar|programar|codigo|código|dev|trabalho|foco|concentrar|estudar)\b/i, query: 'synthwave electronic focus' },
    { match: /\b(treino|academia|corrida|malhar|pesado|energia)\b/i, query: 'phonk workout trap' },
    { match: /\b(relaxar|dormir|chuva|calmo|calma|descansar|suave)\b/i, query: 'lofi chill beats' },
    { match: /\b(festa|animar|animação|animacao|balada|sexta)\b/i, query: 'pop dance party hits' },
    { match: /\b(nostalgico|nostálgico|anos 80|anos 90|classico|clássico)\b/i, query: 'classic rock 80s 90s' },
    { match: /\b(violao|violão|acustico|acústico|mpb|brasil)\b/i, query: 'mpb acustico brasil' },
    { match: /\b(triste|melancolico|melancólico|sad|noite)\b/i, query: 'indie alternative night' }
  ];

  const STOPWORDS_PT = /\b(musicas|músicas|musica|música|para|com|sem|uma|uns|umas|das|dos|que|mais|bem|muito|pra|pro|epicas|épicas|parar|quero|ouvir|mix|playlist|agora|estilo)\b/gi;

  // Helpers defensivos compartilhados
  function safeEscape(str) {
    if (typeof global.escapeHtml === 'function') return global.escapeHtml(str);
    return String(str || '').replace(/[&<>"']/g, function (m) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m];
    });
  }

  function safeUrlCheck(url) {
    if (typeof global.isSafeUrl === 'function') return global.isSafeUrl(url);
    if (!url || typeof url !== 'string') return false;
    const t = url.trim().toLowerCase();
    return t.startsWith('https://') || t.startsWith('http://') || t.startsWith('blob:') || t.startsWith('data:image/');
  }

  function safeCover(url, title, artist) {
    if (typeof global.sanitizeCoverUrl === 'function') {
      return global.sanitizeCoverUrl(url, title, artist);
    }
    return safeUrlCheck(url) ? url : '';
  }

  function notify(msg, opts) {
    if (typeof global.showToast === 'function') global.showToast(msg, opts);
  }

  function getTrackKey(track) {
    if (!track) return '';
    if (track.id) return String(track.id);
    return (String(track.artist || '') + '||' + String(track.title || '')).toLowerCase().trim();
  }

  function getStorageKey() {
    const uid = (global.state && global.state.currentUser && global.state.currentUser.id) || 'guest';
    return DNA_STORAGE_PREFIX + '_' + String(uid).replace(/[^a-zA-Z0-9_-]/g, '_');
  }

  function normalizeTrackFallback(item, fallbackArtist, extraGenre) {
    if (global.SonoraArtists && typeof global.SonoraArtists.normalizeDeezerTrack === 'function') {
      return global.SonoraArtists.normalizeDeezerTrack(item, fallbackArtist, extraGenre);
    }
    if (!item) return null;
    const artistName = (item.artist && item.artist.name) ? item.artist.name : (fallbackArtist || 'Artista');
    const title = item.title || item.title_short || 'Sem título';
    const cover = [
      item.album && item.album.cover_xl,
      item.album && item.album.cover_big,
      item.album && item.album.cover_medium
    ].find(safeUrlCheck) || '';
    const audioUrl = safeUrlCheck(item.preview) ? item.preview : '';
    return {
      id: 'dz_' + (item.id || Date.now()),
      deezerId: item.id || null,
      title: title,
      artist: artistName,
      album: (item.album && item.album.title) ? item.album.title : 'Single',
      genre: extraGenre || '',
      cover: cover,
      rawCover: safeUrlCheck(item.album && item.album.cover_medium) ? item.album.cover_medium : '',
      durationSec: Number(item.duration) > 0 ? Number(item.duration) : 210,
      bpm: Number(item.bpm) > 0 ? Math.round(Number(item.bpm)) : null,
      source: audioUrl ? 'audio' : 'youtube',
      audioUrl: audioUrl,
      ytQuery: artistName + ' - ' + title + ' Official Audio'
    };
  }

  async function queryDeezerTracks(query, limit, extraGenre) {
    const res = await fetch('/api/deezer?q=' + encodeURIComponent(query) + '&limit=' + (limit || 15));
    if (!res.ok) return [];
    const json = await res.json();
    const list = Array.isArray(json && json.data) ? json.data : [];
    return list
      .map(function (item) { return normalizeTrackFallback(item, '', extraGenre); })
      .filter(Boolean);
  }

  function deduplicateTracks(tracks) {
    if (global.SonoraArtists && typeof global.SonoraArtists.deduplicateTracks === 'function') {
      return global.SonoraArtists.deduplicateTracks(tracks);
    }
    const seen = new Set();
    return tracks.filter(function (t) {
      if (!t || !t.title) return false;
      const k = (t.title + '||' + t.artist).toLowerCase().trim();
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    });
  }

  function primaryArtist(name) {
    if (global.SonoraArtists && typeof global.SonoraArtists.extractPrimaryArtistName === 'function') {
      return global.SonoraArtists.extractPrimaryArtistName(name);
    }
    return String(name || '').split(/\s*(?:feat\.?|ft\.?|&|,)\s*/i)[0].trim();
  }

  function inferGenresForTrack(track) {
    const found = new Set();
    if (!track) return [];
    if (track.genre) {
      track.genre.split('/').forEach(function (g) {
        const clean = g.trim();
        if (clean) found.add(clean);
      });
    }
    const verified = Array.isArray(global.VERIFIED_ARTISTS) ? global.VERIFIED_ARTISTS : [];
    const artistLower = primaryArtist(track.artist).toLowerCase();
    const matchedArtist = verified.find(function (a) {
      return a.name && a.name.toLowerCase() === artistLower;
    });
    if (matchedArtist && matchedArtist.genre) {
      matchedArtist.genre.split('/').forEach(function (g) {
        const clean = g.trim();
        if (clean) found.add(clean);
      });
    }

    const haystack = (String(track.title || '') + ' ' + String(track.artist || '') + ' ' + String(track.album || '')).toLowerCase();
    GENRE_KEYWORDS.forEach(function (entry) {
      if (entry.patterns.some(function (p) { return haystack.indexOf(p) >= 0; })) {
        found.add(entry.genre);
      }
    });

    if (found.size === 0) found.add('Pop / Geral');
    return Array.from(found);
  }

  // Estado persistente do agente
  let agentState = {
    artistScores: {},
    genreScores: {},
    excludedFromTaste: {
      trackKeys: [],
      playlistIds: [],
      artists: [],
      labels: {}
    },
    recentShuffleBuffer: [],
    decisionLog: [],
    promptedMixes: []
  };

  let cachedRecommendations = [];
  let lastRecFetchAt = 0;
  let currentDjMixTracks = [];
  let currentEnhancerTracks = [];
  let currentEnhancerPlaylistId = null;
  let isFetchingRecs = false;

  function loadAgentState() {
    try {
      const raw = localStorage.getItem(getStorageKey());
      if (raw) {
        const parsed = JSON.parse(raw);
        agentState = {
          artistScores: parsed.artistScores || {},
          genreScores: parsed.genreScores || {},
          excludedFromTaste: Object.assign({ trackKeys: [], playlistIds: [], artists: [], labels: {} }, parsed.excludedFromTaste || {}),
          recentShuffleBuffer: Array.isArray(parsed.recentShuffleBuffer) ? parsed.recentShuffleBuffer : [],
          decisionLog: Array.isArray(parsed.decisionLog) ? parsed.decisionLog : [],
          promptedMixes: Array.isArray(parsed.promptedMixes) ? parsed.promptedMixes : []
        };
      }
    } catch (e) {}
  }

  function saveAgentState() {
    try {
      localStorage.setItem(getStorageKey(), JSON.stringify(agentState));
    } catch (e) {}
  }

  function logDecision(message) {
    const now = new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
    agentState.decisionLog.unshift({ time: now, message: String(message || '') });
    if (agentState.decisionLog.length > MAX_LOG_ENTRIES) {
      agentState.decisionLog.length = MAX_LOG_ENTRIES;
    }
    saveAgentState();
    renderDecisionLog();
  }

  function isTrackExcluded(track) {
    if (!track) return false;
    const key = getTrackKey(track);
    const titleArtistKey = (String(track.artist || '') + '||' + String(track.title || '')).toLowerCase().trim();
    const artistLower = primaryArtist(track.artist).toLowerCase();
    return agentState.excludedFromTaste.trackKeys.indexOf(key) >= 0 ||
      agentState.excludedFromTaste.trackKeys.indexOf(titleArtistKey) >= 0 ||
      agentState.excludedFromTaste.artists.indexOf(artistLower) >= 0;
  }

  function isPlaylistExcluded(playlistId) {
    if (!playlistId) return false;
    return agentState.excludedFromTaste.playlistIds.indexOf(String(playlistId)) >= 0;
  }

  function addAffinityWeight(track, weight) {
    if (!track || !track.artist || isTrackExcluded(track)) return;
    const artistName = primaryArtist(track.artist);
    if (!artistName || artistName.toLowerCase() === 'sonora player' || artistName.toLowerCase() === 'arquivo local') return;

    const artistKey = artistName.toLowerCase();
    if (!agentState.artistScores[artistKey]) {
      agentState.artistScores[artistKey] = { name: artistName, score: 0, interactions: 0 };
    }
    agentState.artistScores[artistKey].score += weight;
    agentState.artistScores[artistKey].interactions += 1;

    const genres = inferGenresForTrack(track);
    genres.forEach(function (g) {
      agentState.genreScores[g] = (agentState.genreScores[g] || 0) + weight * 0.75;
    });
  }

  function computeMusicalDna() {
    const st = global.state;
    agentState.artistScores = {};
    agentState.genreScores = {};
    if (!st) return;

    // 1. Curtidas têm peso alto
    (st.likedTracks || []).forEach(function (t) {
      addAffinityWeight(t, 4.0);
    });

    // 2. Playlists do usuário (ignorando playlists excluídas do DNA)
    (st.playlists || []).forEach(function (pl) {
      if (!pl || isPlaylistExcluded(pl.id)) return;
      (pl.tracks || []).forEach(function (t) {
        addAffinityWeight(t, 2.5);
      });
    });

    // 3. Histórico com decaimento por recência
    const hist = st.history || [];
    hist.forEach(function (t, idx) {
      const recencyFactor = Math.max(0.4, 1.0 - idx * 0.015);
      addAffinityWeight(t, 2.0 * recencyFactor);
    });

    saveAgentState();
  }

  function getTopArtists(limit) {
    return Object.values(agentState.artistScores)
      .sort(function (a, b) { return b.score - a.score; })
      .slice(0, limit || 6);
  }

  function getTopGenres(limit) {
    return Object.entries(agentState.genreScores)
      .map(function (pair) { return { name: pair[0], score: pair[1] }; })
      .sort(function (a, b) { return b.score - a.score; })
      .slice(0, limit || 4);
  }

  function renderDnaBars() {
    const container = document.getElementById('aiDnaBarsContainer');
    const badge = document.getElementById('aiDnaScoreBadge');
    if (!container) return;

    const topArtists = getTopArtists(4);
    const topGenres = getTopGenres(3);
    const totalSignals = Object.keys(agentState.artistScores).length;

    if (badge) {
      badge.textContent = totalSignals > 0 ? ('Ativo · ' + totalSignals + ' artistas') : 'Aprendendo...';
    }

    if (topArtists.length === 0 && topGenres.length === 0) {
      container.innerHTML = '<div style="font-size:12px;color:var(--sp-subtext);">Ouça, curta músicas ou crie playlists para o agente mapear seu DNA Musical em tempo real.</div>';
      return;
    }

    const maxScore = Math.max(
      topArtists[0] ? topArtists[0].score : 1,
      topGenres[0] ? topGenres[0].score : 1,
      1
    );

    const rowsHtml = [];
    topArtists.forEach(function (item) {
      const pct = Math.min(100, Math.max(12, Math.round((item.score / maxScore) * 100)));
      rowsHtml.push(`
        <div class="dna-bar-row">
          <span style="min-width:120px;color:#fff;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${safeEscape(item.name)}</span>
          <div class="dna-bar-track"><div class="dna-bar-fill" style="width:${pct}%"></div></div>
          <span style="min-width:34px;text-align:right;color:var(--sp-subtext);">${pct}%</span>
        </div>
      `);
    });

    topGenres.forEach(function (g) {
      const pct = Math.min(100, Math.max(10, Math.round((g.score / maxScore) * 100)));
      rowsHtml.push(`
        <div class="dna-bar-row">
          <span style="min-width:120px;color:var(--sp-subtext);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${safeEscape(g.name)}</span>
          <div class="dna-bar-track"><div class="dna-bar-fill" style="width:${pct}%;opacity:0.75;"></div></div>
          <span style="min-width:34px;text-align:right;color:var(--sp-subtext);">${pct}%</span>
        </div>
      `);
    });

    const excludedCount = agentState.excludedFromTaste.trackKeys.length + agentState.excludedFromTaste.playlistIds.length;
    if (excludedCount > 0) {
      rowsHtml.push(`
        <div style="margin-top:12px;padding-top:10px;border-top:1px solid var(--sp-border);display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">
          <span style="font-size:11px;color:var(--sp-subtext);">${excludedCount} item(ns) excluído(s) do DNA</span>
          <button class="btn btn-secondary" style="font-size:11px;padding:4px 10px;" onclick="SonoraAIAgent.clearTasteExclusions()">Limpar exclusões</button>
        </div>
      `);
    }

    container.innerHTML = rowsHtml.join('');
  }

  function renderDecisionLog() {
    const container = document.getElementById('aiDecisionLogContainer');
    if (!container) return;

    if (!agentState.decisionLog || agentState.decisionLog.length === 0) {
      container.innerHTML = '<div class="ai-log-item">[IA] Agente pronto. Aguardando sinais de reprodução e curtidas.</div>';
      return;
    }

    container.innerHTML = agentState.decisionLog.slice(0, 12).map(function (entry) {
      return `<div class="ai-log-item"><span style="color:var(--sp-green);">[${safeEscape(entry.time)}]</span> ${safeEscape(entry.message)}</div>`;
    }).join('');
  }

  function pushToRecentBuffer(track) {
    const key = getTrackKey(track);
    if (!key) return;
    agentState.recentShuffleBuffer = agentState.recentShuffleBuffer.filter(function (k) { return k !== key; });
    agentState.recentShuffleBuffer.unshift(key);
    if (agentState.recentShuffleBuffer.length > MAX_RECENT_BUFFER) {
      agentState.recentShuffleBuffer.length = MAX_RECENT_BUFFER;
    }
    saveAgentState();
  }

  // Feature #3: Shuffle "Menos repetições"
  function pickNextShuffleIndex(queue, currentIndex) {
    if (!Array.isArray(queue) || queue.length === 0) return -1;
    if (queue.length === 1) return 0;

    const recentWindow = Math.min(agentState.recentShuffleBuffer.length, Math.max(2, Math.floor(queue.length * 0.6)));
    const blockedKeys = new Set(agentState.recentShuffleBuffer.slice(0, recentWindow));

    const freshIndices = [];
    const fallbackIndices = [];
    for (let i = 0; i < queue.length; i++) {
      if (i === currentIndex) continue;
      fallbackIndices.push(i);
      if (!blockedKeys.has(getTrackKey(queue[i]))) {
        freshIndices.push(i);
      }
    }

    const pool = freshIndices.length > 0 ? freshIndices : fallbackIndices;
    return pool[Math.floor(Math.random() * pool.length)];
  }

  // Feature #1: Excluir do meu DNA Musical
  function toggleTrackTasteExclusion(track) {
    if (!track) return;
    const key = getTrackKey(track);
    const idx = agentState.excludedFromTaste.trackKeys.indexOf(key);
    if (idx >= 0) {
      agentState.excludedFromTaste.trackKeys.splice(idx, 1);
      delete agentState.excludedFromTaste.labels[key];
      logDecision('Faixa "' + track.title + '" restaurada ao DNA Musical.');
      notify('"' + track.title + '" voltou a influenciar seu DNA Musical.');
    } else {
      agentState.excludedFromTaste.trackKeys.push(key);
      agentState.excludedFromTaste.labels[key] = track.title + ' — ' + track.artist;
      logDecision('Faixa "' + track.title + '" excluída do DNA Musical.');
      notify('"' + track.title + '" ignorada no seu DNA Musical.');
    }
    computeMusicalDna();
    renderDnaBars();
    recommendNextTracks(true);
  }

  function togglePlaylistTasteExclusion(playlistId, playlistName) {
    if (!playlistId) return;
    const idStr = String(playlistId);
    const resolvedName = playlistName || (global.state && Array.isArray(global.state.playlists)
      ? (global.state.playlists.find(function (p) { return p.id === idStr; }) || {}).name
      : '') || idStr;
    const idx = agentState.excludedFromTaste.playlistIds.indexOf(idStr);
    if (idx >= 0) {
      agentState.excludedFromTaste.playlistIds.splice(idx, 1);
      logDecision('Playlist "' + resolvedName + '" reativada no DNA Musical.');
      notify('Playlist reativada no seu DNA Musical.');
    } else {
      agentState.excludedFromTaste.playlistIds.push(idStr);
      logDecision('Playlist "' + resolvedName + '" excluída do DNA Musical.');
      notify('Playlist excluída do seu DNA Musical.');
    }
    computeMusicalDna();
    renderDnaBars();
    recommendNextTracks(true);
  }

  function clearTasteExclusions() {
    agentState.excludedFromTaste = { trackKeys: [], playlistIds: [], artists: [], labels: {} };
    computeMusicalDna();
    renderDnaBars();
    recommendNextTracks(true);
    notify('Exclusões do DNA Musical limpas.');
  }

  function scoreCandidateTrack(track) {
    if (!track || isTrackExcluded(track)) return -1;
    let score = 1;
    const aKey = primaryArtist(track.artist).toLowerCase();
    if (agentState.artistScores[aKey]) {
      score += agentState.artistScores[aKey].score * 2;
    }
    const genres = inferGenresForTrack(track);
    genres.forEach(function (g) {
      if (agentState.genreScores[g]) score += agentState.genreScores[g] * 0.8;
    });
    if (track.audioUrl) score += 0.5;
    if (agentState.recentShuffleBuffer.indexOf(getTrackKey(track)) >= 0) {
      score *= 0.25;
    }
    return score;
  }

  async function recommendNextTracks(force) {
    if (isFetchingRecs) return cachedRecommendations;
    if (!force && cachedRecommendations.length > 0 && (Date.now() - lastRecFetchAt < REC_CACHE_MS)) {
      renderAiDiscoveryShelf();
      return cachedRecommendations;
    }

    isFetchingRecs = true;
    const grid = document.getElementById('homeAiDiscoveryGrid');
    if (grid && cachedRecommendations.length === 0) {
      grid.innerHTML = '<div class="status-msg">Analisando seu DNA Musical e buscando descobertas...</div>';
    }

    try {
      computeMusicalDna();
      const topArtists = getTopArtists(3);
      const topGenres = getTopGenres(2);
      const queries = [];

      topArtists.forEach(function (a) { queries.push({ q: a.name, reason: 'Afinidade: ' + a.name }); });
      topGenres.forEach(function (g) {
        const cleanGenre = g.name.split('/')[0].trim();
        if (cleanGenre && cleanGenre !== 'Geral') {
          queries.push({ q: cleanGenre, reason: 'Estilo: ' + cleanGenre });
        }
      });

      if (queries.length === 0 && global.state && global.state.currentTrack) {
        queries.push({ q: primaryArtist(global.state.currentTrack.artist), reason: 'Faixa atual' });
      }
      if (queries.length === 0) {
        queries.push({ q: 'The Weeknd', reason: 'Descoberta Sonora' });
        queries.push({ q: 'Daft Punk', reason: 'Descoberta Sonora' });
      }

      const batches = await Promise.all(queries.slice(0, 4).map(async function (entry) {
        try {
          const items = await queryDeezerTracks(entry.q, 8, entry.reason);
          return items.map(function (t) {
            return Object.assign({}, t, { aiReason: entry.reason, isAiSuggested: true });
          });
        } catch (e) {
          return [];
        }
      }));

      const merged = deduplicateTracks([].concat.apply([], batches))
        .filter(function (t) { return !isTrackExcluded(t); });

      merged.sort(function (a, b) {
        return scoreCandidateTrack(b) - scoreCandidateTrack(a);
      });

      cachedRecommendations = merged.slice(0, 12);
      lastRecFetchAt = Date.now();

      if (cachedRecommendations.length > 0) {
        const basis = topArtists.length > 0 ? topArtists.map(function (a) { return a.name; }).join(', ') : 'Catálogo Global';
        logDecision(cachedRecommendations.length + ' descobertas geradas com base em: ' + basis + '.');
      }

      renderAiDiscoveryShelf();
      return cachedRecommendations;
    } finally {
      isFetchingRecs = false;
    }
  }

  function renderAiDiscoveryShelf() {
    const grid = document.getElementById('homeAiDiscoveryGrid');
    if (!grid) return;

    if (!cachedRecommendations || cachedRecommendations.length === 0) {
      grid.innerHTML = '<div class="status-msg">Nenhuma recomendação disponível no momento.</div>';
      return;
    }

    grid.innerHTML = cachedRecommendations.slice(0, 8).map(function (track, idx) {
      const safeTitle = safeEscape(track.title);
      const safeArtist = safeEscape(track.artist);
      const safeReason = safeEscape(track.aiReason || 'Para você');
      const imgSrc = safeCover(track.cover, track.title, track.artist);

      return `
        <div class="music-card" role="button" tabindex="0" aria-label="Ouvir ${safeTitle} por ${safeArtist}" onclick="SonoraAIAgent.playDiscoveryTrack(${idx})" onkeydown="if(event.key==='Enter'||event.key===' '){if(event.target!==this)return;event.preventDefault();event.stopPropagation();SonoraAIAgent.playDiscoveryTrack(${idx});}">
          <div class="card-img-wrapper">
            <img class="card-img"
                 src="${imgSrc}"
                 data-raw="${safeEscape(track.rawCover || '')}"
                 data-title="${safeTitle}"
                 data-artist="${safeArtist}"
                 alt="${safeTitle}"
                 referrerpolicy="no-referrer"
                 onerror="handleCoverError(this)">
            <button class="card-play-btn" title="Ouvir descoberta" onclick="event.stopPropagation(); SonoraAIAgent.playDiscoveryTrack(${idx})">
              <svg viewBox="0 0 24 24"><path d="M8 5v14l11-7z"/></svg>
            </button>
          </div>
          <span class="card-title">${safeTitle}</span>
          <span class="card-sub">${safeArtist} • ${safeReason}</span>
          <div style="display:flex;gap:6px;margin-top:8px;" onclick="event.stopPropagation()">
            <button class="btn btn-secondary" style="font-size:11px;padding:4px 8px;flex:1;" onclick="SonoraAIAgent.enqueueDiscoveryTrack(${idx})">+ Fila</button>
            <button class="btn btn-secondary" style="font-size:11px;padding:4px 8px;" title="Excluir do meu DNA Musical" onclick="SonoraAIAgent.toggleExcludeDiscoveryTrack(${idx})">Ignorar DNA</button>
          </div>
        </div>
      `;
    }).join('');
  }

  function playDiscoveryTrack(idx) {
    const track = cachedRecommendations[idx];
    if (!track || !global.state) return;
    global.state.activeQueue = cachedRecommendations.slice();
    if (typeof global.playTrackFromQueue === 'function') {
      global.playTrackFromQueue(idx);
    }
  }

  function enqueueDiscoveryTrack(idx) {
    const track = cachedRecommendations[idx];
    if (!track || !global.state) return;
    if (!global.state.activeQueue.some(function (t) { return getTrackKey(t) === getTrackKey(track); })) {
      global.state.activeQueue.push(track);
      notify('"' + track.title + '" adicionada à fila.');
      if (typeof global.renderQueueContent === 'function' && global.state.currentView === 'queue') {
        global.renderQueueContent();
      }
    } else {
      notify('Esta faixa já está na fila.');
    }
  }

  function toggleExcludeDiscoveryTrack(idx) {
    const track = cachedRecommendations[idx];
    if (track) toggleTrackTasteExclusion(track);
  }

  async function activateSmartShuffleMix() {
    notify('Smart Shuffle IA selecionando faixas compatíveis...');
    const recs = await recommendNextTracks(cachedRecommendations.length === 0);
    if (!global.state) return;

    const existingKeys = new Set(global.state.activeQueue.map(getTrackKey));
    const candidates = recs.filter(function (t) {
      const k = getTrackKey(t);
      return !existingKeys.has(k) &&
        !isTrackExcluded(t) &&
        agentState.recentShuffleBuffer.indexOf(k) < 0;
    }).slice(0, 5);

    if (candidates.length === 0) {
      notify('Smart Shuffle: nenhuma nova faixa para injetar agora.');
      return;
    }

    const baseIdx = Math.max(0, global.state.currentIndex);
    let offset = 1;
    candidates.forEach(function (track) {
      const insertAt = Math.min(global.state.activeQueue.length, baseIdx + offset);
      global.state.activeQueue.splice(insertAt, 0, Object.assign({}, track, { isAiSuggested: true }));
      offset += 2;
    });

    logDecision('Smart Shuffle IA injetou ' + candidates.length + ' faixas compatíveis na fila.');
    notify('Smart Shuffle IA: ' + candidates.length + ' recomendações adicionadas à fila!');

    if (typeof global.renderQueueContent === 'function' && global.state.currentView === 'queue') {
      global.renderQueueContent();
    }
  }

  async function startCurrentTrackRadio() {
    const st = global.state;
    const seed = (st && st.currentTrack) || (st && st.activeQueue && st.activeQueue[0]);
    if (!seed) {
      notify('Selecione ou toque uma música para gerar a rádio.');
      return;
    }

    notify('Gerando Rádio de "' + seed.title + '"...');
    let radioTracks = [];

    if (global.SonoraArtists && typeof global.SonoraArtists.resolveArtist === 'function') {
      const artist = await global.SonoraArtists.resolveArtist(primaryArtist(seed.artist));
      radioTracks = await global.SonoraArtists.buildArtistRadioQueue(artist);
    }

    if (radioTracks.length < 6) {
      const extra = await queryDeezerTracks(primaryArtist(seed.artist), 12, 'Rádio');
      radioTracks = deduplicateTracks(radioTracks.concat(extra));
    }

    radioTracks = radioTracks.filter(function (t) {
      return !isTrackExcluded(t) && getTrackKey(t) !== getTrackKey(seed);
    });

    const finalQueue = [seed].concat(radioTracks).slice(0, 20);
    if (st) {
      st.activeQueue = finalQueue;
    }
    if (typeof global.playTrackFromQueue === 'function') {
      global.playTrackFromQueue(st && st.currentTrack && getTrackKey(st.currentTrack) === getTrackKey(seed) && finalQueue.length > 1 ? 1 : 0);
    }

    logDecision('Rádio da música "' + seed.title + '" criada com ' + finalQueue.length + ' faixas.');
    notify('Rádio de "' + seed.title + '" iniciada (' + finalQueue.length + ' faixas)');
  }

  // Feature #7 + DJ Mix: Parser de prompt natural + cadência
  function buildDeezerQueryFromPrompt(promptText) {
    const raw = String(promptText || '').trim();
    for (let i = 0; i < PROMPT_TRANSLATIONS.length; i++) {
      if (PROMPT_TRANSLATIONS[i].match.test(raw)) {
        return PROMPT_TRANSLATIONS[i].query;
      }
    }
    const cleaned = raw.replace(STOPWORDS_PT, ' ').replace(/\s+/g, ' ').trim();
    return cleaned || raw;
  }

  function applyDjVibe(vibeQuery) {
    const input = document.getElementById('djInput');
    if (input) input.value = vibeQuery;

    document.querySelectorAll('.vibe-pill').forEach(function (pill) {
      const handler = pill.getAttribute('onclick') || '';
      pill.classList.toggle('active', handler.indexOf(vibeQuery) >= 0);
    });

    return generateDjMix();
  }

  async function generateDjMix(mixIdToRefresh, silent) {
    let targetMix = null;
    if (mixIdToRefresh) {
      targetMix = agentState.promptedMixes.find(function (m) { return m.id === mixIdToRefresh; }) || null;
    }

    const input = document.getElementById('djInput');
    const promptText = targetMix ? targetMix.prompt : (input ? input.value.trim() : '');

    if (!promptText) {
      if (!silent) notify('Digite um estilo ou escolha uma vibração.');
      return [];
    }

    if (!silent) notify('Sonora DJ montando mix para: "' + promptText + '"...');
    const searchQuery = buildDeezerQueryFromPrompt(promptText);

    let tracks = [];
    try {
      tracks = await queryDeezerTracks(searchQuery, 20, 'Sonora DJ');
      if (tracks.length < 5 && searchQuery !== promptText) {
        const extra = await queryDeezerTracks(promptText, 15, 'Sonora DJ');
        tracks = deduplicateTracks(tracks.concat(extra));
      }
    } catch (e) {}

    tracks = tracks.filter(function (t) { return !isTrackExcluded(t); });
    tracks.sort(function (a, b) { return scoreCandidateTrack(b) - scoreCandidateTrack(a); });
    tracks = tracks.slice(0, 18);

    if (tracks.length === 0) {
      if (!silent) {
        notify('Sem resultados no Deezer para esse prompt; tentando busca global.');
        if (typeof global.executeUniversalSearch === 'function') {
          global.executeUniversalSearch(searchQuery);
        }
      }
      return [];
    }

    if (targetMix) {
      targetMix.tracks = tracks;
      targetMix.lastUpdatedAt = Date.now();
    } else {
      const existing = agentState.promptedMixes.find(function (m) {
        return m.prompt.toLowerCase() === promptText.toLowerCase();
      });
      if (existing) {
        existing.tracks = tracks;
        existing.lastUpdatedAt = Date.now();
      } else {
        agentState.promptedMixes.unshift({
          id: 'pmix_' + Date.now(),
          title: promptText.length > 32 ? promptText.slice(0, 32) + '...' : promptText,
          prompt: promptText,
          cadence: 'manual',
          lastUpdatedAt: Date.now(),
          tracks: tracks
        });
        if (agentState.promptedMixes.length > 6) agentState.promptedMixes.length = 6;
      }
    }
    saveAgentState();

    if (!silent) {
      currentDjMixTracks = tracks;
      if (global.state) {
        global.state.activeQueue = tracks.slice();
      }
      if (typeof global.playTrackFromQueue === 'function') {
        global.playTrackFromQueue(0);
      }
      renderDjMixResults(promptText, tracks);
      logDecision('Sonora DJ gerou mix "' + promptText + '" (' + tracks.length + ' faixas).');
    }

    renderDailyMixes();
    return tracks;
  }

  function renderDjMixResults(promptText, tracks) {
    const container = document.getElementById('djMixResultsContainer');
    if (!container) return;

    container.innerHTML = `
      <div class="section-header" style="margin-top:20px;">
        <div>
          <h3 class="section-title">Mix Gerado: "${safeEscape(promptText)}"</h3>
          <p class="section-subtitle">${tracks.length} faixas ordenadas pelo seu DNA Musical</p>
        </div>
      </div>
      <div id="djMixTracksContainer"></div>
    `;

    if (typeof global.renderTracksTable === 'function') {
      global.renderTracksTable(tracks, 'djMixTracksContainer');
    }
  }

  function editPromptedMix(mixId) {
    const mix = agentState.promptedMixes.find(function (m) { return m.id === mixId; });
    if (!mix) return;
    const input = document.getElementById('djInput');
    if (input) {
      input.value = mix.prompt;
      input.focus();
      input.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
    notify('Edite o prompt acima e clique em "Gerar Mix IA" para atualizar.');
  }

  function setPromptedMixCadence(mixId, cadence) {
    const mix = agentState.promptedMixes.find(function (m) { return m.id === mixId; });
    if (!mix) return;
    if (cadence !== 'manual' && cadence !== 'daily' && cadence !== 'weekly') return;
    mix.cadence = cadence;
    saveAgentState();
    logDecision('Cadência do mix "' + mix.title + '" alterada para ' + cadence + '.');
    notify('Atualização automática definida para: ' + (cadence === 'manual' ? 'Manual' : cadence === 'daily' ? 'Diária' : 'Semanal'));
  }

  function playPromptedMix(mixId) {
    const mix = agentState.promptedMixes.find(function (m) { return m.id === mixId; });
    if (!mix) return;
    if (!mix.tracks || mix.tracks.length === 0) {
      generateDjMix(mixId, false);
      return;
    }
    currentDjMixTracks = mix.tracks.slice();
    if (global.state) global.state.activeQueue = mix.tracks.slice();
    if (typeof global.playTrackFromQueue === 'function') global.playTrackFromQueue(0);
    renderDjMixResults(mix.prompt, mix.tracks);
  }

  function checkDuePromptedMixes() {
    const now = Date.now();
    const DAY_MS = 24 * 60 * 60 * 1000;
    const WEEK_MS = 7 * DAY_MS;

    agentState.promptedMixes.forEach(function (mix) {
      const elapsed = now - (mix.lastUpdatedAt || 0);
      if ((mix.cadence === 'daily' && elapsed > DAY_MS) ||
          (mix.cadence === 'weekly' && elapsed > WEEK_MS)) {
        generateDjMix(mix.id, true);
      }
    });
  }

  function playDailyMix(mixNumber) {
    const topArtists = getTopArtists(3);
    const dynamicThemes = [
      topArtists[0] ? topArtists[0].name : 'The Weeknd Pop',
      topArtists[1] ? topArtists[1].name : 'Classic Rock Hits',
      'Synthwave Electronic'
    ];
    const query = dynamicThemes[mixNumber - 1] || 'Lo-fi Beats';
    applyDjVibe(query);
  }

  function renderDailyMixes() {
    const container = document.getElementById('dailyMixGrid');
    if (!container) return;

    const topArtists = getTopArtists(3);
    const defaultMixes = [
      {
        num: 1,
        title: 'Mix Diário 1',
        sub: topArtists[0] ? ('Baseado em ' + topArtists[0].name + ' e afinidades') : 'Pop Global & Destaques',
        query: topArtists[0] ? topArtists[0].name : 'The Weeknd Pop'
      },
      {
        num: 2,
        title: 'Mix Diário 2',
        sub: topArtists[1] ? ('Para fãs de ' + topArtists[1].name) : 'Rock & Clássicos Atemporais',
        query: topArtists[1] ? topArtists[1].name : 'Classic Rock Hits'
      },
      {
        num: 3,
        title: 'Descobertas da Semana',
        sub: 'Novas vibrações selecionadas pelo seu DNA',
        query: 'Indie Alternative'
      }
    ];

    const defaultHtml = defaultMixes.map(function (m) {
      const safeTitle = safeEscape(m.title);
      const safeSub = safeEscape(m.sub);
      const safeCoverUrl = safeCover('', m.title, m.query);
      return `
        <div class="music-card" role="button" tabindex="0" aria-label="Ouvir ${safeTitle}" onclick="SonoraAIAgent.playDailyMix(${m.num})" onkeydown="if(event.key==='Enter'||event.key===' '){if(event.target!==this)return;event.preventDefault();event.stopPropagation();SonoraAIAgent.playDailyMix(${m.num});}">
          <div class="card-img-wrapper">
            <img class="card-img" src="${safeCoverUrl}" alt="${safeTitle}">
            <button class="card-play-btn" title="Ouvir ${safeTitle}" onclick="event.stopPropagation(); SonoraAIAgent.playDailyMix(${m.num})">
              <svg viewBox="0 0 24 24"><path d="M8 5v14l11-7z"/></svg>
            </button>
          </div>
          <span class="card-title">${safeTitle}</span>
          <span class="card-sub">${safeSub}</span>
        </div>
      `;
    }).join('');

    const promptedHtml = agentState.promptedMixes.map(function (mix) {
      const safeId = safeEscape(mix.id);
      const safeTitle = safeEscape(mix.title);
      const safePrompt = safeEscape(mix.prompt);
      const coverUrl = safeCover(mix.tracks && mix.tracks[0] ? mix.tracks[0].cover : '', mix.title, 'Sonora DJ');

      return `
        <div class="music-card" role="button" tabindex="0" aria-label="Ouvir mix ${safeTitle}" onclick="SonoraAIAgent.playPromptedMix('${safeId}')" onkeydown="if(event.key==='Enter'||event.key===' '){if(event.target!==this)return;event.preventDefault();event.stopPropagation();SonoraAIAgent.playPromptedMix('${safeId}');}">
          <div class="card-img-wrapper">
            <img class="card-img" src="${coverUrl}" alt="${safeTitle}" referrerpolicy="no-referrer" onerror="handleCoverError(this)">
            <button class="card-play-btn" title="Ouvir Mix" onclick="event.stopPropagation(); SonoraAIAgent.playPromptedMix('${safeId}')">
              <svg viewBox="0 0 24 24"><path d="M8 5v14l11-7z"/></svg>
            </button>
          </div>
          <span class="card-title">${safeTitle}</span>
          <span class="card-sub">Prompt: "${safePrompt}"</span>
          <div style="display:flex;gap:6px;margin-top:8px;align-items:center;" onclick="event.stopPropagation()">
            <button class="btn btn-secondary" style="font-size:11px;padding:4px 8px;" onclick="SonoraAIAgent.editPromptedMix('${safeId}')">Ajustar</button>
            <select aria-label="Cadência de atualização do mix ${safeTitle}" style="background:var(--sp-surface, #141414);color:var(--sp-text, #fff);border:1px solid var(--sp-border);border-radius:4px;padding:3px 6px;font-size:11px;flex:1;"
                    onchange="SonoraAIAgent.setPromptedMixCadence('${safeId}', this.value)">
              <option value="manual" ${mix.cadence === 'manual' ? 'selected' : ''}>Manual</option>
              <option value="daily" ${mix.cadence === 'daily' ? 'selected' : ''}>Diário</option>
              <option value="weekly" ${mix.cadence === 'weekly' ? 'selected' : ''}>Semanal</option>
            </select>
          </div>
        </div>
      `;
    }).join('');

    container.innerHTML = promptedHtml + defaultHtml;
  }

  // Feature #5: "Incrementar esta playlist" (5 sugestões inline com + Adicionar)
  async function renderPlaylistEnhancer(playlistId, forceRefresh) {
    const container = document.getElementById('playlistEnhancerContainer');
    if (!container) return;

    if (!playlistId || playlistId === 'liked_virtual' || String(playlistId).indexOf('official_') === 0) {
      container.innerHTML = '';
      return;
    }

    const pl = global.state && Array.isArray(global.state.playlists)
      ? global.state.playlists.find(function (p) { return p.id === playlistId; })
      : null;

    if (!pl) {
      container.innerHTML = '';
      return;
    }

    currentEnhancerPlaylistId = playlistId;
    const safePlId = String(playlistId).replace(/[^a-zA-Z0-9_-]/g, '');
    const isExcludedPl = isPlaylistExcluded(playlistId);
    container.innerHTML = `
      <div class="ai-panel-card" style="margin-top:24px;">
        <div class="np-sidebar-card-title" style="flex-wrap:wrap;gap:8px;">
          <span>Incrementar esta playlist</span>
          <div style="display:flex;gap:8px;align-items:center;">
            <button class="btn btn-secondary" style="font-size:11px;padding:4px 10px;" onclick="SonoraAIAgent.togglePlaylistTasteExclusion('${safePlId}'); SonoraAIAgent.renderPlaylistEnhancer('${safePlId}', false);">${isExcludedPl ? 'Reativar no DNA Musical' : 'Excluir do meu DNA Musical'}</button>
            <button class="btn btn-secondary" style="font-size:11px;padding:4px 10px;" onclick="SonoraAIAgent.renderPlaylistEnhancer('${safePlId}', true)">Atualizar sugestões</button>
          </div>
        </div>
        <div id="enhancerRowsHost" style="margin-top:10px;font-size:12px;color:var(--sp-subtext);">Buscando 5 faixas compatíveis...</div>
      </div>
    `;

    const existingKeys = new Set((pl.tracks || []).map(getTrackKey));
    const seedArtists = [];
    (pl.tracks || []).forEach(function (t) {
      const a = primaryArtist(t.artist);
      if (a && seedArtists.indexOf(a) < 0) seedArtists.push(a);
    });

    const queries = seedArtists.slice(0, 3);
    if (queries.length === 0) {
      const topA = getTopArtists(2).map(function (a) { return a.name; });
      queries.push.apply(queries, topA.length > 0 ? topA : [pl.name || 'Pop Hits']);
    }

    let pool = [];
    try {
      const lists = await Promise.all(queries.map(function (q) {
        return queryDeezerTracks(q, 8, 'Sugestão');
      }));
      pool = deduplicateTracks([].concat.apply([], lists));
    } catch (e) {}

    if (currentEnhancerPlaylistId !== playlistId) return;

    currentEnhancerTracks = pool.filter(function (t) {
      return !existingKeys.has(getTrackKey(t)) && !isTrackExcluded(t);
    });

    if (forceRefresh && currentEnhancerTracks.length > 5) {
      currentEnhancerTracks.sort(function () { return Math.random() - 0.5; });
    }

    renderEnhancerRows();
  }

  function renderEnhancerRows() {
    const host = document.getElementById('enhancerRowsHost');
    if (!host) return;

    const suggestions = currentEnhancerTracks.slice(0, 5);
    if (suggestions.length === 0) {
      host.innerHTML = '<span>Nenhuma sugestão extra disponível no momento. Tente atualizar novamente.</span>';
      return;
    }

    host.innerHTML = suggestions.map(function (t, idx) {
      const safeTitle = safeEscape(t.title);
      const safeArtist = safeEscape(t.artist);
      const imgSrc = safeCover(t.cover, t.title, t.artist);
      return `
        <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;padding:8px 0;border-bottom:1px solid rgba(255,255,255,0.06);">
          <div style="display:flex;align-items:center;gap:10px;min-width:0;flex:1;">
            <img src="${imgSrc}" data-raw="${safeEscape(t.rawCover || '')}" data-title="${safeTitle}" data-artist="${safeArtist}"
                 alt="${safeTitle}" style="width:40px;height:40px;border-radius:4px;object-fit:cover;flex-shrink:0;"
                 referrerpolicy="no-referrer" onerror="handleCoverError(this)">
            <div style="min-width:0;">
              <div style="color:#fff;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${safeTitle}</div>
              <div style="font-size:11px;color:var(--sp-subtext);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${safeArtist}</div>
            </div>
          </div>
          <div style="display:flex;gap:6px;flex-shrink:0;">
            <button class="btn btn-secondary" style="font-size:11px;padding:5px 10px;" onclick="SonoraAIAgent.previewEnhancerTrack(${idx})">Ouvir</button>
            <button class="btn btn-primary" style="font-size:11px;padding:5px 10px;" onclick="SonoraAIAgent.addEnhancerTrack(${idx})">+ Adicionar</button>
          </div>
        </div>
      `;
    }).join('');
  }

  function previewEnhancerTrack(idx) {
    const track = currentEnhancerTracks[idx];
    if (!track || !global.UnifiedPlayer) return;
    global.UnifiedPlayer.play(track);
  }

  function addEnhancerTrack(idx) {
    const track = currentEnhancerTracks[idx];
    if (!track || !currentEnhancerPlaylistId || !global.state) return;
    const pl = global.state.playlists.find(function (p) { return p.id === currentEnhancerPlaylistId; });
    if (!pl) return;

    if (!pl.tracks.some(function (t) { return getTrackKey(t) === getTrackKey(track); })) {
      pl.tracks.push(track);
      if (typeof global.saveStorage === 'function') global.saveStorage();
      if (typeof global.renderSidebarPlaylists === 'function') global.renderSidebarPlaylists();
      if (typeof global.renderTracksTable === 'function') {
        global.renderTracksTable(pl.tracks, 'playlistTracksContainer');
      }
      const statsEl = document.getElementById('plDetailStats');
      if (statsEl) statsEl.textContent = pl.tracks.length + ' faixas • Criada em ' + pl.createdAt;
      onPlaylistUpdated();
      notify('"' + track.title + '" adicionada à playlist "' + pl.name + '"!');
    }

    currentEnhancerTracks.splice(idx, 1);
    renderEnhancerRows();
  }

  let isSortingBpm = false;

  function extractDeezerTrackId(track) {
    if (!track) return null;
    if (track.deezerId && /^\d+$/.test(String(track.deezerId))) return String(track.deezerId);
    const idMatch = /^dz_(\d+)$/.exec(String(track.id || ''));
    return idMatch ? idMatch[1] : null;
  }

  function getValidBpm(track) {
    if (!track) return null;
    const direct = Number(track.bpm);
    if (Number.isFinite(direct) && direct > 0) return Math.round(direct);
    if (global.SonoraAudioFX && typeof global.SonoraAudioFX.getCachedBpm === 'function') {
      const cached = Number(global.SonoraAudioFX.getCachedBpm(track));
      if (Number.isFinite(cached) && cached > 0) {
        track.bpm = Math.round(cached);
        return track.bpm;
      }
    }
    return null;
  }

  async function resolveTrackBpm(track) {
    const existing = getValidBpm(track);
    if (existing) return existing;

    if (global.SonoraAudioFX && typeof global.SonoraAudioFX.fetchTrackBpm === 'function') {
      try {
        const fetched = Number(await global.SonoraAudioFX.fetchTrackBpm(track));
        if (Number.isFinite(fetched) && fetched > 0) {
          track.bpm = Math.round(fetched);
          return track.bpm;
        }
        return null;
      } catch (e) {
        return null;
      }
    }

    const dzId = extractDeezerTrackId(track);
    if (!dzId) return null;
    try {
      const res = await fetch('/api/deezer?endpoint=track/' + encodeURIComponent(dzId));
      if (!res.ok) return null;
      const data = await res.json();
      const bpmVal = Number(data && data.bpm);
      if (Number.isFinite(bpmVal) && bpmVal > 0) {
        track.bpm = Math.round(bpmVal);
        return track.bpm;
      }
    } catch (e) {}
    return null;
  }

  async function sortQueueByBpm() {
    if (isSortingBpm) return;
    const st = global.state;
    if (!st || !Array.isArray(st.activeQueue)) return;

    const baseIndex = Math.max(0, st.currentIndex + 1);
    const prefix = st.activeQueue.slice(0, baseIndex);
    const upcoming = st.activeQueue.slice(baseIndex);

    if (upcoming.length < 2) {
      notify('Adicione pelo menos 2 faixas na fila para ordenar por BPM.', 'info');
      return;
    }

    isSortingBpm = true;
    const btn = document.getElementById('btnSortQueueBpm') || document.getElementById('btnSortQueueByBpm');
    const prevBtnText = btn ? btn.textContent : '';
    if (btn) {
      btn.disabled = true;
      btn.textContent = 'Analisando BPM...';
    }

    try {
      const toResolve = st.currentTrack ? [st.currentTrack].concat(upcoming) : upcoming;
      if (global.SonoraAudioFX && typeof global.SonoraAudioFX.fetchQueueBpms === 'function') {
        await global.SonoraAudioFX.fetchQueueBpms(toResolve, 4);
      } else {
        const BATCH = 4;
        for (let i = 0; i < toResolve.length; i += BATCH) {
          await Promise.all(toResolve.slice(i, i + BATCH).map(resolveTrackBpm));
        }
      }

      const withBpm = [];
      const withoutBpm = [];
      upcoming.forEach(function (track, idx) {
        const bpm = getValidBpm(track);
        if (bpm) {
          withBpm.push({ track: track, bpm: bpm, origIdx: idx });
        } else {
          withoutBpm.push(track);
        }
      });

      if (withBpm.length === 0) {
        notify('Nenhuma faixa da fila possui BPM real disponível no catálogo.', 'info');
        return;
      }

      const remaining = withBpm.slice().sort(function (a, b) {
        return a.bpm !== b.bpm ? (a.bpm - b.bpm) : (a.origIdx - b.origIdx);
      });

      const anchorBpm = getValidBpm(st.currentTrack);
      const ordered = [];
      let currentBpm = anchorBpm;

      if (!currentBpm) {
        const first = remaining.shift();
        ordered.push(first.track);
        currentBpm = first.bpm;
      }

      while (remaining.length > 0) {
        let bestIdx = 0;
        let bestDiff = Infinity;
        for (let i = 0; i < remaining.length; i++) {
          const diff = Math.abs(remaining[i].bpm - currentBpm);
          if (diff < bestDiff) {
            bestDiff = diff;
            bestIdx = i;
          }
        }
        const chosen = remaining.splice(bestIdx, 1)[0];
        ordered.push(chosen.track);
        currentBpm = chosen.bpm;
      }

      const previousQueue = st.activeQueue.slice();
      st.activeQueue = prefix.concat(ordered, withoutBpm);

      if (typeof global.renderQueueContent === 'function') {
        global.renderQueueContent();
      }
      if (typeof global.updateSidebarNextQueue === 'function') {
        global.updateSidebarNextQueue();
      }

      logDecision('Mix suave por BPM ordenou ' + withBpm.length + ' faixas na fila' + (withoutBpm.length ? ' (' + withoutBpm.length + ' sem BPM no final).' : '.'));

      notify(
        'Mix suave aplicado: ' + withBpm.length + ' faixa(s) ordenadas por BPM' + (withoutBpm.length ? ' · ' + withoutBpm.length + ' sem BPM ao fim' : ''),
        {
          type: 'info',
          actionLabel: 'Desfazer',
          onAction: function () {
            st.activeQueue = previousQueue;
            if (typeof global.renderQueueContent === 'function') global.renderQueueContent();
            if (typeof global.updateSidebarNextQueue === 'function') global.updateSidebarNextQueue();
            notify('Ordem anterior da fila restaurada.');
          }
        }
      );
    } finally {
      isSortingBpm = false;
      if (btn) {
        btn.disabled = false;
        btn.textContent = prevBtnText || 'Mix suave por BPM';
      }
    }
  }

  function renderDashboard() {
    computeMusicalDna();
    renderDnaBars();
    renderDecisionLog();
    renderDailyMixes();
  }

  function onTrackPlayed(track) {
    if (!track) return;
    pushToRecentBuffer(track);
    if (!isTrackExcluded(track)) {
      addAffinityWeight(track, 2.0);
      saveAgentState();
      renderDnaBars();
    }
  }

  function onTrackLiked(track, liked) {
    if (!track) return;
    computeMusicalDna();
    renderDnaBars();
    if (liked && !isTrackExcluded(track)) {
      logDecision('Curtida em "' + track.title + '" reforçou ' + primaryArtist(track.artist) + ' no DNA.');
    }
  }

  function onPlaylistUpdated() {
    computeMusicalDna();
    renderDnaBars();
  }

  function init() {
    loadAgentState();
    computeMusicalDna();
    renderDashboard();
    recommendNextTracks(false);
    checkDuePromptedMixes();
  }

  const SonoraAIAgent = {
    init: init,
    computeMusicalDna: computeMusicalDna,
    recommendNextTracks: recommendNextTracks,
    activateSmartShuffleMix: activateSmartShuffleMix,
    startCurrentTrackRadio: startCurrentTrackRadio,
    pickNextShuffleIndex: pickNextShuffleIndex,
    toggleTrackTasteExclusion: toggleTrackTasteExclusion,
    togglePlaylistTasteExclusion: togglePlaylistTasteExclusion,
    isTrackExcluded: isTrackExcluded,
    isPlaylistExcluded: isPlaylistExcluded,
    clearTasteExclusions: clearTasteExclusions,
    renderDashboard: renderDashboard,
    renderDailyMixes: renderDailyMixes,
    renderPlaylistEnhancer: renderPlaylistEnhancer,
    playDiscoveryTrack: playDiscoveryTrack,
    enqueueDiscoveryTrack: enqueueDiscoveryTrack,
    toggleExcludeDiscoveryTrack: toggleExcludeDiscoveryTrack,
    playDailyMix: playDailyMix,
    playPromptedMix: playPromptedMix,
    editPromptedMix: editPromptedMix,
    setPromptedMixCadence: setPromptedMixCadence,
    previewEnhancerTrack: previewEnhancerTrack,
    addEnhancerTrack: addEnhancerTrack,
    sortQueueByBpm: sortQueueByBpm,
    getCurrentDjMixTracks: function () { return currentDjMixTracks; },
    getDnaSnapshot: function () {
      return {
        topArtists: getTopArtists(6),
        topGenres: getTopGenres(5),
        excludedCount: agentState.excludedFromTaste.trackKeys.length + agentState.excludedFromTaste.playlistIds.length
      };
    },
    onTrackPlayed: onTrackPlayed,
    onTrackLiked: onTrackLiked,
    onPlaylistUpdated: onPlaylistUpdated,
    logDecision: logDecision,
    reloadForUser: function () {
      loadAgentState();
      cachedRecommendations = [];
      lastRecFetchAt = 0;
      computeMusicalDna();
      renderDashboard();
      recommendNextTracks(true);
    }
  };

  // Contratos globais esperados pelo index.html e js/app.js
  global.SonoraAIAgent = SonoraAIAgent;
  global.activateSmartShuffleMix = activateSmartShuffleMix;
  global.startCurrentTrackRadio = startCurrentTrackRadio;
  global.applyDjVibe = applyDjVibe;
  global.generateDjMix = generateDjMix;
  global.playDailyMix = playDailyMix;
  global.renderDailyMixes = renderDailyMixes;
  global.toggleTrackTasteExclusion = toggleTrackTasteExclusion;
  global.togglePlaylistTasteExclusion = togglePlaylistTasteExclusion;
  global.sortQueueByBpm = sortQueueByBpm;
})(window);
