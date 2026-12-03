// Sonora Player — Artistas Verificados & Playlists Oficiais (dono: @discovery)
// Dados reais via /api/deezer (fotos HD, ouvintes, top faixas, rádios e "This Is...")

(function (global) {
  'use strict';

  const CACHE_KEY = 'sonora_deezer_artists_v1';
  const CACHE_TTL_MS = 12 * 60 * 60 * 1000; // 12 horas

  const ARTIST_SEEDS = [
    { slug: 'the-weeknd', name: 'The Weeknd', genre: 'Pop / R&B', bio: 'Artista canadense premiado que mistura synth-pop sombrio, R&B contemporâneo e estética cinematográfica.' },
    { slug: 'daft-punk', name: 'Daft Punk', genre: 'Eletrônica / French House', bio: 'Dupla francesa lendária que revolucionou a música eletrônica mundial com batidas icônicas e vocoders.' },
    { slug: 'queen', name: 'Queen', genre: 'Rock Clássico', bio: 'Uma das maiores bandas de rock de todos os tempos, marcada por hinos épicos e harmonias inconfundíveis.' },
    { slug: 'coldplay', name: 'Coldplay', genre: 'Pop Rock / Alternativo', bio: 'Banda britânica conhecida por refrões grandiosos, atmosferas melódicas e turnês monumentais.' },
    { slug: 'linkin-park', name: 'Linkin Park', genre: 'Rock Alternativo / Nu Metal', bio: 'Referência mundial ao unir rock pesado, eletrônica, hip-hop e letras intensas.' },
    { slug: 'dua-lipa', name: 'Dua Lipa', genre: 'Pop / Dance', bio: 'Estrela britânica do pop contemporâneo com fortes influências de disco, funk e dance-pop.' },
    { slug: 'bruno-mars', name: 'Bruno Mars', genre: 'Pop / Funk / R&B', bio: 'Cantor, compositor e multi-instrumentista que revitalizou o funk, soul e pop retrô no mainstream.' },
    { slug: 'imagine-dragons', name: 'Imagine Dragons', genre: 'Pop Rock / Indie', bio: 'Banda americana de rock alternativo conhecida pela energia percussiva e grandes hinos de arena.' },
    { slug: 'billie-eilish', name: 'Billie Eilish', genre: 'Pop Alternativo / Electropop', bio: 'Voz marcante da nova geração pop, unindo produção minimalista, graves profundos e estética intimista.' },
    { slug: 'taylor-swift', name: 'Taylor Swift', genre: 'Pop / Indie Folk', bio: 'Compositora recordista mundial que transitou do country ao pop de estádio e ao folk alternativo.' },
    { slug: 'drake', name: 'Drake', genre: 'Hip Hop / R&B', bio: 'Um dos nomes mais influentes do rap e R&B moderno, com batidas atmosféricas e refrões memoráveis.' },
    { slug: 'anitta', name: 'Anitta', genre: 'Pop / Funk Brasil', bio: 'Principal nome brasileiro no pop global, levando o funk carioca e ritmos latinos às paradas mundiais.' },
    { slug: 'alok', name: 'Alok', genre: 'Eletrônica / Brazilian Bass', bio: 'DJ e produtor brasileiro reconhecido mundialmente como pioneiro do Brazilian Bass.' },
    { slug: 'charlie-brown-jr', name: 'Charlie Brown Jr.', genre: 'Rock Nacional / Skate Rock', bio: 'Ícone do rock brasileiro dos anos 90 e 2000, misturando punk, rap, reggae e poesia urbana.' },
    { slug: 'legiao-urbana', name: 'Legião Urbana', genre: 'Rock Nacional / Pós-Punk', bio: 'Banda fundamental do rock brasileiro, marcada pelas letras poéticas de Renato Russo.' },
    { slug: 'seu-jorge', name: 'Seu Jorge', genre: 'MPB / Samba Soul', bio: 'Cantor e compositor brasileiro cuja voz grave transita entre MPB, samba-rock e soul.' },
    { slug: 'marisa-monte', name: 'Marisa Monte', genre: 'MPB / Pop Brasileiro', bio: 'Referência absoluta da música popular brasileira contemporânea com arranjos elegantes e atemporais.' },
    { slug: 'matue', name: 'Matuê', genre: 'Trap / Hip Hop Brasil', bio: 'Produtor e rapper cearense que redefiniu a cena do trap brasileiro com estética psicodélica.' }
  ];

  // Utilitários defensivos compartilhados com core (com fallback seguro)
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

  function notify(msg) {
    if (typeof global.showToast === 'function') global.showToast(msg);
  }

  function slugify(text) {
    return String(text || '')
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'artista';
  }

  function extractPrimaryArtistName(artistField) {
    const raw = String(artistField || '').trim();
    if (!raw) return '';
    return raw
      .split(/\s*(?:feat\.?|ft\.?|&|,|\/| x )\s*/i)[0]
      .trim();
  }

  function formatFans(nbFan) {
    const n = Number(nbFan) || 0;
    if (n <= 0) return 'Artista Verificado';
    if (n >= 1000000) return (n / 1000000).toFixed(1).replace('.0', '') + 'M fãs no Deezer';
    if (n >= 1000) return Math.round(n / 1000) + 'K fãs no Deezer';
    return n + ' fãs no Deezer';
  }

  function pickDeezerArtistPhoto(dzArtist) {
    if (!dzArtist) return '';
    const candidates = [dzArtist.picture_xl, dzArtist.picture_big, dzArtist.picture_medium, dzArtist.picture];
    for (let i = 0; i < candidates.length; i++) {
      if (safeUrlCheck(candidates[i])) return candidates[i];
    }
    return '';
  }

  function normalizeDeezerTrack(item, fallbackArtistName, extraGenre) {
    if (!item) return null;
    const artistName = (item.artist && item.artist.name) ? item.artist.name : (fallbackArtistName || 'Artista');
    const title = item.title || item.title_short || 'Sem título';
    const albumTitle = (item.album && item.album.title) ? item.album.title : 'Single';

    const coverCandidates = [
      item.album && item.album.cover_xl,
      item.album && item.album.cover_big,
      item.album && item.album.cover_medium,
      item.artist && item.artist.picture_xl,
      item.artist && item.artist.picture_big
    ];
    let cover = '';
    for (let i = 0; i < coverCandidates.length; i++) {
      if (safeUrlCheck(coverCandidates[i])) {
        cover = coverCandidates[i];
        break;
      }
    }

    const rawCandidate = (item.album && (item.album.cover_medium || item.album.cover)) || '';
    const rawCover = safeUrlCheck(rawCandidate) ? rawCandidate : '';
    const audioUrl = safeUrlCheck(item.preview) ? item.preview : '';

    return {
      id: 'dz_' + (item.id || slugify(artistName + '_' + title)),
      deezerId: item.id || null,
      title: title,
      artist: artistName,
      artistId: (item.artist && item.artist.id) ? item.artist.id : null,
      album: albumTitle,
      genre: extraGenre || '',
      cover: cover,
      rawCover: rawCover,
      durationSec: Number(item.duration) > 0 ? Number(item.duration) : 210,
      bpm: Number(item.bpm) > 0 ? Math.round(Number(item.bpm)) : null,
      source: audioUrl ? 'audio' : 'youtube',
      audioUrl: audioUrl,
      ytQuery: artistName + ' - ' + title + ' Official Audio'
    };
  }

  function deduplicateTracks(tracks) {
    const seen = new Set();
    const result = [];
    for (let i = 0; i < tracks.length; i++) {
      const t = tracks[i];
      if (!t || !t.title) continue;
      const key = (t.title + '||' + t.artist).toLowerCase().replace(/\s+/g, ' ').trim();
      if (seen.has(key)) continue;
      seen.add(key);
      result.push(t);
    }
    return result;
  }

  async function fetchDeezerJson(params) {
    const qs = new URLSearchParams(params).toString();
    const res = await fetch('/api/deezer?' + qs);
    if (!res.ok) throw new Error('Deezer proxy HTTP ' + res.status);
    return res.json();
  }

  // Estado interno
  const VERIFIED_ARTISTS = ARTIST_SEEDS.map(function (seed) {
    return {
      slug: seed.slug,
      deezerId: null,
      name: seed.name,
      genre: seed.genre,
      bio: seed.bio,
      photo: '',
      rawPhoto: '',
      nbFan: 0,
      listenersLabel: 'Carregando...',
      topTracks: [],
      hydrated: false
    };
  });

  const OFFICIAL_PLAYLISTS = ARTIST_SEEDS.slice(0, 10).map(function (seed) {
    return {
      id: 'official_this_is_' + seed.slug,
      slug: seed.slug,
      name: 'This Is ' + seed.name,
      artistName: seed.name,
      description: 'Os maiores sucessos e faixas essenciais de ' + seed.name + ' em alta fidelidade.',
      cover: '',
      genre: seed.genre,
      tracks: []
    };
  });

  const dynamicArtistCache = new Map();
  let currentArtist = null;
  let currentArtistTracks = [];
  let currentOfficialPlaylist = null;
  let hydrationStarted = false;

  function loadArtistCache() {
    try {
      const raw = localStorage.getItem(CACHE_KEY);
      if (!raw) return {};
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object') return {};
      return parsed;
    } catch (e) {
      return {};
    }
  }

  function saveArtistCache() {
    try {
      const payload = {};
      VERIFIED_ARTISTS.forEach(function (a) {
        if (a.hydrated && a.deezerId) {
          payload[a.slug] = {
            deezerId: a.deezerId,
            name: a.name,
            photo: a.photo,
            rawPhoto: a.rawPhoto,
            nbFan: a.nbFan,
            ts: Date.now()
          };
        }
      });
      localStorage.setItem(CACHE_KEY, JSON.stringify(payload));
    } catch (e) {}
  }

  function applyCachedArtist(artistObj, cached) {
    if (!cached) return false;
    if (Date.now() - (cached.ts || 0) > CACHE_TTL_MS) return false;
    artistObj.deezerId = cached.deezerId;
    if (cached.name) artistObj.name = cached.name;
    if (safeUrlCheck(cached.photo)) artistObj.photo = cached.photo;
    if (safeUrlCheck(cached.rawPhoto)) artistObj.rawPhoto = cached.rawPhoto;
    artistObj.nbFan = Number(cached.nbFan) || 0;
    artistObj.listenersLabel = formatFans(artistObj.nbFan);
    artistObj.hydrated = true;
    syncOfficialPlaylistMeta(artistObj);
    return true;
  }

  function syncOfficialPlaylistMeta(artistObj) {
    const pl = OFFICIAL_PLAYLISTS.find(function (p) { return p.slug === artistObj.slug; });
    if (pl && artistObj.photo) {
      pl.cover = artistObj.photo;
    }
  }

  async function hydrateArtistFromDeezer(artistObj) {
    try {
      const data = await fetchDeezerJson({ endpoint: 'search/artist', q: artistObj.name });
      const list = Array.isArray(data && data.data) ? data.data : [];
      if (list.length === 0) {
        artistObj.listenersLabel = 'Artista Verificado';
        artistObj.hydrated = true;
        return artistObj;
      }

      const lowerTarget = artistObj.name.toLowerCase();
      const match = list.find(function (item) {
        return item && item.name && item.name.toLowerCase() === lowerTarget;
      }) || list[0];

      artistObj.deezerId = match.id;
      artistObj.name = match.name || artistObj.name;
      artistObj.photo = pickDeezerArtistPhoto(match);
      artistObj.rawPhoto = safeUrlCheck(match.picture_medium) ? match.picture_medium : artistObj.photo;
      artistObj.nbFan = Number(match.nb_fan) || 0;
      artistObj.listenersLabel = formatFans(artistObj.nbFan);
      artistObj.hydrated = true;
      syncOfficialPlaylistMeta(artistObj);
      return artistObj;
    } catch (err) {
      artistObj.listenersLabel = 'Artista Verificado';
      return artistObj;
    }
  }

  async function fetchArtistTracksFromDeezer(artistObj) {
    const tracks = [];
    try {
      if (!artistObj.deezerId) {
        await hydrateArtistFromDeezer(artistObj);
      }
      if (artistObj.deezerId) {
        const topRes = await fetchDeezerJson({ endpoint: 'artist/' + artistObj.deezerId + '/top' });
        const topList = Array.isArray(topRes && topRes.data) ? topRes.data : [];
        topList.forEach(function (item) {
          const norm = normalizeDeezerTrack(item, artistObj.name, artistObj.genre);
          if (norm) tracks.push(norm);
        });
      }
      const searchRes = await fetchDeezerJson({ q: 'artist:"' + artistObj.name + '"', limit: 15 });
      const searchList = Array.isArray(searchRes && searchRes.data) ? searchRes.data : [];
      searchList.forEach(function (item) {
        const norm = normalizeDeezerTrack(item, artistObj.name, artistObj.genre);
        if (norm) tracks.push(norm);
      });
    } catch (err) {
      console.warn('Erro ao buscar faixas do artista no Deezer:', err);
    }

    const deduped = deduplicateTracks(tracks).slice(0, 20);
    artistObj.topTracks = deduped;
    return deduped;
  }

  async function hydrateAllVerifiedArtists() {
    if (hydrationStarted) return;
    hydrationStarted = true;

    const cache = loadArtistCache();
    const toFetch = [];

    VERIFIED_ARTISTS.forEach(function (artistObj) {
      if (!applyCachedArtist(artistObj, cache[artistObj.slug])) {
        toFetch.push(artistObj);
      }
    });

    renderArtistGrids();
    renderOfficialPlaylistGrids();

    if (toFetch.length === 0) return;

    const BATCH_SIZE = 4;
    for (let i = 0; i < toFetch.length; i += BATCH_SIZE) {
      const batch = toFetch.slice(i, i + BATCH_SIZE);
      await Promise.all(batch.map(hydrateArtistFromDeezer));
      renderArtistGrids();
      renderOfficialPlaylistGrids();
    }
    saveArtistCache();
  }

  function buildArtistCardHtml(artist) {
    const safeName = safeEscape(artist.name);
    const safeGenre = safeEscape(artist.genre || 'Artista Verificado');
    const safeListeners = safeEscape(artist.listenersLabel || 'Artista Verificado');
    const safeSlug = safeEscape(artist.slug);
    const imgSrc = safeCover(artist.photo, artist.name, artist.genre);

    return `
      <div class="artist-card" role="button" tabindex="0" aria-label="Abrir artista ${safeName}" data-artist-slug="${safeSlug}" onclick="openArtistDetail('${safeSlug}')" onkeydown="if(event.key==='Enter'||event.key===' '){if(event.target!==this)return;event.preventDefault();event.stopPropagation();openArtistDetail('${safeSlug}');}">
        <div class="artist-avatar-wrap">
          <img src="${imgSrc}"
               data-raw="${safeEscape(artist.rawPhoto || '')}"
               data-title="${safeName}"
               data-artist="${safeName}"
               alt="${safeName}"
               referrerpolicy="no-referrer"
               onerror="handleCoverError(this)">
        </div>
        <div class="verified-pill" style="margin-bottom:6px;">
          <svg viewBox="0 0 24 24"><path d="M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm-2 15l-5-5 1.41-1.41L10 14.17l7.59-7.59L19 8l-9 9z"/></svg>
          <span>Verificado</span>
        </div>
        <span class="card-title" style="margin-bottom:2px;">${safeName}</span>
        <span class="card-sub">${safeGenre}</span>
        <span class="card-sub" style="font-size:11px; opacity:0.85;">${safeListeners}</span>
      </div>
    `;
  }

  function buildOfficialPlaylistCardHtml(pl) {
    const safeName = safeEscape(pl.name);
    const safeDesc = safeEscape(pl.description);
    const safeSlug = safeEscape(pl.slug);
    const imgSrc = safeCover(pl.cover, pl.name, pl.artistName);

    return `
      <div class="music-card" role="button" tabindex="0" aria-label="Abrir playlist ${safeName}" data-official-slug="${safeSlug}" onclick="openOfficialPlaylist('${safeSlug}')" onkeydown="if(event.key==='Enter'||event.key===' '){if(event.target!==this)return;event.preventDefault();event.stopPropagation();openOfficialPlaylist('${safeSlug}');}">
        <div class="card-img-wrapper">
          <img class="card-img"
               src="${imgSrc}"
               data-title="${safeName}"
               data-artist="${safeEscape(pl.artistName)}"
               alt="${safeName}"
               referrerpolicy="no-referrer"
               onerror="handleCoverError(this)">
          <button class="card-play-btn" title="Reproduzir ${safeName}" onclick="event.stopPropagation(); playOfficialPlaylist('${safeSlug}')">
            <svg viewBox="0 0 24 24"><path d="M8 5v14l11-7z"/></svg>
          </button>
        </div>
        <span class="card-title">${safeName}</span>
        <span class="card-sub">${safeDesc}</span>
      </div>
    `;
  }

  function renderArtistGrids() {
    const homeGrid = document.getElementById('homeFeaturedArtistsGrid');
    if (homeGrid) {
      homeGrid.innerHTML = VERIFIED_ARTISTS.slice(0, 6).map(buildArtistCardHtml).join('');
    }
    const allGrid = document.getElementById('allVerifiedArtistsGrid');
    if (allGrid) {
      allGrid.innerHTML = VERIFIED_ARTISTS.map(buildArtistCardHtml).join('');
    }
  }

  function renderOfficialPlaylistGrids() {
    const homePlGrid = document.getElementById('homeOfficialPlaylistsGrid');
    if (homePlGrid) {
      homePlGrid.innerHTML = OFFICIAL_PLAYLISTS.slice(0, 6).map(buildOfficialPlaylistCardHtml).join('');
    }
    const allPlGrid = document.getElementById('allOfficialPlaylistsGrid');
    if (allPlGrid) {
      allPlGrid.innerHTML = OFFICIAL_PLAYLISTS.map(buildOfficialPlaylistCardHtml).join('');
    }
  }

  async function resolveArtist(artistKey) {
    if (!artistKey) return VERIFIED_ARTISTS[0];
    const keyStr = String(artistKey).trim();
    const keyLower = keyStr.toLowerCase();

    let found = VERIFIED_ARTISTS.find(function (a) {
      return a.slug === keyLower ||
        a.name.toLowerCase() === keyLower ||
        (a.deezerId && String(a.deezerId) === keyStr);
    });

    if (found) {
      if (!found.hydrated) await hydrateArtistFromDeezer(found);
      return found;
    }

    if (dynamicArtistCache.has(keyLower)) {
      return dynamicArtistCache.get(keyLower);
    }

    const dynamicArtist = {
      slug: slugify(keyStr),
      deezerId: null,
      name: keyStr,
      genre: 'Catálogo Deezer',
      bio: 'Perfil oficial do artista carregado em tempo real via Deezer API.',
      photo: '',
      rawPhoto: '',
      nbFan: 0,
      listenersLabel: 'Carregando...',
      topTracks: [],
      hydrated: false
    };

    await hydrateArtistFromDeezer(dynamicArtist);
    dynamicArtistCache.set(keyLower, dynamicArtist);
    return dynamicArtist;
  }

  async function openArtistDetail(artistKey) {
    const artist = await resolveArtist(artistKey);
    if (!artist) return;

    currentArtist = artist;
    if (typeof global.switchNav === 'function') {
      global.switchNav('artistDetail');
    }

    const avatarEl = document.getElementById('artistDetailAvatar');
    const nameEl = document.getElementById('artistDetailName');
    const bioEl = document.getElementById('artistDetailBio');
    const listenersEl = document.getElementById('artistDetailListeners');
    const genreEl = document.getElementById('artistDetailGenre');
    const popularEl = document.getElementById('artistDetailPopularName');
    const tracksEl = document.getElementById('artistDetailTracksContainer');

    if (avatarEl) {
      avatarEl.dataset.raw = artist.rawPhoto || '';
      avatarEl.dataset.title = artist.name;
      avatarEl.dataset.artist = artist.name;
      avatarEl.src = safeCover(artist.photo, artist.name, artist.genre);
    }
    if (nameEl) nameEl.textContent = artist.name;
    if (bioEl) bioEl.textContent = artist.bio;
    if (listenersEl) listenersEl.textContent = artist.listenersLabel || 'Artista Verificado';
    if (genreEl) genreEl.textContent = artist.genre || 'Música';
    if (popularEl) popularEl.textContent = artist.name;

    if (tracksEl) {
      tracksEl.innerHTML = '<div class="status-msg">Carregando top faixas reais de ' + safeEscape(artist.name) + '...</div>';
    }

    const tracks = artist.topTracks && artist.topTracks.length > 0
      ? artist.topTracks
      : await fetchArtistTracksFromDeezer(artist);

    currentArtistTracks = tracks;
    if (typeof global.renderTracksTable === 'function') {
      global.renderTracksTable(tracks, 'artistDetailTracksContainer');
    }
  }

  function openCurrentTrackArtist() {
    const track = global.state && global.state.currentTrack;
    if (!track || !track.artist) {
      openArtistDetail(VERIFIED_ARTISTS[0].slug);
      return;
    }
    const primary = extractPrimaryArtistName(track.artist);
    openArtistDetail(primary || VERIFIED_ARTISTS[0].slug);
  }

  async function playArtistTopTracks() {
    if (!currentArtist) return;
    if (!currentArtistTracks || currentArtistTracks.length === 0) {
      currentArtistTracks = await fetchArtistTracksFromDeezer(currentArtist);
    }
    if (!currentArtistTracks || currentArtistTracks.length === 0) {
      notify('Nenhuma faixa encontrada para ' + currentArtist.name);
      return;
    }
    if (global.state) {
      global.state.activeQueue = currentArtistTracks.slice();
    }
    if (typeof global.playTrackFromQueue === 'function') {
      global.playTrackFromQueue(0);
    }
    notify('Tocando Top Faixas de ' + currentArtist.name);
  }

  async function buildArtistRadioQueue(artist) {
    const collected = [];
    const baseTracks = artist.topTracks && artist.topTracks.length > 0
      ? artist.topTracks
      : await fetchArtistTracksFromDeezer(artist);

    collected.push.apply(collected, baseTracks.slice(0, 6));

    if (artist.deezerId) {
      try {
        const relRes = await fetchDeezerJson({ endpoint: 'artist/' + artist.deezerId + '/related' });
        const related = Array.isArray(relRes && relRes.data) ? relRes.data.slice(0, 5) : [];
        const relTrackLists = await Promise.all(related.map(async function (relArtist) {
          try {
            const top = await fetchDeezerJson({ endpoint: 'artist/' + relArtist.id + '/top' });
            const items = Array.isArray(top && top.data) ? top.data : [];
            return items.slice(0, 3).map(function (it) {
              return normalizeDeezerTrack(it, relArtist.name, artist.genre);
            });
          } catch (e) {
            return [];
          }
        }));
        relTrackLists.forEach(function (list) {
          collected.push.apply(collected, list);
        });
      } catch (e) {}
    }

    return deduplicateTracks(collected).slice(0, 20);
  }

  async function playArtistRadio() {
    if (!currentArtist) return;
    notify('Montando rádio de ' + currentArtist.name + '...');
    const radioTracks = await buildArtistRadioQueue(currentArtist);
    if (radioTracks.length === 0) {
      notify('Não foi possível montar a rádio deste artista agora.');
      return;
    }
    if (global.state) {
      global.state.activeQueue = radioTracks;
    }
    if (typeof global.playTrackFromQueue === 'function') {
      global.playTrackFromQueue(0);
    }
    if (global.SonoraAIAgent && typeof global.SonoraAIAgent.logDecision === 'function') {
      global.SonoraAIAgent.logDecision('Rádio do artista "' + currentArtist.name + '" gerada com ' + radioTracks.length + ' faixas.');
    }
    notify('Rádio de ' + currentArtist.name + ' iniciada (' + radioTracks.length + ' faixas)');
  }

  async function openOfficialPlaylistByArtist(artist, autoPlay) {
    if (!artist) return;
    if (!artist.hydrated) await hydrateArtistFromDeezer(artist);

    let pl = OFFICIAL_PLAYLISTS.find(function (p) { return p.slug === artist.slug; });
    if (!pl) {
      pl = {
        id: 'official_this_is_' + artist.slug,
        slug: artist.slug,
        name: 'This Is ' + artist.name,
        artistName: artist.name,
        description: 'As faixas essenciais e os maiores hits de ' + artist.name + '.',
        cover: artist.photo || '',
        genre: artist.genre || 'Oficial',
        tracks: []
      };
    }

    if (pl.tracks.length === 0) {
      pl.tracks = await fetchArtistTracksFromDeezer(artist);
      if (!pl.cover && artist.photo) pl.cover = artist.photo;
      if (!pl.cover && pl.tracks[0] && pl.tracks[0].cover) pl.cover = pl.tracks[0].cover;
    }

    currentOfficialPlaylist = pl;

    if (autoPlay) {
      if (pl.tracks.length === 0) {
        notify('Nenhuma faixa disponível nesta playlist oficial.');
        return;
      }
      if (global.state) {
        global.state.activeQueue = pl.tracks.slice();
      }
      if (typeof global.playTrackFromQueue === 'function') {
        global.playTrackFromQueue(0);
      }
      notify('Tocando "' + pl.name + '"');
      return;
    }

    if (global.state) {
      global.state.currentPlaylistId = pl.id;
      global.state.activeQueue = pl.tracks.slice();
    }
    if (typeof global.switchNav === 'function') {
      global.switchNav('playlistDetail');
    }

    const titleEl = document.getElementById('plDetailTitle');
    const descEl = document.getElementById('plDetailDesc');
    const visEl = document.getElementById('plDetailVisibility');
    const statsEl = document.getElementById('plDetailStats');
    const coverEl = document.getElementById('plDetailCover');
    const delBtn = document.getElementById('btnDeletePlaylist');
    const enhancerEl = document.getElementById('playlistEnhancerContainer');

    if (titleEl) titleEl.textContent = pl.name;
    if (descEl) descEl.textContent = pl.description;
    if (visEl) visEl.textContent = 'PLAYLIST OFICIAL SONORA';
    if (statsEl) statsEl.textContent = pl.tracks.length + ' faixas oficiais';
    if (delBtn) delBtn.style.display = 'none';
    if (enhancerEl) enhancerEl.innerHTML = '';

    if (coverEl) {
      const safeImg = safeCover(pl.cover, pl.name, pl.artistName);
      coverEl.innerHTML = '<img src="' + safeImg + '" alt="' + safeEscape(pl.name) + '" style="width:100%;height:100%;object-fit:cover;" referrerpolicy="no-referrer" onerror="handleCoverError(this)">';
    }

    if (typeof global.renderTracksTable === 'function') {
      global.renderTracksTable(pl.tracks, 'playlistTracksContainer');
    }
  }

  async function openOfficialPlaylist(slug) {
    const artist = await resolveArtist(slug);
    await openOfficialPlaylistByArtist(artist, false);
  }

  async function playOfficialPlaylist(slug) {
    const artist = await resolveArtist(slug);
    await openOfficialPlaylistByArtist(artist, true);
  }

  async function openArtistThisIsPlaylist() {
    if (!currentArtist) {
      openCurrentTrackArtist();
      return;
    }
    await openOfficialPlaylistByArtist(currentArtist, false);
  }

  async function updateSidebarArtistCard(track) {
    if (!track || !track.artist) return;
    const primary = extractPrimaryArtistName(track.artist);
    const nameEl = document.getElementById('sidebarArtistName');
    const listenersEl = document.getElementById('sidebarArtistListeners');
    const bioEl = document.getElementById('sidebarArtistBio');
    const photoEl = document.getElementById('sidebarArtistPhoto');
    const sideTitleEl = document.getElementById('sidebarTrackTitle');
    const sideArtistEl = document.getElementById('sidebarTrackArtist');

    if (sideTitleEl) sideTitleEl.textContent = track.title || 'Nenhuma faixa';
    if (sideArtistEl) sideArtistEl.textContent = track.artist || 'Sonora Player';
    if (nameEl) nameEl.textContent = primary || track.artist;

    const artist = await resolveArtist(primary);
    if (!artist) return;

    // Evita race condition se o usuário trocou de música enquanto carregava
    const nowPlaying = global.state && global.state.currentTrack;
    if (nowPlaying && extractPrimaryArtistName(nowPlaying.artist).toLowerCase() !== primary.toLowerCase()) {
      return;
    }

    if (nameEl) nameEl.textContent = artist.name;
    if (listenersEl) listenersEl.textContent = artist.listenersLabel || 'Artista Verificado';
    if (bioEl) bioEl.textContent = artist.bio;
    if (photoEl) {
      photoEl.dataset.raw = artist.rawPhoto || track.rawCover || '';
      photoEl.dataset.title = artist.name;
      photoEl.dataset.artist = artist.name;
      photoEl.src = safeCover(artist.photo || track.cover, artist.name, artist.genre);
    }
  }

  function init() {
    renderArtistGrids();
    renderOfficialPlaylistGrids();
    hydrateAllVerifiedArtists();
  }

  const SonoraArtists = {
    init: init,
    renderArtistsView: function () {
      renderArtistGrids();
      renderOfficialPlaylistGrids();
      hydrateAllVerifiedArtists();
    },
    getVerifiedArtists: function () { return VERIFIED_ARTISTS; },
    getOfficialPlaylists: function () { return OFFICIAL_PLAYLISTS; },
    getCurrentArtist: function () { return currentArtist; },
    getCurrentArtistTracks: function () { return currentArtistTracks; },
    getCurrentOfficialPlaylist: function (id) {
      if (!currentOfficialPlaylist) return null;
      if (!id || currentOfficialPlaylist.id === id) return currentOfficialPlaylist;
      return null;
    },
    resolveArtist: resolveArtist,
    fetchArtistTracksFromDeezer: fetchArtistTracksFromDeezer,
    buildArtistRadioQueue: buildArtistRadioQueue,
    normalizeDeezerTrack: normalizeDeezerTrack,
    deduplicateTracks: deduplicateTracks,
    extractPrimaryArtistName: extractPrimaryArtistName,
    fetchDeezerJson: fetchDeezerJson,
    updateSidebarArtistCard: updateSidebarArtistCard
  };

  // Contratos globais esperados pelo index.html e js/app.js
  global.VERIFIED_ARTISTS = VERIFIED_ARTISTS;
  global.OFFICIAL_PLAYLISTS = OFFICIAL_PLAYLISTS;
  global.SonoraArtists = SonoraArtists;
  global.openArtistDetail = openArtistDetail;
  global.openCurrentTrackArtist = openCurrentTrackArtist;
  global.openArtistThisIsPlaylist = openArtistThisIsPlaylist;
  global.openOfficialPlaylist = openOfficialPlaylist;
  global.playOfficialPlaylist = playOfficialPlaylist;
  global.playArtistTopTracks = playArtistTopTracks;
  global.playArtistRadio = playArtistRadio;
})(window);
